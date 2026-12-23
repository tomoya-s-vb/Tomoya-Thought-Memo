/* Tomoya Books の読書メモ。
   ・入力が止まって1秒ほどで Supabase（book_notes）に保存。電波がないときは端末に残し、つながったら送る。
   ・閉じたとき／5分入力がないときに、book-notes-push が Notion の🌟内容メモに反映（毎晩の定時実行でも反映）。
   ・前回の反映のあと Notion 側が直されていたら上書きせず、どちらを残すか選べるようにする。 */
(function (root) {
  const B = root.Books;
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const $ = id => document.getElementById(id);
  const LOCAL = id => 'bookNote:' + id;
  const SAVE_MS = 1000, IDLE_PUSH_MS = 5 * 60 * 1000;

  let ctx = null;
  let pageId = null, row = null, dirty = false, saving = false, pushing = false;
  let saveT = null, idleT = null, saveState = '', notionState = '', notionBad = false;

  function readLocal(id) { try { return JSON.parse(localStorage.getItem(LOCAL(id)) || 'null'); } catch (e) { return null; } }
  function writeLocal(id, v) { try { localStorage.setItem(LOCAL(id), JSON.stringify(v)); } catch (e) {} }

  function setStatus(save, notion, bad) {
    if (save != null) saveState = save;
    if (notion != null) { notionState = notion; notionBad = !!bad; }
    const el = $('notes-st');
    el.textContent = [saveState, notionState].filter(Boolean).join(' ・ ');
    el.classList.toggle('bad', notionBad);
  }
  function notionLine() {
    if (!row) return '';
    if (row.conflict) return 'Notionで変更されています';
    if (row.pushed_at && row.body === (row.pushed_body ?? '')) return 'Notionに反映済み ' + B.fmtTime(row.pushed_at);
    return 'Notionに未反映';
  }

  function init(c) {
    ctx = c;
    const ta = $('notes-text');
    ta.addEventListener('input', onInput);
    $('notes-back').onclick = () => close(false);
    $('notes-push').onclick = () => push(false);
    document.querySelectorAll('#notes-sheet [data-mark]').forEach(b => {
      // ボタンを押してもキーボードが閉じないように、mousedown で入力欄からフォーカスを外さない
      b.addEventListener('mousedown', e => e.preventDefault());
      b.onclick = () => {
        const r = B.insertMark(ta.value, ta.selectionStart, b.dataset.mark);
        ta.value = r.text; ta.focus(); ta.setSelectionRange(r.pos, r.pos);
        onInput();
      };
    });
    addEventListener('online', () => { if (pageId && dirty) save(); });
    document.addEventListener('visibilitychange', () => { if (document.hidden && pageId && dirty) save(); });
  }

  async function open(id) {
    const it = ctx.byId(id);
    pageId = id; row = null; dirty = false;
    $('notes-ttl').textContent = it ? it.title : '読書メモ';
    $('notes-conflict').hidden = true;
    const ta = $('notes-text');
    const local = readLocal(id);
    ta.value = local ? local.body : '';
    ta.disabled = !local;
    setStatus(local ? '' : '読み込み中…', '');
    ctx.sheetOpen('notes-sheet');
    try {
      const { data, error } = await ctx.sb.from('book_notes').select('*').eq('page_id', id).maybeSingle();
      if (error) throw error;
      row = data;
      if (!row) {
        // はじめて開いた本：Notion の🌟内容メモに書いてあれば、それを最初の中身にする
        try {
          const r = await ctx.call('book-notes-push', { mode: 'pull', id });
          if (r.error === 'notion_token_missing') {
            const ins = await ctx.sb.from('book_notes').insert({ page_id: id, body: local ? local.body : '' }).select('*').single();
            if (ins.error) throw ins.error;
            row = ins.data;
          } else {
            row = r.note;
            if (r.unsupported && r.unsupported.length) ctx.toast('🌟内容メモに画像などがあるため、文字の部分だけを読み込みました');
          }
        } catch (e) {
          const ins = await ctx.sb.from('book_notes').insert({ page_id: id, body: local ? local.body : '' }).select('*').single();
          if (ins.error) throw ins.error;
          row = ins.data;
        }
      }
      if (pageId !== id) return;
      // 端末に送れていない書きかけがあれば、そちらを使う
      if (local && local.dirty && (!row.updated_at || new Date(local.at) > new Date(row.updated_at))) {
        ta.value = local.body; dirty = true; scheduleSave(0);
      } else {
        ta.value = row.body || '';
        writeLocal(id, { body: ta.value, dirty: false, at: new Date().toISOString() });
      }
      ta.disabled = false;
      setStatus(dirty ? '保存中…' : '保存済み', notionLine(), row.conflict);
      if (row.conflict) showConflict(null);
    } catch (e) {
      ta.disabled = false;
      setStatus(local ? '端末の下書きを表示中（電波が戻ったら保存します）' : '読み込めませんでした', '', true);
      if (local) dirty = !!local.dirty;
    }
    // 続きから書けるよう、最後の行にカーソルを置く
    requestAnimationFrame(() => {
      ta.focus();
      const n = ta.value.length;
      ta.setSelectionRange(n, n);
      ta.scrollTop = ta.scrollHeight;
    });
  }

  function onInput() {
    if (!pageId) return;
    dirty = true;
    writeLocal(pageId, { body: $('notes-text').value, dirty: true, at: new Date().toISOString() });
    setStatus('保存中…', null);
    scheduleSave(SAVE_MS);
    clearTimeout(idleT);
    idleT = setTimeout(() => push(false), IDLE_PUSH_MS);
  }

  function scheduleSave(ms) { clearTimeout(saveT); saveT = setTimeout(save, ms); }

  async function save() {
    if (!pageId || saving) return;
    saving = true;
    const id = pageId;
    const body = $('notes-text').value;
    try {
      const { data, error } = await ctx.sb.from('book_notes').upsert({ page_id: id, body }, { onConflict: 'page_id' }).select('*').single();
      if (error) throw error;
      if (pageId === id) {
        row = data;
        if ($('notes-text').value === body) {
          dirty = false;
          writeLocal(id, { body, dirty: false, at: new Date().toISOString() });
          setStatus('保存済み', notionLine(), row.conflict);
        }
      }
    } catch (e) {
      setStatus('端末に保存しました（電波が戻ったら送ります）', null);
    } finally {
      saving = false;
      if (pageId === id && dirty && $('notes-text').value !== body) scheduleSave(SAVE_MS);
    }
  }

  async function push(force) {
    if (!pageId || pushing) return;
    const id = pageId;
    clearTimeout(idleT);
    if (dirty) { clearTimeout(saveT); await save(); }
    if (dirty) return;   // まだ保存できていない
    if (!force && row && row.pushed_at && row.body === (row.pushed_body ?? '') && !row.conflict) { setStatus(null, notionLine()); return; }
    pushing = true;
    setStatus(null, 'Notionに反映中…');
    try {
      const r = await ctx.call('book-notes-push', { mode: 'push', id, force: !!force });
      if (pageId !== id) return;
      if (r.error === 'notion_token_missing') { setStatus(null, 'Notionとの接続がまだのため未反映（サイトには保存済み）'); return; }
      if (r.error) { setStatus(null, r.message || r.error, true); return; }
      if (r.note) row = r.note;
      if (r.conflict) { setStatus(null, 'Notionで変更されています', true); showConflict(r.notion_text); return; }
      if (r.blocked) { setStatus(null, '反映を止めました', true); ctx.toast(r.message); return; }
      $('notes-conflict').hidden = true;
      setStatus(null, notionLine());
      ctx.onPushed && ctx.onPushed(id);
    } catch (e) {
      if (pageId === id) setStatus(null, 'Notionに反映できませんでした（あとでもう一度試します）', true);
    } finally { pushing = false; }
  }

  async function showConflict(notionText) {
    const box = $('notes-conflict');
    if (notionText == null) {
      try { const r = await ctx.call('book-notes-push', { mode: 'pull', id: pageId }); notionText = r.notion_text || ''; } catch (e) { notionText = '（読み込めませんでした）'; }
    }
    box.hidden = false;
    box.innerHTML = `Notionの🌟内容メモが、前回の反映のあとに直されています。どちらを残しますか？
      <pre>${esc(notionText || '（空）')}</pre>
      <div class="btns">
        <button class="ghost sm" id="nc-site">サイトの内容でNotionを上書き</button>
        <button class="ghost sm" id="nc-notion">Notionの内容を読書メモに取り込む</button>
      </div>`;
    $('nc-site').onclick = () => { box.hidden = true; push(true); };
    $('nc-notion').onclick = async () => {
      try {
        const r = await ctx.call('book-notes-push', { mode: 'pull', id: pageId, adopt: true });
        row = r.note;
        $('notes-text').value = row.body || '';
        dirty = false;
        writeLocal(pageId, { body: row.body || '', dirty: false, at: new Date().toISOString() });
        box.hidden = true;
        setStatus('保存済み', notionLine());
      } catch (e) { ctx.toast('取り込めませんでした：' + e.message); }
    };
  }

  // 閉じるときは、保存してから Notion に反映する（反映は待たずに閉じる）
  function close(fromPop) {
    const id = pageId, body = $('notes-text').value, wasDirty = dirty, cur0 = row;
    clearTimeout(idleT); clearTimeout(saveT);
    pageId = null; row = null; dirty = false;
    ctx.sheetClose('notes-sheet', fromPop);
    if (!id) return;
    (async () => {
      let cur = cur0;
      if (wasDirty) {
        const { data, error } = await ctx.sb.from('book_notes').upsert({ page_id: id, body }, { onConflict: 'page_id' }).select('*').single();
        if (error) return;   // 端末の下書きに残っているので、次に開いたときに送る
        cur = data;
        writeLocal(id, { body, dirty: false, at: new Date().toISOString() });
      }
      if (!cur || cur.conflict || !cur.body) return;
      if (cur.pushed_at && cur.body === (cur.pushed_body ?? '')) return;
      try {
        const r = await ctx.call('book-notes-push', { mode: 'push', id });
        if (r && r.conflict) ctx.toast('Notionで変更されていたので、反映を止めました。読書メモを開くと選べます');
        else if (r && r.note) ctx.onPushed && ctx.onPushed(id);
      } catch (e) { /* 毎晩の反映で拾う */ }
    })();
  }

  root.BooksNotes = { init, open, close };
})(typeof self !== 'undefined' ? self : this);
