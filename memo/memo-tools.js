/* 時計・ストップウォッチ・集中モード・タグの選択 */
/* ── Sidebar clock ── */
(function initClock() {
  const ticks = document.getElementById('clock-ticks');
  for (let i = 0; i < 12; i++) {
    const major = i % 3 === 0, a = i * Math.PI / 6, r1 = major ? 36 : 40, r2 = 44;
    const l = document.createElementNS('http://www.w3.org/2000/svg', 'line');
    l.setAttribute('class', 'tick' + (major ? ' major' : ''));
    l.setAttribute('x1', 50 + r1 * Math.sin(a)); l.setAttribute('y1', 50 - r1 * Math.cos(a));
    l.setAttribute('x2', 50 + r2 * Math.sin(a)); l.setAttribute('y2', 50 - r2 * Math.cos(a));
    ticks.appendChild(l);
  }
  const days = ['日','月','火','水','木','金','土'];
  const pad = n => String(n).padStart(2, '0');
  const rot = (id, deg) => document.getElementById(id).setAttribute('transform', 'rotate(' + deg + ' 50 50)');
  function tick() {
    const d = new Date(), h = d.getHours(), m = d.getMinutes(), s = d.getSeconds();
    document.getElementById('clock-time').textContent = pad(h) + ':' + pad(m) + ':' + pad(s);
    document.getElementById('clock-date').textContent = d.getFullYear() + '年' + (d.getMonth() + 1) + '月' + d.getDate() + '日(' + days[d.getDay()] + ')';
    rot('clock-h', (h % 12) * 30 + m * 0.5);
    rot('clock-m', m * 6 + s * 0.1);
    rot('clock-s', s * 6);
  }
  tick();
  setInterval(tick, 1000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') tick(); });
})();

/* ── Stopwatch / time tracker ──
   One button that means "switch to the next task": every press writes a line
   "HH:MM：" at the very top of today's note in 🌟Daily (falling back to the
   first Daily note if there is no note titled with today's date) and restarts
   the digital counter, which shows the time spent on the current task. ■ 終了
   writes "HH:MM：終了" and stops. The task text is typed in afterwards.
   Running state is a start timestamp in localStorage, so it survives reloads. */
const SW_STATE_KEY = 'swState';
let swTimer = null;
function swLoad() { try { return JSON.parse(localStorage.getItem(SW_STATE_KEY)) || { running: false, since: 0 }; } catch(e) { return { running: false, since: 0 }; } }
function swSave(st) { try { localStorage.setItem(SW_STATE_KEY, JSON.stringify(st)); } catch(e) {} }
function swFmt(ms) {
  const t = Math.max(0, Math.floor(ms / 1000)), p = n => String(n).padStart(2, '0');
  return p(Math.floor(t / 3600)) + ':' + p(Math.floor(t % 3600 / 60)) + ':' + p(t % 60);
}
function swHM(d) { return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); }
function swRender() {
  const st = swLoad();
  const btn = document.getElementById('sw-btn'), time = document.getElementById('sw-time');
  btn.textContent = st.running ? '⏭ 次の作業' : '▶ 開始';
  btn.classList.toggle('running', !!st.running);
  time.classList.toggle('running', !!st.running);
  document.getElementById('sw-stop').style.display = st.running ? '' : 'none';
  time.textContent = swFmt(st.running ? Date.now() - st.since : 0);
  if (st.running && !swTimer) swTimer = setInterval(swRender, 250);
  if (!st.running && swTimer) { clearInterval(swTimer); swTimer = null; }
}
/* Which Daily note receives the lines: the one whose title has today's M月D日,
   otherwise the first Daily note in list order. */
function swPickTarget() {
  const daily = notes.filter(n => isDailyFolderId(n.folder_id)).sort(dailySortCompare);
  if (!daily.length) return null;
  const now = new Date(), key = (now.getMonth() + 1) * 100 + now.getDate();
  const hit = daily.find(n => {
    const m = (n.title || '').normalize('NFKC').match(/(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
    return m && Number(m[1]) * 100 + Number(m[2]) === key;
  });
  return hit || daily.find(n => n.pinned) || daily[0];
}
async function swInsertLine(line) {
  const target = swPickTarget();
  if (!target) { alert('🌟Daily フォルダにメモがありません。先にメモを1つ入れてください。'); return false; }
  const ins = line + '\n';
  if (target.id === currentId && !inTrash) {
    // Open in the editor: edit the live text and let the normal autosave handle it.
    const ta = document.getElementById('e-input');
    const s0 = ta.selectionStart, e0 = ta.selectionEnd, top = ta.scrollTop, focused = document.activeElement === ta;
    ta.value = ins + ta.value;
    if (focused) ta.setSelectionRange(s0 + ins.length, e0 + ins.length);
    ta.scrollTop = top;
    onEdit(); updateCharCount();
    return true;
  }
  // Not open: write through the same draft → sync path used for offline edits.
  const draft = loadPendingDraft(target.id);
  const nd = {
    type: draft ? draft.type : (target.__pendingCreate ? 'create' : 'update'),
    title: draft ? draft.title : (target.title || ''),
    content: ins + (draft ? draft.content : (target.content || '')),
    theme: draft ? draft.theme : (target.theme || []),
    baseUpdatedAt: draft ? draft.baseUpdatedAt : target.updated_at,
    sort_order: target.sort_order ?? 0, pinned: !!target.pinned, folder_id: target.folder_id || null
  };
  savePendingDraft(target.id, nd);
  target.content = nd.content;
  renderGrid();
  await flushOneDraft(target.id, nd);
  return true;
}
async function swSwitch() {
  const now = new Date();
  if (!(await swInsertLine(swHM(now) + '：'))) return;
  swSave({ running: true, since: now.getTime() });
  swRender();
}
async function swStop() {
  if (!(await swInsertLine(swHM(new Date()) + '：終了'))) return;
  swSave({ running: false, since: 0 });
  swRender();
}
swRender();
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') swRender(); });

/* Character count. With text selected (drag / shift+arrows in the editor, or
   a selection in the links view) the figure switches to the selection:
   Japanese counts characters (spaces excluded), English counts words; mixed
   text shows both, e.g. "選択 120字 + 35語". */
function countSelection(t) {
  const cjk = /[぀-ヿ㐀-鿿ｦ-ﾟ]/.test(t);
  const wordRe = cjk ? /[A-Za-z]+(?:['’\-][A-Za-z0-9]+)*[A-Za-z0-9]*/g : /[A-Za-z0-9]+(?:['’\-][A-Za-z0-9]+)*/g;
  const words = (t.match(wordRe) || []).length;
  const chars = [...t.replace(wordRe, '').replace(/[\s\x21-\x2F\x3A-\x40\x5B-\x60\x7B-\x7E]/g, '')].length; // ASCII punctuation isn't counted
  return { chars, words };
}
function currentSelectionText() {
  const ta = document.getElementById('e-input');
  if (urlViewMode) {
    const g = window.getSelection();
    return (g && g.rangeCount && document.getElementById('e-view').contains(g.anchorNode)) ? g.toString() : '';
  }
  return (document.activeElement === ta && ta.selectionEnd > ta.selectionStart) ? ta.value.slice(ta.selectionStart, ta.selectionEnd) : '';
}
function squashSelection() {
  const ta = document.getElementById('e-input');
  const a = ta.selectionStart, b = ta.selectionEnd;
  if (urlViewMode || b <= a) return;
  const out = ta.value.slice(a, b).replace(/[\s\u3000]+/g, '');
  ta.focus();
  ta.setSelectionRange(a, b);
  // execCommand keeps the browser's undo history (Ctrl+Z restores the original); fall back to setRangeText.
  let ok = false;
  try { ok = document.execCommand('insertText', false, out); } catch(e) {}
  if (!ok) { ta.setRangeText(out, a, b, 'end'); ta.dispatchEvent(new Event('input', { bubbles: true })); }
  ta.setSelectionRange(a, a + out.length);
  onEdit();
  updateCharCount();
}
function updateCharCount() {
  const el = document.getElementById('e-charcount');
  const sel = currentSelectionText();
  const ta0 = document.getElementById('e-input');
  const rawSel = urlViewMode ? '' : ta0.value.slice(ta0.selectionStart, ta0.selectionEnd);
  const keep = document.activeElement === ta0 || document.activeElement === document.getElementById('e-squash');
  document.getElementById('e-squash').style.display = (keep && /[\s\u3000]/.test(rawSel)) ? '' : 'none';
  if (sel.trim()) {
    const { chars, words } = countSelection(sel);
    const parts = [];
    if (chars) parts.push(chars.toLocaleString('ja-JP') + '字');
    if (words) parts.push(words.toLocaleString('ja-JP') + '語');
    if (parts.length) { el.textContent = '選択 ' + parts.join(' + '); el.style.color = 'var(--amber)'; return; }
  }
  el.style.color = '';
  el.textContent = document.getElementById('e-input').value.length.toLocaleString('ja-JP') + '字';
}
['select', 'keyup', 'mouseup', 'touchend'].forEach(ev =>
  document.getElementById('e-input').addEventListener(ev, updateCharCount));
document.getElementById('e-input').addEventListener('blur', () => setTimeout(updateCharCount, 300)); // small delay so a tap on the 詰める button isn't lost
document.addEventListener('selectionchange', () => { if (document.getElementById('editor').classList.contains('open') || !isMobileLayout()) updateCharCount(); });

/* Enter in the title box jumps the cursor into the body. isComposing guards
   the Enter that merely confirms a Japanese IME conversion (that one must
   stay a plain "confirm", not move focus). */
document.getElementById('e-title').addEventListener('keydown', e => {
  if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
  e.preventDefault();
  const body = document.getElementById('e-input');
  body.focus();
  body.setSelectionRange(0, 0); // top of the body, not wherever the caret was last left
});

/* ── Focus mode: hide sidebar + card list, editor pane keeps its own layout ── */
let focusMode = false;
function toggleFocusMode() {
  focusMode = !focusMode;
  document.getElementById('app').classList.toggle('focus-mode', focusMode);
  document.getElementById('btn-focus').className = focusMode ? 'ebtn active' : 'ebtn';
}

function onEdit() {
  if (inTrash || !currentId) return;
  setStatus('…');
  const localNote = notes.find(n => n.id === currentId);
  const type = (localNote && localNote.__pendingCreate) ? 'create' : 'update';
  savePendingDraft(currentId, draftFor(currentId, type, {
    title: document.getElementById('e-title').value,
    content: document.getElementById('e-input').value,
    theme: currentTags
  }));
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, 900);
  scheduleConflictUpdate();
}

/* ── Tag chips: pick from existing tags, or type a new one and press Enter ── */
function renderTagChips() {
  const el = document.getElementById('e-tags-chips');
  el.innerHTML = '';
  currentTags.forEach(t => {
    const chip = document.createElement('span');
    chip.className = 'tag-chip removable';
    chip.textContent = t;
    if (!inTrash) {
      const rm = document.createElement('button');
      rm.type = 'button';
      rm.textContent = '×';
      rm.setAttribute('aria-label', 'タグを削除');
      rm.onclick = () => removeTag(t);
      chip.appendChild(rm);
    }
    el.appendChild(chip);
  });
}

function addTag(t) {
  t = t.trim();
  if (!t || currentTags.includes(t)) return;
  currentTags.push(t);
  renderTagChips();
  onEdit();
}

function removeTag(t) {
  currentTags = currentTags.filter(x => x !== t);
  renderTagChips();
  onEdit();
}

function allKnownTags() {
  const s = new Set();
  notes.forEach(n => (n.theme || []).forEach(t => s.add(t)));
  return [...s];
}

function onTagInput() {
  const val = document.getElementById('e-tag-input').value.trim().toLowerCase();
  const box = document.getElementById('e-tag-suggest');
  box.innerHTML = '';
  if (!val) { box.style.display = 'none'; return; }
  const matches = allKnownTags().filter(t => !currentTags.includes(t) && t.toLowerCase().includes(val)).slice(0, 6);
  if (!matches.length) { box.style.display = 'none'; return; }
  matches.forEach(t => {
    const item = document.createElement('div');
    item.className = 'tag-suggest-item';
    item.textContent = t;
    item.onclick = () => pickSuggestion(t);
    box.appendChild(item);
  });
  box.style.display = 'block';
}

function pickSuggestion(t) {
  addTag(t);
  const input = document.getElementById('e-tag-input');
  input.value = '';
  document.getElementById('e-tag-suggest').style.display = 'none';
  input.focus();
}

function onTagKeydown(e) {
  if (e.key === 'Enter') {
    e.preventDefault();
    const input = document.getElementById('e-tag-input');
    addTag(input.value);
    input.value = '';
    document.getElementById('e-tag-suggest').style.display = 'none';
  } else if (e.key === 'Escape') {
    document.getElementById('e-tag-suggest').style.display = 'none';
  }
}

/* If there's a debounced save still pending for the note currently open,
   run it right now instead of leaving it on a timer. Without this, switching
   notes (or closing the editor) before the 900ms debounce fires means that
   timer still goes off later — by then `currentId` may point at a different
   note, or have been cleared, so the save either silently no-ops or (worse)
   saves stale form content under the wrong note's id. Call this before
   currentId changes, while it still refers to the note being left. */
function flushPendingSave() {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
    save();
  }
}

/* Every save-like operation (interactive typing, and background flushing of
   offline/leftover drafts) is chained through here so at most one runs at a
   time. Without this, a background flush and active typing on the same note
   could interleave and read editBaseUpdatedAt before the other had updated
   it — each misreading the other's just-completed write as an external
   change and forking a spurious "conflict copy" even on one device, online. */
let saveChain = Promise.resolve();
function enqueueSave(fn) {
  saveChain = saveChain.then(fn, fn);
  return saveChain;
}
function save() {
  return enqueueSave(doSave);
}

async function doSave() {
  saveTimer = null;
  if (!currentId || inTrash) return;
  const title   = document.getElementById('e-title').value;
  const content = document.getElementById('e-input').value;
  const theme   = currentTags;
  const savingId = currentId;
  const localNote = notes.find(n => n.id === savingId);
  const isNew = !!(localNote && localNote.__pendingCreate);
  const baseUpdatedAt = editBaseUpdatedAt;
  try {
    const result = await attemptSyncNote(savingId, { title, content, theme }, {
      isNew, baseUpdatedAt,
      sort_order: localNote ? localNote.sort_order : 0,
      pinned: localNote ? !!localNote.pinned : false,
      folderId: localNote ? (localNote.folder_id || null) : null
    });
    clearPendingDraft(savingId); // successfully synced — the local draft is no longer needed

    if (result.mode === 'fork') {
      recordConflictPair(result.copy.id, result.originalId);
      if (currentId === savingId) {
        currentId = result.copy.id;
        editBaseUpdatedAt = result.copy.updated_at;
        document.getElementById('e-title').value = result.copy.title;
        updateConflictView();
      }
      renderThemes();
      renderGrid();
      setStatus('他の端末の変更と競合したためコピーを保存しました');
      setTimeout(() => setStatus(''), 4000);
      return;
    }

    if ((result.mode === 'update' || result.mode === 'created' || result.mode === 'noop') && currentId === savingId) editBaseUpdatedAt = result.updatedAt;
    renderThemes();
    renderGridRow(savingId);
    setStatus('保存済み ✓', 'ok');
    setTimeout(() => setStatus(''), 2500);
  } catch(e) {
    // Offline or unreachable — the draft written in onEdit() stays in localStorage
    // and flushPendingEdits() will retry once the connection comes back. Still
    // re-render so this note's card picks up the "未送信" dot right away.
    setStatus('オフライン・未送信', 'err');
    renderGridRow(savingId);
  }
}
