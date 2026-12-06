import { CSS_PATH_FN, WALK_FN } from './in-page-helpers.js'

/**
 * Parses @keyframes (and @-webkit-keyframes) blocks from raw CSS text.
 */
export function parseKeyframesFromCss(cssText) {
  if (!cssText || !cssText.includes('keyframes')) return []
  const results = []
  const headerRe = /@(?:-[a-z]+-)?keyframes\s+([^{\s]+)\s*\{/gi
  let match

  while ((match = headerRe.exec(cssText)) !== null) {
    const name = match[1].replace(/["']/g, '')
    let idx = headerRe.lastIndex
    let depth = 1
    while (idx < cssText.length && depth > 0) {
      if (cssText[idx] === '{') depth++
      else if (cssText[idx] === '}') depth--
      idx++
    }
    if (depth !== 0) continue

    const body = cssText.slice(headerRe.lastIndex, idx - 1)
    const steps = {}
    const stepRe = /([^{}]+)\{([^{}]*)\}/g
    let stepMatch
    while ((stepMatch = stepRe.exec(body)) !== null) {
      const stepKey = stepMatch[1].trim().replace(/\s+/g, ' ')
      const decls = {}
      for (const part of stepMatch[2].split(';')) {
        const colon = part.indexOf(':')
        if (colon <= 0) continue
        const prop = part.slice(0, colon).trim()
        const val = part.slice(colon + 1).trim()
        if (prop && val) decls[prop] = val
      }
      if (Object.keys(decls).length > 0) {
        steps[stepKey] = decls
      }
    }
    if (Object.keys(steps).length > 0) {
      results.push({ name, steps })
    }
    headerRe.lastIndex = idx
  }

  return results
}

/**
 * Starts listening to CDP Animation.animationStarted events if supported by chrome.debugger.
 */
export async function createAnimationTracker(cdp) {
  const events = []
  const MAX_EVENTS = 300

  try {
    await cdp.send('Animation.enable')
  } catch (err) {
    return {
      available: false,
      unavailableReason: err?.message || 'Animation domain unavailable',
      getEvents: () => [],
      stop: () => {}
    }
  }

  const unsub = cdp.on('Animation.animationStarted', ({ animation }) => {
    if (!animation || events.length >= MAX_EVENTS) return
    const src = animation.source || {}
    events.push({
      t: Date.now(),
      id: animation.id,
      type: animation.type,
      delay: src.delay ?? 0,
      duration: src.duration ?? 0,
      easing: src.easing || '',
      iterations: src.iterations ?? 1,
      direction: src.direction || 'normal',
      fill: src.fill || 'none',
      backendNodeId: src.backendNodeId || null,
      keyframesRule: src.keyframesRule?.name || null
    })
  })

  return {
    available: true,
    unavailableReason: null,
    getEvents: () => events.slice(),
    stop: () => unsub()
  }
}

export async function resolveStartedEvents(cdp, events) {
  const resolved = []
  for (const ev of events) {
    let selector = null
    if (ev.backendNodeId && cdp.isAttached()) {
      selector = await cdp.resolveBackendNodeSelector(ev.backendNodeId)
    }
    resolved.push({ ...ev, selector })
  }
  return resolved
}

/**
 * Pass A: Declarative pass (exact data, confidence: measured).
 * - Collects all @keyframes via CDP CSS.enable + CSS.getStyleSheetText (works cross-origin)
 * - Scans elements for CSS animations (including animationTimeline & animationRange) & transitions
 * - Snapshots document.getAnimations() including timeline constructor (DocumentTimeline | ScrollTimeline | ViewTimeline)
 */
export async function runDeclarativePass(cdp) {
  const sheetIds = new Set()
  const unsub = cdp.on('CSS.styleSheetAdded', e => {
    if (e?.header?.styleSheetId) sheetIds.add(e.header.styleSheetId)
  })

  await cdp.send('DOM.enable')
  await cdp.send('CSS.enable')
  await new Promise(r => setTimeout(r, 80))
  unsub()

  const keyframesMap = new Map()
  for (const styleSheetId of sheetIds) {
    try {
      const { text } = await cdp.send('CSS.getStyleSheetText', { styleSheetId })
      for (const kf of parseKeyframesFromCss(text)) {
        if (!keyframesMap.has(kf.name)) keyframesMap.set(kf.name, kf)
      }
    } catch {
      // Skip restricted sheets
    }
  }

  const domData = await cdp.evaluate(`(() => {
    ${CSS_PATH_FN}
    ${WALK_FN}

    const cssAnimations = [];
    const transitions = [];

    for (const el of walk(document)) {
      const cs = getComputedStyle(el);
      if (cs.animationName && cs.animationName !== 'none') {
        cssAnimations.push({
          selector: cssPath(el),
          name: cs.animationName,
          duration: cs.animationDuration,
          easing: cs.animationTimingFunction,
          delay: cs.animationDelay,
          iterations: cs.animationIterationCount,
          direction: cs.animationDirection,
          fill: cs.animationFillMode,
          timeline: cs.animationTimeline || 'auto',
          range: cs.animationRange || 'normal'
        });
      }
      if (cs.transitionDuration && cs.transitionDuration !== '0s') {
        transitions.push({
          props: cs.transitionProperty,
          duration: cs.transitionDuration,
          easing: cs.transitionTimingFunction,
          delay: cs.transitionDelay
        });
      }
    }

    const liveAnimations = typeof document.getAnimations === 'function'
      ? document.getAnimations().slice(0, 120).map(a => {
          const target = a.effect && a.effect.target ? cssPath(a.effect.target) : null;
          const timeline = a.timeline && a.timeline.constructor ? a.timeline.constructor.name : 'DocumentTimeline';
          const timing = a.effect && typeof a.effect.getTiming === 'function' ? a.effect.getTiming() : null;
          let keyframes = [];
          try {
            if (a.effect && typeof a.effect.getKeyframes === 'function') {
              keyframes = a.effect.getKeyframes().slice(0, 8).map(kf => {
                const clean = {};
                for (const [k, v] of Object.entries(kf)) {
                  if (v !== undefined && v !== null && k !== 'composite' && k !== 'computedOffset') {
                    clean[k] = v;
                  }
                }
                return clean;
              });
            }
          } catch {}
          return {
            target,
            timeline,
            animationName: a.animationName || null,
            state: a.playState,
            timing: timing ? {
              duration: timing.duration,
              delay: timing.delay,
              easing: timing.easing,
              fill: timing.fill,
              iterations: timing.iterations
            } : null,
            keyframes
          };
        })
      : [];

    return { cssAnimations, transitions, liveAnimations };
  })()`)

  return {
    keyframes: [...keyframesMap.values()],
    cssAnimations: domData?.cssAnimations || [],
    transitions: domData?.transitions || [],
    liveAnimations: domData?.liveAnimations || []
  }
}
