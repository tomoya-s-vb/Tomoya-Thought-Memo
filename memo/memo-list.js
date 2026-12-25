/* タグ・フォルダ・一覧・スワイプとドラッグの操作 */
/* ── Tag filter (uses the "theme" data field) ── */
let tagSortMode = 'alpha';
let tagOrder = [];
let tagDragId = null;

function setTagSortMode(mode, persist = true) {
  tagSortMode = mode;
  document.getElementById('tag-sort-alpha').className  = mode === 'alpha'  ? 'tinybtn active' : 'tinybtn';
  document.getElementById('tag-sort-manual').className = mode === 'manual' ? 'tinybtn active' : 'tinybtn';
  const mb = document.getElementById('mob-tag-sort-btn');
  if (mb) { mb.textContent = mode === 'alpha' ? 'abc' : '↕'; mb.className = 'tinybtn' + (mode === 'manual' ? ' active' : ''); }
  renderThemes();
  if (persist) saveSettings({ tag_sort_mode: mode });
}
function cycleTagSortMode() { setTagSortMode(tagSortMode === 'alpha' ? 'manual' : 'alpha'); }

function renderThemes() {
  const all = new Set();
  notes.forEach(n => (n.theme || []).forEach(t => all.add(t)));
  const containers = [document.getElementById('theme-list'), document.getElementById('mob-theme-list')];

  let ordered;
  if (tagSortMode === 'alpha') {
    ordered = [...all].sort();
  } else {
    // manual: stored order first, then any new tags not yet placed
    ordered = tagOrder.filter(t => all.has(t)).concat([...all].filter(t => !tagOrder.includes(t)));
    if (JSON.stringify(ordered) !== JSON.stringify(tagOrder)) {
      tagOrder = ordered;
      saveSettings({ tag_order: tagOrder });
    }
  }

  containers.forEach(el => {
    if (!el) return;
    el.innerHTML = '';
    if (!all.size) { el.innerHTML = '<span style="font-size:11px;color:var(--text3);padding:2px 4px;">まだタグがありません</span>'; return; }
    ordered.forEach(t => el.appendChild(buildTagChip(t)));
  });
}

/* Tag chips still use the browser's native HTML5 drag-and-drop (desktop only)
   for manual reordering — unlike note cards, which needed the custom pointer
   system in "Drag to reorder" below to support touch. This is a simpler,
   lower-stakes reorder (no server round trip, just a locally-stored order),
   so it hasn't been worth rebuilding on the same touch-friendly system. */
function buildTagChip(t) {
  const chip = document.createElement('div');
  chip.className = 'theme-chip' + (activeTheme === t ? ' active' : '');
  chip.textContent = t;
  chip.onclick = () => {
    activeTheme = activeTheme === t ? null : t;
    renderThemes();
    renderGrid();
    autoOpenFirstForFilter();
  };
  if (tagSortMode === 'manual') {
    chip.draggable = true;
    chip.addEventListener('dragstart', () => { tagDragId = t; chip.classList.add('dragging'); });
    chip.addEventListener('dragend',   () => { chip.classList.remove('dragging'); document.querySelectorAll('.theme-chip.drop-target').forEach(c=>c.classList.remove('drop-target')); });
    chip.addEventListener('dragover',  e => { e.preventDefault(); chip.classList.add('drop-target'); });
    chip.addEventListener('dragleave', () => { chip.classList.remove('drop-target'); });
    chip.addEventListener('drop', e => {
      e.preventDefault(); chip.classList.remove('drop-target');
      if (tagDragId && tagDragId !== t) {
        const from = tagOrder.indexOf(tagDragId), to = tagOrder.indexOf(t);
        if (from >= 0 && to >= 0) {
          tagOrder.splice(to, 0, tagOrder.splice(from, 1)[0]);
          saveSettings({ tag_order: tagOrder });
          renderThemes();
        }
      }
      tagDragId = null;
    });
  }
  return chip;
}

/* ── Folders ──
   Unlike tags (many-per-note, stored on the note itself), a folder is one-per-note
   and lives in its own table so it can have its own name/order/identity. Desktop
   gets full management (rename/reorder/delete) in the sidebar; mobile gets
   select-to-filter and drag-to-assign only, via simpler chips — the same scope
   split already used for tag manual-reordering (PC-only), for the same reason:
   these are fiddlier interactions that don't translate well to a small touch screen. */
async function refreshFolders() {
  try {
    const { data, error } = await sb.from('folders').select('*').order('sort_order', { ascending: true });
    if (error) throw error;
    folders = data || [];
    renderFolders();
  } catch(e) { console.error('load folders failed', e); }
}

let foldersRealtimeWired = false;
function wireFoldersRealtime() {
  if (foldersRealtimeWired) return;
  foldersRealtimeWired = true;
  sb.channel('folders-changes')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'folders' }, () => refreshFolders())
    .subscribe();
}

function selectFolder(id) {
  activeFolder = (id === FOLDER_ALL) ? FOLDER_ALL : (activeFolder === id ? FOLDER_ALL : id);
  renderFolders();
  renderGrid();
  autoOpenFirstForFilter();
}

function renderFolders() {
  const sorted = userFolders();

  const desktop = document.getElementById('folder-list');
  desktop.innerHTML = '';
  desktop.appendChild(buildFolderRow({ id: FOLDER_DAILY, name: DAILY_FOLDER_NAME }, true));
  desktop.appendChild(buildFolderRow({ id: FOLDER_URLS, name: URLS_FOLDER_NAME }, true));
  sorted.forEach((f, i) => desktop.appendChild(buildFolderRow(f, false, i === 0, i === sorted.length - 1)));
  desktop.appendChild(buildFolderRow({ id: FOLDER_TEMPLATE, name: TEMPLATE_FOLDER_NAME }, true));
  desktop.appendChild(buildFolderRow({ id: FOLDER_UNFILED, name: '未分類' }, true));
  desktop.appendChild(buildFolderRow({ id: FOLDER_ALL, name: 'すべて' }, true));

  const mobile = document.getElementById('mob-folder-list');
  mobile.innerHTML = '';
  mobile.appendChild(buildFolderChip({ id: FOLDER_DAILY, name: DAILY_FOLDER_NAME }));
  mobile.appendChild(buildFolderChip({ id: FOLDER_URLS, name: URLS_FOLDER_NAME }));
  sorted.forEach(f => mobile.appendChild(buildFolderChip(f)));
  mobile.appendChild(buildFolderChip({ id: FOLDER_TEMPLATE, name: TEMPLATE_FOLDER_NAME }));
  mobile.appendChild(buildFolderChip({ id: FOLDER_UNFILED, name: '未分類' }));
  mobile.appendChild(buildFolderChip({ id: FOLDER_ALL, name: 'すべて' }));

  if (currentId && !inTrash) {
    const n = notes.find(x => x.id === currentId);
    if (n) renderFolderSelect(n.folder_id || null);
  }
}

/* Folder picker inside the editor — lets you file the open note without
   having to drag its card in the grid. */
function renderFolderSelect(currentFolderId) {
  const sel = document.getElementById('e-folder-select');
  sel.innerHTML = '';
  const unfiled = document.createElement('option');
  unfiled.value = '';
  unfiled.textContent = '未分類';
  sel.appendChild(unfiled);
  const dailyOpt = document.createElement('option');
  dailyOpt.value = FOLDER_DAILY;
  dailyOpt.textContent = DAILY_FOLDER_NAME;
  sel.appendChild(dailyOpt);
  const urlsOpt = document.createElement('option');
  urlsOpt.value = FOLDER_URLS;
  urlsOpt.textContent = URLS_FOLDER_NAME;
  sel.appendChild(urlsOpt);
  userFolders().forEach(f => {
    const opt = document.createElement('option');
    opt.value = f.id;
    opt.textContent = f.name;
    sel.appendChild(opt);
  });
  const tplOpt = document.createElement('option');
  tplOpt.value = FOLDER_TEMPLATE;
  tplOpt.textContent = TEMPLATE_FOLDER_NAME;
  sel.appendChild(tplOpt);
  sel.value = isTemplateFolderId(currentFolderId) ? FOLDER_TEMPLATE : isDailyFolderId(currentFolderId) ? FOLDER_DAILY : isUrlsFolderId(currentFolderId) ? FOLDER_URLS : (currentFolderId || '');
  updateUrlModeUI();
}

function onFolderSelectChange() {
  if (!currentId || inTrash) return;
  const value = document.getElementById('e-folder-select').value || null;
  assignToFolder(currentId, value);
}

/* A folder row is a valid drop target for assigning a dragged note (see
   updateDropTarget) whenever it has a real or pseudo folder id — "すべて"
   deliberately has no dataset.folderId so it can't be dropped on. */
function buildFolderRow(folder, isPseudo, isFirst, isLast) {
  const row = document.createElement('div');
  row.className = 'folder-row' + (activeFolder === folder.id ? ' active' : '');
  if (folder.id !== FOLDER_ALL) {
    row.classList.add('folder-drop-zone');
    row.dataset.folderId = folder.id === FOLDER_UNFILED ? '' : folder.id;
  }

  const nameEl = document.createElement('span');
  nameEl.className = 'folder-name';
  nameEl.textContent = folder.name;
  row.appendChild(nameEl);
  // The whole highlighted row selects the folder; only the action buttons
  // (and the inline rename box, which re-renders on click) are excluded.
  row.onclick = e => {
    if (e.target.closest('.folder-actions') || e.target.closest('.folder-rename-input')) return;
    selectFolder(folder.id);
  };

  if (!isPseudo) {
    const actions = document.createElement('div');
    actions.className = 'folder-actions';

    const up = document.createElement('button');
    up.type = 'button'; up.textContent = '▲'; up.title = '上へ'; up.disabled = isFirst;
    up.onclick = e => { e.stopPropagation(); moveFolder(folder, -1); };

    const down = document.createElement('button');
    down.type = 'button'; down.textContent = '▼'; down.title = '下へ'; down.disabled = isLast;
    down.onclick = e => { e.stopPropagation(); moveFolder(folder, 1); };

    const rename = document.createElement('button');
    rename.type = 'button'; rename.textContent = '✎'; rename.title = '名前を変更';
    rename.onclick = e => { e.stopPropagation(); startRenameFolder(folder, nameEl); };

    const del = document.createElement('button');
    del.type = 'button'; del.textContent = '×'; del.title = '削除';
    del.onclick = e => { e.stopPropagation(); deleteFolder(folder, del); };

    actions.append(up, down, rename, del);
    row.appendChild(actions);
  }
  return row;
}

function buildFolderChip(folder) {
  const chip = document.createElement('div');
  chip.className = 'folder-chip' + (activeFolder === folder.id ? ' active' : '');
  chip.textContent = folder.name;
  if (folder.id !== FOLDER_ALL) {
    chip.classList.add('folder-drop-zone');
    chip.dataset.folderId = folder.id === FOLDER_UNFILED ? '' : folder.id;
  }
  chip.onclick = () => selectFolder(folder.id);
  return chip;
}

function startRenameFolder(folder, nameEl) {
  const input = document.createElement('input');
  input.className = 'folder-rename-input';
  input.value = folder.name;
  nameEl.replaceWith(input);
  input.focus();
  input.select();

  let committed = false;
  const commit = async () => {
    if (committed) return;
    committed = true;
    let newName = input.value.trim() || folder.name;
    if (newName === TEMPLATE_FOLDER_NAME || newName === DAILY_FOLDER_NAME || newName === URLS_FOLDER_NAME) newName = folder.name; // reserved for the built-in folder
    if (newName !== folder.name) {
      folder.name = newName;
      try { await sb.from('folders').update({ name: newName }).eq('id', folder.id); }
      catch(e) { console.error('rename folder failed', e); }
    }
    renderFolders();
  };
  input.addEventListener('blur', commit);
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter') input.blur();
    if (e.key === 'Escape') { committed = true; renderFolders(); }
  });
}

async function moveFolder(folder, direction) {
  const sorted = userFolders(); // the built-in テンプレ row isn't part of the user's ordering
  const i = sorted.findIndex(f => f.id === folder.id);
  const j = i + direction;
  if (i < 0 || j < 0 || j >= sorted.length) return;
  [sorted[i].sort_order, sorted[j].sort_order] = [sorted[j].sort_order, sorted[i].sort_order];
  renderFolders();
  try {
    await Promise.all([
      sb.from('folders').update({ sort_order: sorted[i].sort_order }).eq('id', sorted[i].id),
      sb.from('folders').update({ sort_order: sorted[j].sort_order }).eq('id', sorted[j].id)
    ]);
  } catch(e) { console.error('reorder folders failed', e); }
}

let folderDeleteArmed = null;
async function deleteFolder(folder, btn) {
  if (folderDeleteArmed !== folder.id) {
    folderDeleteArmed = folder.id;
    btn.textContent = '確認';
    btn.classList.add('confirm-del');
    setTimeout(() => { if (folderDeleteArmed === folder.id) { folderDeleteArmed = null; renderFolders(); } }, 3000);
    return;
  }
  folderDeleteArmed = null;
  folders = folders.filter(f => f.id !== folder.id);
  if (activeFolder === folder.id) activeFolder = FOLDER_ALL;
  notes.forEach(n => { if (n.folder_id === folder.id) n.folder_id = null; }); // DB does the same via ON DELETE SET NULL
  renderFolders();
  renderGrid();
  try { await sb.from('folders').delete().eq('id', folder.id); }
  catch(e) { console.error('delete folder failed', e); }
}

function onFolderAddKeydown(e) {
  if (e.key !== 'Enter') return;
  const input = document.getElementById('folder-add-input');
  createFolder(input.value);
  input.value = '';
}

async function createFolder(name) {
  name = name.trim();
  if (!name || !uid) return;
  if (name === TEMPLATE_FOLDER_NAME) { selectFolder(FOLDER_TEMPLATE); return; } // already built in
  if (name === DAILY_FOLDER_NAME) { selectFolder(FOLDER_DAILY); return; }
  if (name === URLS_FOLDER_NAME) { selectFolder(FOLDER_URLS); return; }
  const maxOrder = folders.reduce((m,f) => Math.max(m, f.sort_order ?? 0), 0);
  try {
    const { data, error } = await sb.from('folders').insert({ user_id: uid, name, sort_order: maxOrder + 1 }).select().single();
    if (error) throw error;
    folders.push(data);
    renderFolders();
  } catch(e) { console.error('create folder failed', e); }
}

/* Drag a note onto a folder row/chip to file it there (see updateDropTarget /
   finishDrag in the drag-to-reorder section, which detect this case). */
async function assignToFolder(id, folderId) {
  const n = notes.find(x => x.id === id);
  if (!n) return;
  if (folderId === FOLDER_TEMPLATE) {
    try { folderId = await ensureTemplateFolder(); }
    catch(e) { console.error('template folder unavailable', e); return; }
  } else if (folderId === FOLDER_URLS) {
    try { folderId = await ensureUrlsFolder(); }
    catch(e) { console.error('urls folder unavailable', e); return; }
  } else if (folderId === FOLDER_DAILY) {
    try { folderId = await ensureDailyFolder(); }
    catch(e) { console.error('daily folder unavailable', e); return; }
  }
  const siblings = notes.filter(x => x.id !== id && (x.folder_id || null) === (folderId || null) && !!x.pinned === !!n.pinned);
  n.folder_id = folderId;
  if (id === currentId && !inTrash) renderFolderSelect(folderId || null);
  n.sort_order = siblings.length ? Math.max(...siblings.map(x => x.sort_order ?? 0)) + 1 : 0;
  renderGrid();
  try { await sb.from('notes').update({ folder_id: folderId, sort_order: n.sort_order }).eq('id', id); }
  catch(e) { console.error('folder assign error', e); }
}

/* ── Grid ── */
function getFiltered() {
  let list = inTrash ? trashList : notes.slice();
  const q = query.toLowerCase();
  list = list.filter(n =>
    (!q || (n.title||'').toLowerCase().includes(q) || (n.content||'').toLowerCase().includes(q)) &&
    (!activeTheme || inTrash || (n.theme||[]).includes(activeTheme)) &&
    (inTrash || noteMatchesFolderFilter(n))
  );
  return list;
}

/* Live layout check (matches the CSS breakpoint). */
function isMobileLayout() {
  return window.matchMedia('(max-width: 640px)').matches;
}

function sortGroup(list) {
  if ((activeFolder === FOLDER_DAILY || activeFolder === FOLDER_URLS) && !inTrash) return list.sort(dailySortCompare);
  if (activeFolder === FOLDER_TEMPLATE && !inTrash) return list.sort(nameSortCompare);
  return list.sort((a,b) => new Date(b.updated_at) - new Date(a.updated_at));
}

function getSorted() {
  // Trash has no pinning — one flat list, newest deleted first.
  if (inTrash) return getFiltered().sort((a,b) => new Date(b.deleted_at) - new Date(a.deleted_at));
  return sortGroup(getFiltered());
}

function renderGrid() {
  updateSynthButtonState();
  const el = document.getElementById('grid');
  el.innerHTML = '';
  openSwipeItem = null; // its DOM node is about to be discarded — drop the stale reference

  if (inTrash) {
    lastGridKey = null;
    const show = getSorted();
    if (!show.length) { el.innerHTML = '<div class="empty-msg">ゴミ箱は空です</div>'; return; }
    const wrap = document.createElement('div');
    fillItems(wrap, show, false);
    el.appendChild(wrap);
    return;
  }

  const filtered = getFiltered();
  const pinned   = sortGroup(filtered.filter(n => n.pinned));
  const unpinned = sortGroup(filtered.filter(n => !n.pinned));

  const bulkBar = buildBulkDeleteBar();
  if (bulkBar) el.appendChild(bulkBar);
  el.appendChild(buildGroup('📌 ピン留め', pinned, true));
  el.appendChild(buildGroup(null, unpinned, false));
  lastGridKey = gridKeyFor(pinned, unpinned);
  updateCurrentEditingHighlight();
}

/* 自動保存のたびに一覧を丸ごと作り直すと、スマホで打っているときに引っかかるので、
   一覧の並びと中身（どのメモが出ているか）が前回と同じなら、変わったメモの行だけを差し替える。
   並びが変わるとき（保存で更新日時が新しくなり上に移るときなど）や、ゴミ箱の表示中は今までどおり全部描き直す。 */
function gridKeyFor(pinned, unpinned) {
  return [isMobileLayout() ? 'm' : 'd', activeFolder, activeTheme || '', query,
          pinned.map(n => n.id).join(','), unpinned.map(n => n.id).join(',')].join('|');
}
function renderGridRow(id) {
  if (inTrash || lastGridKey === null) { renderGrid(); return; }
  const filtered = getFiltered();
  const pinned   = sortGroup(filtered.filter(n => n.pinned));
  const unpinned = sortGroup(filtered.filter(n => !n.pinned));
  if (gridKeyFor(pinned, unpinned) !== lastGridKey) { renderGrid(); return; }
  const n = filtered.find(x => x.id === id);
  if (!n) return; // 一覧に出ていないメモで、一覧そのものは変わっていない
  const oldRow = document.querySelector('#grid .row[data-id="' + CSS.escape(id) + '"]');
  if (!oldRow) { renderGrid(); return; }
  const oldNode = (oldRow.parentElement && oldRow.parentElement.classList.contains('swipe-wrap')) ? oldRow.parentElement : oldRow;
  const tmp = document.createElement('div');
  fillItems(tmp, [n], !!n.pinned);
  if (openSwipeItem && oldNode.contains(openSwipeItem)) openSwipeItem = null;
  oldNode.replaceWith(tmp.firstElementChild);
  updateSynthButtonState();
  updateCurrentEditingHighlight();
}

/* ── 「To Notion」フォルダのメモを一括削除 ──
   Notion に移し終えたメモをまとめて片付けるため、名前に「To Notion」を含むフォルダを開いているときだけ、
   一覧の上に「すべて削除」を出す。押すと「本当に削除（N件）」に変わり、3秒以内にもう一度押すと実行
   （フォルダの削除と同じ2回押し）。消したメモは通常の削除と同じくゴミ箱に入るので、ゴミ箱から戻せる。
   検索やタグの絞り込みに関係なく、そのフォルダのメモ全部（ピン留めも含む）が対象。 */
function isBulkDeleteFolder(folderId) {
  const f = folders.find(x => x.id === folderId);
  return !!f && /to\s*notion/i.test(f.name || '');
}
let bulkDeleteArmed = false, bulkDeleteTimer = null, bulkDeleting = false, bulkDeleteMsg = null;
function buildBulkDeleteBar() {
  if (inTrash || !isBulkDeleteFolder(activeFolder)) return null;
  const targets = notes.filter(n => n.folder_id === activeFolder);
  if (!targets.length && !bulkDeleting && !bulkDeleteMsg) return null;
  const bar = document.createElement('div');
  bar.id = 'bulk-del-bar';
  const label = document.createElement('span');
  label.textContent = bulkDeleting ? '削除しています…' : bulkDeleteMsg || `このフォルダのメモ ${targets.length}件`;
  bar.title = "消したメモはゴミ箱に入るので、あとから戻せます";
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.disabled = bulkDeleting;
  btn.className = bulkDeleteArmed ? 'armed' : '';
  btn.textContent = bulkDeleteArmed ? `本当に削除（${targets.length}件）` : 'すべて削除';
  btn.onclick = () => bulkDeleteFolderNotes(activeFolder);
  bar.append(label);
  if (targets.length || bulkDeleting) bar.append(btn);
  return bar;
}
async function bulkDeleteFolderNotes(folderId) {
  if (bulkDeleting || !isBulkDeleteFolder(folderId)) return;
  if (!bulkDeleteArmed) {
    bulkDeleteArmed = true;
    clearTimeout(bulkDeleteTimer);
    bulkDeleteTimer = setTimeout(() => { bulkDeleteArmed = false; renderGrid(); }, 3000);
    renderGrid();
    return;
  }
  clearTimeout(bulkDeleteTimer);
  bulkDeleteArmed = false;
  commitPendingDelete(); // スワイプ削除の取り消し待ちがあれば先に確定させる
  const targets = notes.filter(n => n.folder_id === folderId);
  if (!targets.length) { renderGrid(); return; }
  bulkDeleting = true;
  renderGrid();
  try {
    const now = new Date().toISOString();
    // 先にゴミ箱へ写してから消す（途中で失敗しても、メモが消えたままにならない順番）
    for (let i = 0; i < targets.length; i += 100) {
      const part = targets.slice(i, i + 100);
      const { error: e1 } = await sb.from('trash').insert(part.map(n => ({ user_id: uid, title: n.title || '', content: n.content || '', deleted_at: now })));
      if (e1) throw e1;
      const { error: e2 } = await sb.from('notes').delete().in('id', part.map(n => n.id));
      if (e2) throw e2;
      const gone = new Set(part.map(n => n.id));
      notes = notes.filter(n => !gone.has(n.id));
      if (currentId && gone.has(currentId)) { currentId = null; closeEditor(); }
    }
    bulkDeleteMsg = `${targets.length}件をゴミ箱に移しました（ゴミ箱から戻せます）`;
  } catch (e) {
    console.error('bulk delete failed', e);
    bulkDeleteMsg = '一括削除の途中で失敗しました。残ったメモを確かめてください';
    await refreshQuietly();
  } finally {
    bulkDeleting = false;
    setTimeout(() => { bulkDeleteMsg = null; renderGrid(); }, 5000);
    renderThemes();
    renderGrid();
  }
}

/* Highlights whichever card/row is currently open in the editor. Called
   directly on open/close (not via a full renderGrid) so switching notes
   stays snappy and doesn't reset scroll position in the list. */
function updateCurrentEditingHighlight() {
  document.querySelectorAll('.current-editing').forEach(el => el.classList.remove('current-editing'));
  if (currentId && !inTrash) {
    document.querySelectorAll(`[data-id="${currentId}"]`).forEach(el => el.classList.add('current-editing'));
  }
}

function buildGroup(label, items, isPinnedGroup) {
  const section = document.createElement('div');
  section.className = 'group-section';

  if (label) {
    const h = document.createElement('div');
    h.className = 'group-label';
    h.textContent = label;
    section.appendChild(h);
  }

  const wrap = document.createElement('div');
  wrap.className = 'group-list';
  wrap.dataset.pinnedGroup = isPinnedGroup ? '1' : '0';
  if (!items.length && isPinnedGroup) {
    wrap.classList.add('group-empty');
    wrap.innerHTML = '<div class="empty-hint">メモをここへドラッグするとピン留めされます</div>';
  }
  fillItems(wrap, items, isPinnedGroup);

  section.appendChild(wrap);
  return section;
}

function fillItems(wrap, items, isPinnedGroup) {
  items.forEach(n => {
    const item = buildRow(n);
    wireDrag(item, n);
    if (isMobileLayout() && !inTrash) {
      const swipeWrap = document.createElement('div');
      swipeWrap.className = 'swipe-wrap';
      swipeWrap.appendChild(item);
      wireSwipeActions(swipeWrap, item, n);
      wrap.appendChild(swipeWrap);
      return;
    }
    wrap.appendChild(item);
  });
}

/* "Which content to show" (draft-aware) is shared by buildRow, pinButtonHtml,
   and everything else that renders a note in the list. */
function displayFieldsFor(n) {
  const pending = !inTrash ? loadPendingDraft(n.id) : null;
  return {
    pending,
    title: pending ? pending.title : n.title,
    content: pending ? pending.content : n.content,
    theme: pending ? (pending.theme || []) : (n.theme || [])
  };
}
function pinButtonHtml(n) {
  // On mobile, pinning is done via the swipe-actions panel instead of this
  // top-right tap target, so it's omitted there.
  return (inTrash || isMobileLayout()) ? '' : '<button type="button" class="pin-btn' + (n.pinned ? ' active' : '') + '" title="ピン留め切替">📌</button>';
}
function wireItemBehavior(item, n) {
  item.addEventListener('click', () => {
    if (dragMoved) { dragMoved = false; return; }
    if (openSwipeItem) {
      // A swiped-open row is showing its actions — the first tap anywhere
      // just closes it, whether that's the open row itself or a different one.
      closeOpenSwipe();
      return;
    }
    openNote(n.id);
  });
  if (!inTrash) {
    const pinBtn = item.querySelector('.pin-btn');
    if (pinBtn) pinBtn.addEventListener('click', e => { e.stopPropagation(); togglePin(n.id); });
  }
}

/* ── Mobile: swipe a card/row left to reveal pin/delete actions ──
   The long-press drag-to-folder gesture above already cancels itself the
   moment a touch moves more than a few pixels in any direction, so it never
   fights with this for the same gesture. Only one item is open at a time;
   tapping anywhere else (handled in wireItemBehavior above) closes it. */
const SWIPE_ACTIONS_WIDTH = 168;
let openSwipeItem = null;

function closeOpenSwipe() {
  if (!openSwipeItem) return;
  openSwipeItem.style.transition = 'transform .18s ease';
  openSwipeItem.style.transform = '';
  openSwipeItem = null;
}

function wireSwipeActions(wrap, item, n) {
  const actions = document.createElement('div');
  actions.className = 'swipe-actions';
  actions.innerHTML =
    '<button type="button" class="swipe-btn swipe-dup" title="複製">📄</button>' +
    '<button type="button" class="swipe-btn swipe-pin" title="ピン留め切替">📌</button>' +
    '<button type="button" class="swipe-btn swipe-del" title="削除">🗑</button>';
  wrap.appendChild(actions);
  actions.querySelector('.swipe-dup').addEventListener('click', e => { e.stopPropagation(); closeOpenSwipe(); duplicateNote(n.id); });
  actions.querySelector('.swipe-pin').addEventListener('click', e => { e.stopPropagation(); closeOpenSwipe(); togglePin(n.id); });
  actions.querySelector('.swipe-del').addEventListener('click', e => { e.stopPropagation(); closeOpenSwipe(); swipeDeleteNote(n.id); });

  let startX = 0, startY = 0, baseX = 0, currentX = 0, axis = null;

  item.addEventListener('touchstart', e => {
    if (e.touches.length !== 1) return;
    startX = e.touches[0].clientX;
    startY = e.touches[0].clientY;
    baseX = (openSwipeItem === item) ? -SWIPE_ACTIONS_WIDTH : 0;
    currentX = baseX;
    axis = null;
    item.style.transition = 'none';
  }, { passive: true });

  item.addEventListener('touchmove', e => {
    if (e.touches.length !== 1) return;
    const dx = e.touches[0].clientX - startX;
    const dy = e.touches[0].clientY - startY;
    if (axis === null) {
      if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
      axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
      if (axis === 'x' && openSwipeItem && openSwipeItem !== item) closeOpenSwipe();
    }
    if (axis !== 'x') return;
    e.preventDefault(); // only once we're sure this is our horizontal gesture, not a page scroll
    currentX = Math.max(-SWIPE_ACTIONS_WIDTH, Math.min(0, baseX + dx));
    item.style.transform = 'translateX(' + currentX + 'px)';
  }, { passive: false });

  function finishSwipe() {
    if (axis !== 'x') return;
    axis = null;
    item.style.transition = 'transform .18s ease';
    const shouldOpen = currentX < -SWIPE_ACTIONS_WIDTH / 2;
    item.style.transform = shouldOpen ? 'translateX(-' + SWIPE_ACTIONS_WIDTH + 'px)' : '';
    openSwipeItem = shouldOpen ? item : null;
  }
  item.addEventListener('touchend', finishSwipe);
  item.addEventListener('touchcancel', finishSwipe);
}

/* Swipe-delete skips the confirmation dialog — it's undoable instead. The
   note leaves the list immediately and only actually gets written to the
   trash table (same as the normal delete flow) once the undo toast times
   out without "元に戻す" being tapped. */
let pendingDelete = null; // { note, index, timer }

async function commitPendingDelete() {
  if (!pendingDelete) return;
  const { note, timer } = pendingDelete;
  clearTimeout(timer); // matters when this runs early (a new swipe-delete forced it) — otherwise
  pendingDelete = null; // this note's own timer would still be sitting there, and firing later
  try {                  // would wrongly commit whatever note is pending *by then*
    await sb.from('trash').insert({ user_id: uid, title: note.title || '', content: note.content || '', deleted_at: new Date().toISOString() });
    await sb.from('notes').delete().eq('id', note.id);
  } catch(e) { console.error('swipe delete commit failed', e); }
}

function swipeDeleteNote(id) {
  const idx = notes.findIndex(n => n.id === id);
  if (idx < 0) return;
  commitPendingDelete(); // an earlier still-pending delete simply becomes final now
  const [note] = notes.splice(idx, 1);
  renderGrid();
  pendingDelete = { note, index: idx, timer: setTimeout(commitPendingDelete, 2000) };
  showUndoToast();
}

function undoPendingDelete() {
  if (!pendingDelete) return;
  clearTimeout(pendingDelete.timer);
  const { note, index } = pendingDelete;
  pendingDelete = null;
  notes.splice(Math.min(index, notes.length), 0, note);
  renderGrid();
  hideUndoToast();
}

let undoToastTimer = null;
function showUndoToast() {
  clearTimeout(undoToastTimer);
  document.getElementById('undo-toast').classList.add('show');
  undoToastTimer = setTimeout(hideUndoToast, 2000);
}
function hideUndoToast() {
  clearTimeout(undoToastTimer);
  document.getElementById('undo-toast').classList.remove('show');
}

function buildRow(n) {
  const { pending, title, content } = displayFieldsFor(n);
  const row = document.createElement('div');
  row.className = 'row' + (inTrash ? ' trashed' : '');
  row.dataset.id = n.id;
  row.innerHTML =
    pinButtonHtml(n) +
    (pending ? '<span class="pending-dot" title="未送信の変更があります"></span>' : '') +
    '<div class="row-main">' +
      '<div class="row-title">' + esc(title || '無題のメモ') + '</div>' +
      '<div class="row-body">' + esc((content || '').replace(/[#*`>]/g,'')) + '</div>' +
    '</div>' +
    '<div class="row-date">' + (inTrash ? rel(n.deleted_at) : rel(n.updated_at)) + '</div>';
  wireItemBehavior(row, n);
  return row;
}

async function togglePin(id) {
  const n = notes.find(x => x.id === id);
  if (!n) return;
  n.pinned = !n.pinned;
  renderGrid();
  try { await sb.from('notes').update({ pinned: n.pinned }).eq('id', id); }
  catch(e) { console.error('pin toggle error', e); }
}

/* ── Drag a note onto a folder to file it (mouse: press+move; touch: long-press+move) ──
   Native HTML5 drag-and-drop doesn't work reliably for touch on iOS Safari
   (a press-and-hold there is captured as text selection instead), so this
   builds its own drag using Pointer Events, which covers mouse and touch
   with one code path and lets us show a clear before/after insertion line. */
let ptrDrag = null; // { id, sourceItem }

function wireDrag(item, n) {
  if (inTrash || activeFolder === FOLDER_DAILY || activeFolder === FOLDER_URLS || activeFolder === FOLDER_TEMPLATE) return; // fixed orders
  item.classList.add('drag-enabled');
  item.addEventListener('pointerdown', e => {
    if (e.target.closest('.pin-btn')) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (e.pointerType !== 'touch') e.preventDefault(); // stops native text-select/drag-ghost on mouse
    armDrag(e, item, n);
  });
}

function lockScroll(lock) {
  const el = document.getElementById('grid-wrap');
  el.style.overflowY = lock ? 'hidden' : '';
}

function armDrag(downEvent, item, n) {
  const startX = downEvent.clientX, startY = downEvent.clientY;
  const isTouch = downEvent.pointerType === 'touch';
  let longPressTimer = null;
  let armed = false;   // true once drag officially begins
  let cancelled = false;

  const beginDrag = () => {
    if (cancelled || armed) return;
    armed = true;
    dragMoved = true;
    ptrDrag = { id: n.id, sourceItem: item };
    item.classList.add('dragging');
    lockScroll(true); // stop the list from scrolling under the finger while dragging
    if (navigator.vibrate) navigator.vibrate(8);
  };

  const onMove = me => {
    if (armed) {
      if (me.cancelable) me.preventDefault();
      updateDropTarget(me.clientX, me.clientY, item);
      return;
    }
    if (!isTouch) {
      // Mouse: start dragging as soon as it moves a few pixels — no long-press needed.
      if (Math.abs(me.clientX - startX) > 4 || Math.abs(me.clientY - startY) > 4) beginDrag();
    } else if (Math.abs(me.clientX - startX) > 8 || Math.abs(me.clientY - startY) > 8) {
      // Touch: moved before the long-press fired — this is a scroll/tap, not a drag.
      cancelled = true;
      clearTimeout(longPressTimer);
    }
  };

  const onUp = () => {
    clearTimeout(longPressTimer);
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onUp);
    lockScroll(false);
    if (armed) finishDrag();
  };

  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onUp);

  if (isTouch) longPressTimer = setTimeout(beginDrag, 400);
}

function clearDropVisuals() {
  document.querySelectorAll('.drop-before,.drop-after').forEach(el => el.classList.remove('drop-before', 'drop-after'));
  document.querySelectorAll('.folder-drop-hover').forEach(el => el.classList.remove('folder-drop-hover'));
}

function updateDropTarget(x, y, sourceItem) {
  clearDropVisuals();
  const el = document.elementFromPoint(x, y);

  // Dropping onto a folder row/chip files the note there instead of reordering it.
  const folderEl = el && el.closest('.folder-drop-zone');
  if (folderEl) {
    folderEl.classList.add('folder-drop-hover');
    ptrDrag.target = { folderId: folderEl.dataset.folderId || null };
    return;
  }

  // Dragging is only for filing a note into a folder (the list is always in updated order).
  ptrDrag.target = null;
}

function finishDrag() {
  clearDropVisuals();
  ptrDrag.sourceItem.classList.remove('dragging');
  const t = ptrDrag.target;
  if (t && 'folderId' in t) assignToFolder(ptrDrag.id, t.folderId || null);
  ptrDrag = null;
  setTimeout(() => { dragMoved = false; }, 30); // swallow the synthetic click that follows a drag
}

function syncMobTitle() { document.getElementById('mob-title').textContent = document.getElementById('s-label').textContent; }
