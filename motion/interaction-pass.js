import { CSS_PATH_FN } from './in-page-helpers.js'

const INTERACTION_PROPS = [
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

/**
 * Queries DOMDebugger.getEventListeners for an element's selector to flag JS-driven
 * hover/press handlers vs pure-CSS transitions.
 */
async function inspectJsListeners(cdp, selector) {
  try {
    const evalRes = await cdp.send('Runtime.evaluate', {
      expression: `document.querySelector(${JSON.stringify(selector)})`,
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

/**
 * Collects up to 50 candidate interactive elements (visible prioritized),
 * including standard interactive controls, repeated cursor:pointer cards, and dock items.
 */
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
    const seen = new Set();
    const list = [];

    function addEl(el, kind) {
      if (!el || seen.has(el)) return;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || r.width < 4 || r.height < 4) return;
      const sel = cssPath(el);
      if (!sel) return;
      seen.add(el);
      const inViewport = r.top >= -20 && r.bottom <= window.innerHeight + 20 && r.left >= 0 && r.right <= window.innerWidth;
      const tag = el.tagName.toLowerCase();
      const isLinkOrSubmit = tag === 'a' || (tag === 'button' && el.type === 'submit') || el.getAttribute('type') === 'submit';
      list.push({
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

    // 1. Dock items first
    for (const sel of dockSels) {
      try {
        const el = document.querySelector(sel);
        if (el) addEl(el, 'dock-item');
      } catch {}
    }

    // 2. Standard interactive elements
    for (const el of document.querySelectorAll('a, button, [role="button"], [role="tab"], input, summary')) {
      addEl(el, 'control');
    }

    // 3. Repeated cards (>=3 times with cursor: pointer)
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
        for (const el of group.slice(0, 6)) {
          addEl(el, 'card');
        }
      }
    }

    // Prioritize dock items and currently visible elements, cap at 50
    list.sort((a, b) => {
      if (a.isDockItem !== b.isDockItem) return a.isDockItem ? -1 : 1;
      if (a.inViewport !== b.inViewport) return a.inViewport ? -1 : 1;
      return 0;
    });

    return list.slice(0, 50);
  })()`)

  return candidates || []
}

/**
 * Prepares a single element (scrolls into view if needed, returns center coords and before-snapshot).
 */
async function prepareElementSnapshot(cdp, selector) {
  return cdp.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    const r0 = el.getBoundingClientRect();
    if (r0.top < 0 || r0.bottom > window.innerHeight) {
      el.scrollIntoView({ block: 'center', behavior: 'instant' });
    }
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return null;
    const cs = getComputedStyle(el);
    const before = {};
    for (const p of ${JSON.stringify(INTERACTION_PROPS)}) {
      before[p] = cs[p];
    }
    return {
      x: Math.round(r.left + r.width / 2),
      y: Math.round(r.top + r.height / 2),
      before
    };
  })()`)
}

/**
 * Samples transform & opacity every animation frame for `durationMs` and returns final style snapshot.
 */
async function sampleElementFrames(cdp, selector, durationMs) {
  return cdp.evaluate(
    `(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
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
          if (performance.now() - t0 < ${durationMs}) {
            requestAnimationFrame(tick);
          } else {
            const after = {};
            for (const p of ${JSON.stringify(INTERACTION_PROPS)}) {
              after[p] = cs[p];
            }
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
  for (const prop of INTERACTION_PROPS) {
    if (before[prop] !== after[prop]) {
      changed[prop] = [before[prop], after[prop]]
    }
  }
  return changed
}

/**
 * Interaction pass: tests hover (and press on non-link, non-submit elements)
 * on up to 50 candidate elements using real CDP mouse events.
 */
export async function runInteractionPass(
  cdp,
  { fixedElements = [], onProgress = () => {}, isCancelled = () => false } = {}
) {
  const candidates = await collectCandidates(cdp, fixedElements)
  const results = []
  const total = candidates.length

  for (let i = 0; i < total; i++) {
    if (isCancelled() || !cdp.isAttached()) break
    const cand = candidates[i]
    onProgress(i + 1, total)

    try {
      const prep = await prepareElementSnapshot(cdp, cand.selector)
      if (!prep) continue

      const jsHandlers = await inspectJsListeners(cdp, cand.selector)

      // Hover: move mouse to element center and sample rAF for ~1500ms
      await cdp.send('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: prep.x,
        y: prep.y
      })
      const hoverSample = await sampleElementFrames(cdp, cand.selector, 1500)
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

      // Mouse out to (0, 0) and wait 300ms
      await cdp.send('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: 0,
        y: 0
      })
      await new Promise(r => setTimeout(r, 300))

      // Press state on non-link, non-submit elements only (avoid destructive navigation/submits)
      if (!cand.isLinkOrSubmit && !isCancelled() && cdp.isAttached()) {
        const pressPrep = await prepareElementSnapshot(cdp, cand.selector)
        if (pressPrep) {
          await cdp.send('Input.dispatchMouseEvent', {
            type: 'mouseMoved',
            x: pressPrep.x,
            y: pressPrep.y
          })
          await cdp.send('Input.dispatchMouseEvent', {
            type: 'mousePressed',
            x: pressPrep.x,
            y: pressPrep.y,
            button: 'left',
            clickCount: 1
          })
          const pressSample = await sampleElementFrames(cdp, cand.selector, 400)
          await cdp.send('Input.dispatchMouseEvent', {
            type: 'mouseReleased',
            x: pressPrep.x,
            y: pressPrep.y,
            button: 'left',
            clickCount: 1
          })
          await cdp.send('Input.dispatchMouseEvent', {
            type: 'mouseMoved',
            x: 0,
            y: 0
          })
          await new Promise(r => setTimeout(r, 150))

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
      // Skip individual element errors so remaining candidates still run
    }
  }

  return {
    interactionsTested: total,
    rawInteractions: results
  }
}
