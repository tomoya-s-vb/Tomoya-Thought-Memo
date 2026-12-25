/* テンプレート・保存・削除・キー操作などの編集の動き */
/* ── New-note templates ──
   A template is simply a normal note filed under the built-in "テンプレ"
   entry (above 未分類 in the folder list) — so editing one is editing a note.
   The ＋ button lists them (plus a blank option); picking one creates a fresh
   note from its title/content/tags with {{日付}} etc. filled in. With no
   templates yet, ＋ goes straight to a blank note like before. */
function isTemplateName(f) { return (f.name || '').trim() === TEMPLATE_FOLDER_NAME; }
function isUrlsName(f) { return (f.name || '').trim() === URLS_FOLDER_NAME; }
function urlsFolders() { return folders.filter(isUrlsName); }
function isUrlsFolderId(id) { return !!id && urlsFolders().some(f => f.id === id); }
function primaryUrlsFolder() {
  return urlsFolders().sort((a, b) => (String(a.id) < String(b.id) ? -1 : 1))[0] || null;
}
let urlsFolderPromise = null;
function ensureUrlsFolder() {
  const existing = primaryUrlsFolder();
  if (existing) return Promise.resolve(existing.id);
  if (!urlsFolderPromise) {
    urlsFolderPromise = (async () => {
      try {
        await refreshFolders();
        const again = primaryUrlsFolder();
        if (again) return again.id;
        const { data, error } = await sb.from('folders').insert({ user_id: uid, name: URLS_FOLDER_NAME, sort_order: -3 }).select().single();
        if (error) throw error;
        folders.push(data);
        renderFolders();
        return data.id;
      } finally { urlsFolderPromise = null; }
    })();
  }
  return urlsFolderPromise;
}
function isDailyName(f) { return (f.name || '').trim() === DAILY_FOLDER_NAME; }
function dailyFolders() { return folders.filter(isDailyName); }
function isDailyFolderId(id) { return !!id && dailyFolders().some(f => f.id === id); }
function primaryDailyFolder() {
  return dailyFolders().sort((a, b) => (String(a.id) < String(b.id) ? -1 : 1))[0] || null;
}
let dailyFolderPromise = null;
function ensureDailyFolder() {
  const existing = primaryDailyFolder();
  if (existing) return Promise.resolve(existing.id);
  if (!dailyFolderPromise) {
    dailyFolderPromise = (async () => {
      try {
        await refreshFolders();
        const again = primaryDailyFolder();
        if (again) return again.id;
        const { data, error } = await sb.from('folders').insert({ user_id: uid, name: DAILY_FOLDER_NAME, sort_order: -2 }).select().single();
        if (error) throw error;
        folders.push(data);
        renderFolders();
        return data.id;
      } finally { dailyFolderPromise = null; }
    })();
  }
  return dailyFolderPromise;
}
/* Daily ordering: titles containing "M月D日" come first in calendar order
   (1月 → 12月, then by day); everything else follows, by name. */
function nameSortCompare(a, b) {
  return (a.title || '').localeCompare(b.title || '', 'ja', { numeric: true });
}
function dailySortCompare(a, b) {
  const key = n => {
    const m = (n.title || '').normalize('NFKC').match(/(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
    return m ? Number(m[1]) * 100 + Number(m[2]) : null;
  };
  const ka = key(a), kb = key(b);
  if (ka !== null && kb !== null && ka !== kb) return ka - kb;
  if (ka !== null && kb === null) return -1;
  if (ka === null && kb !== null) return 1;
  return (a.title || '').localeCompare(b.title || '', 'ja', { numeric: true });
}
function templateFolders() { return folders.filter(isTemplateName); }
function isTemplateFolderId(id) { return !!id && templateFolders().some(f => f.id === id); }
function userFolders() {
  return folders.filter(f => !isTemplateName(f) && !isDailyName(f) && !isUrlsName(f)).sort((a,b) => (a.sort_order ?? 0) - (b.sort_order ?? 0));
}
/* The one folder row new template notes get filed under. If two devices ever
   both created the row (first use at the same moment), every folder with this
   name still counts as テンプレ, and the smallest id is the one used from then on. */
function primaryTemplateFolder() {
  return templateFolders().sort((a, b) => (String(a.id) < String(b.id) ? -1 : 1))[0] || null;
}
let templateFolderPromise = null;
function ensureTemplateFolder() {
  const existing = primaryTemplateFolder();
  if (existing) return Promise.resolve(existing.id);
  if (!templateFolderPromise) {
    templateFolderPromise = (async () => {
      try {
        await refreshFolders(); // maybe another device already created it
        const again = primaryTemplateFolder();
        if (again) return again.id;
        const { data, error } = await sb.from('folders').insert({ user_id: uid, name: TEMPLATE_FOLDER_NAME, sort_order: -1 }).select().single();
        if (error) throw error;
        folders.push(data);
        renderFolders();
        return data.id;
      } finally { templateFolderPromise = null; }
    })();
  }
  return templateFolderPromise;
}
function getTemplates() {
  const ids = new Set(templateFolders().map(f => f.id));
  if (!ids.size) return [];
  return notes.filter(n => ids.has(n.folder_id))
    .sort(nameSortCompare);
}

/* {{日付}} -> 10月21日   {{年月日}} -> 2026年10月21日   {{曜日}} -> 水   {{時刻}} -> 09:05
   Anything else in {{ }} is left untouched. Only the NEW note is filled in;
   the template itself keeps its placeholders. */
function fillTemplatePlaceholders(text, d) {
  d = d || new Date();
  const vals = {
    '日付': (d.getMonth() + 1) + '月' + d.getDate() + '日',
    '年月日': d.getFullYear() + '年' + (d.getMonth() + 1) + '月' + d.getDate() + '日',
    '曜日': '日月火水木金土'[d.getDay()],
    '時刻': String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0')
  };
  return String(text || '').replace(/\{\{\s*(日付|年月日|曜日|時刻)\s*\}\}/g, (_, k) => vals[k]);
}

function onNewClick() {
  if (inTrash) return;
  const tpls = getTemplates();
  if (!tpls.length) { newNote(); return; }
  openTemplatePicker(tpls);
}

function openTemplatePicker(tpls) {
  const list = document.getElementById('tpl-list');
  list.innerHTML = '';
  const addItem = (title, sub, cls, onPick) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'tpl-item' + (cls ? ' ' + cls : '');
    const t = document.createElement('span'); t.className = 'tpl-item-title'; t.textContent = title;
    b.appendChild(t);
    if (sub) { const s = document.createElement('span'); s.className = 'tpl-item-sub'; s.textContent = sub; b.appendChild(s); }
    b.onclick = () => { closeTemplatePicker(); onPick(); };
    list.appendChild(b);
    return b;
  };
  const first = addItem('空白のメモ', '', 'blank', () => newNote());
  tpls.forEach(tpl => {
    const title = fillTemplatePlaceholders(tpl.title || '');
    const firstLine = fillTemplatePlaceholders((tpl.content || '').split('\n').find(l => l.trim()) || '');
    addItem(title || '(無題のテンプレ)', firstLine, '', () => createFromTemplate(tpl));
  });
  addItem('キャンセル', '', 'cancel', () => {});
  document.getElementById('tpl-bg').classList.add('show');
  placePopupNear(document.getElementById('tpl-panel'), document.getElementById('new-btn'), false);
  first.focus(); // Enter right away = plain blank note
}
function closeTemplatePicker() {
  document.getElementById('tpl-bg').classList.remove('show');
}
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && document.getElementById('tpl-bg').classList.contains('show')) closeTemplatePicker();
});

function createFromTemplate(tpl) {
  const now = new Date();
  // A note made while browsing テンプレ must not land back in it and turn into
  // another template; elsewhere it follows the current folder, as usual.
  const realFolder = activeFolder !== FOLDER_ALL && activeFolder !== FOLDER_UNFILED && activeFolder !== FOLDER_TEMPLATE && activeFolder !== FOLDER_DAILY && activeFolder !== FOLDER_URLS;
  newNote({
    title: fillTemplatePlaceholders(tpl.title || '', now),
    content: fillTemplatePlaceholders(tpl.content || '', now),
    theme: tpl.theme || [],
    folderId: realFolder ? activeFolder : ((activeFolder === FOLDER_DAILY || activeFolder === FOLDER_URLS) ? undefined : null)
  });
}

/* `init` (optional): { title, content, theme, folderId } to start from — used
   when creating from a template. Without it this is the plain blank new note. */
async function newNote(init) {
  const t = init || {};
  const title = t.title || '', content = t.content || '', theme = t.theme ? [...t.theme] : [];
  const id = crypto.randomUUID();
  const minOrder = notes.reduce((m,n) => Math.min(m, n.sort_order ?? 0), 0);
  let folderId;
  if (t.folderId !== undefined) folderId = t.folderId;
  else if (activeFolder === FOLDER_TEMPLATE) {
    // A blank note made while browsing テンプレ is a new template.
    try { folderId = await ensureTemplateFolder(); } catch(e) { folderId = null; }
  } else if (activeFolder === FOLDER_DAILY) {
    try { folderId = await ensureDailyFolder(); } catch(e) { folderId = null; }
  } else if (activeFolder === FOLDER_URLS) {
    try { folderId = await ensureUrlsFolder(); } catch(e) { folderId = null; }
  } else folderId = (activeFolder !== FOLDER_ALL && activeFolder !== FOLDER_UNFILED) ? activeFolder : null;
  const localNote = {
    id, user_id: uid, title, content, theme, pinned: false, folder_id: folderId,
    sort_order: minOrder - 1, updated_at: new Date().toISOString(),
    __pendingCreate: true
  };
  notes.unshift(localNote);
  renderThemes();
  renderGrid();
  openNote(id);
  // Always land in the title (caret at its end); Enter there moves on to the body.
  const titleEl = document.getElementById('e-title');
  titleEl.focus();
  titleEl.setSelectionRange(titleEl.value.length, titleEl.value.length);

  try {
    const { data, error } = await sb.from('notes').insert({
      id, user_id: uid, title, content, theme, last_writer_session: sessionId, pinned: false, folder_id: folderId,
      sort_order: localNote.sort_order, updated_at: localNote.updated_at
    }).select().single();
    if (error) throw error;
    const i = notes.findIndex(n => n.id === id);
    if (i >= 0) { delete notes[i].__pendingCreate; Object.assign(notes[i], data); }
    if (currentId === id) editBaseUpdatedAt = data.updated_at;
    clearPendingDraft(id); // the row now exists — any draft written in the meantime becomes a normal 'update' on the next edit
  } catch(e) {
    // Offline — queue this as a pending creation; flushPendingEdits() inserts it once back online.
    savePendingDraft(id, { type: 'create', title, content, theme, baseUpdatedAt: null, sort_order: localNote.sort_order, pinned: false, folder_id: folderId });
    renderGrid();
  }
}

/* On desktop, popups open right next to the button that triggered them (less
   mouse travel). On phone layouts they stay centred. The panel is taken out of
   the backdrop's flex centring with position:fixed. */
function placePopupNear(panel, anchor, alignRight) {
  panel.style.position = ''; panel.style.left = ''; panel.style.top = '';
  if (!anchor || isMobileLayout()) return;
  const r = anchor.getBoundingClientRect();
  if (!r.width && !r.height) return;
  panel.style.position = 'fixed';
  const pw = panel.offsetWidth, ph = panel.offsetHeight, m = 8, gap = 6;
  let left = alignRight ? r.right - pw : r.left;
  left = Math.max(m, Math.min(left, window.innerWidth - pw - m));
  let top = r.bottom + gap;
  if (top + ph > window.innerHeight - m) top = Math.max(m, r.top - ph - gap);
  if (top + ph > window.innerHeight - m) top = Math.max(m, window.innerHeight - ph - m);
  panel.style.left = left + 'px';
  panel.style.top = top + 'px';
}
function askDelete() {
  document.getElementById('dialog-bg').className = 'show';
  placePopupNear(document.getElementById('dialog'), document.getElementById('btn-del'), true);
  const ok = document.querySelector('#dialog .confirm'); if (ok) ok.focus(); // Enter = move to trash
}
function closeDialog() { document.getElementById('dialog-bg').className = ''; }

async function doDelete() {
  closeDialog();
  if (!currentId) return;
  const note = notes.find(n => n.id === currentId);
  if (!note) return;
  try {
    await sb.from('trash').insert({ user_id: uid, title: note.title || '', content: note.content || '', deleted_at: new Date().toISOString() });
    await sb.from('notes').delete().eq('id', currentId);
    notes = notes.filter(n => n.id !== currentId);
    currentId = null;
    closeEditor();
    renderThemes();
    renderGrid();
  } catch(e) { console.error('Delete error:', e); setStatus('削除エラー', 'err'); }
}

async function restoreNote() {
  if (!currentId) return;
  const note = trashList.find(n => n.id === currentId);
  if (!note) return;
  try {
    const minOrder = notes.reduce((m,n) => Math.min(m, n.sort_order ?? 0), 0);
    await sb.from('notes').insert({ user_id: uid, title: note.title, content: note.content, theme: [], last_writer_session: sessionId, sort_order: minOrder - 1, updated_at: new Date().toISOString() });
    await sb.from('trash').delete().eq('id', currentId);
    trashList = trashList.filter(n => n.id !== currentId);
    currentId = null;
    closeEditor();
    await refreshQuietly();
  } catch(e) { console.error(e); }
}

async function toggleTrash() {
  inTrash   = !inTrash;
  currentId = null;
  query     = '';
  activeTheme = null;
  activeFolder = FOLDER_ALL;
  document.getElementById('search-input').value    = '';
  document.getElementById('mob-search-input').value = '';
  document.getElementById('s-search-wrap').classList.remove('has-text');
  document.getElementById('mob-search-wrap').classList.remove('has-text');
  document.getElementById('s-label').textContent   = inTrash ? 'ゴミ箱' : 'Tomoya Memo';
  syncMobTitle();
  document.getElementById('new-btn').style.display = inTrash ? 'none' : 'flex';
  document.getElementById('mob-new-btn').style.display = inTrash ? 'none' : 'flex';
  document.getElementById('trash-btn').className   = inTrash ? 'hbtn on' : 'hbtn';
  document.getElementById('mob-trash-btn').className = inTrash ? 'hbtn on' : 'hbtn';
  document.getElementById('mob-search').style.display = inTrash ? 'none' : '';
  document.getElementById('mob-folder-row').style.display = inTrash ? 'none' : '';
  document.getElementById('mob-tags-row').style.display = inTrash ? 'none' : '';
  closeEditor();
  renderFolders();
  renderThemes();
  renderGrid();
  if (inTrash) {
    const { data, error } = await sb.from('trash').select('id,title,content,deleted_at,original_id').order('deleted_at', { ascending: false });
    if (!error) { trashList = data || []; if (inTrash) renderGrid(); }
  }
}

function onSearch(v) {
  query = v;
  const d = document.getElementById('search-input'), m = document.getElementById('mob-search-input');
  if (d && d.value !== v) d.value = v;
  if (m && m.value !== v) m.value = v;
  document.getElementById('s-search-wrap').classList.toggle('has-text', !!v);
  document.getElementById('mob-search-wrap').classList.toggle('has-text', !!v);
  renderGrid();
  if (currentId && !inTrash) { applyHighlights(); if (urlViewMode) renderUrlView(); }
}

function clearSearch() {
  onSearch('');
  (isMobileLayout() ? document.getElementById('mob-search-input') : document.getElementById('search-input')).focus();
}

function rel(iso) {
  if (!iso) return '';
  const d = new Date(iso), diff = Date.now() - d;
  if (diff < 60000)    return 'たった今';
  if (diff < 3600000)  return Math.floor(diff / 60000) + '分前';
  if (diff < 86400000) return Math.floor(diff / 3600000) + '時間前';
  return d.toLocaleDateString('ja-JP', { month: 'short', day: 'numeric' });
}
function setStatus(msg, cls) {
  const el = document.getElementById('e-status');
  el.textContent = msg;
  el.className   = cls || '';
}

document.getElementById('dialog-bg').addEventListener('click', e => {
  if (e.target === document.getElementById('dialog-bg')) closeDialog();
});
document.getElementById('links-bg').addEventListener('click', e => {
  if (e.target === document.getElementById('links-bg')) closeLinksPopup();
});
document.addEventListener('keydown', e => { if (e.key === 'Escape') { closeDialog(); closeLinksPopup(); } });

/* Keyboard shortcuts
   Alt+N       new note → ↑/↓ choose a template → Enter
   Alt+Delete  delete the open note → Enter to confirm
   (Alt rather than Ctrl: browsers reserve Ctrl+N for "new window".) */
document.addEventListener('keydown', e => {
  if (!uid || e.isComposing || e.keyCode === 229) return;
  const tplOpen = document.getElementById('tpl-bg').classList.contains('show');
  const dlgOpen = document.getElementById('dialog-bg').classList.contains('show');
  const k = e.key;
  if ((k === 'n' || k === 'N') && !e.shiftKey && e.altKey && !e.ctrlKey && !e.metaKey) {
    e.preventDefault();
    if (!tplOpen && !dlgOpen && !inTrash) onNewClick();
    return;
  }
  if (k === 'Delete' && e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
    e.preventDefault();
    if (!tplOpen && !dlgOpen && currentId && !inTrash) askDelete();
    return;
  }
  if (tplOpen && (k === 'ArrowDown' || k === 'ArrowUp')) {
    e.preventDefault();
    const items = [...document.querySelectorAll('#tpl-list .tpl-item')];
    if (!items.length) return;
    let i = items.indexOf(document.activeElement);
    i = k === 'ArrowDown' ? (i + 1) % items.length : (i <= 0 ? items.length - 1 : i - 1);
    items[i].focus();
    return;
  }
  if (dlgOpen && (k === 'ArrowLeft' || k === 'ArrowRight' || k === 'ArrowUp' || k === 'ArrowDown')) {
    e.preventDefault();
    const btns = [...document.querySelectorAll('#dialog .d-btns button')];
    let i = btns.indexOf(document.activeElement);
    const back = k === 'ArrowLeft' || k === 'ArrowUp';
    i = i < 0 ? btns.length - 1 : (i + (back ? -1 : 1) + btns.length) % btns.length;
    btns[i].focus();
    return;
  }
  if (dlgOpen && k === 'Enter' && !(document.activeElement && document.activeElement.tagName === 'BUTTON')) {
    e.preventDefault();
    doDelete();
  }
});

/* Ctrl/Cmd+C or +X with no selection acts on the whole current line, like
   many code editors — otherwise plain copy/cut only work on an explicit
   selection, which is easy to forget for a quick "grab this line" gesture.
   A paste immediately after one of these inserts as a new line before the
   cursor's line, rather than inline at the cursor — completing the "treat
   lines as the unit" workflow. Only applies right after our own line-copy/cut;
   a normal selection copy (from here or elsewhere) still pastes normally.
   Ctrl/Cmd+Shift+V always forces a normal inline paste for that one paste,
   without touching lastClipboardWasLineCopy — so a later plain Ctrl+V can
   still use the line-insert behavior for the same copied line elsewhere.
   Text is edited via execCommand('insertText', …) rather than assigning
   .value directly — a direct assignment wipes the textarea's native undo
   history, which is what broke Ctrl+Z after a line cut before this fix. */
let lastClipboardWasLineCopy = false;
let forceNormalPaste = false;

document.getElementById('e-input').addEventListener('keydown', async e => {
  const isCopy = (e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'c';
  const isCut  = (e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'x';
  const isPlainPaste = (e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'v';
  if (isPlainPaste) { forceNormalPaste = true; return; }
  if (!isCopy && !isCut) return;
  const el = e.target;
  if (el.selectionStart !== el.selectionEnd) { lastClipboardWasLineCopy = false; return; } // real selection — leave default behavior alone

  const val = el.value;
  const pos = el.selectionStart;
  const lineStart = val.lastIndexOf('\n', pos - 1) + 1;
  let lineEnd = val.indexOf('\n', pos);
  const hasTrailingNewline = lineEnd !== -1;
  if (!hasTrailingNewline) lineEnd = val.length;
  const lineText = val.slice(lineStart, lineEnd);

  e.preventDefault();
  try { await navigator.clipboard.writeText(lineText); lastClipboardWasLineCopy = true; }
  catch(err) { console.error('clipboard write failed', err); }

  if (isCut) {
    const removeEnd = hasTrailingNewline ? lineEnd + 1 : lineEnd;
    el.focus();
    el.setSelectionRange(lineStart, removeEnd);
    document.execCommand('insertText', false, ''); // deletes the selection while keeping undo history intact
    onEdit();
  }
});

document.getElementById('e-input').addEventListener('paste', e => {
  if (forceNormalPaste) { forceNormalPaste = false; return; } // Ctrl/Cmd+Shift+V — let the browser's normal paste happen
  if (!lastClipboardWasLineCopy) return; // not from our line-copy/cut — normal paste
  lastClipboardWasLineCopy = false; // only the very next paste is affected
  const text = (e.clipboardData || window.clipboardData).getData('text');
  if (!text) return;
  e.preventDefault();

  const el = e.target;
  const val = el.value;
  const pos = el.selectionStart;
  const lineStart = val.lastIndexOf('\n', pos - 1) + 1;
  const insertion = text.endsWith('\n') ? text : text + '\n';
  el.focus();
  el.setSelectionRange(lineStart, lineStart);
  document.execCommand('insertText', false, insertion); // keeps undo history intact
  onEdit();
});

/* Close the editor on a genuine backdrop click, but not when a text
   selection dragged from inside the editor happens to release on the
   backdrop — that's a text-select gesture, not a request to close. */
{
  const editorEl = document.getElementById('editor');
  let downOnBackdrop = false;
  editorEl.addEventListener('mousedown', e => { downOnBackdrop = (e.target === editorEl); });
  editorEl.addEventListener('click', e => {
    if (e.target === editorEl && downOnBackdrop) closeEditor();
    downOnBackdrop = false;
  });
}

/* iOS-style edge swipe: starting a touch within a thin strip at the very
   left of the screen and dragging right closes the editor, mirroring the
   system back-swipe gesture users already know. */
{
  const editorCard = document.getElementById('editor-card');
  const EDGE_ZONE = 24, MIN_DISTANCE = 80, MAX_VERTICAL_DRIFT = 60;
  let startX = null, startY = null, fromEdge = false;
  editorCard.addEventListener('touchstart', e => {
    if (!isMobileLayout() || e.touches.length !== 1) return;
    const t = e.touches[0];
    startX = t.clientX; startY = t.clientY;
    fromEdge = t.clientX <= EDGE_ZONE;
  }, { passive: true });
  editorCard.addEventListener('touchend', e => {
    if (!fromEdge || startX === null) { startX = null; return; }
    const t = e.changedTouches[0];
    const dx = t.clientX - startX;
    const dy = Math.abs(t.clientY - startY);
    if (dx > MIN_DISTANCE && dy < MAX_VERTICAL_DRIFT) closeEditor();
    startX = null; fromEdge = false;
  }, { passive: true });
}
