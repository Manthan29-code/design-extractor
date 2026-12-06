import { TRACKED_PROPS } from './behavior.js'

const MAX_BEHAVIORS = 60
const MAX_INTERACTIONS = 50
const MAX_TRANSITION_GROUPS = 30

export function parseTransformScalar(transform) {
  if (!transform || transform === 'none') return { scale: 1, translate: 0, translateY: 0 }
  const m2d = transform.match(/^matrix\(([^)]+)\)$/)
  if (m2d) {
    const nums = m2d[1].split(',').map(n => parseFloat(n.trim()))
    if (nums.length === 6 && nums.every(n => !Number.isNaN(n))) {
      const [a, b, c, d, tx, ty] = nums
      return {
        scale: +(Math.hypot(a, b) || Math.hypot(c, d) || 1).toFixed(4),
        translate: +Math.hypot(tx, ty).toFixed(2),
        translateY: +ty.toFixed(2)
      }
    }
  }
  const m3d = transform.match(/^matrix3d\(([^)]+)\)$/)
  if (m3d) {
    const nums = m3d[1].split(',').map(n => parseFloat(n.trim()))
    if (nums.length === 16 && nums.every(n => !Number.isNaN(n))) {
      return {
        scale: +(Math.hypot(nums[0], nums[1], nums[2]) || 1).toFixed(4),
        translate: +Math.hypot(nums[12], nums[13], nums[14]).toFixed(2),
        translateY: +nums[13].toFixed(2)
      }
    }
  }
  return null
}

export function analyzeCurve(samples) {
  if (!Array.isArray(samples) || samples.length < 3) {
    return { overshootPct: 0, settleMs: 0 }
  }

  const parsed = samples.map(s => parseTransformScalar(s.transform)).filter(Boolean)
  if (parsed.length < 3) return { overshootPct: 0, settleMs: 0 }

  const scales = parsed.map(p => p.scale)
  const translates = parsed.map(p => p.translate)
  const scaleSpan = Math.max(...scales) - Math.min(...scales)
  const transSpan = Math.max(...translates) - Math.min(...translates)
  const values = scaleSpan >= 0.005 ? scales : transSpan >= 0.5 ? translates : null

  if (!values) return { overshootPct: 0, settleMs: 0 }

  const start = values[0]
  const final = values[values.length - 1]
  const delta = final - start
  const denom = Math.abs(delta) || 1

  let overshoot = 0
  if (delta >= 0) {
    overshoot = Math.max(0, (Math.max(...values) - final) / denom)
  } else {
    overshoot = Math.max(0, (final - Math.min(...values)) / denom)
  }

  const threshold = denom * 0.02
  let settleIdx = -1
  for (let i = values.length - 1; i >= 0; i--) {
    if (Math.abs(values[i] - final) > threshold) {
      settleIdx = i
      break
    }
  }

  const settleMs = Math.round(samples[settleIdx + 1]?.t ?? samples[samples.length - 1]?.t ?? 0)
  return {
    overshootPct: +(overshoot * 100).toFixed(1),
    settleMs
  }
}

function compactObject(obj) {
  const out = {}
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null || v === '') continue
    if (Array.isArray(v) && v.length === 0) continue
    if (typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0) continue
    out[k] = v
  }
  return out
}

function rankCounts(items, limit = MAX_TRANSITION_GROUPS) {
  const map = new Map()
  for (const item of items) {
    if (!item) continue
    map.set(item, (map.get(item) || 0) + 1)
  }
  return [...map.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([value, count]) => ({ value, count }))
}

function classifyFixedElement(fe) {
  const isBottom =
    fe.bottom !== 'auto' &&
    parseFloat(fe.bottom) >= 0 &&
    fe.rect.top > fe.innerHeight * 0.5
  const isTop =
    fe.top !== 'auto' &&
    parseFloat(fe.top) >= 0 &&
    fe.rect.top < fe.innerHeight * 0.25
  const hasBackdrop = fe.backdropFilter && fe.backdropFilter !== 'none'
  const hasRadius = fe.borderRadius && fe.borderRadius !== '0px'

  if (fe.position === 'fixed' && isBottom && hasRadius && (hasBackdrop || fe.childCount >= 3)) {
    return 'floating-dock'
  }
  if ((fe.position === 'fixed' || fe.position === 'sticky') && isTop && fe.rect.width > fe.innerWidth * 0.5) {
    return 'sticky-header'
  }
  if (fe.position === 'fixed' && isBottom && fe.childCount <= 2 && fe.rect.width < 120) {
    return 'fab'
  }
  return fe.position
}

function extractNumericVal(prop, val) {
  if (prop === 'opacity') {
    const n = parseFloat(val)
    return Number.isNaN(n) ? null : +n.toFixed(3)
  }
  if (prop === 'filter') {
    const m = String(val).match(/blur\(([0-9.]+)px\)/)
    return m ? `blur(${m[1]}px)` : val
  }
  return val
}

function computeChangedProps(series) {
  const first = series[0]
  const last = series[series.length - 1]
  const changed = {}
  const changedKeys = []

  for (const prop of TRACKED_PROPS) {
    if (first[prop] === last[prop]) continue
    if (prop === 'opacity') {
      const a = parseFloat(first.opacity)
      const b = parseFloat(last.opacity)
      if (!Number.isNaN(a) && !Number.isNaN(b) && Math.abs(a - b) <= 0.05) continue
    }
    changedKeys.push(prop)
    changed[prop] = {
      from: extractNumericVal(prop, first[prop]),
      to: extractNumericVal(prop, last[prop])
    }
  }
  return { changed, changedKeys }
}

/**
 * Fits scroll windowVh {start, end} at 10% and 90% progress, plus edge effect detection.
 */
function fitScrollWindow(series, primaryProp) {
  if (!series || series.length < 2) return {}
  const firstVal = series[0][primaryProp]
  const lastVal = series[series.length - 1][primaryProp]

  let startVh = series[0].topVh
  let endVh = series[series.length - 1].topVh

  if (primaryProp === 'opacity') {
    const a = parseFloat(firstVal)
    const b = parseFloat(lastVal)
    const span = b - a
    if (!Number.isNaN(span) && Math.abs(span) > 0.05) {
      const s10 = series.find(s => Math.abs((parseFloat(s.opacity) - a) / span) >= 0.1)
      const s90 = series.find(s => Math.abs((parseFloat(s.opacity) - a) / span) >= 0.9)
      if (s10) startVh = s10.topVh
      if (s90) endVh = s90.topVh
    }
  } else {
    const firstMoved = series.find(s => s[primaryProp] !== firstVal)
    const lastBeforeEnd = [...series].reverse().find(s => s[primaryProp] !== lastVal)
    if (firstMoved) startVh = firstMoved.topVh
    if (lastBeforeEnd) endVh = lastBeforeEnd.topVh
  }

  // Edge effect: neutral mid-viewport (0.25..0.75) and non-neutral near top (<0.2) or bottom (>0.8)
  let edge = null
  const midSamples = series.filter(s => s.topVh >= 0.25 && s.topVh <= 0.75)
  const topSamples = series.filter(s => s.topVh < 0.2)
  const botSamples = series.filter(s => s.topVh > 0.8)
  if (midSamples.length > 0 && (topSamples.length > 0 || botSamples.length > 0)) {
    const midOp = parseFloat(midSamples[0].opacity)
    const topOp = topSamples.length ? parseFloat(topSamples[0].opacity) : midOp
    const botOp = botSamples.length ? parseFloat(botSamples[botSamples.length - 1].opacity) : midOp
    if (midOp >= 0.95 && topOp < 0.85) edge = 'top'
    else if (midOp >= 0.95 && botOp < 0.85) edge = 'bottom'
  }

  return {
    windowVh: { start: +Number(startVh).toFixed(2), end: +Number(endVh).toFixed(2) },
    edge
  }
}

/**
 * Analyzes MutationObserver text log for text-rotator, live-counter, and typewriter patterns.
 */
export function analyzeTextDynamics(textLog) {
  if (!Array.isArray(textLog) || textLog.length < 3) return []
  const bySel = new Map()
  for (const entry of textLog) {
    if (!entry.sel || !entry.text) continue
    if (!bySel.has(entry.sel)) bySel.set(entry.sel, [])
    const arr = bySel.get(entry.sel)
    if (arr.length === 0 || arr[arr.length - 1].text !== entry.text) {
      arr.push(entry)
    }
  }

  const dynamics = []
  for (const [selector, events] of bySel.entries()) {
    if (events.length < 3) continue
    const spanMs = events[events.length - 1].t - events[0].t
    if (spanMs <= 0) continue
    const hz = (events.length - 1) / (spanMs / 1000)

    const allNumeric = events.every(e => /^[\d.,+\-%$\s]+$/.test(e.text))
    if (allNumeric && hz >= 10) {
      const sample = events[events.length - 1].text
      const decMatch = sample.match(/\.(\d+)/)
      dynamics.push({
        selector,
        kind: 'live-counter',
        updateHz: +hz.toFixed(1),
        decimals: decMatch ? decMatch[1].length : 0,
        confidence: 'inferred'
      })
      continue
    }

    // Typewriter: monotonic prefix growth
    let prefixSteps = 0
    for (let i = 1; i < events.length; i++) {
      if (events[i].text.startsWith(events[i - 1].text) && events[i].text.length > events[i - 1].text.length) {
        prefixSteps++
      }
    }
    if (prefixSteps >= 3 && prefixSteps / (events.length - 1) >= 0.7) {
      dynamics.push({
        selector,
        kind: 'typewriter',
        finalTextLength: events[events.length - 1].text.length,
        durationMs: Math.round(spanMs),
        confidence: 'inferred'
      })
      continue
    }

    // Text rotator: few distinct values cycling
    const distinct = [...new Set(events.map(e => e.text))]
    if (distinct.length >= 2 && distinct.length <= 8 && events.length > distinct.length) {
      const intervalMs = Math.round(spanMs / (events.length - 1))
      dynamics.push({
        selector,
        kind: 'text-rotator',
        values: distinct.slice(0, 6),
        intervalMs,
        confidence: 'inferred'
      })
    }
  }

  return dynamics.slice(0, 15)
}

function buildBehaviors({ declarativeData, startedEvents, movers }) {
  const behaviors = []
  const seenDecl = new Set()

  // Index declarative/WAAPI animations by selector for matching & source attribution
  const declBySelector = new Map()
  for (const live of declarativeData.liveAnimations || []) {
    if (!live.target) continue
    const isScrollTimeline = live.timeline === 'ScrollTimeline' || live.timeline === 'ViewTimeline'
    const source = isScrollTimeline
      ? 'css-scroll-timeline'
      : live.animationName
        ? 'css-animation'
        : 'waapi'
    declBySelector.set(live.target, {
      source,
      durationMs: live.timing?.duration ? Math.round(Number(live.timing.duration)) : null,
      easing: live.timing?.easing || undefined
    })

    if (isScrollTimeline && behaviors.length < MAX_BEHAVIORS) {
      const key = `tl:${live.target}:${live.animationName || ''}`
      if (!seenDecl.has(key)) {
        seenDecl.add(key)
        behaviors.push(
          compactObject({
            group: live.target,
            dependsOn: 'scroll',
            source: 'css-scroll-timeline',
            reversible: true,
            durationMs: live.timing?.duration ? Math.round(Number(live.timing.duration)) : null,
            easing: live.timing?.easing || undefined,
            confidence: 'measured'
          })
        )
      }
    }
  }

  for (const ca of declarativeData.cssAnimations || []) {
    if (ca.selector && !declBySelector.has(ca.selector)) {
      const isScrollTl = ca.timeline && ca.timeline !== 'auto'
      declBySelector.set(ca.selector, {
        source: isScrollTl ? 'css-scroll-timeline' : 'css-animation',
        durationMs: parseFloat(ca.duration) * (ca.duration.endsWith('ms') ? 1 : 1000) || null,
        easing: ca.easing
      })
    }
  }

  for (const ev of startedEvents || []) {
    if (ev.selector && !declBySelector.has(ev.selector)) {
      declBySelector.set(ev.selector, {
        source: ev.type === 'WebAnimation' ? 'waapi' : 'css-animation',
        durationMs: ev.duration ? Math.round(Number(ev.duration)) : null,
        easing: ev.easing || undefined
      })
    }
  }

  // Structural grouping of behavioral movers: parentSel + tag + changedKeys
  const groups = new Map()
  for (const m of movers || []) {
    const { changed, changedKeys } = computeChangedProps(m.series)
    if (changedKeys.length === 0) continue
    const groupKey = `${m.parentSel || m.selector}|${m.tag}|${changedKeys.join(',')}|${m.dependsOn}|${m.reversible}`
    if (!groups.has(groupKey)) {
      groups.set(groupKey, [])
    }
    groups.get(groupKey).push({ ...m, changed, changedKeys })
  }

  for (const members of groups.values()) {
    if (behaviors.length >= MAX_BEHAVIORS) break
    const rep = members[0]
    const decl = declBySelector.get(rep.selector)
    const primaryProp = rep.changedKeys[0]

    let windowVh
    let edge = null
    let perItemOffset
    let durationMs = decl?.durationMs ?? null
    let easing = decl?.easing || 'eased'

    if (rep.dependsOn === 'scroll') {
      const fit = fitScrollWindow(rep.series, primaryProp)
      windowVh = fit.windowVh
      edge = fit.edge

      if (members.length >= 5) {
        const starts = members.map(m => fitScrollWindow(m.series, primaryProp).windowVh?.start ?? 0)
        const deltas = []
        for (let i = 1; i < starts.length; i++) {
          const d = Math.abs(starts[i] - starts[i - 1])
          if (d > 0.005) deltas.push(d)
        }
        if (deltas.length > 0) {
          deltas.sort((a, b) => a - b)
          perItemOffset = { unit: 'vh', value: +deltas[Math.floor(deltas.length / 2)].toFixed(3) }
        }
      }
    } else if (rep.dependsOn === 'time') {
      const s = rep.series
      if (!durationMs && s.length >= 2) {
        durationMs = Math.round((s[s.length - 1].t || 0) - (s[0].t || 0))
      }
      const curve = analyzeCurve(s)
      if (curve.overshootPct > 3 && !decl) {
        easing = 'spring-like'
      }
    }

    behaviors.push(
      compactObject({
        group: rep.parentSel || rep.selector,
        dependsOn: rep.dependsOn,
        source: decl ? decl.source : 'js-driven',
        reversible: rep.reversible,
        properties: rep.changed,
        windowVh,
        durationMs,
        easing,
        perItemOffset,
        itemCount: members.length,
        edge,
        evidence:
          members.length > 2
            ? [members[0].selector, members[Math.floor(members.length / 2)].selector, members[members.length - 1].selector]
            : [rep.selector],
        confidence: decl ? 'measured' : 'inferred'
      })
    )
  }

  return behaviors
}

export function analyzeMotion({
  mode = 'attached-no-reload',
  durationMs = 0,
  declarativeData = {},
  fixedData = {},
  startedEvents = [],
  behaviorData = {},
  pointerData = {},
  extraLimits = []
}) {
  const transitions = declarativeData.transitions || []
  const transitionTokens = {
    durations: rankCounts(transitions.map(t => t.duration)),
    easings: rankCounts(transitions.map(t => t.easing)),
    delays: rankCounts(transitions.map(t => t.delay).filter(d => d && d !== '0s'))
  }

  const behaviors = buildBehaviors({
    declarativeData,
    startedEvents,
    movers: behaviorData.movers || []
  })

  const textDynamics = analyzeTextDynamics(behaviorData.textLog || [])

  const interactions = []
  const dockHoverBySel = new Map()
  for (const raw of (pointerData.rawInteractions || []).slice(0, MAX_INTERACTIONS)) {
    const curve = analyzeCurve(raw.samples)
    const isCubicBezier =
      raw.hasCssTransition &&
      typeof raw.transitionTimingFunction === 'string' &&
      raw.transitionTimingFunction.includes('cubic-bezier')
    const isSpringLike = curve.overshootPct > 3 && !isCubicBezier

    const entry = compactObject({
      selector: raw.selector,
      state: raw.state,
      changed: raw.changed,
      type: isSpringLike ? 'spring-like' : raw.hasCssTransition ? 'css' : 'eased',
      overshootPct: isSpringLike ? curve.overshootPct : undefined,
      settleMs: isSpringLike ? curve.settleMs : undefined,
      durationMs: !isSpringLike && raw.hasCssTransition ? parseFloat(raw.transitionDuration) * 1000 || undefined : undefined,
      easing: raw.hasCssTransition ? raw.transitionTimingFunction : undefined,
      jsHandlers: raw.jsHandlers,
      confidence: isSpringLike ? 'inferred' : raw.hasCssTransition ? 'measured' : 'inferred'
    })
    interactions.push(entry)
    if (raw.isDockItem && raw.state === 'hover') {
      dockHoverBySel.set(raw.selector, entry)
    }
  }

  const fixedElements = (fixedData.fixedElements || []).slice(0, 15).map(fe => {
    const role = classifyFixedElement(fe)
    const dockHover = (fe.children || []).map(ch => dockHoverBySel.get(ch.selector)).find(Boolean)
    return compactObject({
      role,
      selector: fe.selector,
      css: compactObject({
        position: fe.position,
        top: fe.top !== 'auto' ? fe.top : undefined,
        bottom: fe.bottom !== 'auto' ? fe.bottom : undefined,
        zIndex: fe.zIndex !== 'auto' ? fe.zIndex : undefined,
        backdropFilter: fe.backdropFilter !== 'none' ? fe.backdropFilter : undefined,
        borderRadius: fe.borderRadius !== '0px' ? fe.borderRadius : undefined,
        backgroundColor: fe.backgroundColor,
        gap: fe.gap !== 'normal' ? fe.gap : undefined
      }),
      children: fe.childCount,
      hover: dockHover
        ? compactObject({
            changed: dockHover.changed,
            type: dockHover.type,
            overshootPct: dockHover.overshootPct,
            settleMs: dockHover.settleMs
          })
        : undefined
    })
  })

  const limits = [...extraLimits]
  if (mode === 'attached-no-reload') {
    limits.push('Load-time entrance animations that finished before capture were not observable (no reload).')
  }
  const mf = fixedData.mediaFlags || {}
  if (mf.canvasCount > 0 || mf.webglCount > 0 || mf.videoCount > 0) {
    limits.push(
      `Detected non-CSS animated media (${mf.canvasCount || 0} canvas, ${mf.webglCount || 0} WebGL, ${mf.videoCount || 0} video); canvas/WebGL/video motion cannot be extracted as CSS.`
    )
  }
  limits.push('Spring detection is approximate (overshoot/settle time); stiffness and damping are not computed.')

  return compactObject({
    status: extraLimits.some(l => l.includes('cancelled') || l.includes('failed')) ? 'partial' : 'ok',
    capture: {
      mode,
      durationMs: Math.round(durationMs),
      interactionsTested: pointerData.interactionsTested || 0
    },
    keyframes: (declarativeData.keyframes || []).slice(0, 40),
    transition_tokens: transitionTokens,
    behaviors,
    text_dynamics: textDynamics,
    fixed_elements: fixedElements,
    interactions,
    decorations: fixedData.decorations || [],
    limits: [...new Set(limits)]
  })
}
