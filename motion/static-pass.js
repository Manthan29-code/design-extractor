import { CSS_PATH_FN } from './in-page-helpers.js'

/**
 * Parses @keyframes (and @-webkit-keyframes) blocks from raw CSS text.
 * Handles nested braces cleanly and extracts step -> declaration maps.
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
 * Static pass:
 * 1. Collects all stylesheets via CDP CSS.enable + CSS.getStyleSheetText (works cross-origin)
 *    and parses @keyframes definitions.
 * 2. Scans the live DOM (including open shadow roots & same-origin iframes) for:
 *    - elements using CSS animations (animationName !== 'none')
 *    - elements with CSS transitions (transitionDuration !== '0s')
 *    - elements with CSS scroll-driven animations (animationTimeline !== 'auto')
 *    - fixed/sticky elements (floating dock, sticky header, FAB)
 *    - hidden-at-rest elements below the fold (entrance candidates)
 */
export async function runStaticPass(cdp) {
  const sheetIds = new Set()
  const unsub = cdp.on('CSS.styleSheetAdded', e => {
    if (e?.header?.styleSheetId) {
      sheetIds.add(e.header.styleSheetId)
    }
  })

  await cdp.send('DOM.enable')
  await cdp.send('CSS.enable')
  // Allow any pending styleSheetAdded events to flush
  await new Promise(r => setTimeout(r, 80))
  unsub()

  const keyframesMap = new Map()
  for (const styleSheetId of sheetIds) {
    try {
      const { text } = await cdp.send('CSS.getStyleSheetText', { styleSheetId })
      for (const kf of parseKeyframesFromCss(text)) {
        if (!keyframesMap.has(kf.name)) {
          keyframesMap.set(kf.name, kf)
        }
      }
    } catch {
      // Some browser-internal or restricted sheets may fail; skip safely
    }
  }

  const domScan = await cdp.evaluate(`(() => {
    ${CSS_PATH_FN}

    function* walk(root) {
      if (!root) return;
      for (const el of root.querySelectorAll('*')) {
        yield el;
        if (el.shadowRoot) yield* walk(el.shadowRoot);
        if (el.tagName === 'IFRAME') {
          try {
            if (el.contentDocument) yield* walk(el.contentDocument);
          } catch {}
        }
      }
    }

    const keyframeUsers = [];
    const transitions = [];
    const scrollTimelines = [];
    const fixedElements = [];
    const hiddenAtRest = [];

    for (const el of walk(document)) {
      const cs = getComputedStyle(el);

      if (cs.animationName && cs.animationName !== 'none') {
        keyframeUsers.push({
          selector: cssPath(el),
          name: cs.animationName,
          duration: cs.animationDuration,
          easing: cs.animationTimingFunction,
          delay: cs.animationDelay,
          iterations: cs.animationIterationCount,
          direction: cs.animationDirection,
          fill: cs.animationFillMode
        });
      }

      if (cs.transitionDuration && cs.transitionDuration !== '0s') {
        transitions.push({
          selector: cssPath(el),
          props: cs.transitionProperty,
          duration: cs.transitionDuration,
          easing: cs.transitionTimingFunction,
          delay: cs.transitionDelay
        });
      }

      if (cs.animationTimeline && cs.animationTimeline !== 'auto') {
        scrollTimelines.push({
          selector: cssPath(el),
          timeline: cs.animationTimeline,
          animationName: cs.animationName,
          duration: cs.animationDuration
        });
      }

      if (cs.position === 'fixed' || cs.position === 'sticky') {
        const rect = el.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          const children = [...el.children].slice(0, 12).map(ch => {
            const cr = ch.getBoundingClientRect();
            return {
              selector: cssPath(ch),
              tag: ch.tagName.toLowerCase(),
              width: Math.round(cr.width),
              height: Math.round(cr.height),
              left: Math.round(cr.left)
            };
          });
          fixedElements.push({
            selector: cssPath(el),
            position: cs.position,
            rect: {
              x: Math.round(rect.x),
              y: Math.round(rect.y),
              width: Math.round(rect.width),
              height: Math.round(rect.height),
              top: Math.round(rect.top),
              bottom: Math.round(rect.bottom),
              left: Math.round(rect.left),
              right: Math.round(rect.right)
            },
            top: cs.top,
            bottom: cs.bottom,
            left: cs.left,
            right: cs.right,
            zIndex: cs.zIndex,
            backdropFilter: cs.backdropFilter,
            borderRadius: cs.borderRadius,
            background: cs.backgroundColor,
            gap: cs.gap,
            childCount: el.children.length,
            children,
            innerHeight: window.innerHeight,
            innerWidth: window.innerWidth
          });
        }
      }

      const rect = el.getBoundingClientRect();
      if (rect.top > window.innerHeight * 0.9 && rect.width > 0 && rect.height > 0) {
        const op = parseFloat(cs.opacity);
        const hasHiddenOpacity = !Number.isNaN(op) && op < 0.05;
        const hasOffsetTransform = cs.transform && cs.transform !== 'none';
        const hasBlurFilter = cs.filter && cs.filter !== 'none' && cs.filter.includes('blur');
        if (hasHiddenOpacity || (hasOffsetTransform && hasBlurFilter)) {
          hiddenAtRest.push({
            selector: cssPath(el),
            parentSel: el.parentElement ? cssPath(el.parentElement) : null,
            opacity: cs.opacity,
            filter: cs.filter,
            transform: cs.transform
          });
        }
      }
    }

    return {
      keyframeUsers,
      transitions,
      scrollTimelines,
      fixedElements,
      hiddenAtRest: hiddenAtRest.slice(0, 120)
    };
  })()`)

  return {
    keyframes: [...keyframesMap.values()],
    ...(domScan || {
      keyframeUsers: [],
      transitions: [],
      scrollTimelines: [],
      fixedElements: [],
      hiddenAtRest: []
    })
  }
}
