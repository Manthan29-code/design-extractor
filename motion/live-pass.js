import { CSS_PATH_FN } from './in-page-helpers.js'

/**
 * Starts listening to CDP Animation.animationStarted events for the duration
 * of the capture. Falls back gracefully if the Animation domain is not exposed
 * by chrome.debugger (error -32601).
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
      type: animation.type, // 'CSSAnimation' | 'CSSTransition' | 'WebAnimation'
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

/**
 * Resolves backendNodeId -> CSS selector for captured Animation.animationStarted events.
 */
export async function resolveStartedEvents(cdp, events) {
  const resolved = []
  for (const ev of events) {
    let selector = null
    if (ev.backendNodeId && cdp.isAttached()) {
      selector = await cdp.resolveBackendNodeSelector(ev.backendNodeId)
    }
    resolved.push({
      ...ev,
      selector
    })
  }
  return resolved
}

/**
 * Snapshots all currently running/finished WAAPI & CSS animations via document.getAnimations().
 */
export async function snapshotLiveAnimations(cdp) {
  const items = await cdp.evaluate(`(() => {
    ${CSS_PATH_FN}
    if (typeof document.getAnimations !== 'function') return [];
    return document.getAnimations().slice(0, 120).map(a => {
      const target = a.effect && a.effect.target ? cssPath(a.effect.target) : null;
      const timing = a.effect && typeof a.effect.getTiming === 'function'
        ? a.effect.getTiming()
        : null;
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
        state: a.playState,
        animationName: a.animationName || null,
        timing: timing
          ? {
              duration: timing.duration,
              delay: timing.delay,
              easing: timing.easing,
              fill: timing.fill,
              iterations: timing.iterations
            }
          : null,
        keyframes
      };
    });
  })()`)

  return items || []
}
