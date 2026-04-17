# Design Extractor

Convert design inspiration websites into structured JSON that you can feed into any powerful LLM to generate high-quality UI prompts.

## Why I Built This Extension
While building UI, we often need to provide detailed design instructions to AI agents.
That usually means writing a lot of structured information manually, which is time-consuming and repetitive.

I built this extension to remove that manual step.

## How This Extension Helps
This extension extracts structured, design-focused JSON from any website you choose for inspiration.

You get:
- Ready-to-use design data in clean JSON format.
- No need to manually describe layout, style, and component patterns.
- Faster prompt generation for AI-assisted frontend workflows.

## Workflow
1. Use this extension to extract JSON from a website.
2. Give that JSON to your preferred LLM.
3. Ask the LLM to convert it into a frontend design prompt.
4. Feed that prompt into your frontend design agent.

## Result
You no longer need to manually write long, detailed UI instructions.
The process becomes faster, more consistent, and scalable.

## Features
- One-click extraction from the active tab.
- JSON preview directly in the extension popup.
- Copy JSON to clipboard.
- Download JSON as a local file.
- Restore previous extraction from extension storage.
- Safe namespaced storage key: `design_extractor_data_v1`.

## Installation (Local)
1. Download or clone this repository.
2. Open Chrome and go to `chrome://extensions/`.
3. Enable Developer mode.
4. Click Load unpacked.
5. Select this project folder.

## How To Use
1. Open any website you want design inspiration from.
2. Click the Design Extractor icon.
3. Click `Extract Design`.
4. Review the JSON in the popup.
5. Click `Copy JSON` or `Download`.
6. Paste the JSON into your LLM prompt.

## Output Schema (High Level)
The extracted JSON includes these main sections:
- `meta`
- `colors`
- `typography`
- `layout`
- `components`
- `visual_effects`
- `media`
- `content_samples`
- `page_structure`

Download filename format:
- `design-extract_<domain>_<YYYY-MM-DD>.json`

## Permissions
The extension uses these permissions:
- `activeTab` to read the current page only when triggered.
- `scripting` to inject extractor logic on click.
- `storage` to save and restore extracted data.
- `clipboardWrite` to support one-click copy.

## Privacy
- No backend server.
- No external API calls.
- Data is processed in-browser.
- Extracted data is stored locally in Chrome extension storage.

## Compatibility
- Manifest V3
- Chromium-based browsers with MV3 support

## Roadmap
- Prompt template presets for different LLM workflows.
- Optional prompt generation directly inside the popup.
- More robust component detection patterns.

## Contributing
Issues and pull requests are welcome.

## License
Add a `LICENSE` file (MIT recommended) before public release.
