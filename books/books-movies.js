/* 映画・舞台の登録画面。「追加」に映画.comなどのリンクを貼ったとき、または「映画をさがす」で題名を入れたときに出す。
   正本は Notion の Input List（種別「映画」「舞台」）。見たいものはステータス「見たい」、見たものは「視聴済」と見た日（読了日）。
   movie-lookup が映画.comの作品ページから題名・監督・公開年・ポスターを読み、book-write がその場で Notion にページを作る。
   Filmarks は読めないので、リンクだけ入れて題名などは手で入れる。
   BooksMovies.renderAdd(要素, 入力, ctx) で使う。ctx = { sb, call(sb, name, body), options(prop), items(), toast(msg), onCancel(), onCreated(item) } */
(function (root) {
  const B = root.Books;
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const LAST_KEY = 'moviesAddLast';   // 前回選んだ「見たい／見た」を覚えておく

  // 映画のページとして扱うリンク（それ以外のリンクは本の取得に回す）
  const MOVIE_HOST = /^(?:www\.)?(?:eiga\.com|filmarks\.com|netflix\.com|[a-z]+\.netflix\.com)$/i;
  function isMovieLink(text) {
    const m = String(text || '').match(/https?:\/\/[^\s"'<>）)]+/i);
    if (!m) return false;
    try { return MOVIE_HOST.test(new URL(m[0]).hostname); } catch (e) { return false; }
  }
  function linkIn(text) { const m = String(text || '').match(/https?:\/\/[^\s"'<>）)]+/i); return m ? m[0] : null; }

  function renderAdd(el, input, ctx) {
    let draft = null, sources = {}, tags = [], busy = false, dup = null;
    let last = {};
    try { last = JSON.parse(localStorage.getItem(LAST_KEY) || '{}'); } catch (e) {}

    const msg = (html, cls) => `<div class="banner ${cls || ''}" style="margin:10px 0 0">${html}</div>`;

    async function lookup(v) {
      el.innerHTML = `<div class="card"><span class="muted">${/^https?:/i.test(v) ? '作品ページを読んでいます…' : '映画.comで探しています…'}</span></div>`;
      try {
        const data = await ctx.call(ctx.sb, 'movie-lookup', { input: v });
        if (data.error) { el.innerHTML = msg(esc(data.message || data.error), 'bad') + manualButton(); bindManual(); return; }
        if (data.candidates) { renderCandidates(v, data.candidates); return; }
        draft = { kind: '映画', ...data.draft };
        sources = data.sources || {};
        renderForm((data.notes || []).map(esc).join('<br>'));
      } catch (e) {
        el.innerHTML = msg('読み取れませんでした。もう一度お試しいただくか、手で入れてください。<br><span class="muted">' + esc(e.message || e) + '</span>', 'bad') + manualButton();
        bindManual();
      }
    }

    function manualButton() { return '<div class="btn-row" style="margin-top:8px"><button class="ghost sm mv-manual">手で入れる</button><button class="ghost sm mv-cancel">やめる</button></div>'; }
    function bindManual() {
      const m = el.querySelector('.mv-manual'); if (m) m.onclick = () => { draft = { kind: '映画', url: linkIn(input) || '' }; sources = {}; renderForm(''); };
      const c = el.querySelector('.mv-cancel'); if (c) c.onclick = () => ctx.onCancel();
    }

    function renderCandidates(q, list) {
      el.innerHTML = `<div class="card">
        <h3>映画.comで「${esc(q)}」を探した結果</h3>
        ${list.length ? `<div class="list mv-cands">${list.map((c, i) => `<button class="row" data-i="${i}">
          <span class="cover sm">${c.cover_url ? `<img src="${esc(c.cover_url)}" alt="" referrerpolicy="no-referrer" loading="lazy">` : '<span class="ph"></span>'}</span>
          <span style="min-width:0"><div class="t">${esc(c.title)}</div><div class="a">${esc(c.year || '')}</div></span></button>`).join('')}</div>`
          : '<div class="muted">見つかりませんでした。題名を変えて探すか、手で入れてください。</div>'}
        ${manualButton()}</div>`;
      el.querySelectorAll('.mv-cands [data-i]').forEach(b => b.onclick = () => lookup(list[Number(b.dataset.i)].url));
      bindManual();
    }

    function opts(prop) { return (ctx.options(prop) || []).map(o => o.name); }
    function src(f) { return sources[f] ? `<span class="src">${esc(sources[f])}</span>` : ''; }

    function renderForm(note) {
      dup = B.findDuplicate(ctx.items(), draft);
      const seen = last.seen === true;
      const kinds = B.WATCH_KINDS;
      tags = [];
      el.innerHTML = `
        ${note ? msg(note) : ''}
        ${dup ? `<div class="banner">すでに登録されています：<b>${esc(dup.title)}</b>（${esc(dup.status || '')}）</div>` : ''}
        <div class="card form">
          <div class="add-draft-top">
            <div class="cover">${draft.cover_url ? `<img src="${esc(draft.cover_url)}" alt="" referrerpolicy="no-referrer">` : `<div class="ph"><b>${esc(draft.title || 'ポスターなし')}</b><span></span></div>`}</div>
            <div style="flex:1;min-width:0;display:grid;gap:10px">
              <label class="f">題名${src('title')}<input type="text" data-f="title" value="${esc(draft.title)}"></label>
              <label class="f">監督・作者${src('authors')}<input type="text" data-f="authors" value="${esc(draft.authors)}"></label>
            </div>
          </div>
          <div class="seg mv-seen" role="group">
            <button data-seen="0" class="${seen ? '' : 'on'}">見たい</button>
            <button data-seen="1" class="${seen ? 'on' : ''}">見た</button>
          </div>
          <div class="two">
            <label class="f">種別<select data-f="kind">${kinds.map(k => `<option${k === draft.kind ? ' selected' : ''}>${esc(k)}</option>`).join('')}</select></label>
            <label class="f">公開年${src('published_year')}<input type="number" data-f="published_year" value="${esc(draft.published_year)}" inputmode="numeric"></label>
          </div>
          <div class="mv-seen-fields"${seen ? '' : ' hidden'}>
            <div class="two">
              <label class="f">見た日<input type="date" data-f="finished_on" value="${esc(B.isoDay())}"></label>
              <label class="f">場所<input type="text" data-f="where" placeholder="映画館・自宅など"></label>
            </div>
            <label class="f">一緒に観た人<input type="text" data-f="with" placeholder="なし"></label>
          </div>
          <label class="f">URL<input type="url" data-f="url" value="${esc(draft.url)}"></label>
          <div class="f tag-picker"><span class="muted">Tag</span>
            <input type="search" class="tag-q" placeholder="Tagをさがす" style="margin:4px 0 6px">
            <div class="chips tag-chips"></div></div>
          <label class="f">見たい理由・一言感想<textarea data-f="comment"></textarea></label>
          <div class="form-actions">
            <button class="ghost mv-cancel">やめる</button>
            <button class="primary mv-save">${dup ? 'それでも登録' : '登録'}</button>
          </div>
        </div>`;
      const $ = s => el.querySelector(s);
      let seenNow = seen;
      el.querySelectorAll('.mv-seen [data-seen]').forEach(b => b.onclick = e => {
        e.preventDefault();
        seenNow = b.dataset.seen === '1';
        el.querySelectorAll('.mv-seen [data-seen]').forEach(x => x.classList.toggle('on', x === b));
        $('.mv-seen-fields').hidden = !seenNow;
      });
      const tq = $('.tag-q');
      const renderTags = () => {
        const q = B.norm(tq.value);
        const list = opts('tags').filter(t => tags.includes(t) || !q || B.norm(t).includes(q));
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
      $('.mv-cancel').onclick = () => ctx.onCancel();
      $('.mv-save').onclick = () => save(seenNow);
    }

    async function save(seen) {
      if (busy) return;
      const v = {};
      el.querySelectorAll('[data-f]').forEach(i => { v[i.dataset.f] = i.value.trim(); });
      if (!v.title) { ctx.toast('題名を入れてください'); return; }
      busy = true;
      const btn = el.querySelector('.mv-save'); btn.disabled = true; btn.textContent = '登録中…';
      const item = {
        title: v.title, authors: v.authors || null, kind: v.kind || '映画',
        status: seen ? '視聴済' : '見たい', finished_on: seen ? (v.finished_on || B.isoDay()) : null,
        published_year: v.published_year ? Number(v.published_year) : null,
        url: v.url || null, acquired_on: B.isoDay(), comment: v.comment || null, tags,
      };
      const watch = seen ? { when: item.finished_on, where: v.where || '', with: v.with || '' } : null;
      try {
        const data = await ctx.call(ctx.sb, 'book-write', { op: 'create', item, cover_url: draft.cover_url || null, force: !!dup, watch });
        if (data.duplicate) { dup = data.duplicate; renderForm(''); ctx.toast('すでに登録されています'); return; }
        if (data.error) throw new Error(data.message || data.error);
        try { localStorage.setItem(LAST_KEY, JSON.stringify({ seen })); } catch (e) {}
        ctx.toast('Notionに登録しました' + ((data.notes || []).length ? '（' + data.notes.join('、') + '）' : ''));
        ctx.onCreated(data.item);
      } catch (e) {
        ctx.toast('登録できませんでした：' + (e.message || e));
      } finally {
        busy = false;
        const b2 = el.querySelector('.mv-save'); if (b2) { b2.disabled = false; b2.textContent = dup ? 'それでも登録' : '登録'; }
      }
    }

    lookup(linkIn(input) || String(input || '').trim());
  }

  root.BooksMovies = { isMovieLink, renderAdd };
})(typeof self !== 'undefined' ? self : this);
