// ========== ESTADO CENTRAL ==========
let rootData = [];
let expandedPaths = new Set();
let selectedPathKey = null;
let searchQuery = '';
let lastEditorValue = '';
let activeEditorLineIndex = -1;

// Estado de adição inline: { parentPath: Array<string|number>, isArray: boolean } | null
let pendingAdd = null;

// ========== ELEMENTOS DOM ==========
const sheetGridEl = document.getElementById('sheetGrid');
const sheetWrapperEl = document.getElementById('sheetWrapper');
const docCounterSpan = document.getElementById('docCounter');
const jsonEditorTextarea = document.getElementById('jsonEditorTextarea');
const jsonEditorHighlight = document.getElementById('jsonEditorHighlight');
const fileInput = document.getElementById('fileInput');
const loadFileBtn = document.getElementById('loadFileBtn');
const addSampleBtn = document.getElementById('addSampleBtn');
const clearAllBtn = document.getElementById('clearAllBtn');
const exportJsonBtn = document.getElementById('exportJsonBtn');
const copyJsonBtn = document.getElementById('copyJsonBtn');
const formatEditorBtn = document.getElementById('formatEditorBtn');
const validateEditorBtn = document.getElementById('validateEditorBtn');
const syncFromEditorBtn = document.getElementById('syncFromEditorBtn');
const editorValidationMessage = document.getElementById('editorValidationMessage');
const expandAllBtn = document.getElementById('expandAllBtn');
const collapseAllBtn = document.getElementById('collapseAllBtn');
const addRootItemBtn = document.getElementById('addRootItemBtn');
const gridSearchInput = document.getElementById('gridSearchInput');
const toastContainer = document.getElementById('toastContainer');

// ========== UTILITÁRIOS DE TIPO E CAMINHO ==========
function escapeHtml(unsafe) {
    return String(unsafe)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function highlightMatchHtml(text, query) {
    const raw = String(text);
    const q = (query || '').trim();
    if (!q) return escapeHtml(raw);

    const lowerRaw = raw.toLowerCase();
    const lowerQ = q.toLowerCase();
    let result = '';
    let pos = 0;

    while (pos < raw.length) {
        const idx = lowerRaw.indexOf(lowerQ, pos);
        if (idx === -1) {
            result += escapeHtml(raw.slice(pos));
            break;
        }
        result += escapeHtml(raw.slice(pos, idx));
        result += `<mark class="tg-mark">${escapeHtml(raw.slice(idx, idx + q.length))}</mark>`;
        pos = idx + q.length;
    }
    return result;
}

// ========== HIGHLIGHT DO EDITOR E CROSS-HIGHLIGHT ==========
const JSON_TOKEN_REGEX = /("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false)\b|\b(null)\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|[{}\[\],:]/g;

function tokenizeJsonLine(line) {
    let html = '';
    let lastIndex = 0;
    JSON_TOKEN_REGEX.lastIndex = 0;

    let match;
    while ((match = JSON_TOKEN_REGEX.exec(line)) !== null) {
        if (match.index > lastIndex) {
            html += escapeHtml(line.slice(lastIndex, match.index));
        }

        const full = match[0];
        if (match[1] !== undefined) {
            if (match[2] !== undefined) {
                html += `<span class="tok-key">${escapeHtml(match[1])}</span><span class="tok-punct">${escapeHtml(match[2])}</span>`;
            } else {
                html += `<span class="tok-string">${escapeHtml(match[1])}</span>`;
            }
        } else if (match[3] !== undefined) {
            html += `<span class="tok-boolean">${full}</span>`;
        } else if (match[4] !== undefined) {
            html += `<span class="tok-null">${full}</span>`;
        } else if (/^[{}\[\],:]$/.test(full)) {
            html += `<span class="tok-punct">${full}</span>`;
        } else {
            html += `<span class="tok-number">${full}</span>`;
        }

        lastIndex = JSON_TOKEN_REGEX.lastIndex;
    }

    if (lastIndex < line.length) {
        html += escapeHtml(line.slice(lastIndex));
    }
    return html;
}

function renderEditorHighlight() {
    if (!jsonEditorHighlight || !jsonEditorTextarea) return;
    const text = jsonEditorTextarea.value;
    const lines = text.split('\n');
    const html = lines
        .map((line, idx) => {
            const cls = idx === activeEditorLineIndex ? 'hl-line is-active' : 'hl-line';
            const content = line.length === 0 ? ' ' : tokenizeJsonLine(line);
            return `<span class="${cls}">${content}</span>`;
        })
        .join('\n');
    jsonEditorHighlight.innerHTML = html + '\n';
    syncEditorHighlightScroll();
}

function syncEditorHighlightScroll() {
    if (!jsonEditorHighlight || !jsonEditorTextarea) return;
    jsonEditorHighlight.scrollTop = jsonEditorTextarea.scrollTop;
    jsonEditorHighlight.scrollLeft = jsonEditorTextarea.scrollLeft;
}

// Localiza a linha exata (0-based) de um path no texto JSON formatado
function findEditorLineForPath(text, targetPath) {
    if (!targetPath || targetPath.length === 0) return -1;
    const targetKey = pathToKey(targetPath);
    const lines = text.split('\n');

    const stack = []; // { type: 'obj'|'arr', nextIndex: number }
    let inString = false;
    let escapeNext = false;
    let stringStart = -1;
    let line = 0;

    function currentPathWithKey(key) {
        const base = stack.slice(1).map(frame => frame.lastKey);
        return key !== undefined ? [...base, key] : base;
    }

    // Varredura simplificada e robusta orientada à estrutura JSON
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];

        if (ch === '\n') {
            line++;
            continue;
        }

        if (inString) {
            if (escapeNext) {
                escapeNext = false;
            } else if (ch === '\\') {
                escapeNext = true;
            } else if (ch === '"') {
                inString = false;
                const rawStr = text.slice(stringStart, i + 1);
                let parsedStr = '';
                try {
                    parsedStr = JSON.parse(rawStr);
                } catch {
                    parsedStr = text.slice(stringStart + 1, i);
                }

                // Se estamos dentro de um objeto esperando uma chave
                const top = stack[stack.length - 1];
                if (top && top.type === 'obj' && top.expectKey) {
                    top.lastKey = parsedStr;
                    top.expectKey = false;
                    const candidate = stack.map(frame => frame.lastKey);
                    if (pathToKey(candidate) === targetKey) {
                        return line;
                    }
                } else if (top && top.type === 'arr' && top.expectVal) {
                    top.lastKey = top.nextIndex++;
                    top.expectVal = false;
                    const candidate = stack.map(frame => frame.lastKey);
                    if (pathToKey(candidate) === targetKey) {
                        return line;
                    }
                }
            }
            continue;
        }

        if (ch === '"') {
            inString = true;
            stringStart = i;
            continue;
        }

        if (ch === '{') {
            const top = stack[stack.length - 1];
            if (top && top.type === 'arr' && top.expectVal) {
                top.lastKey = top.nextIndex++;
                top.expectVal = false;
                if (pathToKey(stack.map(f => f.lastKey)) === targetKey) return line;
            }
            stack.push({ type: 'obj', expectKey: true, lastKey: undefined });
        } else if (ch === '[') {
            const top = stack[stack.length - 1];
            if (top && top.type === 'arr' && top.expectVal) {
                top.lastKey = top.nextIndex++;
                top.expectVal = false;
                if (pathToKey(stack.map(f => f.lastKey)) === targetKey) return line;
            }
            stack.push({ type: 'arr', nextIndex: 0, expectVal: true, lastKey: undefined });
        } else if (ch === '}' || ch === ']') {
            stack.pop();
        } else if (ch === ',') {
            const top = stack[stack.length - 1];
            if (top) {
                if (top.type === 'obj') top.expectKey = true;
                else top.expectVal = true;
            }
        } else if (ch === ':') {
            // Valor do objeto vem logo após ':'
        } else if (!/\s/.test(ch)) {
            const top = stack[stack.length - 1];
            if (top && top.type === 'arr' && top.expectVal) {
                top.lastKey = top.nextIndex++;
                top.expectVal = false;
                if (pathToKey(stack.map(f => f.lastKey)) === targetKey) return line;
            }
        }
    }

    // Fallback: se não encontrou exatamente, retorna -1
    return line < lines.length ? -1 : -1;
}

function highlightEditorForPath(pathKey) {
    if (!jsonEditorTextarea || !pathKey) return;
    const path = keyToPath(pathKey);
    const lineIdx = findEditorLineForPath(jsonEditorTextarea.value, path);
    if (lineIdx === -1) {
        if (activeEditorLineIndex !== -1) {
            activeEditorLineIndex = -1;
            renderEditorHighlight();
        }
        return;
    }

    activeEditorLineIndex = lineIdx;
    renderEditorHighlight();

    // Rola o editor suavemente para mostrar a linha destacada sem roubar foco
    const computed = getComputedStyle(jsonEditorTextarea);
    const lineHeight = parseFloat(computed.lineHeight) || 21;
    const targetTop = Math.max(0, lineIdx * lineHeight - jsonEditorTextarea.clientHeight / 2 + lineHeight);
    jsonEditorTextarea.scrollTo({ top: targetTop, behavior: 'smooth' });
}

// Descobre o path JSON sob o cursor no editor (Editor -> Grade)
function findPathAtEditorOffset(text, targetOffset) {
    const stack = [];
    let inString = false;
    let escapeNext = false;
    let stringStart = -1;
    let bestPath = null;

    const recordIfReached = (pos) => {
        if (pos >= targetOffset && bestPath === null) {
            const path = stack.map(f => f.lastKey).filter(k => k !== undefined);
            if (path.length > 0) bestPath = path;
        }
    };

    for (let i = 0; i < text.length; i++) {
        const ch = text[i];

        if (inString) {
            if (escapeNext) {
                escapeNext = false;
            } else if (ch === '\\') {
                escapeNext = true;
            } else if (ch === '"') {
                inString = false;
                const rawStr = text.slice(stringStart, i + 1);
                let parsedStr = '';
                try {
                    parsedStr = JSON.parse(rawStr);
                } catch {
                    parsedStr = text.slice(stringStart + 1, i);
                }
                const top = stack[stack.length - 1];
                if (top && top.type === 'obj' && top.expectKey) {
                    top.lastKey = parsedStr;
                    top.expectKey = false;
                } else if (top && top.type === 'arr' && top.expectVal) {
                    top.lastKey = top.nextIndex++;
                    top.expectVal = false;
                }
                if (stringStart <= targetOffset && targetOffset <= i + 1) {
                    const path = stack.map(f => f.lastKey).filter(k => k !== undefined);
                    if (path.length > 0) return path;
                }
            }
            continue;
        }

        if (ch === '"') {
            inString = true;
            stringStart = i;
            continue;
        }

        if (ch === '{') {
            const top = stack[stack.length - 1];
            if (top && top.type === 'arr' && top.expectVal) {
                top.lastKey = top.nextIndex++;
                top.expectVal = false;
            }
            if (i >= targetOffset) {
                recordIfReached(i);
                break;
            }
            stack.push({ type: 'obj', expectKey: true, lastKey: undefined });
        } else if (ch === '[') {
            const top = stack[stack.length - 1];
            if (top && top.type === 'arr' && top.expectVal) {
                top.lastKey = top.nextIndex++;
                top.expectVal = false;
            }
            if (i >= targetOffset) {
                recordIfReached(i);
                break;
            }
            stack.push({ type: 'arr', nextIndex: 0, expectVal: true, lastKey: undefined });
        } else if (ch === '}' || ch === ']') {
            if (i >= targetOffset) {
                recordIfReached(i);
                break;
            }
            stack.pop();
        } else if (ch === ',') {
            if (i >= targetOffset) {
                recordIfReached(i);
                break;
            }
            const top = stack[stack.length - 1];
            if (top) {
                if (top.type === 'obj') top.expectKey = true;
                else top.expectVal = true;
            }
        } else if (ch === '\n' && i >= targetOffset) {
            recordIfReached(i);
            break;
        } else if (ch !== ':' && !/\s/.test(ch)) {
            const top = stack[stack.length - 1];
            if (top && top.type === 'arr' && top.expectVal) {
                top.lastKey = top.nextIndex++;
                top.expectVal = false;
            }
            if (i >= targetOffset) {
                recordIfReached(i);
                break;
            }
        }
    }

    return bestPath;
}

function highlightGridForEditorCursor() {
    if (!jsonEditorTextarea) return;
    const text = jsonEditorTextarea.value;
    const offset = jsonEditorTextarea.selectionStart;

    // Atualiza linha ativa no próprio overlay do editor
    const lineIdx = text.slice(0, offset).split('\n').length - 1;
    if (lineIdx !== activeEditorLineIndex) {
        activeEditorLineIndex = lineIdx;
        renderEditorHighlight();
    }

    const path = findPathAtEditorOffset(text, offset);
    if (!path || path.length === 0) return;

    // Só sincroniza se o path existir nos dados atuais
    if (getAtPath(path) === undefined) return;

    // Expande todos os ancestrais para garantir que a linha fique visível
    let expandedChanged = false;
    for (let i = 1; i < path.length; i++) {
        const ancestorKey = pathToKey(path.slice(0, i));
        if (!expandedPaths.has(ancestorKey)) {
            expandedPaths.add(ancestorKey);
            expandedChanged = true;
        }
    }

    const targetKey = pathToKey(path);
    selectedPathKey = targetKey;

    if (expandedChanged) {
        renderGrid();
    } else {
        sheetGridEl.querySelectorAll('.tg-row.selected, .tg-row.cross-highlight').forEach(r => {
            r.classList.remove('selected', 'cross-highlight');
        });
    }

    const row = Array.from(sheetGridEl.querySelectorAll('.tg-row')).find(r => r.dataset.path === targetKey);
    if (row) {
        row.classList.add('selected', 'cross-highlight');
        row.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
}

function getValueType(val) {
    if (val === null) return 'null';
    if (Array.isArray(val)) return 'arr';
    const t = typeof val;
    if (t === 'object') return 'obj';
    if (t === 'number') return 'num';
    if (t === 'boolean') return 'bool';
    return 'str';
}

function isContainer(val) {
    return val !== null && typeof val === 'object';
}

function pathToKey(path) {
    return JSON.stringify(path);
}

function keyToPath(key) {
    try {
        const parsed = JSON.parse(key);
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}

function getAtPath(path) {
    let curr = rootData;
    for (let i = 0; i < path.length; i++) {
        if (curr === null || typeof curr !== 'object') return undefined;
        curr = curr[path[i]];
    }
    return curr;
}

function setAtPath(path, value) {
    if (path.length === 0) {
        rootData = value;
        return true;
    }
    const parent = getAtPath(path.slice(0, -1));
    if (parent === null || typeof parent !== 'object') return false;
    const key = path[path.length - 1];
    parent[key] = value;
    return true;
}

function deleteAtPath(path) {
    if (path.length === 0) return false;
    const parent = getAtPath(path.slice(0, -1));
    if (parent === null || typeof parent !== 'object') return false;
    const key = path[path.length - 1];
    if (Array.isArray(parent)) {
        parent.splice(Number(key), 1);
    } else {
        delete parent[key];
    }
    return true;
}

function renameKeyAtPath(path, newKey) {
    if (path.length === 0 || !newKey) return false;
    const parent = getAtPath(path.slice(0, -1));
    if (!parent || Array.isArray(parent) || typeof parent !== 'object') return false;
    const oldKey = path[path.length - 1];
    if (oldKey === newKey) return false;
    if (Object.prototype.hasOwnProperty.call(parent, newKey)) {
        showToast(`A chave "${newKey}" já existe.`, 'error');
        return false;
    }

    // Preserva a ordem das chaves ao renomear
    const rebuilt = {};
    Object.keys(parent).forEach(k => {
        if (k === oldKey) {
            rebuilt[newKey] = parent[oldKey];
        } else {
            rebuilt[k] = parent[k];
        }
    });
    const parentPath = path.slice(0, -1);
    if (parentPath.length === 0) {
        rootData = rebuilt;
    } else {
        setAtPath(parentPath, rebuilt);
    }

    // Atualiza expandedPaths para o novo caminho
    const oldPrefix = pathToKey(path).slice(0, -1);
    const newPrefix = pathToKey([...parentPath, newKey]).slice(0, -1);
    const updatedExpanded = new Set();
    expandedPaths.forEach(p => {
        if (p === pathToKey(path)) {
            updatedExpanded.add(pathToKey([...parentPath, newKey]));
        } else if (p.startsWith(oldPrefix + ',')) {
            updatedExpanded.add(newPrefix + p.slice(oldPrefix.length));
        } else {
            updatedExpanded.add(p);
        }
    });
    expandedPaths = updatedExpanded;
    selectedPathKey = pathToKey([...parentPath, newKey]);
    return true;
}

function convertValueToType(currentVal, targetType) {
    const currentType = getValueType(currentVal);
    if (currentType === targetType) return currentVal;

    switch (targetType) {
        case 'str':
            if (currentVal === null) return '';
            if (isContainer(currentVal)) return JSON.stringify(currentVal);
            return String(currentVal);
        case 'num': {
            const n = Number(currentVal);
            return Number.isFinite(n) ? n : 0;
        }
        case 'bool':
            if (typeof currentVal === 'string') {
                return currentVal.toLowerCase() === 'true' || currentVal === '1';
            }
            return Boolean(currentVal);
        case 'null':
            return null;
        case 'obj':
            return {};
        case 'arr':
            return [];
        default:
            return currentVal;
    }
}

function getPreviewLabel(val) {
    if (Array.isArray(val)) {
        const count = val.length;
        return `[ ${count} ${count === 1 ? 'item' : 'itens'} ]`;
    }
    if (val && typeof val === 'object') {
        const keys = Object.keys(val);
        if (keys.length === 0) return '{ }';
        // Sugere uma prévia legível usando campos comuns (nome, id, title, etc.)
        const previewKey = ['nome', 'name', 'title', 'titulo', 'id', 'email', 'cidade'].find(
            k => Object.prototype.hasOwnProperty.call(val, k) && !isContainer(val[k]) && val[k] !== null && val[k] !== ''
        );
        const countLabel = `${keys.length} ${keys.length === 1 ? 'chave' : 'chaves'}`;
        if (previewKey) {
            return `{ ${countLabel} } · ${previewKey}: ${String(val[previewKey])}`;
        }
        return `{ ${countLabel} }`;
    }
    return '';
}

function showToast(message, type = 'info') {
    if (!toastContainer) return;
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    toast.textContent = message;
    toastContainer.appendChild(toast);
    setTimeout(() => {
        toast.remove();
    }, 2600);
}

// ========== FILTRO / BUSCA ==========
function computeSearchVisibility(data, query) {
    const q = query.trim().toLowerCase();
    if (!q) return null;

    const visiblePaths = new Set();
    const matchedPaths = new Set();

    function walk(node, path) {
        const keyLabel = path.length > 0 ? String(path[path.length - 1]) : '';
        const keyMatches = keyLabel.toLowerCase().includes(q);
        let valueMatches = false;

        if (!isContainer(node)) {
            valueMatches = String(node).toLowerCase().includes(q);
        }

        let childMatched = false;
        if (isContainer(node)) {
            const keys = Array.isArray(node) ? node.map((_, i) => i) : Object.keys(node);
            keys.forEach(k => {
                if (walk(node[k], [...path, k])) {
                    childMatched = true;
                }
            });
        }

        const isMatch = keyMatches || valueMatches;
        const pKey = pathToKey(path);
        if (isMatch) matchedPaths.add(pKey);
        if (isMatch || childMatched) {
            visiblePaths.add(pKey);
            return true;
        }
        return false;
    }

    if (Array.isArray(data)) {
        data.forEach((item, idx) => walk(item, [idx]));
    } else if (data && typeof data === 'object') {
        Object.keys(data).forEach(k => walk(data[k], [k]));
    }

    return { visiblePaths, matchedPaths };
}

// ========== RENDERIZAÇÃO DO TREE-GRID ==========
function updateCounter() {
    if (Array.isArray(rootData)) {
        const count = rootData.length;
        docCounterSpan.textContent = `📄 ${count} ${count === 1 ? 'item' : 'itens'}`;
    } else if (rootData && typeof rootData === 'object') {
        const count = Object.keys(rootData).length;
        docCounterSpan.textContent = `📄 1 objeto (${count} ${count === 1 ? 'chave' : 'chaves'})`;
    } else {
        docCounterSpan.textContent = '📄 0 itens';
    }
}

function renderGuides(depth) {
    if (depth <= 0) return '';
    let html = '<div class="tg-guides" aria-hidden="true">';
    for (let i = 0; i < depth; i++) {
        html += '<span class="tg-guide"></span>';
    }
    html += '</div>';
    return html;
}

function renderValueCell(val, pathKey, type, isExpanded) {
    if (type === 'obj' || type === 'arr') {
        const preview = escapeHtml(getPreviewLabel(val));
        const hint = isExpanded
            ? `<span class="tg-val-summary" data-action="toggle" data-path="${escapeHtml(pathKey)}">${preview}</span>`
            : `<span class="tg-val-summary" data-action="toggle" data-path="${escapeHtml(pathKey)}"><strong>${preview}</strong></span>`;
        return hint;
    }

    if (type === 'bool') {
        return `<button type="button" class="tg-bool-toggle ${val ? 'is-true' : 'is-false'}" data-action="toggle-bool" data-path="${escapeHtml(pathKey)}" title="Clique para alternar">${val ? 'true' : 'false'}</button>`;
    }

    if (type === 'null') {
        return `<span class="tg-val-display editable tg-val-null" data-action="edit-val" data-path="${escapeHtml(pathKey)}" title="Clique para editar ou altere o tipo">null</span>`;
    }

    if (type === 'num') {
        return `<span class="tg-val-display editable tg-val-number" data-action="edit-val" data-path="${escapeHtml(pathKey)}" title="Clique para editar">${highlightMatchHtml(val, searchQuery)}</span>`;
    }

    // string
    if (val === '') {
        return `<span class="tg-val-display editable tg-val-empty-hint" data-action="edit-val" data-path="${escapeHtml(pathKey)}" title="Clique para editar">"" (vazio)</span>`;
    }
    return `<span class="tg-val-display editable tg-val-string" data-action="edit-val" data-path="${escapeHtml(pathKey)}" title="Clique para editar"><span class="tg-quote">"</span>${highlightMatchHtml(val, searchQuery)}<span class="tg-quote">"</span></span>`;
}

function renderTypeSelect(type, pathKey) {
    const options = [
        { val: 'str', label: 'str' },
        { val: 'num', label: 'num' },
        { val: 'bool', label: 'bool' },
        { val: 'null', label: 'null' },
        { val: 'obj', label: 'obj' },
        { val: 'arr', label: 'arr' }
    ];
    return `<select class="tg-type-select type-${type}" data-action="change-type" data-path="${escapeHtml(pathKey)}" aria-label="Tipo do valor">${options
        .map(opt => `<option value="${opt.val}"${opt.val === type ? ' selected' : ''}>${opt.label}</option>`)
        .join('')}</select>`;
}

function renderAddInlineRow(parentPath, isArray, depth) {
    const parentKey = escapeHtml(pathToKey(parentPath));
    return `
        <div class="tg-row tg-add-row" style="--depth:${depth}" data-add-parent="${parentKey}">
            <div class="tg-cell tg-cell-key">
                ${renderGuides(depth)}
                <span class="tg-toggle-spacer"></span>
                ${
                    isArray
                        ? `<span class="tg-key-label is-index">[novo]</span>`
                        : `<input type="text" class="tg-inline-input" id="tgAddKeyInput" placeholder="nova chave" aria-label="Nome da chave">`
                }
            </div>
            <div class="tg-cell tg-cell-val">
                <input type="text" class="tg-inline-input" id="tgAddValInput" placeholder="valor (ex: texto, 42, true, {}, [])" aria-label="Valor inicial">
                <button type="button" class="tg-add-confirm" data-action="confirm-add" title="Adicionar (Enter)">✓</button>
                <button type="button" class="tg-add-cancel" data-action="cancel-add" title="Cancelar (Esc)">✕</button>
            </div>
            <div class="tg-cell tg-cell-type"></div>
            <div class="tg-cell tg-cell-actions"></div>
        </div>
    `;
}

function renderGrid() {
    const prevScrollTop = sheetWrapperEl ? sheetWrapperEl.scrollTop : 0;
    const prevScrollLeft = sheetWrapperEl ? sheetWrapperEl.scrollLeft : 0;

    updateCounter();

    const isRootArray = Array.isArray(rootData);
    const isRootObj = rootData && typeof rootData === 'object' && !isRootArray;
    const topKeys = isRootArray ? rootData.map((_, i) => i) : isRootObj ? Object.keys(rootData) : [];

    if (topKeys.length === 0) {
        let emptyHtml = '';
        if (pendingAdd && pendingAdd.parentPath.length === 0) {
            emptyHtml = renderAddInlineRow([], isRootArray, 0);
        } else {
            emptyHtml = `
                <div class="tg-empty-state">
                    <p>Nenhum dado para exibir.</p>
                    <button type="button" class="btn btn-small btn-primary" data-action="load-sample">➕ Carregar exemplo</button>
                </div>
            `;
        }
        sheetGridEl.innerHTML = emptyHtml;
        return;
    }

    const filterInfo = computeSearchVisibility(rootData, searchQuery);
    const rowsHtml = [];

    function renderNode(val, path, depth, isParentArray) {
        const pKey = pathToKey(path);
        if (filterInfo && !filterInfo.visiblePaths.has(pKey)) {
            return;
        }

        const type = getValueType(val);
        const container = type === 'obj' || type === 'arr';
        const isExpanded = container && (expandedPaths.has(pKey) || Boolean(filterInfo));
        const isSelected = selectedPathKey === pKey;
        const isMatch = filterInfo && filterInfo.matchedPaths.has(pKey);
        const isRoot = depth === 0;
        const keyLabel = isParentArray ? `[${path[path.length - 1]}]` : String(path[path.length - 1]);
        const escKey = escapeHtml(pKey);

        const rowClasses = ['tg-row'];
        if (isRoot) rowClasses.push('is-root');
        if (isSelected) rowClasses.push('selected');
        if (isMatch) rowClasses.push('search-match');

        const toggleHtml = container
            ? `<button type="button" class="tg-toggle${isExpanded ? ' expanded' : ''}" data-action="toggle" data-path="${escKey}" aria-label="${isExpanded ? 'Recolher' : 'Expandir'}" aria-expanded="${isExpanded}">▶</button>`
            : `<span class="tg-toggle-spacer"></span>`;

        const keyClasses = ['tg-key-label'];
        if (isParentArray) keyClasses.push('is-index');
        if (isRoot) keyClasses.push('is-root-key');

        const keyHtml = `<span class="${keyClasses.join(' ')}" ${
            isParentArray ? '' : `data-action="edit-key" data-path="${escKey}" title="Duplo clique para renomear"`
        }>${highlightMatchHtml(keyLabel, searchQuery)}</span>`;

        const braceHint = container
            ? `<span class="tg-brace-hint">${type === 'obj' ? (isExpanded ? '{' : '{}') : (isExpanded ? '[' : '[]')}</span>`
            : '';

        const addBtnHtml = container
            ? `<button type="button" class="tg-action-btn add" data-action="start-add" data-path="${escKey}" title="${type === 'arr' ? 'Adicionar item' : 'Adicionar chave'}">+</button>`
            : '';

        rowsHtml.push(`
            <div class="${rowClasses.join(' ')}" style="--depth:${depth}" role="row" data-path="${escKey}">
                <div class="tg-cell tg-cell-key" role="gridcell">
                    ${renderGuides(depth)}
                    ${toggleHtml}
                    ${keyHtml}
                    ${braceHint}
                </div>
                <div class="tg-cell tg-cell-val" role="gridcell">
                    ${renderValueCell(val, pKey, type, isExpanded)}
                </div>
                <div class="tg-cell tg-cell-type" role="gridcell">
                    ${renderTypeSelect(type, pKey)}
                </div>
                <div class="tg-cell tg-cell-actions" role="gridcell">
                    ${addBtnHtml}
                    <button type="button" class="tg-action-btn delete" data-action="delete" data-path="${escKey}" title="Remover">×</button>
                </div>
            </div>
        `);

        if (container && isExpanded) {
            const childIsArray = type === 'arr';
            const childKeys = childIsArray ? val.map((_, i) => i) : Object.keys(val);
            childKeys.forEach(k => {
                renderNode(val[k], [...path, k], depth + 1, childIsArray);
            });
            if (pendingAdd && pathToKey(pendingAdd.parentPath) === pKey) {
                rowsHtml.push(renderAddInlineRow(pendingAdd.parentPath, pendingAdd.isArray, depth + 1));
            }
        }
    }

    topKeys.forEach(k => renderNode(rootData[k], [k], 0, isRootArray));

    if (pendingAdd && pendingAdd.parentPath.length === 0) {
        rowsHtml.push(renderAddInlineRow([], isRootArray, 0));
    }

    if (rowsHtml.length === 0 && searchQuery.trim()) {
        sheetGridEl.innerHTML = `
            <div class="tg-empty-state">
                <p>Nenhum resultado para "<strong>${escapeHtml(searchQuery)}</strong>".</p>
            </div>
        `;
    } else {
        sheetGridEl.innerHTML = rowsHtml.join('');
    }

    if (sheetWrapperEl) {
        sheetWrapperEl.scrollTop = prevScrollTop;
        sheetWrapperEl.scrollLeft = prevScrollLeft;
    }

    // Foca automaticamente o input da linha de adição recém-criada
    if (pendingAdd) {
        const focusEl = document.getElementById('tgAddKeyInput') || document.getElementById('tgAddValInput');
        if (focusEl) focusEl.focus();
    }
}

// ========== EDIÇÃO INLINE ==========
function parseInputForType(raw, type) {
    if (type === 'num') {
        const trimmed = raw.trim();
        if (trimmed === '') return 0;
        const n = Number(trimmed);
        return Number.isFinite(n) ? n : NaN;
    }
    if (type === 'bool') {
        return raw.trim().toLowerCase() === 'true';
    }
    if (type === 'null') {
        if (raw.trim() === '' || raw.trim() === 'null') return null;
        return parseSmartValue(raw);
    }
    return raw;
}

function parseSmartValue(raw) {
    const trimmed = raw.trim();
    if (trimmed === 'null') return null;
    if (trimmed === 'true') return true;
    if (trimmed === 'false') return false;
    if (trimmed === '{}') return {};
    if (trimmed === '[]') return [];
    if (trimmed !== '' && !Number.isNaN(Number(trimmed))) return Number(trimmed);
    if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
        try {
            return JSON.parse(trimmed);
        } catch {
            return raw;
        }
    }
    return raw;
}

function startInlineValueEdit(targetEl, pathKey) {
    const path = keyToPath(pathKey);
    const val = getAtPath(path);
    const type = getValueType(val);
    if (type === 'obj' || type === 'arr' || type === 'bool') return;

    const valCell = targetEl.closest('.tg-cell-val');
    if (!valCell || valCell.querySelector('.tg-inline-input')) return;

    const input = document.createElement('input');
    input.className = 'tg-inline-input';
    input.type = type === 'num' ? 'number' : 'text';
    if (type === 'num') input.step = 'any';
    input.value = val === null ? '' : String(val);
    input.placeholder = type === 'null' ? 'Digite novo valor (ou null)' : '';

    valCell.innerHTML = '';
    valCell.appendChild(input);
    input.focus();
    input.select();

    let finished = false;
    const finish = (commit) => {
        if (finished) return;
        finished = true;
        if (commit) {
            const parsed = parseInputForType(input.value, type);
            if (type === 'num' && Number.isNaN(parsed)) {
                showToast('Número inválido.', 'error');
            } else {
                setAtPath(path, parsed);
                syncGridToEditor();
            }
        }
        renderGrid();
    };

    input.addEventListener('keydown', e => {
        if (e.key === 'Enter') {
            e.preventDefault();
            finish(true);
        } else if (e.key === 'Escape') {
            e.preventDefault();
            finish(false);
        }
    });

    input.addEventListener('blur', () => finish(true));
}

function startInlineKeyEdit(targetEl, pathKey) {
    const path = keyToPath(pathKey);
    if (path.length === 0) return;
    const parent = getAtPath(path.slice(0, -1));
    if (!parent || Array.isArray(parent)) return;

    const oldKey = String(path[path.length - 1]);
    const input = document.createElement('input');
    input.className = 'tg-inline-input';
    input.type = 'text';
    input.value = oldKey;
    input.style.maxWidth = '180px';

    targetEl.replaceWith(input);
    input.focus();
    input.select();

    let finished = false;
    const finish = (commit) => {
        if (finished) return;
        finished = true;
        if (commit) {
            const nextKey = input.value.trim();
            if (nextKey && nextKey !== oldKey) {
                if (renameKeyAtPath(path, nextKey)) {
                    syncGridToEditor();
                }
            }
        }
        renderGrid();
    };

    input.addEventListener('keydown', e => {
        if (e.key === 'Enter') {
            e.preventDefault();
            finish(true);
        } else if (e.key === 'Escape') {
            e.preventDefault();
            finish(false);
        }
    });

    input.addEventListener('blur', () => finish(true));
}

function confirmPendingAdd() {
    if (!pendingAdd) return;
    const { parentPath, isArray } = pendingAdd;
    const keyInput = document.getElementById('tgAddKeyInput');
    const valInput = document.getElementById('tgAddValInput');
    const rawVal = valInput ? valInput.value : '';
    const parsedVal = rawVal.trim() === '' ? '' : parseSmartValue(rawVal);

    const parent = parentPath.length === 0 ? rootData : getAtPath(parentPath);
    if (!parent || typeof parent !== 'object') {
        pendingAdd = null;
        renderGrid();
        return;
    }

    if (isArray) {
        parent.push(parsedVal);
        const newIdx = parent.length - 1;
        selectedPathKey = pathToKey([...parentPath, newIdx]);
        if (isContainer(parsedVal)) expandedPaths.add(selectedPathKey);
    } else {
        const newKey = keyInput ? keyInput.value.trim() : '';
        if (!newKey) {
            showToast('Informe o nome da chave.', 'error');
            if (keyInput) keyInput.focus();
            return;
        }
        if (Object.prototype.hasOwnProperty.call(parent, newKey)) {
            showToast(`A chave "${newKey}" já existe.`, 'error');
            if (keyInput) keyInput.focus();
            return;
        }
        parent[newKey] = parsedVal;
        selectedPathKey = pathToKey([...parentPath, newKey]);
        if (isContainer(parsedVal)) expandedPaths.add(selectedPathKey);
    }

    pendingAdd = null;
    syncGridToEditor();
    renderGrid();
}

// ========== SINCRONIZAÇÃO & DADOS ==========
function syncGridToEditor() {
    const serialized = JSON.stringify(rootData, null, 2);
    jsonEditorTextarea.value = serialized;
    lastEditorValue = serialized;
    renderEditorHighlight();
}

function expandFirstLevel(data) {
    expandedPaths.clear();
    if (Array.isArray(data)) {
        if (data.length > 0 && isContainer(data[0])) {
            expandedPaths.add(pathToKey([0]));
        }
    } else if (data && typeof data === 'object') {
        Object.keys(data).forEach(k => {
            if (isContainer(data[k])) {
                expandedPaths.add(pathToKey([k]));
            }
        });
    }
}

function setRootData(newData, { preserveExpanded = false, syncEditor = true } = {}) {
    rootData = newData;
    pendingAdd = null;

    if (!preserveExpanded) {
        expandFirstLevel(rootData);
        selectedPathKey = null;
    }

    if (syncEditor) {
        syncGridToEditor();
    }
    renderGrid();
}

function expandAllNodes() {
    function walk(node, path) {
        if (!isContainer(node)) return;
        if (path.length > 0) expandedPaths.add(pathToKey(path));
        const keys = Array.isArray(node) ? node.map((_, i) => i) : Object.keys(node);
        keys.forEach(k => walk(node[k], [...path, k]));
    }
    walk(rootData, []);
    renderGrid();
}

function collapseAllNodes() {
    expandedPaths.clear();
    renderGrid();
}

async function onLoadFiles(files) {
    if (!files || files.length === 0) return;
    const objetos = await extrairJsonsDeArquivos(files);
    if (objetos.length > 0) {
        const data = objetos.length === 1 ? objetos[0] : objetos;
        setRootData(data, { preserveExpanded: false, syncEditor: true });
        showToast(`${objetos.length} arquivo(s)/objeto(s) carregado(s)!`, 'success');
    } else {
        showToast('Nenhum JSON válido encontrado.', 'error');
    }
    fileInput.value = '';
}

function carregarExemplo() {
    const exemplo = [
        {
            nome: 'Maria Silva',
            idade: 28,
            ativo: true,
            salario: null,
            endereco: {
                cidade: 'São Paulo',
                uf: 'SP',
                coordenadas: {
                    lat: -23.5505,
                    lng: -46.6333
                }
            },
            contato: {
                email: 'maria@email.com',
                telefone: '11999999999'
            },
            tags: ['dev', 'design', 'ux']
        },
        {
            nome: 'João Souza',
            idade: 34,
            ativo: false,
            altura: 1.82,
            endereco: {
                cidade: 'Rio de Janeiro',
                uf: 'RJ'
            },
            habilidades: ['JavaScript', 'SQL']
        }
    ];
    setRootData(exemplo, { preserveExpanded: false, syncEditor: true });
}

function limparGrid() {
    setRootData([], { preserveExpanded: false, syncEditor: true });
    showToast('Grade limpa.', 'info');
}

function exportarJson() {
    const dataStr = JSON.stringify(rootData, null, 2);
    const blob = new Blob([dataStr], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `gradejson_${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('JSON exportado!', 'success');
}

// ========== FUNÇÕES DO EDITOR ==========
let msgTimeout = null;
function mostrarMensagemEditor(mensagem, tipo) {
    editorValidationMessage.textContent = mensagem;
    editorValidationMessage.className = `validation-message ${tipo}`;
    clearTimeout(msgTimeout);
    msgTimeout = setTimeout(() => {
        editorValidationMessage.className = 'validation-message';
    }, 3200);
}

function formatarEditorJson() {
    try {
        const texto = jsonEditorTextarea.value.trim();
        if (!texto) return;
        const parsed = JSON.parse(texto);
        const formatted = JSON.stringify(parsed, null, 2);
        jsonEditorTextarea.value = formatted;
        lastEditorValue = formatted;
        renderEditorHighlight();
        mostrarMensagemEditor('✅ JSON formatado!', 'success');
    } catch (e) {
        mostrarMensagemEditor(`❌ Erro: ${e.message}`, 'error');
    }
}

function validarEditorJson(silent = false) {
    try {
        const texto = jsonEditorTextarea.value.trim();
        if (!texto) {
            if (!silent) mostrarMensagemEditor('❌ Insira um JSON', 'error');
            return null;
        }
        const parsed = JSON.parse(texto);
        if (!silent) {
            const info = Array.isArray(parsed)
                ? `${parsed.length} item(ns)`
                : typeof parsed === 'object' && parsed !== null
                ? `objeto com ${Object.keys(parsed).length} chave(s)`
                : typeof parsed;
            mostrarMensagemEditor(`✅ Válido! (${info})`, 'success');
        }
        return parsed;
    } catch (e) {
        mostrarMensagemEditor(`❌ Erro: ${e.message}`, 'error');
        return null;
    }
}

function sincronizarDoEditor() {
    const parsed = validarEditorJson(false);
    if (parsed !== null) {
        lastEditorValue = jsonEditorTextarea.value;
        setRootData(parsed, { preserveExpanded: true, syncEditor: false });
    }
}

// ========== TEMA ==========
function initTheme() {
    const savedTheme = localStorage.getItem('gradeJsonTheme') || 'system';
    setTheme(savedTheme, false);

    document.querySelectorAll('.theme-dropdown-content a').forEach(link => {
        link.addEventListener('click', handleThemeClick);
    });

    setupDropdownBehavior();
}

function handleThemeClick(e) {
    e.preventDefault();
    e.stopPropagation();
    setTheme(e.currentTarget.dataset.theme, true);
    const dropdown = document.getElementById('themeDropdown');
    const themeBtn = document.getElementById('themeBtn');
    if (dropdown) dropdown.style.display = 'none';
    if (themeBtn) themeBtn.setAttribute('aria-expanded', 'false');
}

function setTheme(theme, save = true) {
    document.querySelectorAll('.theme-dropdown-content a').forEach(link => {
        link.classList.toggle('active', link.dataset.theme === theme);
    });

    if (theme === 'system') {
        document.documentElement.removeAttribute('data-theme');
    } else {
        document.documentElement.setAttribute('data-theme', theme);
    }

    if (save) {
        localStorage.setItem('gradeJsonTheme', theme);
    }
}

function setupDropdownBehavior() {
    const themeBtn = document.getElementById('themeBtn');
    const dropdown = document.getElementById('themeDropdown');
    if (!themeBtn || !dropdown) return;

    function positionDropdown() {
        const rect = themeBtn.getBoundingClientRect();
        dropdown.style.position = 'fixed';
        dropdown.style.right = 'auto';
        dropdown.style.left = Math.max(8, rect.right - dropdown.offsetWidth) + 'px';
        dropdown.style.top = rect.bottom + 6 + 'px';
    }

    function showDropdown() {
        dropdown.style.display = 'block';
        positionDropdown();
        themeBtn.setAttribute('aria-expanded', 'true');
    }

    function hideDropdown() {
        dropdown.style.display = 'none';
        themeBtn.setAttribute('aria-expanded', 'false');
    }

    themeBtn.addEventListener('click', e => {
        e.stopPropagation();
        if (dropdown.style.display === 'block') hideDropdown();
        else showDropdown();
    });

    document.addEventListener('click', e => {
        if (!themeBtn.contains(e.target) && !dropdown.contains(e.target)) {
            hideDropdown();
        }
    });

    document.addEventListener('keydown', e => {
        if (e.key === 'Escape') hideDropdown();
    });

    window.addEventListener('resize', () => {
        if (dropdown.style.display === 'block') positionDropdown();
    });
}

// ========== SPLITTER ==========
function initSplitter() {
    const splitter = document.querySelector('.splitter.vertical');
    const editorPanel = document.querySelector('.editor-panel');
    if (!splitter || !editorPanel) return;

    let dragging = false;
    let startX = 0;
    let startW = 0;

    splitter.addEventListener('mousedown', e => {
        dragging = true;
        startX = e.clientX;
        startW = editorPanel.offsetWidth;
        document.body.style.cursor = 'col-resize';
        e.preventDefault();
    });

    document.addEventListener('mousemove', e => {
        if (!dragging) return;
        const parentW = editorPanel.parentElement.offsetWidth || 900;
        const nextW = Math.max(220, Math.min(parentW - 320, startW + (e.clientX - startX)));
        editorPanel.style.flex = `0 0 ${nextW}px`;
    });

    document.addEventListener('mouseup', () => {
        if (!dragging) return;
        dragging = false;
        document.body.style.cursor = '';
    });
}

// ========== EVENTOS DO TREE-GRID ==========
function attachGridEvents() {
    sheetGridEl.addEventListener('click', e => {
        const actionEl = e.target.closest('[data-action]');
        const row = e.target.closest('.tg-row');

        if (row && row.dataset.path) {
            selectedPathKey = row.dataset.path;
            sheetGridEl.querySelectorAll('.tg-row.selected, .tg-row.cross-highlight').forEach(r => {
                r.classList.remove('selected', 'cross-highlight');
            });
            row.classList.add('selected');
            highlightEditorForPath(row.dataset.path);
        }

        if (!actionEl) return;
        const action = actionEl.dataset.action;
        const pathKey = actionEl.dataset.path;

        if (action === 'load-sample') {
            carregarExemplo();
            return;
        }

        if (action === 'confirm-add') {
            confirmPendingAdd();
            return;
        }

        if (action === 'cancel-add') {
            pendingAdd = null;
            renderGrid();
            return;
        }

        if (!pathKey) return;

        if (action === 'toggle') {
            if (expandedPaths.has(pathKey)) {
                expandedPaths.delete(pathKey);
            } else {
                expandedPaths.add(pathKey);
            }
            renderGrid();
            return;
        }

        if (action === 'toggle-bool') {
            const path = keyToPath(pathKey);
            const current = getAtPath(path);
            setAtPath(path, !current);
            syncGridToEditor();
            renderGrid();
            return;
        }

        if (action === 'edit-val') {
            startInlineValueEdit(actionEl, pathKey);
            return;
        }

        if (action === 'start-add') {
            const path = keyToPath(pathKey);
            const target = getAtPath(path);
            if (!isContainer(target)) return;
            expandedPaths.add(pathKey);
            pendingAdd = { parentPath: path, isArray: Array.isArray(target) };
            renderGrid();
            return;
        }

        if (action === 'delete') {
            const path = keyToPath(pathKey);
            if (deleteAtPath(path)) {
                expandedPaths.delete(pathKey);
                if (selectedPathKey === pathKey) selectedPathKey = null;
                syncGridToEditor();
                renderGrid();
                showToast('Item removido.', 'info');
            }
        }
    });

    sheetGridEl.addEventListener('dblclick', e => {
        const keyEl = e.target.closest('[data-action="edit-key"]');
        if (keyEl && keyEl.dataset.path) {
            e.preventDefault();
            startInlineKeyEdit(keyEl, keyEl.dataset.path);
        }
    });

    sheetGridEl.addEventListener('change', e => {
        const sel = e.target.closest('[data-action="change-type"]');
        if (!sel || !sel.dataset.path) return;
        const pathKey = sel.dataset.path;
        const path = keyToPath(pathKey);
        const current = getAtPath(path);
        const converted = convertValueToType(current, sel.value);
        setAtPath(path, converted);
        if (isContainer(converted)) expandedPaths.add(pathKey);
        else expandedPaths.delete(pathKey);
        syncGridToEditor();
        renderGrid();
    });

    sheetGridEl.addEventListener('keydown', e => {
        if (!pendingAdd) return;
        if (e.target.id === 'tgAddKeyInput' || e.target.id === 'tgAddValInput') {
            if (e.key === 'Enter') {
                e.preventDefault();
                confirmPendingAdd();
            } else if (e.key === 'Escape') {
                e.preventDefault();
                pendingAdd = null;
                renderGrid();
            }
        }
    });
}

// ========== TUTORIAL ==========
function showTutorial() {
    const steps = [
        {
            selector: '#gridSearchInput',
            text: 'Filtre chaves ou valores em tempo real na árvore JSON.'
        },
        {
            selector: '#expandAllBtn',
            text: 'Use Expandir/Recolher para navegar rapidamente por estruturas aninhadas.'
        },
        {
            selector: '#addRootItemBtn',
            text: 'Adicione itens na raiz, ou clique no "+" em qualquer objeto/array. Clique nos valores para editar e no tipo para converter.'
        },
        {
            selector: '#exportJsonBtn',
            text: 'Exporte ou copie o JSON sincronizado quando terminar.'
        }
    ];

    let current = 0;
    let toast = null;
    let blockOverlay = null;

    function cleanup() {
        if (toast) toast.remove();
        if (blockOverlay) blockOverlay.remove();
    }

    function showStep(idx) {
        cleanup();
        const step = steps[idx];
        const el = document.querySelector(step.selector);
        if (!el) return;

        blockOverlay = document.createElement('div');
        blockOverlay.className = 'tutorial-block-overlay';
        document.body.appendChild(blockOverlay);

        const rect = el.getBoundingClientRect();
        toast = document.createElement('div');
        toast.className = 'tutorial-toast';

        let toastTop = rect.bottom + 14;
        let toastLeft = rect.left;
        let arrowClass = '';
        if (toastTop + 120 > window.innerHeight) {
            toastTop = Math.max(12, rect.top - 110);
            arrowClass = ' tutorial-toast-arrow-down';
        }
        if (toastLeft + 340 > window.innerWidth) {
            toastLeft = Math.max(12, window.innerWidth - 356);
        }

        toast.style.top = `${toastTop}px`;
        toast.style.left = `${toastLeft}px`;
        toast.innerHTML = `<div class="tutorial-toast-arrow${arrowClass}"></div>${step.text}<small>Passo ${idx + 1} de ${steps.length} · Clique para ${idx < steps.length - 1 ? 'avançar' : 'fechar'}</small>`;
        document.body.appendChild(toast);

        blockOverlay.onclick = toast.onclick = () => {
            if (current < steps.length - 1) {
                current++;
                showStep(current);
            } else {
                cleanup();
            }
        };
    }

    showStep(current);
}

// ========== INICIALIZAÇÃO ==========
function init() {
    loadFileBtn.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', e => onLoadFiles(e.target.files));
    addSampleBtn.addEventListener('click', carregarExemplo);
    clearAllBtn.addEventListener('click', limparGrid);
    exportJsonBtn.addEventListener('click', exportarJson);

    copyJsonBtn.addEventListener('click', async () => {
        try {
            await navigator.clipboard.writeText(JSON.stringify(rootData, null, 2));
            showToast('JSON copiado para a área de transferência!', 'success');
        } catch {
            showToast('Não foi possível copiar automaticamente.', 'error');
        }
    });

    formatEditorBtn.addEventListener('click', formatarEditorJson);
    validateEditorBtn.addEventListener('click', () => validarEditorJson(false));
    syncFromEditorBtn.addEventListener('click', sincronizarDoEditor);

    expandAllBtn.addEventListener('click', expandAllNodes);
    collapseAllBtn.addEventListener('click', collapseAllNodes);
    addRootItemBtn.addEventListener('click', () => {
        if (!isContainer(rootData)) {
            rootData = [];
        }
        pendingAdd = { parentPath: [], isArray: Array.isArray(rootData) };
        renderGrid();
    });

    gridSearchInput.addEventListener('input', e => {
        searchQuery = e.target.value;
        renderGrid();
    });

    jsonEditorTextarea.addEventListener('input', () => {
        renderEditorHighlight();
    });

    jsonEditorTextarea.addEventListener('scroll', syncEditorHighlightScroll);

    jsonEditorTextarea.addEventListener('click', () => {
        highlightGridForEditorCursor();
    });

    jsonEditorTextarea.addEventListener('keyup', e => {
        if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown'].includes(e.key)) {
            highlightGridForEditorCursor();
        }
    });

    jsonEditorTextarea.addEventListener('blur', () => {
        const current = jsonEditorTextarea.value;
        if (current !== lastEditorValue) {
            const parsed = validarEditorJson(true);
            if (parsed !== null) {
                lastEditorValue = current;
                setRootData(parsed, { preserveExpanded: true, syncEditor: false });
            }
        }
    });

    document.body.addEventListener('dragover', e => e.preventDefault());
    document.body.addEventListener('drop', async e => {
        e.preventDefault();
        if (e.dataTransfer.files.length) {
            await onLoadFiles(e.dataTransfer.files);
        }
    });

    const tutorialBtn = document.getElementById('tutorialBtn');
    if (tutorialBtn) {
        tutorialBtn.addEventListener('click', showTutorial);
    }

    initTheme();
    initSplitter();
    attachGridEvents();
    carregarExemplo();
}

document.addEventListener('DOMContentLoaded', init);
