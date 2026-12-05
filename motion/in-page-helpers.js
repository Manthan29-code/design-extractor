/**
 * Shared in-page helper snippets evaluated via CDP Runtime.evaluate.
 * Kept in one place so all motion passes use identical selector generation and cleanup.
 */

export const CSS_PATH_FN = `
function cssPath(el) {
  if (!el || el.nodeType !== 1) return null;
  if (el === document.documentElement) return 'html';
  if (el === document.body) return 'body';
  const parts = [];
  let cur = el;
  while (cur && cur.nodeType === 1 && cur !== document.documentElement) {
    let seg = cur.tagName.toLowerCase();
    if (cur.id) {
      seg += '#' + CSS.escape(cur.id);
      parts.unshift(seg);
      break;
    }
    const clsList = cur.classList ? [...cur.classList].filter(c => c && !c.startsWith('__')) : [];
    if (clsList.length) {
      seg += '.' + clsList.slice(0, 2).map(c => CSS.escape(c)).join('.');
    }
    const parent = cur.parentElement;
    if (parent) {
      const sameTag = [...parent.children].filter(ch => ch.tagName === cur.tagName);
      if (sameTag.length > 1) {
        seg += ':nth-of-type(' + (sameTag.indexOf(cur) + 1) + ')';
      }
    }
    parts.unshift(seg);
    if (parts.length >= 4) break;
    cur = parent || (cur.getRootNode && cur.getRootNode().host) || null;
  }
  return parts.join(' > ');
}
`.trim()

/**
 * Installs window.__mx mutation observer in the page to record style/class changes
 * during scroll sweep and interactions.
 */
export async function installMutationObserver(cdp) {
  await cdp.evaluate(`(() => {
    ${CSS_PATH_FN}
    if (window.__mxObserver) {
      try { window.__mxObserver.disconnect(); } catch {}
    }
    window.__mx = [];
    window.__mxObserver = new MutationObserver(muts => {
      for (const m of muts) {
        const el = m.target;
        if (!el || el.nodeType !== 1) continue;
        const cs = getComputedStyle(el);
        const parentSel = el.parentElement ? cssPath(el.parentElement) : null;
        window.__mx.push({
          t: performance.now(),
          sel: cssPath(el),
          parentSel,
          opacity: cs.opacity,
          filter: cs.filter,
          transform: cs.transform
        });
      }
    });
    window.__mxObserver.observe(document.documentElement, {
      subtree: true,
      attributes: true,
      attributeFilter: ['style', 'class']
    });
  })()`)
}

/**
 * Reads and clears accumulated mutations from window.__mx without removing the observer.
 */
export async function drainMutations(cdp) {
  return (
    (await cdp.evaluate(`(() => {
      if (!Array.isArray(window.__mx)) return [];
      const items = window.__mx.slice();
      window.__mx.length = 0;
      return items;
    })()`)) || []
  )
}

/**
 * Disconnects the injected MutationObserver and deletes all window.__mx* globals.
 */
export async function cleanupInPageObservers(cdp) {
  try {
    await cdp.evaluate(`(() => {
      if (window.__mxObserver) {
        try { window.__mxObserver.disconnect(); } catch {}
        delete window.__mxObserver;
      }
      delete window.__mx;
      for (const el of document.querySelectorAll('[data-mx-idx]')) {
        el.removeAttribute('data-mx-idx');
      }
    })()`)
  } catch {
    // Ignore if page navigated or debugger already detached
  }
}
