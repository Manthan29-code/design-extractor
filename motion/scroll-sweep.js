import { CSS_PATH_FN, drainMutations } from './in-page-helpers.js'

/**
 * Scroll sweep pass:
 * 1. Walks the page in 0.6 * innerHeight steps (700ms pause per step) to trigger
 *    viewport-based IntersectionObserver / Framer Motion / AOS reveals.
 * 2. Samples transform & opacity at 5-6 scroll positions to detect continuous
 *    scroll-linked (parallax) elements.
 * 3. Restores scroll position to top and returns collected mutations + scroll-linked candidates.
 */
export async function runScrollSweep(cdp) {
  const sweepResult = await cdp.evaluate(
    `(() => {
      ${CSS_PATH_FN}
      return (async () => {
        const startY = window.scrollY || 0;
        const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
        const step = Math.max(200, Math.round(window.innerHeight * 0.6));

        // 1. Sample elements at 5-6 scroll positions for scroll-linked (parallax) detection
        const parallaxCandidates = [...document.querySelectorAll('section, [data-parallax], [style*="transform"], header, main > div > div, img, svg')]
          .filter(el => {
            const r = el.getBoundingClientRect();
            return r.width > 20 && r.height > 20;
          })
          .slice(0, 50);

        const sampleMap = new Map();
        for (const el of parallaxCandidates) {
          const sel = cssPath(el);
          if (sel) sampleMap.set(sel, { el, samples: [] });
        }

        const positions = [];
        if (maxScroll > 0) {
          for (let i = 0; i <= 5; i++) {
            positions.push(Math.round((maxScroll * i) / 5));
          }
        } else {
          positions.push(0);
        }

        for (const y of positions) {
          window.scrollTo({ top: y, behavior: 'instant' });
          await new Promise(r => setTimeout(r, 80));
          for (const entry of sampleMap.values()) {
            const cs = getComputedStyle(entry.el);
            entry.samples.push({
              y,
              transform: cs.transform,
              opacity: cs.opacity
            });
          }
        }

        const scrollLinked = [];
        for (const [selector, entry] of sampleMap.entries()) {
          const distinctTransforms = new Set(entry.samples.map(s => s.transform));
          const distinctOpacities = new Set(entry.samples.map(s => s.opacity));
          // Continuous change across >= 3 sampled scroll positions suggests scroll-linked motion
          if (distinctTransforms.size >= 3 || distinctOpacities.size >= 3) {
            scrollLinked.push({
              selector,
              from: {
                transform: entry.samples[0].transform,
                opacity: entry.samples[0].opacity
              },
              to: {
                transform: entry.samples[entry.samples.length - 1].transform,
                opacity: entry.samples[entry.samples.length - 1].opacity
              },
              sampleCount: entry.samples.length
            });
          }
        }

        // 2. Full viewport-trigger sweep (700ms per step)
        // Cap total sweep steps to ~18 (~12.6s max) so huge pages stay within budget
        let stepsTaken = 0;
        for (let y = 0; y <= maxScroll && stepsTaken < 18; y += step) {
          window.scrollTo({ top: y, behavior: 'instant' });
          await new Promise(r => setTimeout(r, 700));
          stepsTaken++;
        }

        window.scrollTo({ top: startY, behavior: 'instant' });
        await new Promise(r => setTimeout(r, 150));

        return {
          scrollLinked: scrollLinked.slice(0, 20),
          stepsTaken
        };
      })();
    })()`,
    { awaitPromise: true }
  )

  const scrollMutations = await drainMutations(cdp)

  return {
    scrollLinked: sweepResult?.scrollLinked || [],
    stepsTaken: sweepResult?.stepsTaken || 0,
    mutations: scrollMutations
  }
}
