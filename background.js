import { createCdpClient } from './motion/cdp.js'
import { installMutationObserver, cleanupInPageObservers } from './motion/in-page-helpers.js'
import { runStaticPass } from './motion/static-pass.js'
import { createAnimationTracker, snapshotLiveAnimations, resolveStartedEvents } from './motion/live-pass.js'
import { runScrollSweep } from './motion/scroll-sweep.js'
import { runInteractionPass } from './motion/interaction-pass.js'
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
  let staticData = {}
  let liveSnapshot = []
  let scrollData = {}
  let interactionData = {}

  try {
    await cdp.send('Runtime.enable')
    await cdp.send('Page.enable')
    tracker = await createAnimationTracker(cdp)
    if (!tracker.available && tracker.unavailableReason) {
      extraLimits.push(`CDP Animation domain unavailable (${tracker.unavailableReason}); using document.getAnimations() and MutationObserver.`)
    }

    if (reloadForEntrance && !cancelled) {
      onProgress('reload', 'Reloading page to capture entrance animations…')
      const loaded = cdp.once('Page.loadEventFired', 20000).catch(() => {})
      await cdp.send('Page.reload', { ignoreCache: false })
      await loaded
      await new Promise(r => setTimeout(r, 1000))
    }

    if (!cancelled) {
      await installMutationObserver(cdp)
      onProgress('static', 'Static pass: @keyframes, transitions & fixed elements…')
      staticData = await runStaticPass(cdp)
    }

    if (!cancelled) {
      onProgress('live', 'Live pass: snapshotting running animations…')
      liveSnapshot = await snapshotLiveAnimations(cdp)
    }

    if (!cancelled) {
      onProgress('scroll', 'Scroll sweep: detecting viewport reveals & parallax…')
      scrollData = await runScrollSweep(cdp)
    }

    if (!cancelled) {
      onProgress('interactions', 'Interactions: testing hover & press states…')
      interactionData = await runInteractionPass(cdp, {
        fixedElements: staticData.fixedElements || [],
        isCancelled: () => cancelled,
        onProgress: (done, total) => {
          onProgress('interactions', `Interactions: ${done}/${total} elements…`)
        }
      })
    }

    if (cancelled) {
      extraLimits.push(`Motion capture was cancelled (${detachReason || 'debugger detached'}).`)
    }

    const rawEvents = tracker ? tracker.getEvents() : []
    const startedEvents = cdp.isAttached()
      ? await resolveStartedEvents(cdp, rawEvents)
      : rawEvents

    onProgress('analyze', 'Analyzing captured motion data…')
    return analyzeMotion({
      mode: reloadForEntrance ? 'reload' : 'attached-no-reload',
      durationMs: Date.now() - startedAt,
      staticData,
      liveSnapshot,
      startedEvents,
      scrollData,
      interactionData,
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
    // Attach & reload first inside motion pipeline? Wait: if we reload inside motion pipeline,
    // content.js must run AFTER reload so it extracts the reloaded DOM.
    // To keep base extraction guaranteed even if debugger attach fails, run motion first if reload=true,
    // then run base extraction on the current (reloaded) page.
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
        // Popup may have closed; extraction still completes and saves to storage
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
