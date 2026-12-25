/* パスワード再設定・読み込み・同期・オフラインの下書き・設定 */
/* ── Password recovery ──
   Clicking "Reset password" in a Supabase recovery email lands back here with
   a recovery token in the URL; supabase-js picks that up on load and fires a
   PASSWORD_RECOVERY auth event (rather than us having to parse the URL
   ourselves). While that's pending, initAuth() below must NOT auto-enter the
   app just because a (temporary, recovery-only) session already exists. */
let inRecoveryFlow = /type=recovery/.test(location.hash) || /type=recovery/.test(location.search);

function showRecoveryScreen() {
  inRecoveryFlow = true;
  document.getElementById('login-screen').classList.add('hide');
  document.getElementById('app').classList.remove('show');
  document.getElementById('recovery-screen').classList.remove('hide');
  document.getElementById('recovery-new-pass').focus();
}

async function doSetNewPassword() {
  const pass = document.getElementById('recovery-new-pass').value;
  const pass2 = document.getElementById('recovery-new-pass2').value;
  const err = document.getElementById('recovery-err');
  err.textContent = '';
  if (pass.length < 6) { err.textContent = 'パスワードは6文字以上にしてください。'; return; }
  if (pass !== pass2) { err.textContent = '確認用パスワードが一致しません。'; return; }

  const { data, error } = await sb.auth.updateUser({ password: pass });
  if (error) { err.textContent = '更新に失敗しました: ' + error.message; return; }

  inRecoveryFlow = false;
  uid = data.user.id;
  const { data: { session } } = await sb.auth.getSession();
  if (session) await sb.realtime.setAuth(session.access_token);
  // Drop the recovery token from the URL so a reload doesn't re-trigger this screen.
  history.replaceState(null, '', location.pathname);
  enterApp();
}
document.getElementById('recovery-new-pass2').addEventListener('keydown', e => { if (e.key === 'Enter') doSetNewPassword(); });

/* ── Boot ── */
async function boot() {
  try {
    // These three reads are independent of each other, so fetching them
    // concurrently cuts the wait to roughly the slowest single request
    // instead of the sum of all three. Purely a timing change — none of
    // this touches how data is written or reconciled.
    const [notesResult] = await Promise.all([
      sb.from('notes').select('id,title,content,theme,sort_order,updated_at,pinned,folder_id').order('updated_at', { ascending: false }),
      loadSettings(),
      refreshFolders()
    ]);
    const { data, error } = notesResult;
    if (error) throw error;
    notes = data || [];
    setConn(true);
    renderThemes();
    renderGrid();
    wireRealtime();
    wireSettingsRealtime();
    wireFoldersRealtime();
    flushPendingEdits();
    if (new URLSearchParams(location.search).get('new') === '1' && !window.__autoNewDone) {
      window.__autoNewDone = true; activeFolder = FOLDER_ALL; renderFolders(); renderGrid(); newNote();
    } else {
      autoOpenFirstForFilter();
    }
  } catch(e) { setConn(false); console.error(e); }
}

window.addEventListener('online',  () => { setConn(true); flushPendingEdits(); });

/* Coming back to the app (reopened browser/tab restored from memory, phone
   woken from sleep, bfcache restore) can show whatever was on screen when it
   was last alive — and the realtime channel does NOT replay changes it missed
   while disconnected. So on every return, quietly re-fetch from the server.
   An open note with unsaved typing/drafts is left alone (refreshOpenEditorIfIdle). */
let lastResumeRefresh = 0;
function refreshOnResume() {
  if (!uid || document.visibilityState === 'hidden') return;
  const now = Date.now();
  if (now - lastResumeRefresh < 2000) return; // visibilitychange + focus often fire together
  lastResumeRefresh = now;
  flushPendingEdits();
  refreshQuietly();
  refreshFolders();
}
document.addEventListener('visibilitychange', refreshOnResume);
window.addEventListener('focus', refreshOnResume);
window.addEventListener('pageshow', e => { if (e.persisted) refreshOnResume(); });
window.addEventListener('offline', () => {
  document.getElementById('s-conn').className = 'err';
  document.getElementById('conn-label').textContent = 'オフライン';
});
setInterval(() => { if (uid) flushPendingEdits(); }, 20000); // safety net in case the 'online' event doesn't fire

function setConn(ok) {
  const el = document.getElementById('s-conn');
  el.className = ok ? 'ok' : 'err';
  document.getElementById('conn-label').textContent = ok ? '接続済み' : '接続エラー';
}

let realtimeWired = false;
function wireRealtime() {
  if (realtimeWired) return;
  realtimeWired = true;
  sb.channel('notes-changes')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'notes' }, applyRealtimeNoteChange)
    .subscribe();
}

/* Patches the one row a postgres_changes event actually touched, rather than
   re-fetching every note on every single change (each save, from any device,
   used to trigger a full re-fetch of the whole table — fine for a handful of
   notes, wasteful once there are hundreds). INSERT/UPDATE payloads always
   carry the complete new row regardless of the table's replica identity
   setting, so this needs no schema change to work. */
function applyRealtimeNoteChange(payload) {
  const { eventType, new: newRow, old: oldRow } = payload;
  let changedId = null; // INSERT/UPDATE のときは、その1行だけ描き直せば足りることが多い
  if (eventType === 'DELETE') {
    const deletedId = oldRow && oldRow.id;
    if (!deletedId) return;
    // Our own swipe-delete already removed this locally and is just waiting
    // out its undo window — this event is that same delete landing, not new
    // information, so there's nothing to patch.
    if (pendingDelete && pendingDelete.note.id === deletedId) return;
    const before = notes.length;
    notes = notes.filter(n => n.id !== deletedId);
    if (notes.length === before) return; // wasn't in our list — nothing changed for us
  } else if (eventType === 'INSERT' || eventType === 'UPDATE') {
    if (!newRow) return;
    const i = notes.findIndex(n => n.id === newRow.id);
    if (i >= 0) notes[i] = { ...notes[i], ...newRow };
    else notes.unshift(newRow);
    changedId = newRow.id;
  } else {
    return;
  }
  setConn(true);
  renderThemes();
  if (!inTrash) { if (changedId) renderGridRow(changedId); else renderGrid(); }
  refreshOpenEditorIfIdle();
  scheduleConflictUpdate(); // the counterpart note may be what just changed
}

/* Full re-fetch, kept for the few spots that need to be sure they have every
   note fresh from the server (e.g. right after restoring one from trash,
   where the newly-inserted row's generated id/updated_at aren't known yet) —
   day-to-day sync goes through applyRealtimeNoteChange above instead. */
async function refreshQuietly() {
  try {
    const { data, error } = await sb.from('notes').select('id,title,content,theme,sort_order,updated_at,pinned,folder_id').order('updated_at', { ascending: false });
    if (error) throw error;
    // Same reasoning as the DELETE case above: don't let a note mid-flight in
    // a swipe-delete's undo window get pulled back in by this refresh.
    let fresh = pendingDelete ? (data || []).filter(n => n.id !== pendingDelete.note.id) : (data || []);
    // A note made offline that hasn't reached the server yet isn't in `data`;
    // keep it in the list instead of letting the refresh silently drop it.
    const localOnly = notes.filter(n => n.__pendingCreate && !fresh.some(f => f.id === n.id));
    notes = localOnly.concat(fresh);
    setConn(true);
    renderThemes();
    if (!inTrash) renderGrid();
    refreshOpenEditorIfIdle();
    scheduleConflictUpdate();
  } catch(e) { setConn(false); }
}

/* ── Offline drafts ──
   Every keystroke writes the current edit to localStorage immediately (not
   debounced), independent of the network save. This is what survives
   navigating back to the list — or even closing the tab — while offline; the
   network save is just an attempt to sync it, and can fail without losing
   the draft itself. A draft's `type` is 'create' for a note that doesn't
   exist on the server yet (made offline) and 'update' otherwise. */
const PENDING_PREFIX = 'pendingEdit:';
function pendingKey(id) { return PENDING_PREFIX + id; }
function savePendingDraft(id, draft) {
  try { localStorage.setItem(pendingKey(id), JSON.stringify(draft)); } catch(e) {}
}
function loadPendingDraft(id) {
  try { const raw = localStorage.getItem(pendingKey(id)); return raw ? JSON.parse(raw) : null; } catch(e) { return null; }
}
function clearPendingDraft(id) {
  try { localStorage.removeItem(pendingKey(id)); } catch(e) {}
}
function hasPendingDraft(id) {
  try { return localStorage.getItem(pendingKey(id)) !== null; } catch(e) { return false; }
}
/* Snapshot of what a local note needs for a future create/update, taken fresh
   at the moment of writing the draft (not tracked in separate globals). */
function draftFor(id, type, fields) {
  const localNote = notes.find(n => n.id === id);
  return {
    type,
    title: fields.title, content: fields.content, theme: fields.theme,
    baseUpdatedAt: editBaseUpdatedAt,
    sort_order: localNote ? localNote.sort_order : 0,
    pinned: localNote ? !!localNote.pinned : false,
    folder_id: localNote ? (localNote.folder_id || null) : null
  };
}

/* Attempt to sync one note's fields to the server:
   - isNew: insert it for the first time, using the id generated on-device.
   - otherwise: check for a conflicting server-side change since baseUpdatedAt,
     forking into a new note instead of overwriting if one is found.
   Shared by both the interactive save and the background flush of drafts. */
async function attemptSyncNote(id, fields, opts) {
  if (opts.isNew) {
    const { data, error } = await sb.from('notes').insert({
      id, user_id: uid, title: fields.title, content: fields.content, theme: fields.theme,
      last_writer_session: sessionId,
      pinned: !!opts.pinned, folder_id: opts.folderId || null, sort_order: opts.sort_order, updated_at: new Date().toISOString()
    }).select().single();
    if (error) {
      // 23505 = the row is already there: an earlier attempt did land but its
      // reply never reached us, so this "new" draft would otherwise fail forever
      // (and keep masking the real server copy). Treat it as a normal update.
      if (error.code === '23505') {
        const r = await attemptSyncNote(id, fields, { ...opts, isNew: false, baseUpdatedAt: null });
        const j = notes.findIndex(n => n.id === id);
        if (j >= 0) delete notes[j].__pendingCreate;
        return r;
      }
      throw error;
    }
    const i = notes.findIndex(n => n.id === id);
    if (i >= 0) { delete notes[i].__pendingCreate; Object.assign(notes[i], data); }
    else notes.unshift(data);
    return { mode: 'created', updatedAt: data.updated_at };
  }

  const { data: current, error: checkErr } = await sb.from('notes').select('updated_at,title,content,theme,last_writer_session').eq('id', id).maybeSingle();
  if (checkErr) throw checkErr;
  if (!current) return { mode: 'deleted' }; // note no longer exists server-side — nothing to sync into

  if (opts.baseUpdatedAt && current.updated_at !== opts.baseUpdatedAt) {
    // A stale leftover draft (e.g. from a session that closed before its save
    // finished) can look like a conflict even though its content already
    // matches what's on the server — nothing was actually lost, so just drop
    // it instead of forking a needless copy.
    const sameContent = current.title === fields.title && current.content === fields.content &&
      JSON.stringify(current.theme || []) === JSON.stringify(fields.theme || []);
    if (sameContent) {
      const i = notes.findIndex(n => n.id === id);
      if (i >= 0) Object.assign(notes[i], current);
      return { mode: 'noop', updatedAt: current.updated_at };
    }

    // The diverging write came from this exact browser session — typically a
    // flaky connection where an earlier save of ours looked like it failed
    // client-side but actually landed, and this save is simply continuing on
    // top of that now-stale base. Nothing outside this session touched the
    // note in between, so it's safe to overwrite instead of forking a
    // "(競合コピー)". A different session's `last_writer_session` means some
    // other device or tab really did change it — that case still forks below.
    if (current.last_writer_session === sessionId) {
      const { data: updated, error } = await sb.from('notes')
        .update({ ...fields, last_writer_session: sessionId, updated_at: new Date().toISOString() })
        .eq('id', id).select('updated_at').single();
      if (error) throw error;
      const i = notes.findIndex(n => n.id === id);
      if (i >= 0) Object.assign(notes[i], { ...fields, updated_at: updated.updated_at });
      return { mode: 'update', updatedAt: updated.updated_at };
    }

    const minOrder = notes.reduce((m,n) => Math.min(m, n.sort_order ?? 0), 0);
    const { data: copy, error: copyErr } = await sb.from('notes').insert({
      user_id: uid,
      title: (fields.title || '無題のメモ') + '(競合コピー)',
      content: fields.content, theme: fields.theme, last_writer_session: sessionId,
      sort_order: minOrder - 1, updated_at: new Date().toISOString()
    }).select().single();
    if (copyErr) throw copyErr;
    notes.unshift(copy);
    // The original now holds the OTHER device's version on the server; mirror
    // that locally so the copy can be compared against it right away.
    const oi = notes.findIndex(n => n.id === id);
    if (oi >= 0) Object.assign(notes[oi], current);
    return { mode: 'fork', copy, originalId: id };
  }

  const { data: updated, error } = await sb.from('notes')
    .update({ ...fields, last_writer_session: sessionId, updated_at: new Date().toISOString() })
    .eq('id', id)
    .select('updated_at')
    .single();
  if (error) throw error;
  const updatedAt = updated.updated_at; // DB-returned value — matches what a later SELECT will read back
  const i = notes.findIndex(n => n.id === id);
  if (i >= 0) Object.assign(notes[i], { ...fields, updated_at: updatedAt });
  return { mode: 'update', updatedAt };
}

async function flushPendingEdits() {
  if (!navigator.onLine || !uid) return;
  let keys;
  try { keys = Object.keys(localStorage).filter(k => k.startsWith(PENDING_PREFIX)); } catch(e) { return; }
  for (const key of keys) {
    const id = key.slice(PENDING_PREFIX.length);
    const draft = loadPendingDraft(id);
    if (draft) await flushOneDraft(id, draft);
  }
}

async function flushOneDraft(id, draft) {
  return enqueueSave(async () => {
    try {
      const result = await attemptSyncNote(id, { title: draft.title, content: draft.content, theme: draft.theme }, {
        isNew: draft.type === 'create',
        baseUpdatedAt: draft.baseUpdatedAt,
        sort_order: draft.sort_order,
        pinned: draft.pinned,
        folderId: draft.folder_id
      });
      clearPendingDraft(id);
      if (result.mode === 'fork') recordConflictPair(result.copy.id, result.originalId);
      if (result.mode === 'fork' && currentId === id) {
        currentId = result.copy.id;
        editBaseUpdatedAt = result.copy.updated_at;
        document.getElementById('e-title').value = result.copy.title;
        updateConflictView();
      } else if ((result.mode === 'update' || result.mode === 'created' || result.mode === 'noop') && currentId === id) {
        editBaseUpdatedAt = result.updatedAt;
      }
      renderThemes();
      renderGrid();
    } catch(e) { console.error('flush pending draft failed', e); } // still offline/unreachable — leave it queued
  });
}

/* If the note currently open in the editor changed on another device, pull the
   new content in live — but only when this device has no unsaved local edits
   and isn't actively focused in one of the fields, so we never clobber typing. */
function refreshOpenEditorIfIdle() {
  if (!currentId || inTrash || saveTimer || hasPendingDraft(currentId)) return;
  const active = document.activeElement;
  if (['e-title', 'e-input', 'e-tag-input'].includes(active && active.id)) return;
  const note = notes.find(n => n.id === currentId);
  if (!note) return;
  document.getElementById('e-title').value = note.title || '';
  document.getElementById('e-input').value = note.content || '';
  if (urlViewMode) renderUrlView();
  currentTags = [...(note.theme || [])];
  renderTagChips();
  updateCharCount();
  editBaseUpdatedAt = note.updated_at; // we're now showing the latest — no conflict against this version
  updateConflictView();
}

/* ── Settings (sort preferences), stored per-account in Supabase so every
   device shows the same state instead of a browser-local preference. ── */
async function loadSettings() {
  let { data } = await sb.from('user_settings').select('*').eq('user_id', uid).maybeSingle();
  if (!data) {
    const { data: created } = await sb.from('user_settings').insert({ user_id: uid }).select().single();
    data = created;
  }
  // Note sort mode always starts at "updated order" on a fresh app open — it's
  // the more predictable default. It's still synced live across devices
  // during an active session (see wireSettingsRealtime/applySettings below).
  tagOrder = data ? (data.tag_order || []) : [];
  setTagSortMode(data ? (data.tag_sort_mode || 'alpha') : 'alpha', false);
}

function applySettings(row) {
  if (!row) return;
  tagOrder = row.tag_order || [];
  setTagSortMode(row.tag_sort_mode || 'alpha', false);
}

async function saveSettings(partial) {
  if (!uid) return;
  try { await sb.from('user_settings').update(partial).eq('user_id', uid); } catch(e) { console.error('settings save error', e); }
}

let settingsRealtimeWired = false;
function wireSettingsRealtime() {
  if (settingsRealtimeWired) return;
  settingsRealtimeWired = true;
  sb.channel('settings-changes')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'user_settings' }, payload => {
      applySettings(payload.new);
      renderThemes();
      renderGrid();
    })
    .subscribe();
}
