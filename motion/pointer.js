import { CSS_PATH_FN } from './in-page-helpers.js'

const POINTER_PROPS = [
  'transform',
  'opacity',
  'filter',
  'boxShadow',
  'backgroundColor',
  'color',
  'borderColor',
  'scale',
  'translate'
]

const JS_HOVER_EVENTS = new Set(['mouseenter', 'mouseover', 'pointerenter'])
const JS_PRESS_EVENTS = new Set(['pointerdown', 'mousedown'])

async function inspectJsListeners(cdp, mxIdx) {
  try {
    const evalRes = await cdp.send('Runtime.evaluate', {
      expression: `document.querySelector('[data-mx-idx="${mxIdx}"]')`,
      returnByValue: false
    })
    const objectId = evalRes?.result?.objectId
    if (!objectId) return []
    const { listeners } = await cdp.send('DOMDebugger.getEventListeners', {
      objectId,
      depth: 1
    })
    await cdp.send('Runtime.releaseObject', { objectId }).catch(() => {})
    const matched = new Set()
    for (const l of listeners || []) {
      if (JS_HOVER_EVENTS.has(l.type) || JS_PRESS_EVENTS.has(l.type)) {
        matched.add(l.type)
      }
    }
    return [...matched]
  } catch {
    return []
  }
}

async function collectCandidates(cdp, fixedElements) {
  const dockSelectors = new Set()
  for (const fe of fixedElements || []) {
    for (const ch of fe.children || []) {
      if (ch.selector) dockSelectors.add(ch.selector)
    }
  }

  const candidates = await cdp.evaluate(`(() => {
    ${CSS_PATH_FN}
    const dockSels = new Set(${JSON.stringify([...dockSelectors])});
    const seenEls = new Set();
    const seenCoords = new Set();
    const groupCounts = new Map();
    const list = [];

    function addEl(el, kind) {
      if (!el || seenEls.has(el)) return;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || r.width < 4 || r.height < 4) return;
      const cx = Math.round(r.left + r.width / 2);
      const cy = Math.round(r.top + r.height / 2);
      const coordKey = cx + ',' + cy;
      if (seenCoords.has(coordKey)) return;

      const sel = cssPath(el);
      if (!sel) return;

      const parentKey = (el.parentElement ? cssPath(el.parentElement) : '') + '|' + el.tagName + '|' + [...el.classList].slice(0, 2).join('.');
      const gCount = groupCounts.get(parentKey) || 0;
      if (gCount >= 2) return;

      seenEls.add(el);
      seenCoords.add(coordKey);
      groupCounts.set(parentKey, gCount + 1);

      const inViewport = r.top >= -20 && r.bottom <= window.innerHeight + 20 && r.left >= 0 && r.right <= window.innerWidth;
      const tag = el.tagName.toLowerCase();
      const isLinkOrSubmit =
        tag === 'a' ||
        Boolean(el.closest('a[href], area[href], form')) ||
        Boolean(el.querySelector('a[href]')) ||
        (tag === 'button' && el.type === 'submit') ||
        el.getAttribute('type') === 'submit';

      list.push({
        el,
        selector: sel,
        kind,
        inViewport,
        isDockItem: dockSels.has(sel),
        isLinkOrSubmit,
        hasCssTransition: cs.transitionDuration !== '0s',
        transitionTimingFunction: cs.transitionTimingFunction,
        transitionDuration: cs.transitionDuration
      });
    }

    for (const sel of dockSels) {
      try {
        const el = document.querySelector(sel);
        if (el) addEl(el, 'dock-item');
      } catch {}
    }

    for (const el of document.querySelectorAll('a, button, [role="button"], [role="tab"], input, summary')) {
      addEl(el, 'control');
    }

    const pointerGroups = new Map();
    for (const el of document.querySelectorAll('div, li, article, section')) {
      const cs = getComputedStyle(el);
      if (cs.cursor === 'pointer') {
        const key = el.tagName + '|' + [...el.classList].slice(0, 2).join('.');
        if (!pointerGroups.has(key)) pointerGroups.set(key, []);
        pointerGroups.get(key).push(el);
      }
    }
    for (const group of pointerGroups.values()) {
      if (group.length >= 3) {
        for (const el of group.slice(0, 2)) {
          addEl(el, 'card');
        }
      }
    }

    list.sort((a, b) => {
      if (a.isDockItem !== b.isDockItem) return a.isDockItem ? -1 : 1;
      if (a.inViewport !== b.inViewport) return a.inViewport ? -1 : 1;
      return 0;
    });

    const capped = list.slice(0, 50);
    return capped.map((item, idx) => {
      item.el.setAttribute('data-mx-idx', String(idx));
      const { el, ...rest } = item;
      return { mxIdx: idx, ...rest };
    });
  })()`)

  return candidates || []
}

async function prepareElementSnapshot(cdp, mxIdx) {
  return cdp.evaluate(`(() => {
    const el = document.querySelector('[data-mx-idx="${mxIdx}"]');
    if (!el) return null;
    const r0 = el.getBoundingClientRect();
    if (r0.top < 0 || r0.bottom > window.innerHeight) {
      el.scrollIntoView({ block: 'center', behavior: 'instant' });
    }
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return null;
    const cs = getComputedStyle(el);
    const before = {};
    for (const p of ${JSON.stringify(POINTER_PROPS)}) before[p] = cs[p];
    return {
      x: Math.round(r.left + r.width / 2),
      y: Math.round(r.top + r.height / 2),
      before
    };
  })()`)
}

async function sampleElementFrames(cdp, mxIdx, durationMs) {
  return cdp.evaluate(
    `(() => {
      const el = document.querySelector('[data-mx-idx="${mxIdx}"]');
      if (!el) return null;
      return new Promise(resolve => {
        const samples = [];
        const t0 = performance.now();
        function tick() {
          const cs = getComputedStyle(el);
          samples.push({
            t: +(performance.now() - t0).toFixed(1),
            transform: cs.transform,
            opacity: cs.opacity
          });
          if (performance.now() - t0 < ${durationMs}) requestAnimationFrame(tick);
          else {
            const after = {};
            for (const p of ${JSON.stringify(POINTER_PROPS)}) after[p] = cs[p];
            resolve({ samples, after });
          }
        }
        requestAnimationFrame(tick);
      });
    })()`,
    { awaitPromise: true }
  )
}

function diffStyles(before, after) {
  const changed = {}
  if (!before || !after) return changed
  for (const prop of POINTER_PROPS) {
    if (before[prop] !== after[prop]) changed[prop] = [before[prop], after[prop]]
  }
  return changed
}

/**
 * Pass D: Pointer pass (first 50 candidates).
 * Tests hover (and press on non-link, non-submit elements without firing click).
 */
export async function runPointerPass(
  cdp,
  { fixedElements = [], onProgress = () => {}, isCancelled = () => false, maxDurationMs = 30000 } = {}
) {
  const start = Date.now()
  const candidates = await collectCandidates(cdp, fixedElements)
  const visitedIds = new Set()
  const results = []
  const total = candidates.length
  let tested = 0

  for (let i = 0; i < total; i++) {
    if (isCancelled() || !cdp.isAttached()) break
    if (Date.now() - start > maxDurationMs) break
    const cand = candidates[i]
    if (visitedIds.has(cand.mxIdx)) continue
    visitedIds.add(cand.mxIdx)
    tested++
    onProgress(i + 1, total)

    try {
      const prep = await prepareElementSnapshot(cdp, cand.mxIdx)
      if (!prep) continue

      const jsHandlers = await inspectJsListeners(cdp, cand.mxIdx)

      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: prep.x, y: prep.y })
      const hoverSample = await sampleElementFrames(cdp, cand.mxIdx, 900)
      const hoverChanged = diffStyles(prep.before, hoverSample?.after)

      if (Object.keys(hoverChanged).length > 0 || jsHandlers.length > 0) {
        results.push({
          selector: cand.selector,
          kind: cand.kind,
          isDockItem: cand.isDockItem,
          state: 'hover',
          changed: hoverChanged,
          samples: hoverSample?.samples || [],
          hasCssTransition: cand.hasCssTransition,
          transitionTimingFunction: cand.transitionTimingFunction,
          transitionDuration: cand.transitionDuration,
          jsHandlers
        })
      }

      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 0, y: 0 })
      await new Promise(r => setTimeout(r, 200))

      if (!cand.isLinkOrSubmit && !isCancelled() && cdp.isAttached()) {
        const pressPrep = await prepareElementSnapshot(cdp, cand.mxIdx)
        if (pressPrep) {
          await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pressPrep.x, y: pressPrep.y })
          await cdp.send('Input.dispatchMouseEvent', {
            type: 'mousePressed',
            x: pressPrep.x,
            y: pressPrep.y,
            button: 'left',
            clickCount: 1
          })
          const pressSample = await sampleElementFrames(cdp, cand.mxIdx, 350)
          await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 0, y: 0 })
          await cdp.send('Input.dispatchMouseEvent', {
            type: 'mouseReleased',
            x: 0,
            y: 0,
            button: 'left',
            clickCount: 1
          })
          await new Promise(r => setTimeout(r, 120))

          const pressChanged = diffStyles(pressPrep.before, pressSample?.after)
          if (Object.keys(pressChanged).length > 0) {
            results.push({
              selector: cand.selector,
              kind: cand.kind,
              isDockItem: cand.isDockItem,
              state: 'press',
              changed: pressChanged,
              samples: pressSample?.samples || [],
              hasCssTransition: cand.hasCssTransition,
              transitionTimingFunction: cand.transitionTimingFunction,
              transitionDuration: cand.transitionDuration,
              jsHandlers
            })
          }
        }
      }
    } catch {
      // Skip individual element errors
    }
  }

  return {
    interactionsTested: tested,
    rawInteractions: results
  }
}
