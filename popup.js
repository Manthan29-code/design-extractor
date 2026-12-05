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

Your task is to convert the extracted design data into a platform-agnostic DESIGN SYSTEM document named design.md.

IMPORTANT RULES:

- NEVER mention the website name, brand name, page title, domain, product names, company names, or page-specific content.
- NEVER create sections such as:
  - "Homepage"
  - "Hero Section"
  - "Apple Homepage"
  - "Landing Page"
  - Any page-specific description.
- NEVER describe the analyzed page itself.
- NEVER write content-specific observations.
- NEVER include example text copied from the page except when absolutely required to explain a pattern.
- NEVER assume frameworks, libraries, HTML, CSS, React, Vue, Flutter, SwiftUI, Android, or any implementation technology.
- The document must be usable by designers and engineers working on ANY platform.
- Extract reusable design language only.

Focus on:

1. Design Philosophy
2. Visual Language
3. Color System
4. Typography System
5. Spacing System
6. Radius System
7. Elevation & Depth
8. Layout Principles
9. Component Patterns
10. Interaction Patterns
11. Motion & Interaction (dedicated section covering:
    - Entrance animation recipe: from/to states, duration, easing, stagger, and trigger (load / viewport / scroll-linked)
    - Hover and press behaviors per component (including spring-like overshoot/settle vs eased/CSS transitions)
    - Keyframes loops
    - Floating dock / fixed overlay spec (if present in fixed_elements)
    - How to implement them (e.g. CSS transitions, IntersectionObserver, or a motion library)
    - Treat any motion entry with \`confidence: "inferred"\` as approximate and explicitly label it as approximate
    - Do NOT invent motion that is not present in the extracted \`motion\` data)
12. Responsive Principles
13. Accessibility Requirements
14. Design Tokens
15. Reusable Rules
16. Do's and Don'ts

For every value:
- Keep exact extracted values when available.
- Distinguish clearly between:
  - Observed Facts
  - Inferred Design Principles
- Prefer reusable abstractions over page descriptions.

The final document should read like:

"How this design language works"

NOT like:

"How this webpage is built"

Output Markdown only.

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