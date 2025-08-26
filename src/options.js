const PREF_KEY = 'downsort_prefs';
const RULES_KEY = 'downsort_rules';

async function loadPrefs() {
    const all = await chrome.storage.local.get(PREF_KEY);
    return all[PREF_KEY] || { autoRefresh: false };
}
async function savePrefs(p) {
    await chrome.storage.local.set({ [PREF_KEY]: p });
}

async function loadRules() {
    const all = await chrome.storage.local.get(RULES_KEY);
    return all[RULES_KEY] || [];
}
async function saveRules(rules) {
    await chrome.storage.local.set({ [RULES_KEY]: rules });
}

function ruleRow(rule, idx, rules) {
    const tr = document.createElement('tr');
    // Enabled
    const tdEnabled = document.createElement('td');
    const chk = document.createElement('input'); chk.type = 'checkbox'; chk.checked = !!rule.enabled; chk.addEventListener('change', () => { rule.enabled = chk.checked; saveRules(rules); });
    tdEnabled.appendChild(chk); tr.appendChild(tdEnabled);
    // Ext pattern
    const tdExt = document.createElement('td');
    const extIn = document.createElement('input'); extIn.type = 'text'; extIn.value = rule.extPattern || ''; extIn.placeholder = 'zip'; extIn.addEventListener('input', () => { rule.extPattern = extIn.value.trim(); saveRules(rules); });
    tdExt.appendChild(extIn); tr.appendChild(tdExt);
    // URL pattern
    const tdUrl = document.createElement('td');
    const urlIn = document.createElement('input'); urlIn.type = 'text'; urlIn.value = rule.urlPattern || ''; urlIn.placeholder = '*release*'; urlIn.addEventListener('input', () => { rule.urlPattern = urlIn.value.trim(); saveRules(rules); });
    tdUrl.appendChild(urlIn); tr.appendChild(tdUrl);
    // Target subfolder
    const tdTarget = document.createElement('td');
    const tgtIn = document.createElement('input'); tgtIn.type = 'text'; tgtIn.className = 'rule-target'; tgtIn.value = rule.targetSubpath || ''; tgtIn.placeholder = 'Software/zips'; tgtIn.addEventListener('input', () => { rule.targetSubpath = tgtIn.value.trim(); saveRules(rules); });
    // Auto-canonicalize absolute paths (strip drive + leading segments up to Downloads/)
    tgtIn.addEventListener('blur', () => {
        const before = tgtIn.value.trim();
        const canon = canonicalizeTargetSubpath(before);
        if (canon !== before) {
            tgtIn.value = canon;
            rule.targetSubpath = canon;
            saveRules(rules);
            tgtIn.title = 'Canonicalized from: ' + before;
        }
    });
    tdTarget.appendChild(tgtIn); tr.appendChild(tdTarget);
    // Conflict
    const tdConflict = document.createElement('td');
    const sel = document.createElement('select');
    ['uniquify', 'overwrite', 'prompt'].forEach(opt => { const o = document.createElement('option'); o.value = opt; o.textContent = opt; if ((rule.conflictAction || 'uniquify') === opt) o.selected = true; sel.appendChild(o); });
    sel.addEventListener('change', () => { rule.conflictAction = sel.value; saveRules(rules); });
    tdConflict.appendChild(sel); tr.appendChild(tdConflict);
    // Delete
    const tdDel = document.createElement('td');
    const delBtn = document.createElement('button'); delBtn.textContent = '✕'; delBtn.title = 'Remove rule'; delBtn.addEventListener('click', () => { rules.splice(idx, 1); saveRules(rules); renderRules(rules); });
    tdDel.appendChild(delBtn); tr.appendChild(tdDel);
    return tr;
}

function canonicalizeTargetSubpath(raw) {
    if (!raw) return '';
    let s = String(raw).trim();
    s = s.replace(/\\+/g, '/');
    s = s.replace(/^[A-Za-z]:\//, '');
    s = s.replace(/^\/+/, '').replace(/^\.\//, '');
    const lower = s.toLowerCase();
    const dlIdx = lower.lastIndexOf('/downloads/');
    if (dlIdx !== -1) {
        s = s.substring(dlIdx + '/downloads/'.length);
    } else if (lower.endsWith('/downloads')) {
        s = '';
    }
    const segments = s.split('/').map(seg => seg.replace(/[<>:"|?*\\]/g, '_').trim()).filter(Boolean);
    return segments.join('/');
}

function renderRules(rules) {
    const body = document.getElementById('rulesBody');
    body.innerHTML = '';
    rules.forEach((r, i) => body.appendChild(ruleRow(r, i, rules)));
}

async function init() {
    const rules = await loadRules();
    let activeFilter = '';
    const originalRules = rules; // reference kept as we mutate in place

    function applyFilter() {
        const q = activeFilter.trim().toLowerCase();
        if (!q) {
            renderRules(originalRules);
            document.getElementById('ruleFilterMeta').textContent = '';
            return;
        }
        const filtered = originalRules.filter(r => {
            return [r.extPattern, r.urlPattern, r.targetSubpath].some(v => (v || '').toLowerCase().includes(q));
        });
        renderRules(filtered);
        document.getElementById('ruleFilterMeta').textContent = `${filtered.length}/${originalRules.length}`;
    }

    renderRules(originalRules);
    const filterInput = document.getElementById('ruleFilterInput');
    const applyBtn = document.getElementById('ruleFilterApply');
    const clearBtn = document.getElementById('ruleFilterClear');
    applyBtn.addEventListener('click', () => {
        activeFilter = filterInput.value;
        applyFilter();
        clearBtn.style.display = activeFilter ? 'inline-block' : 'none';
    });
    filterInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { activeFilter = filterInput.value; applyFilter(); clearBtn.style.display = activeFilter ? 'inline-block' : 'none'; } });
    clearBtn.addEventListener('click', () => { activeFilter = ''; filterInput.value = ''; applyFilter(); clearBtn.style.display = 'none'; });
    document.getElementById('addRule').addEventListener('click', () => {
        rules.push({ enabled: true, extPattern: '', urlPattern: '', targetSubpath: '', conflictAction: 'uniquify' });
        saveRules(rules); renderRules(rules);
    });
}

document.addEventListener('DOMContentLoaded', init);
