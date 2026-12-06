import { CSS_PATH_FN, WALK_FN } from './in-page-helpers.js'

export const TRACKED_PROPS = [
  'opacity',
  'filter',
  'transform',
  'translate',
  'scale',
  'rotate',
  'color',
  'backgroundColor',
  'clipPath',
  'maskImage',
  'backgroundPosition',
  'boxShadow'
]

const PROP_LIST_JSON = JSON.stringify(TRACKED_PROPS)

const DIFF_HELPER_FN = `
function propsChanged(a, b) {
  if (!a || !b) return false;
  const opA = parseFloat(a.opacity);
  const opB = parseFloat(b.opacity);
  if (!Number.isNaN(opA) && !Number.isNaN(opB) && Math.abs(opA - opB) > 0.05) return true;
  for (const p of ${PROP_LIST_JSON}) {
    if (p === 'opacity') continue;
    if (a[p] !== b[p]) return true;
  }
  return false;
}
function snapEl(el) {
  const cs = getComputedStyle(el);
  const r = el.getBoundingClientRect();
  const o = { topVh: +(r.top / (window.innerHeight || 1)).toFixed(3) };
  for (const p of ${PROP_LIST_JSON}) o[p] = cs[p];
  return o;
}
function twoRafs() {
  return new Promise(res => requestAnimationFrame(() => requestAnimationFrame(res)));
}
`.trim()

/**
 * Initializes up to 2000 coarse behavioral candidates (visible first) and installs
 * the subtree MutationObserver for text dynamics.
 */
export async function initBehaviorEngine(cdp) {
  return cdp.evaluate(`(() => {
    ${CSS_PATH_FN}
    ${WALK_FN}
    ${DIFF_HELPER_FN}

    const candidates = [];
    for (const el of walk(document)) {
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      const inView = r.bottom >= 0 && r.top <= window.innerHeight;
      candidates.push({ el, inView, r, cs });
    }

    candidates.sort((a, b) => (a.inView === b.inView ? 0 : a.inView ? -1 : 1));
    const capped = candidates.slice(0, 2000);

    window.__mxBehaviorEls = capped.map((c, idx) => {
      const sel = cssPath(c.el);
      const parentSel = c.el.parentElement ? cssPath(c.el.parentElement) : null;
      const clsKey = c.el.classList ? [...c.el.classList].slice(0, 3).sort().join('.') : '';
      const op = parseFloat(c.cs.opacity);
      const hiddenAtRest = (!Number.isNaN(op) && op < 0.05) || (c.cs.filter && c.cs.filter.includes('blur'));
      return {
        idx,
        el: c.el,
        selector: sel,
        parentSel,
        tag: c.el.tagName.toLowerCase(),
        clsKey,
        hiddenAtRest,
        initialSnap: snapEl(c.el)
      };
    }).filter(item => item.selector);

    if (window.__mxTextObs) {
      try { window.__mxTextObs.disconnect(); } catch {}
    }
    window.__mxTextLog = [];
    window.__mxTextObs = new MutationObserver(muts => {
      if (window.__mxTextLog.length >= 1500) return;
      const t = performance.now();
      for (const m of muts) {
        const target = m.target.nodeType === 3 ? m.target.parentElement : m.target;
        if (!target || target.nodeType !== 1) continue;
        const txt = (target.textContent || '').trim().slice(0, 80);
        if (!txt) continue;
        const sel = cssPath(target);
        if (sel) window.__mxTextLog.push({ t, sel, text: txt });
      }
    });
    window.__mxTextObs.observe(document.documentElement, {
      subtree: true,
      characterData: true,
      childList: true
    });

    return { candidateCount: window.__mxBehaviorEls.length };
  })()`)
}

/**
 * Time pass: snapshots candidates at 0, 500, 1500, 3000ms with scroll & pointer fixed.
 */
export async function runTimePass(cdp) {
  return cdp.evaluate(
    `(() => {
      ${DIFF_HELPER_FN}
      return (async () => {
        const els = window.__mxBehaviorEls || [];
        const delays = [0, 500, 1000, 1500]; // cumulative: 0, 500, 1500, 3000ms
        const t0 = performance.now();
        const snapsByIdx = new Map();

        for (const waitMs of delays) {
          if (waitMs > 0) await new Promise(r => setTimeout(r, waitMs));
          await twoRafs();
          const t = Math.round(performance.now() - t0);
          for (const item of els) {
            // Only track elements near viewport or already moving to keep overhead tiny
            const r = item.el.getBoundingClientRect();
            if (r.bottom < -window.innerHeight || r.top > window.innerHeight * 2) continue;
            const s = snapEl(item.el);
            if (!snapsByIdx.has(item.idx)) snapsByIdx.set(item.idx, []);
            snapsByIdx.get(item.idx).push({ t, ...s });
          }
        }

        const timeMovers = [];
        for (const [idx, series] of snapsByIdx.entries()) {
          if (series.length < 2) continue;
          const first = series[0];
          let changed = false;
          for (let i = 1; i < series.length; i++) {
            if (propsChanged(first, series[i])) {
              changed = true;
              break;
            }
          }
          if (changed) timeMovers.push(idx);
        }
        return { timeMovers };
      })();
    })()`,
    { awaitPromise: true }
  )
}

/**
 * Helper to scroll to targetY using real CDP mouseWheel first, falling back to scrollTo.
 */
async function scrollToY(cdp, targetY, currentY, viewportCenter) {
  const deltaY = Math.round(targetY - currentY)
  if (deltaY !== 0) {
    try {
      await cdp.send('Input.dispatchMouseEvent', {
        type: 'mouseWheel',
        x: viewportCenter.x,
        y: viewportCenter.y,
        deltaX: 0,
        deltaY
      })
      await new Promise(r => setTimeout(r, 40))
    } catch {
      // Fallback below
    }
  }
  const actualY = await cdp.evaluate(`(() => {
    if (Math.abs(window.scrollY - ${targetY}) > 25) {
      window.scrollTo({ top: ${targetY}, behavior: 'instant' });
    }
    return new Promise(res => requestAnimationFrame(() => requestAnimationFrame(() => res(Math.round(window.scrollY)))));
  })()`, { awaitPromise: true })
  return actualY ?? targetY
}

/**
 * Scroll pass (top->bottom) + Reverse pass (bottom->top) across ~20 positions (cap 8000px).
 * Identifies scroll movers and whether each is reversible (scroll-scrubbed) or one-shot.
 */
export async function runScrollAndReversePass(cdp) {
  const layout = await cdp.evaluate(`(() => ({
    maxScroll: Math.min(8000, Math.max(0, document.documentElement.scrollHeight - window.innerHeight)),
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    startY: Math.round(window.scrollY)
  }))()`)

  const maxScroll = layout?.maxScroll || 0
  if (maxScroll <= 10) {
    return { scrollMovers: [], reversibleMap: {}, positions: [0] }
  }

  const steps = 19 // 20 positions total (0..19)
  const positions = []
  for (let i = 0; i <= steps; i++) {
    positions.push(Math.round((maxScroll * i) / steps))
  }
  const center = {
    x: Math.round((layout.innerWidth || 1280) / 2),
    y: Math.round((layout.innerHeight || 720) / 2)
  }

  await cdp.evaluate(`window.__mxScrollDown = {}; window.__mxScrollUp = {};`)

  let curY = layout.startY || 0
  // Downward pass
  for (let pIdx = 0; pIdx < positions.length; pIdx++) {
    const y = positions[pIdx]
    curY = await scrollToY(cdp, y, curY, center)
    await cdp.evaluate(`(() => {
      ${DIFF_HELPER_FN}
      const els = window.__mxBehaviorEls || [];
      const h = window.innerHeight;
      for (const item of els) {
        const r = item.el.getBoundingClientRect();
        if (r.bottom < -h || r.top > h * 2) continue;
        if (!window.__mxScrollDown[item.idx]) window.__mxScrollDown[item.idx] = [];
        window.__mxScrollDown[item.idx].push({ pIdx: ${pIdx}, scrollY: ${curY}, ...snapEl(item.el) });
      }
    })()`)
  }

  // Reverse pass (bottom -> top)
  for (let pIdx = positions.length - 1; pIdx >= 0; pIdx--) {
    const y = positions[pIdx]
    curY = await scrollToY(cdp, y, curY, center)
    await cdp.evaluate(`(() => {
      ${DIFF_HELPER_FN}
      const els = window.__mxBehaviorEls || [];
      const h = window.innerHeight;
      for (const item of els) {
        if (!window.__mxScrollDown[item.idx]) continue;
        const r = item.el.getBoundingClientRect();
        if (r.bottom < -h || r.top > h * 2) continue;
        if (!window.__mxScrollUp[item.idx]) window.__mxScrollUp[item.idx] = [];
        window.__mxScrollUp[item.idx].push({ pIdx: ${pIdx}, scrollY: ${curY}, ...snapEl(item.el) });
      }
    })()`)
  }

  const analysis = await cdp.evaluate(`(() => {
    ${DIFF_HELPER_FN}
    const down = window.__mxScrollDown || {};
    const up = window.__mxScrollUp || {};
    const scrollMovers = [];
    const reversibleMap = {};

    for (const [idxStr, downList] of Object.entries(down)) {
      if (downList.length < 2) continue;
      const first = downList[0];
      let moved = false;
      for (let i = 1; i < downList.length; i++) {
        if (propsChanged(first, downList[i])) {
          moved = true;
          break;
        }
      }
      if (!moved) continue;

      const idx = Number(idxStr);
      scrollMovers.push(idx);

      // Compare matching pIdx positions between down & up
      const upByPos = new Map((up[idxStr] || []).map(u => [u.pIdx, u]));
      let matches = 0;
      let compared = 0;
      for (const d of downList) {
        const u = upByPos.get(d.pIdx);
        if (!u) continue;
        compared++;
        const opDiff = Math.abs((parseFloat(d.opacity) || 0) - (parseFloat(u.opacity) || 0));
        if (opDiff <= 0.02 && d.transform === u.transform && d.filter === u.filter) {
          matches++;
        }
      }
      reversibleMap[idx] = compared >= 2 && matches / compared >= 0.7;
    }

    delete window.__mxScrollDown;
    delete window.__mxScrollUp;
    return { scrollMovers, reversibleMap };
  })()`)

  return {
    scrollMovers: analysis?.scrollMovers || [],
    reversibleMap: analysis?.reversibleMap || {},
    maxScroll
  }
}

/**
 * Fine pass (D): samples only movers (capped at 200) at high resolution:
 * - scroll movers: ~40px steps (adaptive if >4800px to stay within budget)
 * - time movers: every rAF up to 2000ms
 * Also captures a brief idle window for text dynamics and returns full mover records.
 */
export async function runFinePass(cdp, { timeMovers = [], scrollMovers = [], reversibleMap = {}, maxScroll = 0, idleWaitMs = 2500 }) {
  const scrollSet = new Set(scrollMovers.slice(0, 200))
  const timeSet = new Set(timeMovers.slice(0, 200))
  const allMoverIdxs = [...new Set([...scrollSet, ...timeSet])].slice(0, 200)

  const scrollFineSeries = {}
  if (scrollSet.size > 0 && maxScroll > 10) {
    const step = Math.max(40, Math.ceil(maxScroll / 120))
    const fineIdxsJson = JSON.stringify([...scrollSet])
    const fineData = await cdp.evaluate(
      `(() => {
        ${DIFF_HELPER_FN}
        return (async () => {
          const elsByIdx = new Map((window.__mxBehaviorEls || []).map(i => [i.idx, i]));
          const targetIdxs = ${fineIdxsJson};
          const series = {};
          for (const idx of targetIdxs) series[idx] = [];

          for (let y = 0; y <= ${maxScroll}; y += ${step}) {
            window.scrollTo({ top: y, behavior: 'instant' });
            await twoRafs();
            const sy = Math.round(window.scrollY);
            for (const idx of targetIdxs) {
              const item = elsByIdx.get(idx);
              if (!item) continue;
              const r = item.el.getBoundingClientRect();
              if (r.bottom < -window.innerHeight * 0.5 || r.top > window.innerHeight * 1.5) continue;
              series[idx].push({ scrollY: sy, ...snapEl(item.el) });
            }
          }
          window.scrollTo({ top: 0, behavior: 'instant' });
          await twoRafs();
          return series;
        })();
      })()`,
      { awaitPromise: true }
    )
    Object.assign(scrollFineSeries, fineData || {})
  }

  let timeFineSeries = {}
  if (timeSet.size > 0) {
    const timeIdxsJson = JSON.stringify([...timeSet])
    timeFineSeries =
      (await cdp.evaluate(
        `(() => {
          ${DIFF_HELPER_FN}
          return new Promise(resolve => {
            const elsByIdx = new Map((window.__mxBehaviorEls || []).map(i => [i.idx, i]));
            const targetIdxs = ${timeIdxsJson};
            const series = {};
            for (const idx of targetIdxs) series[idx] = [];
            const t0 = performance.now();
            function tick() {
              const t = +(performance.now() - t0).toFixed(1);
              for (const idx of targetIdxs) {
                const item = elsByIdx.get(idx);
                if (!item) continue;
                series[idx].push({ t, ...snapEl(item.el) });
              }
              if (t < 2000) requestAnimationFrame(tick);
              else resolve(series);
            }
            requestAnimationFrame(tick);
          });
        })()`,
        { awaitPromise: true }
      )) || {}
  }

  if (idleWaitMs > 0) {
    await new Promise(r => setTimeout(r, idleWaitMs))
  }

  const metaAndText = await cdp.evaluate(`(() => {
    const elsByIdx = new Map((window.__mxBehaviorEls || []).map(i => [i.idx, i]));
    const moverMeta = {};
    for (const idx of ${JSON.stringify(allMoverIdxs)}) {
      const item = elsByIdx.get(idx);
      if (!item) continue;
      moverMeta[idx] = {
        selector: item.selector,
        parentSel: item.parentSel,
        tag: item.tag,
        clsKey: item.clsKey,
        hiddenAtRest: item.hiddenAtRest
      };
    }
    const textLog = Array.isArray(window.__mxTextLog) ? window.__mxTextLog.slice() : [];
    return { moverMeta, textLog };
  })()`)

  const movers = []
  for (const idx of allMoverIdxs) {
    const meta = metaAndText?.moverMeta?.[idx]
    if (!meta) continue
    if (scrollSet.has(idx) && (scrollFineSeries[idx]?.length || 0) >= 2) {
      movers.push({
        ...meta,
        dependsOn: 'scroll',
        reversible: Boolean(reversibleMap[idx]),
        series: scrollFineSeries[idx]
      })
    } else if (timeSet.has(idx) && (timeFineSeries[idx]?.length || 0) >= 2) {
      movers.push({
        ...meta,
        dependsOn: 'time',
        reversible: false,
        series: timeFineSeries[idx]
      })
    }
  }

  return {
    movers,
    textLog: metaAndText?.textLog || []
  }
}
