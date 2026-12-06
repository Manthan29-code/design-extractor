/**
 * Shared in-page helper snippets evaluated via CDP Runtime.evaluate.
 * Kept in one place so all motion passes use identical selector generation,
 * shadow/iframe walking, and teardown.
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

export const WALK_FN = `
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
`.trim()

/**
 * Disconnects any injected observers and removes all temporary globals/attributes.
 */
export async function cleanupInPageObservers(cdp) {
  try {
    await cdp.evaluate(`(() => {
      if (window.__mxObserver) {
        try { window.__mxObserver.disconnect(); } catch {}
        delete window.__mxObserver;
      }
      if (window.__mxTextObs) {
        try { window.__mxTextObs.disconnect(); } catch {}
        delete window.__mxTextObs;
      }
      delete window.__mx;
      delete window.__mxTextLog;
      delete window.__mxBehaviorEls;
      for (const el of document.querySelectorAll('[data-mx-idx]')) {
        el.removeAttribute('data-mx-idx');
      }
    })()`)
  } catch {
    // Ignore if page navigated or debugger already detached
  }
}
