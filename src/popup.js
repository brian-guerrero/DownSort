const INDEX_KEY = 'downsort_download_index';
const META_KEY = 'downsort_download_meta';
const RULES_KEY = 'downsort_rules';
const APPLIED_RULE_MAP_KEY = 'downsort_applied_rule_map';

async function fetchIndex() {
    const data = await chrome.storage.local.get([INDEX_KEY, META_KEY, RULES_KEY, APPLIED_RULE_MAP_KEY]);
    return {
        items: data[INDEX_KEY] || [],
        updated: (data[META_KEY] || {}).updated,
        rules: data[RULES_KEY] || [],
        applied: data[APPLIED_RULE_MAP_KEY] || {}
    };
}

function groupBy(items, keyFn) {
    return items.reduce((acc, it) => {
        const k = keyFn(it) || 'unknown';
        (acc[k] ||= []).push(it);
        return acc;
    }, {});
}

function humanSize(bytes) {
    if (!bytes) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0; let v = bytes;
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
    return v.toFixed(v >= 10 ? 0 : 1) + ' ' + units[i];
}

function render(groups, root, rules, appliedMap) {
    root.innerHTML = '';
    Object.entries(groups).sort((a, b) => a[0].localeCompare(b[0])).forEach(([gk, items]) => {
        const wrap = document.createElement('div');
        wrap.className = 'group';
        const h = document.createElement('h2');
        h.textContent = `${gk} (${items.length})`;
        wrap.appendChild(h);
        items.sort((a, b) => (b.startTime || '').localeCompare(a.startTime || ''));
        items.forEach(d => {
            const row = document.createElement('div');
            row.className = 'ext';
            const name = document.createElement('div');
            name.className = 'name';
            name.textContent = d.filename || d.url.split('/').pop();
            row.appendChild(name);
            const meta = document.createElement('div');
            meta.style.fontSize = '11px';
            meta.style.marginLeft = '4px';
            meta.textContent = `${d.ext} • ${humanSize(d.fileSize)} • ${d.state}`;
            row.appendChild(meta);
            const applied = appliedMap[d.id];
            if (applied && typeof applied.ruleIndex === 'number' && rules[applied.ruleIndex]) {
                const badge = document.createElement('span');
                badge.textContent = `R${applied.ruleIndex + 1}`;
                badge.title = `Rule ${applied.ruleIndex + 1}: ` + summarizeRule(rules[applied.ruleIndex]);
                badge.style.background = '#264d33';
                badge.style.color = '#b2f5ce';
                badge.style.fontSize = '10px';
                badge.style.padding = '2px 4px';
                badge.style.borderRadius = '4px';
                badge.style.marginLeft = '6px';
                row.appendChild(badge);
            }
            const openBtn = document.createElement('button');
            openBtn.textContent = 'Open';
            openBtn.addEventListener('click', () => {
                chrome.downloads.open(d.id);
            });
            row.appendChild(openBtn);
            const showBtn = document.createElement('button');
            showBtn.textContent = 'Show';
            showBtn.addEventListener('click', () => {
                chrome.downloads.show(d.id);
            });
            row.appendChild(showBtn);
            wrap.appendChild(row);
        });
        root.appendChild(wrap);
    });
}

function summarizeRule(r) {
    const parts = [];
    if (r.extPattern) parts.push('ext:' + r.extPattern);
    if (r.urlPattern) parts.push(r.urlPattern);
    if (r.targetSubpath) parts.push('-> ' + r.targetSubpath);
    return parts.join(' ');
}

function renderRulesPanel(rules) {
    const panel = document.getElementById('rulesPanel');
    if (!panel) return;
    if (!rules.length) { panel.innerHTML = '<div class="rules-empty">No rules defined.</div>'; return; }
    const ul = document.createElement('ul');
    ul.style.listStyle = 'none';
    ul.style.margin = '8px 8px 0';
    ul.style.padding = '0';
    rules.forEach((r, i) => {
        const li = document.createElement('li');
        li.style.fontSize = '11px';
        li.style.padding = '4px 6px';
        li.style.display = 'flex';
        li.style.gap = '6px';
        li.style.alignItems = 'center';
        li.style.background = r.enabled ? '#1d241d' : '#201c1c';
        li.style.border = '1px solid #262d26';
        li.style.borderRadius = '4px';
        li.style.marginBottom = '4px';
        const badge = document.createElement('span');
        badge.textContent = 'R' + (i + 1);
        badge.style.background = '#264d33';
        badge.style.color = '#b2f5ce';
        badge.style.fontSize = '10px';
        badge.style.padding = '2px 4px';
        badge.style.borderRadius = '4px';
        li.appendChild(badge);
        const txt = document.createElement('span');
        txt.textContent = summarizeRule(r) || '(empty)';
        txt.style.flex = '1';
        li.appendChild(txt);
        if (!r.enabled) {
            const off = document.createElement('span');
            off.textContent = 'off';
            off.style.fontSize = '10px'; off.style.opacity = '0.6';
            li.appendChild(off);
        }
        ul.appendChild(li);
    });
    panel.innerHTML = '';
    const heading = document.createElement('div');
    heading.textContent = 'Rules';
    heading.style.fontSize = '12px';
    heading.style.letterSpacing = '.5px';
    heading.style.margin = '8px 8px 4px';
    heading.style.textTransform = 'uppercase';
    heading.style.color = '#8ab4ff';
    panel.appendChild(heading);
    panel.appendChild(ul);
}

async function init() {
    const listEl = document.getElementById('list');
    const rulesPanel = document.getElementById('rulesPanel');
    const searchEl = document.getElementById('search');
    const groupModeEl = document.getElementById('groupMode');
    const metaEl = document.getElementById('meta');

    let { items, updated, rules, applied } = await fetchIndex();
    let ruleFilterIndex = null; // currently selected rule index filter
    if (!items.length) {
        // Ask background to rebuild
        chrome.runtime.sendMessage({ type: 'downsort:rebuild' });
        // Also fallback to direct search (needs permission)
        const raws = await chrome.downloads.search({ orderBy: ['-startTime'], limit: 200 });
        items = raws.map(r => ({
            id: r.id,
            url: r.finalUrl || r.url,
            filename: r.filename ? r.filename.split(/[/\\]/).pop() : '',
            ext: (r.filename || '').split('.').pop() || '(none)',
            host: (() => { try { return new URL(r.finalUrl || r.url).host.replace(/^www\./, ''); } catch { return 'unknown'; } })(),
            state: r.state,
            danger: r.danger,
            mime: r.mime || '',
            fileSize: r.fileSize || 0,
            startTime: r.startTime,
            endTime: r.endTime || null,
            appliedRuleIndex: (applied[r.id] || {}).ruleIndex
        }));
    }

    function applyRender() {
        const q = searchEl.value.trim().toLowerCase();
        let filtered = q ? items.filter(i => (i.filename || '').toLowerCase().includes(q) || i.host.includes(q) || i.ext.includes(q)) : items;
        if (ruleFilterIndex !== null) {
            filtered = filtered.filter(i => {
                const appliedEntry = applied[i.id];
                const idx = (appliedEntry && typeof appliedEntry.ruleIndex === 'number') ? appliedEntry.ruleIndex : i.appliedRuleIndex;
                return idx === ruleFilterIndex;
            });
        }
        const mode = groupModeEl.value;
        const grouped = groupBy(filtered, mode === 'ext' ? i => i.ext : mode === 'host' ? i => i.host : i => i.state);
        render(grouped, listEl, rules, applied);
        let meta = `${filtered.length} shown • Indexed ${updated ? new Date(updated).toLocaleTimeString() : ''}`;
        if (ruleFilterIndex !== null) meta += ` • Rule R${ruleFilterIndex + 1} filter`;
        metaEl.textContent = meta;
    }

    searchEl.addEventListener('input', applyRender);
    groupModeEl.addEventListener('change', applyRender);
    chrome.runtime.onMessage.addListener(msg => {
        if (msg && msg.type === 'downsort:index-updated') {
            fetchIndex().then(d => { items = d.items; updated = d.updated; rules = d.rules; applied = d.applied; renderRulesPanel(rules); applyRender(); });
        }
    });
    function attachRuleFilterHandlers() {
        const panel = document.getElementById('rulesPanel');
        if (!panel) return;
        panel.querySelectorAll('li[data-rule-index]').forEach(li => {
            li.addEventListener('click', () => {
                const idx = parseInt(li.getAttribute('data-rule-index'), 10);
                if (ruleFilterIndex === idx) {
                    ruleFilterIndex = null; // toggle off
                } else {
                    ruleFilterIndex = idx;
                }
                highlightSelectedRule();
                applyRender();
            });
        });
        // allow clicking badge on rows
        document.querySelectorAll('#list .ext span').forEach(span => {
            if (span.title && span.title.startsWith('Rule ')) {
                span.style.cursor = 'pointer';
                span.addEventListener('click', (e) => {
                    const match = span.title.match(/^Rule (\d+)/);
                    if (match) {
                        const idx = parseInt(match[1], 10) - 1;
                        ruleFilterIndex = (ruleFilterIndex === idx) ? null : idx;
                        highlightSelectedRule();
                        applyRender();
                        e.stopPropagation();
                    }
                });
            }
        });
    }

    function highlightSelectedRule() {
        const panel = document.getElementById('rulesPanel');
        if (!panel) return;
        panel.querySelectorAll('li[data-rule-index]').forEach(li => {
            const idx = parseInt(li.getAttribute('data-rule-index'), 10);
            if (idx === ruleFilterIndex) {
                li.classList.add('rule-selected');
            } else {
                li.classList.remove('rule-selected');
            }
        });
        // If filter active add a clear control
        let clearBtn = document.getElementById('ruleFilterClear');
        if (ruleFilterIndex !== null) {
            if (!clearBtn) {
                clearBtn = document.createElement('button');
                clearBtn.id = 'ruleFilterClear';
                clearBtn.textContent = 'Clear Rule Filter';
                clearBtn.style.margin = '4px 8px';
                clearBtn.style.fontSize = '11px';
                panel.appendChild(clearBtn);
                clearBtn.addEventListener('click', () => { ruleFilterIndex = null; highlightSelectedRule(); applyRender(); });
            }
        } else if (clearBtn) {
            clearBtn.remove();
        }
    }

    // Override renderRulesPanel to include data attributes & call handlers
    const originalRenderRulesPanel = renderRulesPanel;
    renderRulesPanel = function (rulesArg) {
        originalRenderRulesPanel(rulesArg);
        // add data-rule-index attributes
        const panel = document.getElementById('rulesPanel');
        if (panel) {
            panel.querySelectorAll('ul > li').forEach((li, idx) => { li.setAttribute('data-rule-index', String(idx)); });
        }
        highlightSelectedRule();
        attachRuleFilterHandlers();
    };

    renderRulesPanel(rules);
    applyRender();
}

document.addEventListener('DOMContentLoaded', init);
