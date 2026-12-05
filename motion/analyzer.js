/**
 * Pure-JS motion analyzer: transforms raw CDP/in-page capture data into the
 * compact, deduped, LLM-friendly `motion` section for JSON schema v2.1.
 */

const MAX_ANIMATED_ELEMENTS = 30
const MAX_TRANSITION_GROUPS = 30
const MAX_ENTRANCE_PATTERNS = 30
const MAX_INTERACTIONS = 50

/**
 * Extracts a scalar motion metric (scale or translate magnitude) from a CSS transform matrix.
 * Returns null if transform is 'none' or unparseable.
 */
export function parseTransformScalar(transform) {
  if (!transform || transform === 'none') return { scale: 1, translate: 0 }
  const m2d = transform.match(/^matrix\(([^)]+)\)$/)
  if (m2d) {
    const nums = m2d[1].split(',').map(n => parseFloat(n.trim()))
    if (nums.length === 6 && nums.every(n => !Number.isNaN(n))) {
      const [a, b, c, d, tx, ty] = nums
      const scale = Math.hypot(a, b) || Math.hypot(c, d) || 1
      const translate = Math.hypot(tx, ty)
      return { scale, translate }
    }
  }
  const m3d = transform.match(/^matrix3d\(([^)]+)\)$/)
  if (m3d) {
    const nums = m3d[1].split(',').map(n => parseFloat(n.trim()))
    if (nums.length === 16 && nums.every(n => !Number.isNaN(n))) {
      const scale = Math.hypot(nums[0], nums[1], nums[2]) || 1
      const translate = Math.hypot(nums[12], nums[13], nums[14])
      return { scale, translate }
    }
  }
  return null
}

/**
 * Analyzes a time series of { t, transform, opacity } samples for spring-like overshoot.
 * Never claims stiffness or damping values.
 */
export function analyzeCurve(samples) {
  if (!Array.isArray(samples) || samples.length < 3) {
    return { overshootPct: 0, settleMs: 0 }
  }

  const parsed = samples.map(s => parseTransformScalar(s.transform)).filter(Boolean)
  if (parsed.length < 3) return { overshootPct: 0, settleMs: 0 }

  // Pick whichever axis moved more: scale or translate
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
    const peak = Math.max(...values)
    overshoot = Math.max(0, (peak - final) / denom)
  } else {
    const trough = Math.min(...values)
    overshoot = Math.max(0, (final - trough) / denom)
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

function buildEntrancePatterns({ mutations, hiddenAtRest, startedEvents, liveSnapshot, scrollLinked }) {
  const patterns = []
  const hiddenMap = new Map((hiddenAtRest || []).map(h => [h.selector, h]))
  const animBySelector = new Map()

  for (const ev of startedEvents || []) {
    if (ev.selector && !animBySelector.has(ev.selector)) {
      animBySelector.set(ev.selector, ev)
    }
  }
  for (const live of liveSnapshot || []) {
    if (live.target && !animBySelector.has(live.target)) {
      animBySelector.set(live.target, {
        duration: live.timing?.duration,
        easing: live.timing?.easing,
        delay: live.timing?.delay
      })
    }
  }

  // Group mutations by parentSel within ~1.5s windows
  const byParent = new Map()
  for (const m of mutations || []) {
    if (!m.sel) continue
    const key = m.parentSel || m.sel
    if (!byParent.has(key)) byParent.set(key, [])
    byParent.get(key).push(m)
  }

  for (const [parentSel, groupMuts] of byParent.entries()) {
    if (patterns.length >= MAX_ENTRANCE_PATTERNS) break
    groupMuts.sort((a, b) => a.t - b.t)

    // Split into clusters separated by > 1500ms
    const clusters = []
    let current = []
    for (const m of groupMuts) {
      if (current.length > 0 && m.t - current[current.length - 1].t > 1500) {
        clusters.push(current)
        current = []
      }
      current.push(m)
    }
    if (current.length > 0) clusters.push(current)

    for (const cluster of clusters) {
      if (patterns.length >= MAX_ENTRANCE_PATTERNS) break
      const byEl = new Map()
      for (const m of cluster) {
        if (!byEl.has(m.sel)) byEl.set(m.sel, [])
        byEl.get(m.sel).push(m)
      }

      const firstEl = [...byEl.keys()][0]
      const firstSamples = byEl.get(firstEl)
      const initial = hiddenMap.get(firstEl) || firstSamples[0]
      const final = firstSamples[firstSamples.length - 1]

      const changed =
        initial.opacity !== final.opacity ||
        initial.transform !== final.transform ||
        initial.filter !== final.filter
      if (!changed) continue

      // Compute stagger between consecutive siblings
      const startTimes = [...byEl.values()].map(arr => arr[0].t).sort((a, b) => a - b)
      const gaps = []
      for (let i = 1; i < startTimes.length; i++) {
        const gap = Math.round(startTimes[i] - startTimes[i - 1])
        if (gap > 0 && gap < 1000) gaps.push(gap)
      }
      gaps.sort((a, b) => a - b)
      const staggerMs = gaps.length > 0 ? gaps[Math.floor(gaps.length / 2)] : 0

      const matchedAnim = animBySelector.get(firstEl)
      const observedDuration = Math.round(
        firstSamples[firstSamples.length - 1].t - firstSamples[0].t
      )
      const durationMs = matchedAnim?.duration ? Math.round(Number(matchedAnim.duration)) : observedDuration
      const confidence = matchedAnim?.duration ? 'measured' : 'inferred'

      patterns.push(
        compactObject({
          group: parentSel,
          from: {
            opacity: initial.opacity,
            filter: initial.filter !== 'none' ? initial.filter : undefined,
            transform: initial.transform !== 'none' ? initial.transform : undefined
          },
          to: {
            opacity: final.opacity,
            filter: final.filter !== 'none' ? final.filter : undefined,
            transform: final.transform !== 'none' ? final.transform : undefined
          },
          durationMs,
          easing: matchedAnim?.easing || undefined,
          staggerMs: staggerMs || undefined,
          trigger: hiddenMap.has(firstEl) ? 'viewport' : 'load',
          elementCount: byEl.size,
          confidence
        })
      )
    }
  }

  for (const sl of scrollLinked || []) {
    if (patterns.length >= MAX_ENTRANCE_PATTERNS) break
    patterns.push(
      compactObject({
        group: sl.selector,
        from: sl.from,
        to: sl.to,
        trigger: 'scroll-linked',
        elementCount: 1,
        confidence: 'inferred'
      })
    )
  }

  return patterns
}

export function analyzeMotion({
  mode = 'attached-no-reload',
  durationMs = 0,
  staticData = {},
  liveSnapshot = [],
  startedEvents = [],
  scrollData = {},
  interactionData = {},
  extraLimits = []
}) {
  const animatedElements = []
  const seenAnimated = new Set()

  for (const ku of staticData.keyframeUsers || []) {
    if (animatedElements.length >= MAX_ANIMATED_ELEMENTS) break
    const key = `css:${ku.selector}:${ku.name}`
    if (seenAnimated.has(key)) continue
    seenAnimated.add(key)
    animatedElements.push(
      compactObject({
        selector: ku.selector,
        source: 'css-animation',
        keyframesName: ku.name,
        duration: ku.duration,
        easing: ku.easing,
        delay: ku.delay !== '0s' ? ku.delay : undefined,
        iterations: ku.iterations !== '1' ? ku.iterations : undefined
      })
    )
  }

  for (const live of liveSnapshot || []) {
    if (animatedElements.length >= MAX_ANIMATED_ELEMENTS) break
    const key = `waapi:${live.target}:${live.animationName || ''}`
    if (!live.target || seenAnimated.has(key)) continue
    seenAnimated.add(key)
    animatedElements.push(
      compactObject({
        selector: live.target,
        source: live.animationName ? 'css-animation' : 'waapi',
        keyframesName: live.animationName || undefined,
        duration: live.timing?.duration ? `${Math.round(live.timing.duration)}ms` : undefined,
        easing: live.timing?.easing || undefined,
        delay: live.timing?.delay ? `${Math.round(live.timing.delay)}ms` : undefined,
        iterations:
          live.timing?.iterations && live.timing.iterations !== 1
            ? String(live.timing.iterations)
            : undefined
      })
    )
  }

  for (const st of staticData.scrollTimelines || []) {
    if (animatedElements.length >= MAX_ANIMATED_ELEMENTS) break
    animatedElements.push(
      compactObject({
        selector: st.selector,
        source: 'css-animation',
        keyframesName: st.animationName !== 'none' ? st.animationName : undefined,
        duration: st.duration,
        trigger: 'scroll-timeline'
      })
    )
  }

  const transitions = staticData.transitions || []
  const transitionTokens = {
    durations: rankCounts(transitions.map(t => t.duration)),
    easings: rankCounts(transitions.map(t => t.easing)),
    delays: rankCounts(transitions.map(t => t.delay).filter(d => d && d !== '0s'))
  }

  const interactions = []
  const dockHoverBySel = new Map()

  for (const raw of (interactionData.rawInteractions || []).slice(0, MAX_INTERACTIONS)) {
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

  const fixedElements = (staticData.fixedElements || []).slice(0, 15).map(fe => {
    const role = classifyFixedElement(fe)
    const dockHover = (fe.children || [])
      .map(ch => dockHoverBySel.get(ch.selector))
      .find(Boolean)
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
        background: fe.background,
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

  const entrancePatterns = buildEntrancePatterns({
    mutations: scrollData.mutations || [],
    hiddenAtRest: staticData.hiddenAtRest || [],
    startedEvents,
    liveSnapshot,
    scrollLinked: scrollData.scrollLinked || []
  })

  const limits = [...extraLimits]
  if (mode === 'attached-no-reload') {
    limits.push('Entrance animations that finished before capture were not observable (no reload).')
  }
  limits.push('Spring detection is approximate (overshoot/settle time); stiffness and damping are not computed.')

  return compactObject({
    status: extraLimits.some(l => l.includes('cancelled')) ? 'partial' : 'ok',
    capture: {
      mode,
      durationMs: Math.round(durationMs),
      interactionsTested: interactionData.interactionsTested || 0
    },
    keyframes: (staticData.keyframes || []).slice(0, 40),
    animated_elements: animatedElements,
    transition_tokens: transitionTokens,
    entrance_patterns: entrancePatterns,
    fixed_elements: fixedElements,
    interactions,
    limits: [...new Set(limits)]
  })
}
