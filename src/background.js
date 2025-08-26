// background.js - DownSort (Downloads pivot)
// Build and maintain a lightweight index of recent downloads.

const INDEX_KEY = 'downsort_download_index';
const META_KEY = 'downsort_download_meta';
const RULES_KEY = 'downsort_rules';
const MAX_ITEMS = 500; // keep it light
const APPLIED_RULE_MAP_KEY = 'downsort_applied_rule_map'; // id -> { ruleIndex, ts }
const RULE_LOG_KEY = 'downsort_rule_logs'; // array of recent rule attempt entries
const RULE_SUGGEST_KEY = 'downsort_rule_suggestions'; // id -> suggested relative path
const RULE_FALLBACK_FLAG_KEY = 'downsort_rule_fallback_flags'; // to avoid infinite loops

const downloadsApi = chrome.downloads; // May be undefined in some hardened contexts / early lifecycle

// Logging feature flags
const ENABLE_DEBUG_LOGS = false; // master switch for console debug
const ENABLE_RULE_LOG_STORAGE = false; // master switch for persistent rule attempt logs
const HIDE_INTERRUPTED = true; // do not keep interrupted/canceled downloads in index
// Generate toolbar icon dynamically (fallback if SVG icons not rendered by browser)
generateActionIcon();

function generateActionIcon() {
    try {
        if (!chrome.action || typeof OffscreenCanvas === 'undefined') return;
        const make = (size) => {
            const c = new OffscreenCanvas(size, size);
            const g = c.getContext('2d');
            // Background
            g.fillStyle = '#000';
            const r = size * 0.18;
            g.beginPath();
            g.moveTo(r, 0); g.lineTo(size - r, 0); g.quadraticCurveTo(size, 0, size, r);
            g.lineTo(size, size - r); g.quadraticCurveTo(size, size, size - r, size);
            g.lineTo(r, size); g.quadraticCurveTo(0, size, 0, size - r);
            g.lineTo(0, r); g.quadraticCurveTo(0, 0, r, 0); g.closePath(); g.fill();
            // Arrow
            g.fillStyle = '#fff';
            const aw = size * 0.18; const ah = size * 0.30;
            const stemW = size * 0.16; const stemH = size * 0.38;
            const cx = size / 2; const top = size * 0.20;
            // stem
            g.fillRect(cx - stemW / 2, top, stemW, stemH);
            // head (triangle)
            g.beginPath();
            g.moveTo(cx - aw, top + stemH - ah * 0.2);
            g.lineTo(cx + aw, top + stemH - ah * 0.2);
            g.lineTo(cx, top + stemH + ah);
            g.closePath(); g.fill();
            // bar
            const barY = size * 0.78; const barH = Math.max(1, size * 0.10);
            g.fillRect(size * 0.30, barY, size * 0.40, barH);
            return g.getImageData(0, 0, size, size);
        };
        const images = { 16: make(16), 32: make(32) };
        chrome.action.setIcon({ imageData: images });
    } catch { /* ignore */ }
}

if (ENABLE_DEBUG_LOGS) console.log('[DownSort] Service worker start', { ts: new Date().toISOString(), hasDownloadsApi: !!downloadsApi });

// Backward-compat alias (some earlier docs/snippets referenced buildIndex)
function buildIndex() { return rebuildIndex(); }

chrome.runtime.onInstalled.addListener(() => {
    if (ENABLE_DEBUG_LOGS) console.log('[DownSort] Installed (downloads mode)');
    buildIndex();
});

// Also refresh on browser startup to keep index warm
chrome.runtime.onStartup && chrome.runtime.onStartup.addListener(() => {
    buildIndex();
});

const REROUTED_ORIGINAL_IDS = new Set(); // originals we cancelled
const REROUTED_NEW_IDS = new Set(); // new ids we created to avoid reprocessing
const PENDING_REROUTES = []; // {url, suggested, ts}
// Feature flag: proactive cancel+redownload reroute (was causing false cancels). Disabled by default.
const ENABLE_PROACTIVE_REROUTE = false;

if (downloadsApi && downloadsApi.onCreated && downloadsApi.onChanged) {
    downloadsApi.onCreated.addListener(async (item) => {
        try {
            const url = item.finalUrl || item.url;
            // Housekeep pending entries older than 15s
            const now = Date.now();
            for (let i = PENDING_REROUTES.length - 1; i >= 0; i--) {
                if (now - PENDING_REROUTES[i].ts > 15000) PENDING_REROUTES.splice(i, 1);
            }
            // If this creation matches a pending reroute (same url) mark and skip
            const prIndex = PENDING_REROUTES.findIndex(r => r.url === url);
            if (prIndex !== -1) {
                REROUTED_NEW_IDS.add(item.id);
                const pr = PENDING_REROUTES.splice(prIndex, 1)[0];
                if (ENABLE_DEBUG_LOGS) console.log('[DownSort] Rerouted download created', { id: item.id, suggested: pr.suggested });
                await addOrUpdate(item);
                return;
            }
            // Skip if flagged new reroute id (fallback guard)
            if (REROUTED_NEW_IDS.has(item.id)) {
                await addOrUpdate(item);
                return;
            }
            // Attempt synchronous rule match to force folder path (fallback to onDeterminingFilename if not matched)
            if (cachedRules.length) {
                const rec = { filename: (item.filename ? item.filename.split(/[/\\]/).pop() : ''), url: item.finalUrl || item.url };
                // Minimal classify to feed rule matcher
                const cls = await classify(item);
                const fullRec = toRecord(item, cls);
                const match = matchFirstRule(fullRec);
                if (match) {
                    const baseName = ensureBaseName(fullRec.filename, fullRec.url);
                    const suggested = computeSuggestedFilename(match.rule.targetSubpath, baseName);
                    if (ENABLE_PROACTIVE_REROUTE && suggested && suggested.includes('/')) {
                        try {
                            await downloadsApi.cancel(item.id);
                            REROUTED_ORIGINAL_IDS.add(item.id);
                            PENDING_REROUTES.push({ url: fullRec.url, suggested, ts: Date.now() });
                            chrome.downloads.download({ url: fullRec.url, filename: suggested, conflictAction: match.rule.conflictAction || 'uniquify' }, newId => {
                                if (typeof newId === 'number') {
                                    appendRuleLogNote(newId, 'direct-reroute', suggested, 'from:' + item.id);
                                } else {
                                    appendRuleLogNote(item.id, 'direct-reroute-failed', String(newId), suggested);
                                }
                            });
                            return; // skip addOrUpdate for cancelled original
                        } catch (e) {
                            appendRuleLogNote(item.id, 'direct-reroute-error', String(e), suggested);
                        }
                    }
                }
            }
        } catch (e) {
            if (ENABLE_DEBUG_LOGS) console.warn('[DownSort] onCreated reroute attempt error', e);
        }
        await addOrUpdate(item);
    });
    downloadsApi.onChanged.addListener(async (delta) => {
        if (delta.id) {
            const item = await downloadsApi.search({ id: delta.id });
            if (item && item[0]) await addOrUpdate(item[0]);
            // Track final filename resolution for diagnostics
            if (delta.filename && delta.filename.current) {
                try {
                    const sugStore = await chrome.storage.local.get([RULE_SUGGEST_KEY, RULE_FALLBACK_FLAG_KEY]);
                    const sugMap = sugStore[RULE_SUGGEST_KEY] || {};
                    const fallbackFlags = sugStore[RULE_FALLBACK_FLAG_KEY] || {};
                    const attempted = sugMap[delta.id];
                    if (attempted) {
                        await appendRuleLogNote(delta.id, 'final-filename', delta.filename.current, attempted);
                        // Fallback: if attempted includes subfolder (contains '/') but final filename path does NOT include that first folder, try redownload once.
                        const firstSeg = attempted.split('/')[0];
                        if (attempted.includes('/') && firstSeg && !/^[A-Za-z]:/.test(firstSeg)) {
                            const lowerCurrent = delta.filename.current.toLowerCase();
                            // Normalize backslashes
                            // Detect presence of the intended first folder segment in final path (either slash style)
                            const folderRegex = new RegExp('(?:\\\\|/)' + firstSeg.toLowerCase() + '(?:\\\\|/)');
                            if (!folderRegex.test(lowerCurrent)) {
                                if (!fallbackFlags[delta.id]) {
                                    fallbackFlags[delta.id] = { tried: Date.now(), suggested: attempted };
                                    await chrome.storage.local.set({ [RULE_FALLBACK_FLAG_KEY]: fallbackFlags });
                                    try {
                                        const currentItems = await downloadsApi.search({ id: delta.id });
                                        const cur = currentItems && currentItems[0];
                                        if (cur && cur.state === 'in_progress') {
                                            await downloadsApi.cancel(delta.id);
                                            await appendRuleLogNote(delta.id, 'fallback-cancel', delta.filename.current, attempted);
                                        }
                                        const url = (cur && (cur.finalUrl || cur.url)) || null;
                                        if (url) {
                                            chrome.downloads.download({ url, filename: attempted, conflictAction: 'uniquify' }, newId => {
                                                appendRuleLogNote(delta.id, 'fallback-redownload', 'newId:' + newId, attempted);
                                            });
                                        }
                                    } catch (e) {
                                        appendRuleLogNote(delta.id, 'fallback-error', String(e), attempted);
                                    }
                                }
                            }
                        }
                        // Optionally remove stored suggestion after observation
                        // Keep suggestion for potential fallback comparison against new download id.
                        await chrome.storage.local.set({ [RULE_SUGGEST_KEY]: sugMap, [RULE_FALLBACK_FLAG_KEY]: fallbackFlags });
                    }
                } catch (e) { /* ignore */ }
            }
        }
    });
    // Clear from our index when user erases a download from Chrome's list.
    if (downloadsApi.onErased) {
        const ERASED_BUFFER = new Set();
        let eraseTimer = null;
        const flushErased = async () => {
            const ids = Array.from(ERASED_BUFFER);
            ERASED_BUFFER.clear(); eraseTimer = null;
            if (!ids.length) return;
            try {
                const store = await chrome.storage.local.get([INDEX_KEY, APPLIED_RULE_MAP_KEY, RULE_SUGGEST_KEY, RULE_FALLBACK_FLAG_KEY]);
                let arr = store[INDEX_KEY] || [];
                const applied = store[APPLIED_RULE_MAP_KEY] || {};
                const sug = store[RULE_SUGGEST_KEY] || {};
                const fb = store[RULE_FALLBACK_FLAG_KEY] || {};
                const idSet = new Set(ids.map(Number));
                const before = arr.length;
                arr = arr.filter(r => !idSet.has(r.id));
                for (const id of ids) { delete applied[id]; delete sug[id]; delete fb[id]; }
                await chrome.storage.local.set({ [INDEX_KEY]: arr, [APPLIED_RULE_MAP_KEY]: applied, [RULE_SUGGEST_KEY]: sug, [RULE_FALLBACK_FLAG_KEY]: fb, [META_KEY]: { updated: Date.now() } });
                chrome.runtime.sendMessage({ type: 'downsort:index-updated', counts: { total: arr.length, removed: before - arr.length } }).catch(() => { });
                console.log('[DownSort] Erased downloads removed from index', { removed: before - arr.length });
            } catch (e) {
                if (ENABLE_DEBUG_LOGS) console.warn('[DownSort] Failed to flush erased ids', e);
            }
        };
        downloadsApi.onErased.addListener((downloadId) => {
            ERASED_BUFFER.add(downloadId);
            if (!eraseTimer) eraseTimer = setTimeout(flushErased, 250);
        });
    }
} else {
    if (ENABLE_DEBUG_LOGS) console.warn('[DownSort] downloads API not available at init; functionality limited.');
}

async function classify(item) {
    const url = item.finalUrl || item.url || '';
    let host = 'unknown';
    try { host = new URL(url).host.replace(/^www\./, ''); } catch { /* ignore */ }
    const filename = item.filename ? item.filename.split(/[/\\]/).pop() : item.filename || '';
    const dot = filename.lastIndexOf('.');
    const ext = dot > -1 ? filename.substring(dot + 1).toLowerCase() : '(none)';
    return { host, ext, filename };
}

async function rebuildIndex() {
    if (!downloadsApi || !downloadsApi.search) {
        console.warn('[DownSort] rebuildIndex skipped: downloads API unavailable');
        return;
    }
    try {
        const items = await downloadsApi.search({ orderBy: ['-startTime'], limit: MAX_ITEMS });
        const mapped = [];
        for (const it of items) {
            if (HIDE_INTERRUPTED && it.state === 'interrupted') continue;
            const c = await classify(it);
            mapped.push(toRecord(it, c));
        }
        await chrome.storage.local.set({ [INDEX_KEY]: mapped, [META_KEY]: { updated: Date.now() } });
        if (ENABLE_DEBUG_LOGS) console.log('[DownSort] Download index rebuilt', mapped.length);
    } catch (e) {
        if (ENABLE_DEBUG_LOGS) console.error('[DownSort] rebuildIndex error', e);
    }
}

function toRecord(raw, cls) {
    return {
        id: raw.id,
        url: raw.finalUrl || raw.url,
        filename: cls.filename,
        ext: cls.ext,
        host: cls.host,
        state: raw.state,
        danger: raw.danger,
        mime: raw.mime || '',
        fileSize: raw.fileSize || 0,
        startTime: raw.startTime,
        endTime: raw.endTime || null
    };
}

async function addOrUpdate(item) {
    try {
        const store = await chrome.storage.local.get([INDEX_KEY, META_KEY, APPLIED_RULE_MAP_KEY]);
        let arr = store[INDEX_KEY] || [];
        const appliedMap = store[APPLIED_RULE_MAP_KEY] || {};
        const cls = await classify(item);
        const rec = toRecord(item, cls);
        if (appliedMap[rec.id]) {
            rec.appliedRuleIndex = appliedMap[rec.id].ruleIndex;
        }
        const idx = arr.findIndex(r => r.id === rec.id);
        if (HIDE_INTERRUPTED && rec.state === 'interrupted') {
            if (idx !== -1) {
                arr.splice(idx, 1); // remove existing interrupted entry
                await chrome.storage.local.set({ [INDEX_KEY]: arr, [META_KEY]: { updated: Date.now() } });
                chrome.runtime.sendMessage({ type: 'downsort:index-updated', counts: { total: arr.length } }).catch(() => { });
            }
            return; // do not store interrupted
        }
        if (idx === -1) arr.unshift(rec); else arr[idx] = rec;
        if (arr.length > MAX_ITEMS) arr = arr.slice(0, MAX_ITEMS);
        await chrome.storage.local.set({ [INDEX_KEY]: arr, [META_KEY]: { updated: Date.now() } });
        // Optionally notify popup via runtime message
        chrome.runtime.sendMessage({ type: 'downsort:index-updated', counts: { total: arr.length } }).catch(() => { });
    } catch (e) {
        if (ENABLE_DEBUG_LOGS) console.error('[DownSort] addOrUpdate error', e);
    }
}

// Expose rebuild via message
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg && msg.type === 'downsort:rebuild') {
        rebuildIndex().then(() => sendResponse({ ok: true })).catch(err => sendResponse({ ok: false, error: String(err) }));
        return true; // async
    }
});

// ---------------- Rule-based Download Routing ----------------
let cachedRules = [];
loadRules();

chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[RULES_KEY]) {
        cachedRules = changes[RULES_KEY].newValue || [];
        if (sanitizeRuleTargets(cachedRules)) {
            chrome.storage.local.set({ [RULES_KEY]: cachedRules }).catch(() => { });
            if (ENABLE_DEBUG_LOGS) console.log('[DownSort] Rules updated (sanitized). Count:', cachedRules.length);
        } else {
            if (ENABLE_DEBUG_LOGS) console.log('[DownSort] Rules updated. Count:', cachedRules.length);
        }
    }
});

async function loadRules() {
    const data = await chrome.storage.local.get(RULES_KEY);
    cachedRules = data[RULES_KEY] || [];
    if (sanitizeRuleTargets(cachedRules)) {
        try { await chrome.storage.local.set({ [RULES_KEY]: cachedRules }); if (ENABLE_DEBUG_LOGS) console.log('[DownSort] Sanitized rule targets on load'); } catch { }
    }
}

function wildcardToRegex(pattern) {
    if (!pattern) return null;
    const esc = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
    return new RegExp('^' + esc + '$', 'i');
}

function matchFirstRule(rec) {
    for (let i = 0; i < cachedRules.length; i++) {
        const r = cachedRules[i];
        if (!r.enabled) continue;
        try {
            // Extension match if provided
            if (r.extPattern) {
                const reExt = r._extRe || (r._extRe = wildcardToRegex(r.extPattern.trim()));
                const lowerName = (rec.filename || '').toLowerCase();
                const parts = lowerName.split('.');
                const chain2 = parts.length > 2 ? parts.slice(-2).join('.') : null;
                const candidates = [rec.ext, '.' + rec.ext, lowerName];
                if (chain2) candidates.push(chain2);
                if (!candidates.some(c => reExt.test(c))) continue;
            }
            // URL match
            if (r.urlPattern) {
                const reUrl = r._urlRe || (r._urlRe = wildcardToRegex(r.urlPattern));
                if (!reUrl.test(rec.url)) continue;
            }
            return { rule: r, index: i };
        } catch (e) {
            if (ENABLE_DEBUG_LOGS) console.warn('[DownSort] Rule eval error', e);
        }
    }
    return null;
}

if (downloadsApi && downloadsApi.onDeterminingFilename) {
    if (ENABLE_DEBUG_LOGS) console.log('[DownSort] Attaching onDeterminingFilename listener');
    downloadsApi.onDeterminingFilename.addListener((item, suggest) => {
        const start = performance.now();
        if (ENABLE_DEBUG_LOGS) { try { console.log('[DownSort] onDeterminingFilename fired', { id: item.id, fname: item.filename }); } catch { } }
        // Use cached rules only for speed; if empty, schedule async load for next time
        if (!cachedRules.length) {
            loadRules(); // async fire-and-forget
            if (ENABLE_DEBUG_LOGS) console.log('[DownSort] No cached rules yet; skipping suggestion');
            return;
        }
        try {
            const cls = { host: (() => { try { return new URL(item.finalUrl || item.url).host.replace(/^www\./, ''); } catch { return 'unknown'; } })(), ext: (() => { const fn = (item.filename || '').split(/[\\/]/).pop() || ''; const d = fn.lastIndexOf('.'); return d > -1 ? fn.substring(d + 1).toLowerCase() : '(none)'; })(), filename: item.filename ? item.filename.split(/[\\/]/).pop() : (item.filename || '') };
            const rec = toRecord(item, cls);
            const match = matchFirstRule(rec);
            if (!match) {
                logRuleAttempt(item.id, rec, null, null, 'no-match');
                return;
            }
            const { rule, index } = match;
            const baseName = ensureBaseName(rec.filename, rec.url);
            const filename = computeSuggestedFilename(rule.targetSubpath, baseName);
            logRuleAttempt(item.id, rec, { index, rule }, filename, 'matched');
            // Persist quickly (fire-and-forget) applied rule mapping & suggestion
            chrome.storage.local.get([RULE_SUGGEST_KEY, APPLIED_RULE_MAP_KEY]).then(data => {
                const map = data[RULE_SUGGEST_KEY] || {}; map[item.id] = filename;
                const applied = data[APPLIED_RULE_MAP_KEY] || {}; applied[item.id] = { ruleIndex: index, ts: Date.now() };
                chrome.storage.local.set({ [RULE_SUGGEST_KEY]: map, [APPLIED_RULE_MAP_KEY]: applied });
            });
            try {
                suggest({ filename, conflictAction: rule.conflictAction || 'uniquify' });
                if (ENABLE_DEBUG_LOGS) console.log('[DownSort] suggest() invoked', { id: item.id, filename, dt: (performance.now() - start).toFixed(2) + 'ms' });
            } catch (e) {
                if (ENABLE_DEBUG_LOGS) console.warn('[DownSort] suggest failed', e);
                appendRuleLogNote(item.id, 'suggest-error', String(e), filename);
            }
        } catch (e) {
            if (ENABLE_DEBUG_LOGS) console.error('[DownSort] onDeterminingFilename sync error', e);
        }
    });
} else {
    if (ENABLE_DEBUG_LOGS) console.warn('[DownSort] onDeterminingFilename listener not attached: downloads API missing.');
}

// --------------- Rule Attempt Logging ---------------
async function logRuleAttempt(downloadId, rec, matchInfo, suggestedFilename, status) {
    if (!ENABLE_RULE_LOG_STORAGE) return; // disabled
    try {
        const store = await chrome.storage.local.get(RULE_LOG_KEY);
        const arr = store[RULE_LOG_KEY] || [];
        arr.unshift({ ts: Date.now(), id: downloadId, filename: rec.filename, ext: rec.ext, url: rec.url, host: rec.host, status, ruleIndex: matchInfo ? matchInfo.index : null, ruleSummary: matchInfo ? summarizeRuleForLog(matchInfo.rule) : null, suggested: suggestedFilename || null });
        if (arr.length > 400) arr.length = 400;
        await chrome.storage.local.set({ [RULE_LOG_KEY]: arr });
    } catch { /* ignore when disabled */ }
}

function summarizeRuleForLog(rule) {
    const parts = [];
    if (rule.extPattern) parts.push('ext:' + rule.extPattern);
    if (rule.urlPattern) parts.push(rule.urlPattern);
    if (rule.targetSubpath) parts.push('-> ' + rule.targetSubpath);
    return parts.join(' ');
}

// ---------- Helper functions for robust path suggestion ----------
function ensureBaseName(filename, url) {
    let name = filename || (url.split('/').pop() || 'file');
    // Strip any full path (should be only base already) and sanitize nulls
    name = name.split(/[/\\]/).pop();
    if (!name) name = 'file';
    return name;
}

function computeSuggestedFilename(targetSubpath, baseName) {
    if (!targetSubpath) return baseName;
    let raw = String(targetSubpath).trim();
    if (!raw) return baseName;
    const original = raw;
    let wasAbsolute = false;
    if (/^[A-Za-z]:[\\/]/.test(raw) || raw.startsWith('/')) {
        wasAbsolute = true;
        raw = raw.replace(/\\+/g, '/');
        const lower = raw.toLowerCase();
        const idx = lower.lastIndexOf('/downloads/');
        if (idx !== -1) {
            raw = raw.substring(idx + '/downloads/'.length);
        } else {
            // Strip leading drive or root slashes
            raw = raw.replace(/^[A-Za-z]:/, '').replace(/^\/+/, '');
        }
    }
    raw = raw.replace(/\\+/g, '/');
    const segments = raw.split('/').map(seg => seg.replace(/[<>:"|?*\\]/g, '_').trim()).filter(Boolean);
    if (!segments.length) {
        if (wasAbsolute) appendRuleLogNote('rule', 'trim-absolute-empty', original, baseName).catch(() => { });
        return baseName;
    }
    const rel = segments.join('/');
    if (wasAbsolute) appendRuleLogNote('rule', 'trim-absolute-to-relative', rel, original).catch(() => { });
    return rel + '/' + baseName;
}

async function appendRuleLogNote(downloadId, noteType, noteValue, aux) {
    if (!ENABLE_RULE_LOG_STORAGE) return;
    try {
        const store = await chrome.storage.local.get(RULE_LOG_KEY);
        const arr = store[RULE_LOG_KEY] || [];
        arr.unshift({ ts: Date.now(), id: downloadId, noteType, noteValue, aux });
        if (arr.length > 500) arr.length = 500;
        await chrome.storage.local.set({ [RULE_LOG_KEY]: arr });
    } catch { /* ignore */ }
}

function canonicalizeTargetSubpath(raw) {
    if (!raw) return '';
    let s = String(raw).trim();
    // Allow absolute paths (drive letter or leading /) untouched except basic cleanup
    if (/^[A-Za-z]:[\\/]/.test(s) || s.startsWith('/')) {
        // Normalize backslashes to forward slashes for internal handling; buildRelativePath will reassemble
        s = s.replace(/\\+/g, '/');
        // Collapse duplicate slashes (after drive prefix if present)
        if (/^[A-Za-z]:/.test(s)) {
            const drive = s.slice(0, 2); let rest = s.slice(2).replace(/\/+/g, '/');
            rest = rest.replace(/\/+/g, '/');
            return drive + rest;
        }
        return s.replace(/\/+/g, '/');
    }
    // Normalize slashes
    s = s.replace(/\\+/g, '/');
    // Strip leading drive letter (e.g. C:/ or D:/)
    s = s.replace(/^[A-Za-z]:\//, '');
    // Remove leading ./ or /
    s = s.replace(/^\/+/, '').replace(/^\.\//, '');
    // If user pasted a full path that includes Downloads, keep only the portion AFTER that segment
    const lower = s.toLowerCase();
    const dlIdx = lower.lastIndexOf('/downloads/');
    if (dlIdx !== -1) {
        const after = s.substring(dlIdx + '/downloads/'.length);
        s = after; // may become empty
    } else if (lower.endsWith('/downloads')) {
        s = ''; // path points exactly to downloads root
    }
    // Split and sanitize segments
    const segments = s.split('/').map(seg => seg.replace(/[<>:"|?*\\]/g, '_').trim()).filter(Boolean);
    return segments.join('/');
}

function sanitizeRuleTargets(rules) {
    let changed = false;
    for (const r of rules) {
        if (!r || !r.targetSubpath) continue;
        const orig = r.targetSubpath;
        if (/^[A-Za-z]:[\\/]/.test(orig) || orig.startsWith('/')) {
            // Leave absolute path as-is (but normalize slashes)
            const norm = orig.replace(/\\+/g, '/');
            if (norm !== orig) { r.targetSubpath = norm; changed = true; }
            continue;
        }
        const cleaned = canonicalizeTargetSubpath(orig);
        if (cleaned !== orig) {
            r.targetSubpath = cleaned;
            changed = true;
            appendRuleLogNote('rule', 'sanitize-target', cleaned, orig).catch(() => { });
        }
    }
    return changed;
}
