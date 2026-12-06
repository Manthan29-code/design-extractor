import { createCdpClient } from './motion/cdp.js'
import { cleanupInPageObservers } from './motion/in-page-helpers.js'
import { createAnimationTracker, resolveStartedEvents, runDeclarativePass } from './motion/declarative.js'
import { runFixedAndDecorationPass } from './motion/fixed.js'
import { initBehaviorEngine, runTimePass, runScrollAndReversePass, runFinePass } from './motion/behavior.js'
import { runPointerPass } from './motion/pointer.js'
import { analyzeMotion } from './motion/analyzer.js'

const DATA_KEY = 'design_extractor_data_v2'
const PROGRESS_KEY = 'design_extractor_progress_v1'

async function setProgressState(state) {
  try {
    await chrome.storage.local.set({ [PROGRESS_KEY]: state })
  } catch {
    // Ignore storage errors
  }
}

async function runBaseExtraction(tabId) {
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ['content.js']
  })
  const response = await chrome.tabs.sendMessage(tabId, {
    action: 'DESIGN_EXTRACTOR_START'
  })
  if (!response?.success) {
    throw new Error(
      response?.error || 'No extraction response. Refresh the page and try again.'
    )
  }
  return response.data
}

async function runMotionPipeline(tabId, { reloadForEntrance = false, onProgress = () => {} } = {}) {
  const startedAt = Date.now()
  const TOTAL_BUDGET_MS = 85000
  const cdp = createCdpClient(tabId)
  let cancelled = false
  let detachReason = null
  const extraLimits = []

  const unsubDetach = cdp.onDetach(reason => {
    cancelled = true
    detachReason = reason || 'detached'
  })

  try {
    await cdp.attach()
  } catch (err) {
    unsubDetach()
    return {
      status: 'unavailable',
      reason: err?.message || 'Could not attach debugger (another debugger may be open).',
      limits: [`Motion capture unavailable: ${err?.message || 'debugger attach failed'}`]
    }
  }

  let tracker = null
  let declarativeData = {}
  let fixedData = {}
  let behaviorData = {}
  let pointerData = {}

  try {
    await cdp.send('Runtime.enable')
    await cdp.send('Page.enable')
    tracker = await createAnimationTracker(cdp)
    if (!tracker.available && tracker.unavailableReason) {
      extraLimits.push(`CDP Animation domain unavailable (${tracker.unavailableReason}); using document.getAnimations() and behavioral sampling.`)
    }

    if (reloadForEntrance && !cancelled) {
      onProgress('reload', 'Reloading page to capture entrance animations…')
      const loaded = cdp.once('Page.loadEventFired', 20000).catch(() => {})
      await cdp.send('Page.reload', { ignoreCache: false })
      await loaded
      await new Promise(r => setTimeout(r, 800))
    }

    if (!cancelled) {
      onProgress('declarative', 'Declarative pass: @keyframes, transitions & timelines…')
      try {
        declarativeData = await runDeclarativePass(cdp)
      } catch (err) {
        extraLimits.push(`Declarative pass failed: ${err?.message || 'error'}`)
      }
    }

    if (!cancelled) {
      onProgress('fixed', 'Fixed pass: overlays, decorations & media…')
      try {
        fixedData = await runFixedAndDecorationPass(cdp)
      } catch (err) {
        extraLimits.push(`Fixed/decoration pass failed: ${err?.message || 'error'}`)
      }
    }

    let timeMovers = []
    let scrollRes = { scrollMovers: [], reversibleMap: {}, maxScroll: 0 }
    if (!cancelled) {
      try {
        await initBehaviorEngine(cdp)
        onProgress('time', 'Time pass: sampling time-driven motion…')
        const timeRes = await runTimePass(cdp)
        timeMovers = timeRes?.timeMovers || []
      } catch (err) {
        extraLimits.push(`Time pass failed: ${err?.message || 'error'}`)
      }
    }

    if (!cancelled) {
      onProgress('scroll', 'Scroll pass: forward & reverse scrub detection…')
      try {
        scrollRes = await runScrollAndReversePass(cdp)
      } catch (err) {
        extraLimits.push(`Scroll pass failed: ${err?.message || 'error'}`)
      }
    }

    if (!cancelled) {
      onProgress('fine', 'Fine pass: high-resolution sampling on movers…')
      try {
        const elapsed = Date.now() - startedAt
        const idleWaitMs = elapsed < 45000 ? 2500 : 500
        behaviorData = await runFinePass(cdp, {
          timeMovers,
          scrollMovers: scrollRes.scrollMovers,
          reversibleMap: scrollRes.reversibleMap,
          maxScroll: scrollRes.maxScroll,
          idleWaitMs
        })
      } catch (err) {
        extraLimits.push(`Fine pass failed: ${err?.message || 'error'}`)
      }
    }

    if (!cancelled) {
      onProgress('pointer', 'Pointer pass: testing hover & press states…')
      try {
        const remainingMs = Math.max(8000, TOTAL_BUDGET_MS - (Date.now() - startedAt))
        pointerData = await runPointerPass(cdp, {
          fixedElements: fixedData.fixedElements || [],
          isCancelled: () => cancelled,
          maxDurationMs: Math.min(30000, remainingMs),
          onProgress: (done, total) => {
            onProgress('pointer', `Pointer pass: ${done}/${total} elements…`)
          }
        })
      } catch (err) {
        extraLimits.push(`Pointer pass failed: ${err?.message || 'error'}`)
      }
    }

    if (cancelled) {
      extraLimits.push(`Motion capture was cancelled (${detachReason || 'debugger detached'}).`)
    }

    const rawEvents = tracker ? tracker.getEvents() : []
    const startedEvents = cdp.isAttached()
      ? await resolveStartedEvents(cdp, rawEvents)
      : rawEvents

    onProgress('analysis', 'Analyzing behaviors, curves & text dynamics…')
    return analyzeMotion({
      mode: reloadForEntrance ? 'reload' : 'attached-no-reload',
      durationMs: Date.now() - startedAt,
      declarativeData,
      fixedData,
      startedEvents,
      behaviorData,
      pointerData,
      extraLimits
    })
  } catch (err) {
    return {
      status: 'unavailable',
      reason: err?.message || 'Motion capture failed.',
      limits: [`Motion capture unavailable: ${err?.message || 'unexpected error'}`]
    }
  } finally {
    if (tracker) tracker.stop()
    unsubDetach()
    if (cdp.isAttached()) {
      await cleanupInPageObservers(cdp)
      await cdp.detach()
    }
  }
}

async function executeFullExtraction(tabId, { reloadForEntrance = false, onProgress = () => {} } = {}) {
  let baseData = null
  let motion = null

  if (reloadForEntrance) {
    motion = await runMotionPipeline(tabId, { reloadForEntrance: true, onProgress })
    onProgress('base', 'Extracting rendered page design…')
    baseData = await runBaseExtraction(tabId)
  } else {
    onProgress('base', 'Extracting rendered page design…')
    baseData = await runBaseExtraction(tabId)
    motion = await runMotionPipeline(tabId, { reloadForEntrance: false, onProgress })
  }

  const merged = {
    ...baseData,
    meta: {
      ...baseData.meta,
      extraction_version: '2.1'
    },
    motion
  }

  if (motion?.status === 'unavailable' && motion.reason) {
    merged.extraction_notes = [
      ...(merged.extraction_notes || []),
      `Motion extraction skipped: ${motion.reason}`
    ]
  }

  await chrome.storage.local.set({ [DATA_KEY]: merged })
  return merged
}

chrome.runtime.onConnect.addListener(port => {
  if (port.name !== 'design_extractor') return

  port.onMessage.addListener(async msg => {
    if (msg?.action !== 'START_EXTRACTION') return
    const { tabId, reloadForEntrance } = msg

    const safePost = payload => {
      try {
        port.postMessage(payload)
      } catch {
        // Popup may have closed
      }
    }

    const reportProgress = (step, detail) => {
      safePost({ type: 'progress', step, detail })
      setProgressState({ running: true, step, detail, updatedAt: Date.now() })
    }

    await setProgressState({ running: true, step: 'base', detail: 'Starting extraction…', updatedAt: Date.now() })

    try {
      const data = await executeFullExtraction(tabId, {
        reloadForEntrance: Boolean(reloadForEntrance),
        onProgress: reportProgress
      })
      await setProgressState({ running: false, step: 'done', detail: 'Complete', updatedAt: Date.now() })
      safePost({ type: 'done', data })
    } catch (err) {
      await setProgressState({ running: false, error: err?.message || 'Extraction failed.', updatedAt: Date.now() })
      safePost({ type: 'error', error: err?.message || 'Extraction failed.' })
    }
  })
})
