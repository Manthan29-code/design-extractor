const DATA_KEY = 'design_extractor_data_v2'
const PROGRESS_KEY = 'design_extractor_progress_v1'
const CONFIG_KEY = 'design_extractor_gemini_config_v1'
let currentData = null
const $ = id => document.getElementById(id)
const extractBtn = $('extractBtn'),
  statusMsg = $('statusMsg'),
  jsonPreview = $('jsonPreview'),
  emptyState = $('emptyState'),
  actions = $('actions'),
  reloadMotionChk = $('reloadMotionChk'),
  motionProgress = $('motionProgress'),
  motionDetail = $('motionDetail')

const MOTION_STEPS = ['static', 'live', 'scroll', 'interactions']

function updateMotionProgress(step, detail) {
  motionProgress.style.display = 'block'
  if (detail) motionDetail.textContent = detail
  const activeIdx = MOTION_STEPS.indexOf(step)
  for (const el of motionProgress.querySelectorAll('.step')) {
    const idx = MOTION_STEPS.indexOf(el.dataset.step)
    el.className = 'step'
    if (step === 'analyze' || (activeIdx >= 0 && idx < activeIdx)) {
      el.classList.add('done')
    } else if (idx === activeIdx) {
      el.classList.add('active')
    }
  }
}

function showStatus(message, type = 'info') {
  statusMsg.textContent = message
  statusMsg.className = `status ${type}`
  statusMsg.style.display = 'block'
  clearTimeout(showStatus.timer)
  showStatus.timer = setTimeout(() => (statusMsg.style.display = 'none'), 5000)
}

const storageGet = keys =>
  new Promise(resolve => chrome.storage.local.get(keys, resolve))
const storageSet = value =>
  new Promise(resolve => chrome.storage.local.set(value, resolve))
const storageRemove = keys =>
  new Promise(resolve => chrome.storage.local.remove(keys, resolve))

function filenamePart() {
  try {
    return new URL(currentData.meta.url).hostname
      .replace(/^www\./, '')
      .replace(/[^a-z0-9.-]/gi, '_')
  } catch {
    return 'page'
  }
}

function download(text, filename, type) {
  const url = URL.createObjectURL(new Blob([text], { type })),
    link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function render(data) {
  currentData = data
  jsonPreview.textContent = JSON.stringify(data, null, 2)
  jsonPreview.style.display = 'block'
  emptyState.style.display = 'none'
  actions.style.display = 'block'
}

function reset() {
  currentData = null
  jsonPreview.textContent = ''
  jsonPreview.style.display = 'none'
  emptyState.style.display = 'block'
  actions.style.display = 'none'
  extractBtn.disabled = false
  extractBtn.textContent = 'Extract design'
}

async function loadConfig() {
  const config = (await storageGet([CONFIG_KEY]))[CONFIG_KEY]
  if (config?.apiKey && config?.modelName) {
    $('apiKey').value = config.apiKey
    $('modelName').value = config.modelName
    $('configState').textContent = `Configuration already saved — model: ${config.modelName}.`
    $('configState').style.color = 'var(--success)'
  } else {
    $('configState').textContent = 'No Gemini configuration saved.'
    $('configState').style.color = 'var(--muted)'
  }
}

$('saveConfigBtn').addEventListener('click', async () => {
  const apiKey = $('apiKey').value.trim(),
    modelName = $('modelName').value.trim()
  if (!apiKey || !modelName)
    return showStatus('Enter both an API key and model name.', 'error')
  await storageSet({ [CONFIG_KEY]: { apiKey, modelName } })
  await loadConfig()
  showStatus('Gemini configuration saved locally.', 'success')
})

$('deleteConfigBtn').addEventListener('click', async () => {
  await storageRemove([CONFIG_KEY])
  $('apiKey').value = ''
  $('modelName').value = ''
  await loadConfig()
  showStatus('Saved Gemini configuration deleted.', 'success')
})

extractBtn.addEventListener('click', async () => {
  extractBtn.disabled = true
  extractBtn.textContent = 'Extracting…'
  showStatus('Scanning rendered page design & motion…')
  updateMotionProgress('base', 'Starting extraction…')
  try {
    const [tab] = await chrome.tabs.query({
      active: true,
      currentWindow: true
    })
    const data = await new Promise((resolve, reject) => {
      const port = chrome.runtime.connect({ name: 'design_extractor' })
      port.onMessage.addListener(msg => {
        if (msg.type === 'progress') {
          updateMotionProgress(msg.step, msg.detail)
        } else if (msg.type === 'done') {
          port.disconnect()
          resolve(msg.data)
        } else if (msg.type === 'error') {
          port.disconnect()
          reject(new Error(msg.error || 'Extraction failed.'))
        }
      })
      port.onDisconnect.addListener(() => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message))
        }
      })
      port.postMessage({
        action: 'START_EXTRACTION',
        tabId: tab.id,
        reloadForEntrance: reloadMotionChk.checked
      })
    })
    render(data)
    extractBtn.textContent = 'Re-extract design'
    if (data?.motion?.status === 'unavailable') {
      showStatus('Design extracted (motion unavailable — see extraction_notes).', 'info')
    } else if (data?.motion?.status === 'partial') {
      showStatus('Design extracted (motion capture partially completed).', 'info')
    } else {
      showStatus('Detailed extraction + motion complete.', 'success')
    }
  } catch (error) {
    showStatus(`Extraction failed: ${error.message}`, 'error')
    extractBtn.textContent = 'Extract design'
  } finally {
    extractBtn.disabled = false
    motionProgress.style.display = 'none'
  }
})

$('copyBtn').addEventListener('click', async () => {
  if (!currentData) return
  await navigator.clipboard.writeText(JSON.stringify(currentData, null, 2))
  showStatus('Raw JSON copied.', 'success')
})

$('downloadJsonBtn').addEventListener('click', () => {
  if (!currentData) return
  download(
    JSON.stringify(currentData, null, 2),
    `design-extract_${filenamePart()}_${new Date().toISOString().slice(0, 10)}.json`,
    'application/json'
  )
  showStatus('Raw JSON download started.', 'success')
})

$('clearBtn').addEventListener('click', async () => {
  await storageRemove([DATA_KEY])
  reset()
  showStatus('Extraction cleared.', 'success')
})

function promptForGemini(data) {
  return `
    You are a Design System Extraction Agent.

    Your task is NOT to describe the analyzed website or webpage.
    Your task is to convert the extracted design JSON into a comprehensive, platform-agnostic DESIGN SYSTEM document named design.md.

    IMPORTANT RULES:
    - NEVER mention the website name, brand name, page title, domain, product names, company names, or personal/page-specific content.
    - NEVER create page-specific sections (e.g., "Homepage", "Hero Section", "Landing Page") or copy page text unless needed to illustrate an abstract UI pattern (e.g., keyboard shortcut badge).
    - Refer to elements strictly as reusable UI archetypes (e.g., "Inline Text Rotator", "Cursor-Tracking Card", "Timeline Progress Track", "Floating Navigation Dock", "Metric Card"), NEVER by page-specific headings or URLs.
    - Ignore any injected extractor/extension artifacts (e.g., selectors containing "inkferno" or "export-btn") so they do not pollute color, button, or interaction tokens.
    - Keep ALL exact extracted values (Lab/RGB/OKLCH colors, px/rem sizes, cubic-bezier curves, ms durations, blur values, and gradient formulas). Do NOT invent values not present in the JSON.
    - Explicitly label every motion or design rule as either **[Observed]** (measured/CSS rule) or **[Inferred / Approximate]** (when confidence is "inferred").

    COMPLETENESS REQUIREMENT (CRITICAL):
    Do NOT collapse multiple distinct animations or visual effects into a single generic summary. Every distinct pattern present in \`design_tokens.gradients\` and \`motion\` MUST be documented as its own reusable recipe.

    Structure the document into these 16 sections:

    1. **Design Philosophy** (core aesthetic, surface layering strategy, chromatic restraint, and motion philosophy)
    2. **Visual Language** (backdrop-filter translucency, dot-matrix textures, atmospheric top-edge radial gradients, and interactive cursor-tracking radial spotlights—include exact gradient formulas)
    3. **Color System** (categorized by Backgrounds, Surfaces, Text, Borders/Dividers, and Accents/Semantics with exact Lab/RGB/OKLCH values)
    4. **Typography System** (font stacks + complete Markdown table of every extracted size, line-height, letter-spacing, and weight role)
    5. **Spacing System** (base grid unit and full extracted scale)
    6. **Radius System** (sharp to full-pill tokens mapped to component archetypes)
    7. **Elevation & Depth** (flat vs. subtle shadow vs. hover-lift shadow vs. inset rim-light borders)
    8. **Layout Principles** (reading-column max-width constraint, outer container bounds, flex/grid rhythm, and fixed viewport overlay anchoring)
    9. **Component Patterns** (Primary/Inverted Actions, Ghost/Secondary Actions, Bordered Controls, Form Selectors, Spotlight/Elevated Cards, Avatars/Status Rings, Keyboard Shortcut Badges, and Floating Navigation Docks)
    10. **Interaction Patterns** (transition duration scale, easing curve tokens, hover color/border/shadow shifts, and active press \`scale(0.98)\` tactile feedback)
    11. **Motion & Animation System** (comprehensive breakdown covering ALL extracted motion mechanics):
        - **11.1 Entrance & Scroll-Linked Recipes:** Document EVERY distinct pattern type found in \`motion.entrance_patterns\` separately—do not merge them:
          1. *Viewport Blur-Fade Reveal* (opacity, blur, translateY, duration, stagger, \`IntersectionObserver\` trigger)
          2. *Scroll-Linked Progressive Reveal / Track Scaling* (elements with \`trigger: "scroll-linked"\` or \`scaleY\` matrix transforms)
          3. *Inline Text / Word Cycle Transition* (if any inline element exits upward via negative \`translateY\` + \`blur\` + \`opacity\`)
        - **11.2 Continuous Keyframe Loops:** List EVERY entry in \`motion.keyframes\` and bind each loop (\`dot-breathe\`, \`spin\`, \`shiny-text\`, \`typing\`, \`caret-blink\`, etc.) to its target UI archetype from \`motion.animated_elements\`, including exact duration, easing, and iteration count.
        - **11.3 Interactive Micro-Motions & Cursor Effects:** Document hover/press state transitions from \`motion.interactions\` (excluding extension artifacts) and any cursor-following spotlight gradients (e.g., negative-coordinate radial gradients triggered on pointer move).
        - **11.4 Floating Dock & Fixed Overlay Mechanics:** Provide exact positioning (\`position\`, \`bottom\`, \`left\`, \`transform\`, \`z-index\`), glassmorphism (\`backdrop-filter\`, \`background\`, \`border-radius\`, \`gap\`), child slot count, and backdrop fade masks from \`motion.fixed_elements\`.
        - **11.5 Platform-Agnostic Implementation Guidance:** Explain clean, framework-neutral patterns (e.g., CSS keyframes/transitions, \`IntersectionObserver\`, scroll-progress observers, pointer-coordinate CSS variables) without locking into a single UI framework.
    12. **Responsive Principles** (fluid max-width adaptation and spacing/stacking behavior)
    13. **Accessibility Requirements** (contrast ratios, semantic landmarks, focus ring tokens, and \`prefers-reduced-motion\` fallbacks for blur/loop/scroll animations)
    14. **Design Tokens Summary** (clean, deduplicated CSS custom properties block covering colors, typography, radii, shadows, blurs, and transition easings—omit internal framework utility variables like \`--tw-*\`)
    15. **Reusable Rules** (actionable architectural rules grounded in the tokens)
    16. **Do's and Don'ts** (concrete paired guidelines for surfaces, typography, color, and motion)

    Output Markdown only. Do not wrap the response in a markdown code fence.

    EXTRACTED DESIGN JSON:

    ${JSON.stringify(data, null, 2)}
    `;
}

async function generateGeminiPrompt(data, config) {
  const model = config.modelName.replace(/^models\//, '').trim()
  if (!/^[a-zA-Z0-9._-]+$/.test(model))
    throw new Error('Invalid Gemini model name.')
  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': config.apiKey
      },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: promptForGemini(data) }] }],
        generationConfig: { temperature: 0.25, maxOutputTokens: 4096 }
      })
    }
  )
  const payload = await response.json()
  if (!response.ok)
    throw new Error(
      payload?.error?.message || `Gemini request failed (${response.status}).`
    )
  const output = payload?.candidates?.[0]?.content?.parts
    ?.map(part => part.text || '')
    .join('')
    .trim()
  if (!output) throw new Error('Gemini returned no prompt text.')
  return output
}

$('generatePromptBtn').addEventListener('click', async () => {
  if (!currentData) return showStatus('Extract a page first.', 'error')
  const config = (await storageGet([CONFIG_KEY]))[CONFIG_KEY]
  if (!config?.apiKey || !config?.modelName) {
    $('settings').open = true
    return showStatus('Save a Gemini API key and model name first.', 'error')
  }
  const button = $('generatePromptBtn')
  button.disabled = true
  button.textContent = 'Generating with Gemini…'
  showStatus('Sending extracted JSON to Gemini…')
  try {
    const markdown = await generateGeminiPrompt(currentData, config)
    download(
      markdown,
      `design-prompt_${filenamePart()}_${new Date().toISOString().slice(0, 10)}.md`,
      'text/markdown;charset=utf-8'
    )
    showStatus('prompt.md download started.', 'success')
  } catch (error) {
    showStatus(`Prompt generation failed: ${error.message}`, 'error')
  } finally {
    button.disabled = false
    button.textContent = 'Generate & download prompt.md'
  }
})

  ; (async () => {
    const saved = await storageGet([DATA_KEY, PROGRESS_KEY])
    if (saved[DATA_KEY]) {
      render(saved[DATA_KEY])
      extractBtn.textContent = 'Re-extract design'
    }
    const prog = saved[PROGRESS_KEY]
    if (prog?.running && Date.now() - (prog.updatedAt || 0) < 120000) {
      extractBtn.disabled = true
      extractBtn.textContent = 'Extracting…'
      updateMotionProgress(prog.step, prog.detail)
    }
    await loadConfig()
  })()

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return
  if (changes[PROGRESS_KEY]) {
    const prog = changes[PROGRESS_KEY].newValue
    if (prog?.running) {
      extractBtn.disabled = true
      extractBtn.textContent = 'Extracting…'
      updateMotionProgress(prog.step, prog.detail)
    } else if (prog && !prog.running) {
      extractBtn.disabled = false
      motionProgress.style.display = 'none'
      if (prog.error) {
        showStatus(`Extraction failed: ${prog.error}`, 'error')
        extractBtn.textContent = 'Extract design'
      }
    }
  }
  if (changes[DATA_KEY]?.newValue) {
    const data = changes[DATA_KEY].newValue
    render(data)
    extractBtn.textContent = 'Re-extract design'
    showStatus('Detailed extraction + motion complete.', 'success')
  }
})