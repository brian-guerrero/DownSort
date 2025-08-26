# DownSort

Chrome/Chromium extension that keeps a lightweight, live index of your recent downloads and (optionally) routes files into subfolders using simple wildcard rules on extension and/or URL.

## Current Features
* Indexes up to the last 500 downloads (lightweight metadata only, all local)
* Real‑time updates (list refreshes as the browser fires download events)
* Group / filter UI (popup) by extension, host, state (interrupted items are hidden by default)
* Quick actions: Open / Show in folder
* Search filtering (filename / host / extension)
* Rule‑based routing: first matching enabled rule (ext + URL wildcards) suggests a relative subfolder
* Cleans its own index automatically when you clear items from the browser’s Downloads page (syncs via `downloads.onErased`)
* Flat black PNG icon set generated from a single SVG source (build script included)

## Development Install
1. Clone / download the repo.
2. (Optional) Generate PNG icons (already committed once; redo after SVG changes):
	```bash
	npm install
	npm run build:icons
	```
3. Visit `chrome://extensions`.
4. Enable **Developer mode**.
5. Click **Load unpacked** and select the project root.
6. Click the DownSort toolbar icon to open the popup.

## Routing Rules
Open the Options page (right‑click icon > Options or via extensions page). Each rule has:
* Ext Pattern (optional) – Wildcard against the file’s extension/name tail. Examples: `zip`, `*gz`, `*.tar.gz` (the matcher also checks the last two dot segments), `*`.
* URL Pattern (optional) – Wildcard over the full final URL (e.g. `*github.com*/releases/*`).
* Target Subfolder – Relative path segment(s) under the browser’s default Downloads directory (e.g. `Archives/zips`). Invalid characters are replaced with `_`.
* Conflict – `uniquify` (default), `overwrite`, or `prompt` (passed through to the downloads API).

Evaluation:
* Rules are scanned top‑to‑bottom.
* A rule matches only if each provided pattern matches (blank patterns are ignored).
* First match wins; later rules are not evaluated.
* Leaving both patterns blank makes a catch‑all (keep at bottom).

When a rule matches the extension supplies a suggested relative filename `sub/segments/originalName.ext` via `onDeterminingFilename`. If the browser ignores the folder portion, the file will still download (Chrome sometimes flattens paths depending on platform or user settings). Proactive re‑route logic exists but is currently disabled behind an internal flag due to false cancels.

## Icon Pipeline
Source: `icons/downsort.svg` (flat, no gradients). Build script creates PNG sizes: 16, 32, 48, 64, 96, 128, 256.

Regenerate after editing SVG:
```bash
npm install   # first time only
npm run build:icons
```
Manifest uses the 16 / 32 / 48 / 96 / 128 variants. Larger sizes are for potential future store listing or scaling.

## Data & Privacy
Stored locally in `chrome.storage.local`:
* Download index (id, filename, host, extension, size, timing, state)
* Rule definitions
* (Optional) Rule suggestion logs – currently disabled by default

Clearing an item in the browser’s Downloads UI removes it from the extension index shortly after (batched for efficiency). Interrupted downloads are not kept.

## Limitations
* Folder routing depends on Chrome honoring suggested relative paths; behavior can vary by OS / settings (e.g., “Ask where to save each file” may conflict).
* Absolute custom paths are sanitized down to relative segments for consistency.
* Logging is disabled by default to keep storage minimal (toggle flags in `background.js` if you need diagnostics).

## Future Ideas
* Size / date range filters
* Bulk actions (pause / cancel / delete)
* Tagging or starring
* Rule tester / dry‑run UI
* Import / export rules
* Auto clean (e.g., delete certain extensions after N days)

## Contributing / Tweaking
Enable debug/log storage flags in `src/background.js`:
```js
const ENABLE_DEBUG_LOGS = true;
const ENABLE_RULE_LOG_STORAGE = true;
```
Reload the extension to start capturing verbose events.

---
DownSort keeps your downloads view tidy; rules are optional—use it purely as a fast searchable list or turn on routing when you need structure.
