# Design Extractor

A personal Chrome extension that turns the rendered design of the current webpage into detailed JSON and a Gemini-generated Markdown rebuild specification.

## What it does

1. Extracts the currently open webpage after its CSS and JavaScript have rendered.
2. Saves the detailed design data locally in the extension.
3. Lets you download the raw extraction as JSON.
4. Optionally sends that JSON to Gemini to generate a `prompt.md` rebuild specification.

The generated Markdown is intended for an LLM or frontend agent that needs to recreate the page's visual system, structure, and components.

## Features

- One-click extraction from the active tab (design tokens + live motion & interaction capture via CDP).
- Motion extraction: `@keyframes`, CSS transition tokens, WAAPI/CSS running animations, viewport-triggered entrance patterns & stagger, fixed/sticky overlays (e.g. floating docks), and hover/press interaction states with approximate spring detection.
- Optional **Reload page & capture entrance animations** toggle to observe initial load animations live.
- Ranked design tokens: colors, typography, spacing, border radii, shadows, and gradients.
- CSS custom-property extraction where available.
- Top-to-bottom section analysis with bounds, layout, content samples, visual styles, media, and component counts.
- Repeated component grouping for buttons, cards, form controls, and images.
- Image metadata and basic accessibility signals.
- Raw JSON preview, copy, and download.
- Gemini-powered `prompt.md` generation and download.
- Local storage for the extraction, Gemini API key, and selected model.
- Delete button for saved Gemini configuration.

## Installation

1. Download or clone this repository.
2. Open `chrome://extensions/` in Chrome or another Chromium browser.
3. Enable **Developer mode**.
4. Select **Load unpacked**.
5. Choose this project folder.
6. After updates, click the extension's **Reload** button on `chrome://extensions/`.

## Usage

### Extract and download JSON

1. Open the website you want to study.
2. Open the Design Extractor extension.
3. Click **Extract design**.
4. Review the JSON preview.
5. Click **Download JSON** to save the raw extraction.

The JSON remains in local extension storage until you use **Clear**. Downloading JSON does not remove it.

### Configure Gemini and create `prompt.md`

1. Open **Gemini settings** in the extension popup.
2. Paste your Gemini API key.
3. Enter a model name that is available for your API key, for example a Gemini Flash model.
4. Click **Save configuration**.
5. Extract a page, then click **Generate & download prompt.md**.

The extension sends the extracted JSON to Gemini only when you click the prompt-generation button. Gemini returns Markdown, which the extension downloads as `design-prompt_<domain>_<date>.md`.

To remove your locally stored key and model, click **Delete saved config**.

## Output Schema

The extractor produces version `2.1` JSON with these main sections:

| Section | Description |
| :--- | :--- |
| `meta` | Page URL, title, timestamp, viewport, and page size |
| `summary` | Scan counts and detected visual-effect hints |
| `design_tokens` | Ranked colors, typography, spacing, radii, shadows, gradients |
| `css_variables` | Available CSS custom properties |
| `sections` | Ordered sections with geometry, layout, styles, content, media |
| `component_library` | Repeated visual component variants |
| `media` | Image sources, dimensions, aspect ratios, and media counts |
| `accessibility` | Heading outline, landmarks, language, missing alt-text count |
| `motion` | Keyframes, animated elements, transition tokens, entrance patterns, fixed elements, and hover/press interactions |
| `extraction_notes` | Known extraction boundaries |

## Privacy and security

- There is no backend server in this project.
- Page extraction runs in the browser on the active tab only after you click **Extract design**.
- Extracted JSON is stored in `chrome.storage.local` under this extension's own key.
- The Gemini API key and model name are also stored in `chrome.storage.local` for convenience.
- The API key is not encrypted. This is suitable only for the intended personal-use workflow.
- The key and extracted data are sent to `generativelanguage.googleapis.com` only when you explicitly generate a Markdown prompt.

## Limitations

- The extractor analyzes the currently rendered viewport; it does not automatically test mobile and desktop breakpoints.
- Cross-origin stylesheets, closed shadow DOM, canvas-rendered UI, and iframe content cannot always be inspected fully.
- Some pages lazy-load sections or require interaction before their full content is visible.
- Visual roles such as “primary accent” are inferred from usage frequency and may need human review.
- Motion capture attaches Chrome's `debugger` (which displays a "debugging this browser" banner) and fails gracefully if another debugger (such as DevTools) is already attached.
- Without **Reload page & capture entrance animations** enabled, entrance animations that already finished before capture cannot be observed directly.
- Interaction testing is capped at the first 50 candidate elements and may take ~60–90 seconds on interactive pages.
- Spring detection is approximate (based on sampled overshoot percentage and settle time) and does not compute stiffness or damping.

## Permissions

- `activeTab` — access only to the current tab when you invoke extraction.
- `scripting` — inject the extractor into that tab.
- `storage` — save extraction data and Gemini settings locally.
- `clipboardWrite` — copy raw JSON.
- `debugger` — attach Chrome DevTools Protocol (CDP) to capture stylesheets, animations, scroll reveals, and real hover/press interactions.
- `host_permissions` for `https://generativelanguage.googleapis.com/*` — send an explicit Gemini prompt-generation request.

