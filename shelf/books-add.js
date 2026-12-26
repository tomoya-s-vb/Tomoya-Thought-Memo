/* Tomoya Shelf の「追加」画面（本体 index.html の「追加」タブ）。
   Amazon のリンクか ISBN を貼る → book-lookup（openBD・国立国会図書館）で書誌と表紙の下見を出す
   → ステータスなどを選んで「登録」で book-write がその場で Notion にページを作る（表紙が取れなければ要確認「表紙なし」）。
   書名が読み取れなかったリンク（Kindle版や短縮リンクなど）だけは「登録待ちに入れる」で book_inbox に入れ、毎朝の定期処理が Amazon を開いて登録する。
   「手で入れる」も book-write で直接作る。
   食べログのリンクを貼ったときは、お店の登録画面（books-shops.js）に切り替える。
   食べログと Amazon 以外のリンクを貼ったときは、持ち物の登録画面（books-items.js）に切り替える。Amazon で本が見つからなければ持ち物にも回せる。
   映画.com・Filmarks・Netflix のリンクか「映画として登録」は、映画・舞台の登録画面（books-movies.js）に切り替える。
   BooksAdd.mount(要素, ctx) で使う。ctx = { sb, uid, options(prop) → [{name, grp}], items() → 写し, inbox() → 登録待ちの行,
     toast(msg), onCreated(item), onQueued(row), onOpenExisting(item)（なければ「開く」は出さない） } */
(function (root) {
  const B = root.Books;
  const LAST_KEY = 'booksAddLast';   // 前回選んだステータス・保管場所・予算源を覚えておく

  /* Edge Function を呼ぶ。失敗したときは、関数が返した説明（message）を Error にして投げる。 */
  async function call(sb, name, body) {
    const { data, error } = await sb.functions.invoke(name, { body });
    if (error) {
      let m = error.message;
      try { const j = await error.context.json(); m = j.message || j.error || m; } catch (e) {}
      throw new Error(m);
    }
    return data;
  }

  function mount(el, ctx) {
    let draft = null, sources = {}, tags = [], busy = false, dup = null, queuedDup = null;
    let fromInput = '';   // 下見をしたときに貼ってあった文字（登録待ちに入れるときに使う）
    let last = {};
    try { last = JSON.parse(localStorage.getItem(LAST_KEY) || '{}'); } catch (e) {}

    el.innerHTML = `
      <div class="card">
        <h3>本・動画・お店・映画・持ち物のリンク</h3>
        <div class="toolbar">
          <input type="search" class="add-input" placeholder="https://amzn.asia/d/… ・978… ・YouTube・食べログ・商品のリンク" enterkeyhint="go" autocomplete="off">
          <button class="primary add-fetch">取得</button>
          <button class="ghost add-movie">映画として登録</button>
        </div>
        <div class="muted add-hint">本のリンクを貼って「取得」を押すと、分かる範囲で書名・著者・表紙を出します。「登録」でそのままNotionにページができます。YouTube・Spotify・Apple Podcast のリンクなら、題名とサムネイルを取って「動画・音声」に登録できます。食べログのリンクなら、行きたい店か行った店としてEat Outに登録できます。映画・舞台は、映画.comのリンクを貼るか、題名を入れて「映画として登録」を押してください（監督・公開年・ポスターは、映画.comのリンクがあれば翌朝に入ります）。ほかのお店の商品リンクなら、欲しいものか持っているものとして所有物一覧に登録できます。<button class="linklike add-manual">本を手で入れる</button>・<button class="linklike add-manual-item">持ち物を手で入れる</button></div>
        <div class="add-msg"></div>
      </div>
      <div class="add-form"></div>`;
    const $ = sel => el.querySelector(sel);
    const input = $('.add-input');

    input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); lookup(); } });
    $('.add-fetch').onclick = lookup;
    $('.add-movie').onclick = () => { const v = input.value.trim(); if (v) movie(v); else { ctx.toast('題名か映画.comのリンクを入れてください'); input.focus(); } };

    // 映画・舞台の登録画面（books-movies.js）
    function movie(v) {
      draft = null; dup = null; queuedDup = null; fromInput = v; msg('');
      root.BooksMovies.renderAdd($('.add-form'), v, {
        sb: ctx.sb, call, options: ctx.options, items: ctx.items, toast: ctx.toast,
        onCancel: reset, onCreated: item => { reset(); ctx.onCreated && ctx.onCreated(item); },
      });
    }
    $('.add-manual').onclick = () => { draft = { kind: 'Book' }; sources = {}; fromInput = ''; renderForm(); };

    // 持ち物の登録画面（text が空なら手で入れる）
    function showItem(text) {
      draft = null; dup = null; queuedDup = null; fromInput = text || ''; msg('');
      const done = () => { reset(); ctx.onItemDone && ctx.onItemDone(); };
      root.BooksItems.renderAdd($('.add-form'), text || '', { onCancel: reset, onQueued: done, onCreated: done });
    }
    // Amazon のリンクで本が見つからなかったときに、持ち物として登録できるようにする
    function itemSwitch(v) {
      if (!root.BooksItems || !root.BooksItems.isAmazon(v)) return '';
      return `<div class="btn-row"><button class="ghost sm add-as-item">本ではなく持ち物として登録</button></div>`;
    }
    el.addEventListener('click', e => { if (e.target.closest('.add-as-item')) { e.preventDefault(); showItem(fromInput); } if (e.target.closest('.add-manual-item')) { e.preventDefault(); showItem(''); } });
    function msg(html, cls) { $('.add-msg').innerHTML = html ? `<div class="banner ${cls || ''}" style="margin:10px 0 0">${html}</div>` : ''; }

    async function lookupMedia(v) {
      const url = B.mediaLink(v);
      busy = true; $('.add-fetch').disabled = true; $('.add-fetch').textContent = '取得中…'; msg('');
      fromInput = v;
      try {
        const data = await call(ctx.sb, 'media-lookup', { input: url });
        if (data.error) throw new Error(data.message || data.error);
        draft = { kind: 'YouTube/Podcast', ...data.draft };
        sources = {};
        msg('');
      } catch (e) {
        draft = { kind: 'YouTube/Podcast', url }; sources = {};
        msg('題名とサムネイルを取れませんでした。題名を入れて「登録」してください。<br><span class="muted">' + esc(e.message || e) + '</span>', 'bad');
      } finally {
        busy = false; $('.add-fetch').disabled = false; $('.add-fetch').textContent = '取得';
      }
      renderForm();
    }

    async function lookup() {
      const v = input.value.trim();
      if (!v || busy) return;
      // 映画.com などのリンクなら、映画・舞台の登録画面を出す
      if (root.BooksMovies && root.BooksMovies.isMovieLink(v)) { movie(v); return; }
      // 食べログのリンクなら、お店の登録画面（行きたい店）を出す
      if (root.BooksShops && root.BooksShops.isShopLink(v)) {
        draft = null; dup = null; queuedDup = null; fromInput = v; msg('');
        root.BooksShops.renderAdd($('.add-form'), v, { onCancel: reset, onQueued: row => { reset(); ctx.onShopQueued && ctx.onShopQueued(row); }, onCreated: item => { reset(); ctx.onShopQueued && ctx.onShopQueued(item); } });
        return;
      }
      // YouTube・Spotify・Apple Podcast のリンクなら、題名とサムネイルを取って「動画・音声」の下書きにする
      if (B.mediaLink(v)) { await lookupMedia(v); return; }
      // 食べログと Amazon 以外のリンクなら、持ち物の登録画面（欲しい・持っている）を出す
      if (root.BooksItems && root.BooksItems.isItemLink(v)) { showItem(v); return; }
      busy = true; $('.add-fetch').disabled = true; $('.add-fetch').textContent = '取得中…'; msg('');
      fromInput = v;
      const linkLike = /^https?:\/\//i.test(v) || /amzn\.|amazon\./i.test(v);
      try {
        const data = await call(ctx.sb, 'book-lookup', { input: v });
        if (data.error) {
          // 下見ができなくても、Amazon のリンクなら登録待ちには入れられる（毎朝の処理が Amazon を開く）
          if (linkLike) { draft = { kind: 'Book', url: v }; sources = {}; msg('この場では書誌を読み取れませんでした。そのまま登録待ちに入れれば、毎朝の処理がAmazonから読み取ります。' + itemSwitch(v)); renderForm(); }
          else msg(esc(data.message || data.error), 'bad');
          return;
        }
        draft = { kind: 'Book', ...data.draft };
        sources = data.sources || {};
        const notes = (data.notes || []).map(esc);
        if (data.missing && data.missing.length) {
          const names = { title: '書名', authors: '著者', publisher: '出版社', published_year: '出版年', isbn: 'ISBN', description: '紹介文', cover_url: '表紙' };
          notes.push('取れなかった項目：' + data.missing.map(m => names[m] || m).join('、'));
        }
        if (!draft.title && itemSwitch(v)) notes.push('本として読み取れませんでした。' + itemSwitch(v));
        msg(notes.join('<br>'), notes.length ? '' : 'good');
        renderForm();
      } catch (e) {
        if (linkLike) { draft = { kind: 'Book', url: v }; sources = {}; renderForm(); }
        msg('この場では読み取れませんでした。' + (linkLike ? 'そのまま登録待ちに入れれば、毎朝の処理がAmazonから読み取ります。' : 'もう一度お試しいただくか、「手で入れる」で入力してください。') + '<br><span class="muted">' + esc(e.message || e) + '</span>' + itemSwitch(v), linkLike ? '' : 'bad');
      } finally {
        busy = false; $('.add-fetch').disabled = false; $('.add-fetch').textContent = '取得';
      }
    }

    function opts(prop) { return (ctx.options(prop) || []).map(o => o.name); }
    function selectHtml(name, list, value, allowEmpty) {
      return `<select data-f="${name}">${allowEmpty ? '<option value="">（なし）</option>' : ''}${list.map(o => `<option${o === value ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select>`;
    }
    function src(f) { return sources[f] ? `<span class="src">${esc(sources[f])}</span>` : ''; }

    function renderForm() {
      const pubs = opts('publisher');
      const matched = B.bestOption(draft.publisher, pubs);
      const pub = matched || draft.publisher || '';
      const statuses = opts('status');
      const status = last.status && statuses.includes(last.status) ? last.status : (statuses.includes('積読') ? '積読' : statuses[0]);
      tags = [];
      const media = !!B.mediaLink(draft.url);
      dup = B.findDuplicate(ctx.items(), draft) || (media ? ctx.items().find(i => !i.removed && i.url === draft.url) : null) || null;
      queuedDup = B.findQueued(ctx.inbox ? ctx.inbox() : [], draft, fromInput);
      // 書名まで読み取れたらその場で登録する。読み取れなかったリンクだけ、登録待ち（毎朝の処理）に回せる
      const queue = !!fromInput && !draft.title && !media;   // 登録待ちは Amazon の本だけ
      $('.add-form').innerHTML = `
        ${dup ? `<div class="banner">すでに本棚にあります：<b>${esc(dup.title)}</b>
          <div class="btn-row">${ctx.onOpenExisting ? '<button class="ghost sm add-open">その本を開く</button>' : ''}</div></div>` : ''}
        ${queuedDup ? `<div class="banner">すでに登録待ちに入っています：<b>${esc(queuedDup.title_hint || queuedDup.url || queuedDup.input)}</b></div>` : ''}
        <div class="card form">
          <div class="add-draft-top">
            <div class="cover">${draft.cover_url ? `<img ${media ? 'class="wide" ' : ''}src="${esc(draft.cover_url)}" alt="" referrerpolicy="no-referrer">` : `<div class="ph"><b>${esc(draft.title || '表紙なし')}</b><span></span></div>`}</div>
            <div style="flex:1;min-width:0;display:grid;gap:10px">
              <label class="f">書名${src('title')}<input type="text" data-f="title" value="${esc(draft.title)}"></label>
              <label class="f">著者・作者${src('authors')}<input type="text" data-f="authors" value="${esc(draft.authors)}" placeholder="著者, 著者(訳者)"></label>
            </div>
          </div>
          <div class="two">
            <label class="f">種別${selectHtml('kind', opts('kind').length ? opts('kind') : B.KINDS, draft.kind || 'Book')}</label>
            <label class="f">ステータス${selectHtml('status', statuses, status)}</label>
          </div>
          <div class="two">
            <label class="f">保管場所${selectHtml('storage_place', opts('storage_place'), last.storage_place || '', true)}</label>
            <label class="f">予算源${selectHtml('budget_source', opts('budget_source'), last.budget_source || '', true)}</label>
          </div>
          <div class="two">
            <label class="f">出版社${src('publisher')}<input type="text" data-f="publisher" list="add-pubs" value="${esc(pub)}">
              ${draft.publisher && matched && matched !== draft.publisher ? `<span class="muted">読み取り：${esc(draft.publisher)}</span>` : ''}
              ${pub && !pubs.includes(pub) ? '<span class="muted">新しい選択肢として登録します</span>' : ''}</label>
            <label class="f">出版年${src('published_year')}<input type="number" data-f="published_year" value="${esc(draft.published_year)}" inputmode="numeric"></label>
          </div>
          <datalist id="add-pubs">${pubs.map(p => `<option value="${esc(p)}">`).join('')}</datalist>
          <div class="two">
            <label class="f">ISBN${src('isbn')}<input type="text" data-f="isbn" value="${esc(draft.isbn)}" inputmode="numeric"></label>
            <label class="f">取得日付<input type="date" data-f="acquired_on" value="${esc(B.isoDay())}"></label>
          </div>
          <label class="f">URL<input type="url" data-f="url" value="${esc(draft.url)}"></label>
          <div class="f tag-picker"><span class="muted">Tag</span>
            <input type="search" class="tag-q" placeholder="Tagをさがす" style="margin:4px 0 6px">
            <div class="chips tag-chips"></div></div>
          <label class="f">購入・保存の理由・一言感想<textarea data-f="comment"></textarea></label>
          ${queue ? '<div class="muted">書名を読み取れなかったので、書名を入れて「登録」するか、「登録待ちに入れる」で明日の朝の処理にAmazonから読み取ってもらえます。</div>'
            : fromInput && !draft.cover_url && !media ? '<div class="muted">表紙が取れなかったので、要確認（表紙なし）を付けて登録します。翌朝の処理が表紙を埋めます。</div>' : ''}
          <div class="form-actions">
            <button class="ghost add-clear">やめる</button>
            ${queue ? `<button class="ghost add-queue">${dup || queuedDup ? 'それでも登録待ちに入れる' : '登録待ちに入れる'}</button>` : ''}
            <button class="primary add-save">${dup ? 'それでも登録' : '登録'}</button>
          </div>
        </div>`;
      const tq = $('.tag-q');
      const renderTags = () => {
        const q = B.norm(tq.value);
        const all = opts('tags');
        const list = all.filter(t => tags.includes(t) || !q || B.norm(t).includes(q));
        $('.tag-chips').innerHTML = list.map(t => `<button class="chip${tags.includes(t) ? ' on' : ''}" data-t="${esc(t)}">${esc(t)}</button>`).join('') || '<span class="muted">該当なし</span>';
      };
      tq.oninput = renderTags;
      $('.tag-chips').onclick = e => {
        const b = e.target.closest('[data-t]'); if (!b) return;
        e.preventDefault();
        const t = b.dataset.t;
        tags = tags.includes(t) ? tags.filter(x => x !== t) : [...tags, t];
        renderTags();
      };
      renderTags();
      $('.add-clear').onclick = reset;
      $('.add-save').onclick = save;
      const qb = $('.add-queue'); if (qb) qb.onclick = enqueue;
      const op = $('.add-open'); if (op) op.onclick = () => ctx.onOpenExisting(dup);
    }

    function reset() { draft = null; dup = null; queuedDup = null; fromInput = ''; $('.add-form').innerHTML = ''; input.value = ''; msg(''); }

    function remember(v) {
      last = { status: v.status, storage_place: v.storage_place, budget_source: v.budget_source };
      try { localStorage.setItem(LAST_KEY, JSON.stringify(last)); } catch (e) {}
    }

    /* 登録待ちの箱（book_inbox）に入れる。Notion へのページ作りは毎朝の定期処理が行う。 */
    async function enqueue() {
      if (busy) return;
      const v = collect();
      busy = true;
      const btn = $('.add-queue'); btn.disabled = true; btn.textContent = '入れています…';
      const preset = {
        kind: v.kind || 'Book', status: v.status || null,
        storage_place: v.storage_place || null, budget_source: v.budget_source || null,
        acquired_on: v.acquired_on || null, tags, comment: v.comment || null,
        publisher: v.publisher || null, published_year: v.published_year ? Number(v.published_year) : null,
        cover_url: draft.cover_url || null,
      };
      const row = {
        input: fromInput, url: B.canonAmazon(v.url || draft.url) || null, isbn: v.isbn || null,
        title_hint: v.title || null, authors_hint: v.authors || null, preset,
      };
      try {
        const { data, error } = await ctx.sb.from('book_inbox').insert(row).select().single();
        if (error) throw error;
        remember(v);
        ctx.toast('登録待ちに入れました。明日の朝までにNotionに登録されます');
        reset();
        ctx.onQueued && ctx.onQueued(data);
      } catch (e) {
        ctx.toast('登録待ちに入れられませんでした：' + (e.message || e));
      } finally {
        busy = false;
        const b2 = $('.add-queue'); if (b2) { b2.disabled = false; b2.textContent = '登録待ちに入れる'; }
      }
    }

    function collect() {
      const v = {};
      el.querySelectorAll('.add-form [data-f]').forEach(i => { v[i.dataset.f] = i.value.trim(); });
      return v;
    }

    async function save() {
      if (busy) return;
      const v = collect();
      if (!v.title) { ctx.toast('書名を入れてください'); return; }
      busy = true;
      const btn = $('.add-save'); btn.disabled = true; btn.textContent = '登録中…';
      const item = {
        title: v.title, authors: v.authors, kind: v.kind, status: v.status,
        storage_place: v.storage_place || null, budget_source: v.budget_source || null,
        publisher: v.publisher || null, published_year: v.published_year ? Number(v.published_year) : null,
        isbn: v.isbn || null, acquired_on: v.acquired_on || null, url: B.canonAmazon(v.url) || null,
        comment: v.comment, tags,
      };
      // 貼ったリンクから表紙が取れなかった本は、要確認（表紙なし）を付けて登録する。翌朝の定時処理が表紙を埋める
      const media = !!B.mediaLink(item.url);
      if (fromInput && !draft.cover_url && !media) { item.needs_check = true; item.needs_check_reason = '表紙なし'; }
      try {
        // 動画・音声のサムネイルは、ページを作ったあとに media-lookup が Notion の表紙に入れる
        const data = await call(ctx.sb, 'book-write', { op: 'create', item, cover_url: media ? null : draft.cover_url || null, force: !!dup });
        if (data.duplicate) { dup = data.duplicate; renderForm(); ctx.toast('すでに本棚にあります'); return; }
        if (data.error) throw new Error(data.message || data.error);
        remember(v);
        let note = (data.notes || []).join('、');
        if (media) {
          btn.textContent = 'サムネイルを保存中…';
          try {
            const c = await call(ctx.sb, 'media-lookup', { mode: 'cover', id: data.item.id });
            if (c.error || c.result === 'no_image') note = 'サムネイルは保存できませんでした';
          } catch (e) { note = 'サムネイルは保存できませんでした'; }
        }
        ctx.toast('Notionに登録しました' + (note ? '（' + note + '）' : ''));
        reset();
        ctx.onCreated && ctx.onCreated(data.item);
        if (media && ctx.refresh) ctx.refresh(data.item.id);
      } catch (e) {
        ctx.toast('登録できませんでした：' + (e.message || e));
      } finally {
        busy = false;
        const b2 = $('.add-save'); if (b2) { b2.disabled = false; b2.textContent = dup ? 'それでも登録' : '登録'; }
      }
    }

    return { prefill(v) { input.value = v; lookup(); } };
  }

  root.BooksAdd = { mount, call };
})(typeof self !== 'undefined' ? self : this);
