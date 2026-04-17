// ============================================================
// popup.js — Design Extractor
// Handles all UI interactions: extract, copy, download, clear
// Uses NAMESPACED storage key so we NEVER touch other extensions
// ============================================================

// ─────────────────────────────────────────────
// OUR UNIQUE STORAGE KEY — never conflicts with other extensions
// ─────────────────────────────────────────────
const STORAGE_KEY = 'design_extractor_data_v1';

// ─────────────────────────────────────────────
// DOM References
// ─────────────────────────────────────────────
const extractBtn   = document.getElementById('extractBtn');
const copyBtn      = document.getElementById('copyBtn');
const downloadBtn  = document.getElementById('downloadBtn');
const clearBtn     = document.getElementById('clearBtn');
const jsonPreview  = document.getElementById('jsonPreview');
const statusMsg    = document.getElementById('statusMsg');
const actionBtns   = document.getElementById('actionBtns');
const emptyState   = document.getElementById('emptyState');

// ─────────────────────────────────────────────
// UTILITY: Show status message
// ─────────────────────────────────────────────
function showStatus(message, type = 'info') {
  statusMsg.textContent = message;
  statusMsg.className = `status ${type}`;
  statusMsg.style.display = 'block';
  setTimeout(() => { statusMsg.style.display = 'none'; }, 3000);
}

// ─────────────────────────────────────────────
// UTILITY: Show extracted JSON in preview
// ─────────────────────────────────────────────
function renderJSON(data) {
  const formatted = JSON.stringify(data, null, 2);
  jsonPreview.textContent = formatted;
  jsonPreview.style.display = 'block';
  emptyState.style.display = 'none';
  actionBtns.style.display = 'flex';
}

// ─────────────────────────────────────────────
// UTILITY: Reset popup to initial state
// ─────────────────────────────────────────────
function resetToInitialState() {
  jsonPreview.textContent = '';
  jsonPreview.style.display = 'none';
  actionBtns.style.display = 'none';
  emptyState.style.display = 'flex';
  extractBtn.disabled = false;
  extractBtn.textContent = 'Extract Design';
}

// ─────────────────────────────────────────────
// ON POPUP OPEN — restore saved data if exists
// Only reads OUR key, never touches other extensions
// ─────────────────────────────────────────────
chrome.storage.local.get([STORAGE_KEY], (result) => {
  if (result[STORAGE_KEY]) {
    renderJSON(result[STORAGE_KEY]);
    showStatus('Previous extraction restored.', 'info');
  }
});

// ─────────────────────────────────────────────
// EXTRACT BUTTON — inject content script and start extraction
// ─────────────────────────────────────────────
extractBtn.addEventListener('click', async () => {
  extractBtn.disabled = true;
  extractBtn.textContent = 'Extracting...';
  showStatus('Scanning page design...', 'info');

  try {
    // Get the current active tab
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

    // Inject content.js into the page (only NOW, not before)
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ['content.js']
    });

    // Send message to content.js to start extraction
    chrome.tabs.sendMessage(tab.id, { action: 'DESIGN_EXTRACTOR_START' }, (response) => {
      if (chrome.runtime.lastError) {
        showStatus('Error: Could not connect to page. Try refreshing.', 'error');
        extractBtn.disabled = false;
        extractBtn.textContent = 'Extract Design';
        return;
      }

      if (response && response.success) {
        const data = response.data;

        // Save ONLY to our namespaced key — other extensions are safe
        chrome.storage.local.set({ [STORAGE_KEY]: data }, () => {
          renderJSON(data);
          extractBtn.textContent = 'Re-Extract';
          extractBtn.disabled = false;
          showStatus('Extraction complete!', 'success');
        });
      } else {
        showStatus('Extraction failed: ' + (response?.error || 'Unknown error'), 'error');
        extractBtn.disabled = false;
        extractBtn.textContent = 'Extract Design';
      }
    });

  } catch (err) {
    showStatus('Error: ' + err.message, 'error');
    extractBtn.disabled = false;
    extractBtn.textContent = 'Extract Design';
  }
});

// ─────────────────────────────────────────────
// COPY BUTTON — copy JSON to clipboard
// ─────────────────────────────────────────────
copyBtn.addEventListener('click', () => {
  const text = jsonPreview.textContent;
  if (!text) { showStatus('Nothing to copy.', 'error'); return; }

  navigator.clipboard.writeText(text).then(() => {
    showStatus('JSON copied to clipboard!', 'success');
  }).catch(() => {
    // Fallback for older browsers
    const el = document.createElement('textarea');
    el.value = text;
    document.body.appendChild(el);
    el.select();
    document.execCommand('copy');
    document.body.removeChild(el);
    showStatus('JSON copied!', 'success');
  });
});

// ─────────────────────────────────────────────
// DOWNLOAD BUTTON — save JSON as file, then clear memory
// ─────────────────────────────────────────────
downloadBtn.addEventListener('click', () => {
  const text = jsonPreview.textContent;
  if (!text) { showStatus('Nothing to download.', 'error'); return; }

  // Create download
  const blob = new Blob([text], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');

  // Filename includes domain + timestamp
  let domain = 'page';
  try {
    const parsed = JSON.parse(text);
    domain = new URL(parsed.meta.url).hostname.replace('www.', '');
  } catch {}

  const ts = new Date().toISOString().slice(0, 10); // YYYY-MM-DD
  a.href = url;
  a.download = `design-extract_${domain}_${ts}.json`;
  a.click();

  // Revoke object URL to free memory
  setTimeout(() => URL.revokeObjectURL(url), 1000);

  // ✅ Clear OUR storage only after download — other extensions untouched
  clearOurData();
  showStatus('Downloaded & memory cleared!', 'success');
});

// ─────────────────────────────────────────────
// CLEAR BUTTON — wipe data from UI and storage
// ONLY removes our namespaced key
// ─────────────────────────────────────────────
clearBtn.addEventListener('click', () => {
  clearOurData();
  showStatus('Data cleared.', 'info');
});

// ─────────────────────────────────────────────
// CLEAR FUNCTION — isolated, safe cleanup
// Uses chrome.storage.local.remove with OUR KEY ONLY
// Never calls chrome.storage.local.clear() — that would wipe all extensions
// ─────────────────────────────────────────────
function clearOurData() {
  // Remove only our specific key — 100% safe for other extensions
  chrome.storage.local.remove([STORAGE_KEY], () => {
    resetToInitialState();
  });
}
