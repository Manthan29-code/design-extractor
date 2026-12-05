import { CSS_PATH_FN } from './in-page-helpers.js'

/**
 * Creates a scoped Chrome DevTools Protocol (CDP) client for a single tab.
 * Handles attach/detach, command dispatch, event subscriptions, and safe cleanup.
 */
export function createCdpClient(tabId) {
  let attached = false
  const eventListeners = new Map()
  const detachListeners = new Set()
  const nodeSelectorCache = new Map()

  function handleDebuggerEvent(source, method, params) {
    if (source.tabId !== tabId) return
    const handlers = eventListeners.get(method)
    if (!handlers) return
    for (const handler of handlers) {
      try {
        handler(params)
      } catch {
        // Ignore individual listener errors so capture continues
      }
    }
  }

  function handleDebuggerDetach(source, reason) {
    if (source.tabId !== tabId) return
    attached = false
    cleanupChromeListeners()
    for (const handler of detachListeners) {
      try {
        handler(reason)
      } catch {
        // Ignore listener errors
      }
    }
  }

  function cleanupChromeListeners() {
    chrome.debugger.onEvent.removeListener(handleDebuggerEvent)
    chrome.debugger.onDetach.removeListener(handleDebuggerDetach)
  }

  async function attach() {
    if (attached) return
    chrome.debugger.onEvent.addListener(handleDebuggerEvent)
    chrome.debugger.onDetach.addListener(handleDebuggerDetach)
    try {
      await chrome.debugger.attach({ tabId }, '1.3')
      attached = true
    } catch (err) {
      cleanupChromeListeners()
      throw err
    }
  }

  async function detach() {
    cleanupChromeListeners()
    if (!attached) return
    attached = false
    try {
      await chrome.debugger.detach({ tabId })
    } catch {
      // Tab may already be closed or detached by user
    }
  }

  async function send(method, params = {}) {
    if (!attached) {
      throw new Error(`CDP not attached (cannot send ${method})`)
    }
    return chrome.debugger.sendCommand({ tabId }, method, params)
  }

  function on(method, handler) {
    if (!eventListeners.has(method)) {
      eventListeners.set(method, new Set())
    }
    eventListeners.get(method).add(handler)
    return () => off(method, handler)
  }

  function off(method, handler) {
    const handlers = eventListeners.get(method)
    if (handlers) handlers.delete(handler)
  }

  function once(method, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      let timer = null
      const unsub = on(method, params => {
        if (timer) clearTimeout(timer)
        unsub()
        resolve(params)
      })
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          unsub()
          reject(new Error(`Timed out waiting for CDP event ${method}`))
        }, timeoutMs)
      }
    })
  }

  function onDetach(handler) {
    detachListeners.add(handler)
    return () => detachListeners.delete(handler)
  }

  async function evaluate(expression, { awaitPromise = false, returnByValue = true } = {}) {
    const res = await send('Runtime.evaluate', {
      expression,
      awaitPromise,
      returnByValue
    })
    if (res?.exceptionDetails) {
      const msg =
        res.exceptionDetails.exception?.description ||
        res.exceptionDetails.text ||
        'Runtime.evaluate exception'
      throw new Error(msg)
    }
    return res?.result?.value
  }

  /**
   * Resolves a CDP backendNodeId to a stable CSS selector using DOM.resolveNode
   * and an in-page cssPath helper, falling back to DOM.describeNode.
   */
  async function resolveBackendNodeSelector(backendNodeId) {
    if (!backendNodeId) return null
    if (nodeSelectorCache.has(backendNodeId)) {
      return nodeSelectorCache.get(backendNodeId)
    }
    let selector = null
    try {
      const { object } = await send('DOM.resolveNode', { backendNodeId })
      if (object?.objectId) {
        const res = await send('Runtime.callFunctionOn', {
          objectId: object.objectId,
          functionDeclaration: `function() { ${CSS_PATH_FN}; return cssPath(this); }`,
          returnByValue: true
        })
        selector = res?.result?.value || null
        await send('Runtime.releaseObject', { objectId: object.objectId }).catch(() => {})
      }
    } catch {
      // Fallback to DOM.describeNode
      try {
        const { node } = await send('DOM.describeNode', { backendNodeId })
        if (node) {
          const tag = (node.localName || node.nodeName || 'el').toLowerCase()
          const attrs = node.attributes || []
          const idIdx = attrs.indexOf('id')
          const clsIdx = attrs.indexOf('class')
          const id = idIdx >= 0 ? `#${attrs[idIdx + 1]}` : ''
          const cls =
            clsIdx >= 0
              ? `.${attrs[clsIdx + 1].trim().split(/\s+/).slice(0, 2).join('.')}`
              : ''
          selector = `${tag}${id}${cls}`
        }
      } catch {
        selector = null
      }
    }
    nodeSelectorCache.set(backendNodeId, selector)
    return selector
  }

  return {
    attach,
    detach,
    send,
    on,
    off,
    once,
    onDetach,
    isAttached: () => attached,
    evaluate,
    resolveBackendNodeSelector
  }
}
