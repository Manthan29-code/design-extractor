import { CSS_PATH_FN, WALK_FN } from './in-page-helpers.js'

/**
 * Pass B & E: Fixed/sticky elements (including shadow roots & same-origin iframes)
 * and static decoration / non-CSS media detection (gradients, masks, blend modes,
 * canvas, WebGL, video, Lottie-like SVG).
 */
export async function runFixedAndDecorationPass(cdp) {
  const result = await cdp.evaluate(`(() => {
    ${CSS_PATH_FN}
    ${WALK_FN}

    const fixedElements = [];
    const decorations = [];
    const mediaFlags = { canvasCount: 0, webglCount: 0, videoCount: 0, lottieLikeSvgCount: 0 };

    function recordDecoration(selector, cs, pseudo) {
      const bgImg = cs.backgroundImage;
      const hasPatternBg = bgImg && bgImg !== 'none' && (bgImg.includes('gradient') || bgImg.includes('url('));
      const hasMask = cs.maskImage && cs.maskImage !== 'none';
      const hasBackdrop = cs.backdropFilter && cs.backdropFilter !== 'none';
      const hasBlend = cs.mixBlendMode && cs.mixBlendMode !== 'normal';
      if (!hasPatternBg && !hasMask && !hasBackdrop && !hasBlend) return;

      const dec = { selector: pseudo ? selector + pseudo : selector };
      if (hasPatternBg) dec.backgroundImage = bgImg.slice(0, 200);
      if (cs.backgroundSize && cs.backgroundSize !== 'auto') dec.backgroundSize = cs.backgroundSize;
      if (hasMask) dec.maskImage = cs.maskImage.slice(0, 160);
      if (hasBackdrop) dec.backdropFilter = cs.backdropFilter;
      if (hasBlend) dec.mixBlendMode = cs.mixBlendMode;
      decorations.push(dec);
    }

    for (const el of walk(document)) {
      const cs = getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      const tag = el.tagName.toLowerCase();

      // Fixed / sticky overlays
      if ((cs.position === 'fixed' || cs.position === 'sticky') && rect.width > 0 && rect.height > 0) {
        const children = [...el.children].slice(0, 12).map(ch => {
          const cr = ch.getBoundingClientRect();
          return {
            selector: cssPath(ch),
            tag: ch.tagName.toLowerCase(),
            width: Math.round(cr.width),
            height: Math.round(cr.height)
          };
        });
        fixedElements.push({
          selector: cssPath(el),
          position: cs.position,
          rect: {
            top: Math.round(rect.top),
            bottom: Math.round(rect.bottom),
            width: Math.round(rect.width),
            height: Math.round(rect.height)
          },
          top: cs.top,
          bottom: cs.bottom,
          left: cs.left,
          right: cs.right,
          zIndex: cs.zIndex,
          backdropFilter: cs.backdropFilter,
          borderRadius: cs.borderRadius,
          backgroundColor: cs.backgroundColor,
          gap: cs.gap,
          childCount: el.children.length,
          children,
          innerHeight: window.innerHeight,
          innerWidth: window.innerWidth
        });
      }

      // Large fixed/absolute decorative layers & ::before/::after
      if ((cs.position === 'fixed' || cs.position === 'absolute') && rect.width >= 150 && rect.height >= 150 && decorations.length < 25) {
        const sel = cssPath(el);
        if (sel) {
          recordDecoration(sel, cs, null);
          try {
            recordDecoration(sel, getComputedStyle(el, '::before'), '::before');
            recordDecoration(sel, getComputedStyle(el, '::after'), '::after');
          } catch {}
        }
      }

      // Non-CSS animated media detection
      if (tag === 'canvas') {
        mediaFlags.canvasCount++;
        try {
          if (el.getContext('webgl2') || el.getContext('webgl')) mediaFlags.webglCount++;
        } catch {}
      } else if (tag === 'video') {
        mediaFlags.videoCount++;
      } else if (tag === 'svg' && el.querySelectorAll('path, g, circle, rect').length >= 15 && rect.width >= 60) {
        mediaFlags.lottieLikeSvgCount++;
      }
    }

    return {
      fixedElements: fixedElements.slice(0, 20),
      decorations: decorations.slice(0, 20),
      mediaFlags
    };
  })()`)

  return result || { fixedElements: [], decorations: [], mediaFlags: {} }
}
