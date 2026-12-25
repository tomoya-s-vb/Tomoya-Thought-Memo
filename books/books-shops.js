/* お店（行きたい店）。本体 index.html の「お店」タブと、「追加」に食べログのリンクを貼ったときの登録画面。
   正本は Notion の「Eat Out & Space Log」。行きたい店の写しは shop_items（shop-sync が書く）。
   食べログのリンクを貼ると、shop-sync がその場で Eat Out にページを作る（行きたい・行ったのどちらも）。
   Supabase のサーバーからは食べログが読めないので、空の店名・ジャンル・最寄り駅は毎日の取り込みが食べログを開いて埋める。
   Notion につながらないときだけ shelf_inbox（kind = 'shop'）に入れ、毎日の取り込みがページを作る。
   BooksShops.init(ctx) で使う。ctx = { sb, call(name, body), toast(msg) } */
(function (root) {
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const norm = s => String(s || '').normalize('NFKC').toLowerCase().replace(/\s+/g, '');
  const CACHE_KEY = 'shopsCache';
  let ctx = null, wishes = [], pending = [], loaded = false, loading = null;
  const filt = { q: '', station: '', genre: '' };

  /* ── 食べログのリンク ── */
  const URL_RE = /https?:\/\/(?:s\.)?tabelog\.com\/[^\s"'<>）)]+/i;
  // 貼った文に食べログのリンクがあるか
  function isShopLink(text) { return URL_RE.test(String(text || '')); }
  // お店のページの URL に整える（https://tabelog.com/<県>/<A..>/<A..>/<番号>/）。お店のページでなければ null
  function canonical(url) {
    let u;
    try { u = new URL(String(url || '').trim()); } catch (e) { return null; }
    if (!/^(s\.)?tabelog\.com$/.test(u.hostname)) return null;
    const m = u.pathname.match(/^\/(?:en\/|cn\/|tw\/|kr\/)?([a-z]+)\/(A\d{4})\/(A\d{6})\/(\d{6,9})(?:\/|$)/);
    return m ? `https://tabelog.com/${m[1]}/${m[2]}/${m[3]}/${m[4]}/` : null;
  }
  const shopNo = url => ((canonical(url) || '').match(/\/(\d{6,9})\/$/) || [])[1] || null;
  // 共有メニューの文（「店名 (駅/ジャンル) - 食べログ」＋リンク）から、リンクと店名を取り出す
  function parseShare(text) {
    const t = String(text || '');
    const m = t.match(URL_RE);
    const url = m ? canonical(m[0]) : null;
    let name = m ? t.slice(0, m.index).replace(/\s+/g, ' ').trim() : '';
    name = name.replace(/\s*[-－–|｜]\s*食べログ.*$/, '').replace(/\s*[（(][^（()）]*[)）]\s*$/, '').replace(/[「」"]/g, '').trim();
    return { url, name };
  }

  /* ── 読み込み ── */
  function readCache() { try { const c = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null'); if (c && c.wishes) { wishes = c.wishes; pending = c.pending || []; } } catch (e) {} }
  function saveCache() { try { localStorage.setItem(CACHE_KEY, JSON.stringify({ wishes, pending })); } catch (e) {} }
  async function load() {
    if (loading) return loading;
    loading = (async () => {
      try {
        const [w, p] = await Promise.all([
          ctx.sb.from('shop_items').select('*').eq('removed', false).order('notion_created_at', { ascending: false }),
          ctx.sb.from('shelf_inbox').select('*').eq('kind', 'shop')
            .or(`status.in.(pending,failed),processed_at.gte.${new Date(Date.now() - 3 * 86400e3).toISOString()}`)
            .order('created_at', { ascending: false }),
        ]);
        if (w.error) throw w.error;
        if (p.error) throw p.error;
        wishes = w.data || []; pending = p.data || []; loaded = true; saveCache();
      } catch (e) {
        if (!loaded) ctx.toast('お店を読み込めませんでした：' + (e.message || e));
      } finally { loading = null; }
    })();
    return loading;
  }

  /* ── 追加：食べログのリンクを貼ったとき ── */
  // Eat Out の選択肢（最寄り駅・イベント種）。shop-sync の status から取って端末に覚えておく
  const OPT_KEY = 'shopsOptions';
  let shopOpts = (() => { try { return JSON.parse(localStorage.getItem(OPT_KEY) || 'null') || { station: [], event: [] }; } catch (e) { return { station: [], event: [] }; } })();
  function loadOptions() {
    return ctx.call('shop-sync', { mode: 'status' }).then(r => {
      if (r && r.options) { shopOpts = r.options; try { localStorage.setItem(OPT_KEY, JSON.stringify(shopOpts)); } catch (e) {} }
      return r;
    }).catch(() => null);
  }
  const nowLocal = () => { const d = new Date(Date.now() - new Date().getTimezoneOffset() * 60000); return d.toISOString().slice(0, 16); };

  function renderAdd(el, text, hooks) {
    const { url, name } = parseShare(text);
    if (!url) {
      el.innerHTML = '<div class="banner bad">食べログのお店のページのリンクではないようです。お店のページを開いて、共有かリンクのコピーからもう一度お試しください。</div>';
      return;
    }
    const no = shopNo(url);
    const wish = wishes.find(w => shopNo(w.url) === no);
    let status = wish ? '行った' : '行きたい', force = false;
    const draw = () => {
      const kept = {};
      el.querySelectorAll('[data-f]').forEach(i => { kept[i.dataset.f] = i.value; });
      const v = k => esc(kept[k] != null ? kept[k] : '');
      const went = status === '行った';
      el.innerHTML = `
        ${wish ? `<div class="banner">行きたい店に入っています：<b>${esc(wish.name)}</b>。「行った」で登録すると、そのページが訪問記録になります。</div>` : ''}
        <div class="banner shop-visits" hidden></div>
        <div class="card form">
          <div class="seg shop-status"><button data-s="行きたい" class="${went ? '' : 'on'}">行きたい</button><button data-s="行った" class="${went ? 'on' : ''}">行った</button></div>
          <label class="f">店名<input type="text" data-f="name" value="${kept.name != null ? v('name') : esc(name)}" placeholder="空のままなら、毎日の取り込みで埋まります"></label>
          <label class="f">最寄り駅<input type="text" data-f="station" list="shop-stations" value="${v('station')}" placeholder="空のままなら、毎日の取り込みで埋まります"></label>
          <datalist id="shop-stations">${(shopOpts.station || []).map(o => `<option value="${esc(o)}">`).join('')}</datalist>
          ${went ? `
          <div class="two">
            <label class="f">日付<input type="datetime-local" data-f="date" value="${kept.date != null ? v('date') : nowLocal()}"></label>
            <label class="f">イベント種<select data-f="event"><option value="">（なし）</option>${(shopOpts.event || []).map(o => `<option${kept.event === o ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select></label>
          </div>
          <div class="two">
            <label class="f">参加者<input type="text" data-f="people" value="${v('people')}"></label>
            <label class="f">価格<input type="number" data-f="price" inputmode="numeric" value="${v('price')}"></label>
          </div>
          <label class="f">場所<input type="text" data-f="place" value="${v('place')}" placeholder="駅徒歩3分 など"></label>
          <label class="f">食事内容<input type="text" data-f="food" value="${v('food')}"></label>
          <label class="f">店の評価<textarea data-f="review">${v('review')}</textarea></label>`
          : `<label class="f">きっかけ<textarea data-f="reason" placeholder="誰に勧められたか、何で知ったか など">${v('reason')}</textarea></label>`}
          <div class="muted">ジャンルと、空のままの店名・最寄り駅は、毎日の取り込みが食べログから読んで埋めます。<a href="${esc(url)}" target="_blank" rel="noopener">食べログで見る</a></div>
          <div class="form-actions">
            <button class="ghost shop-cancel">やめる</button>
            <button class="primary shop-save">${force ? 'それでも登録' : 'Notionに登録'}</button>
          </div>
        </div>`;
      const $ = s => el.querySelector(s);
      $('.shop-status').onclick = e => { const b = e.target.closest('[data-s]'); if (!b) return; e.preventDefault(); status = b.dataset.s; draw(); };
      $('.shop-cancel').onclick = () => hooks.onCancel && hooks.onCancel();
      $('.shop-save').onclick = save;
      visits();
    };
    let visitInfo = null;
    const visits = () => {
      const b = el.querySelector('.shop-visits');
      if (!b) return;
      const show = r => {
        if (r.visits) { b.innerHTML = `このお店には${r.visits}回行っています${r.last_visit ? `（最後は${esc(r.last_visit)}）` : ''}`; b.hidden = false; }
        else if (r.wish && !wish) { b.innerHTML = `行きたい店に入っています：<b>${esc(r.wish.name)}</b>`; b.hidden = false; }
      };
      if (visitInfo) { show(visitInfo); return; }
      ctx.call('shop-sync', { mode: 'visits', url }).then(r => { if (r && !r.error) { visitInfo = r; show(r); } }).catch(() => {});
    };
    async function save() {
      const btn = el.querySelector('.shop-save');
      if (btn.disabled) return;
      const f = {};
      el.querySelectorAll('[data-f]').forEach(i => { f[i.dataset.f] = i.value.trim(); });
      const item = { url, status, name: f.name || null, station: f.station || null };
      if (status === '行った' && wish) item.wish_id = wish.id;
      if (status === '行った') Object.assign(item, {
        date: f.date ? f.date + ':00+09:00' : null, event: f.event || null, people: f.people || null,
        price: f.price ? Number(f.price) : null, place: f.place || null, food: f.food || null, review: f.review || null,
      });
      else item.reason = f.reason || null;
      btn.disabled = true; btn.textContent = '登録中…';
      try {
        const r = await ctx.call('shop-sync', { mode: 'create', item, force });
        if (r.duplicate) { force = true; draw(); el.querySelector('.shop-visits').innerHTML = `すでに行きたい店に入っています：<b>${esc(r.duplicate.name)}</b>`; el.querySelector('.shop-visits').hidden = false; return; }
        if (r.error) throw new Error(r.message || r.error);
        if (r.item) { wishes = wishes.filter(w => w.id !== r.item.id); if (!r.item.removed) wishes = [r.item, ...wishes]; saveCache(); }
        ctx.toast(status === '行った' ? 'Eat Outに訪問記録を作りました' : '行きたい店としてEat Outに登録しました');
        hooks.onCreated && hooks.onCreated(r.item);
      } catch (e) {
        // Notion につながらないとき（連携に Eat Out をつなぐ前など）は、受け箱に入れて毎日の取り込みに作ってもらう
        try {
          const { data, error } = await ctx.sb.from('shelf_inbox').insert({ kind: 'shop', input: String(text).slice(0, 2000), url, title_hint: item.name, preset: item }).select().single();
          if (error) throw error;
          pending = [data, ...pending]; saveCache();
          ctx.toast('今はNotionにつながらないので、取り込み待ちに入れました。毎日の取り込みで登録されます');
          hooks.onQueued && hooks.onQueued(data);
        } catch (e2) {
          ctx.toast('登録できませんでした：' + (e.message || e));
          btn.disabled = false; btn.textContent = 'Notionに登録';
        }
      }
    }
    draw();
    loadOptions().then(() => { if (el.querySelector('.shop-save') && !el.querySelector('.shop-save').disabled) draw(); });
    if (!loaded) load();
  }

  /* ── お店タブ ── */
  let tabEl = null;
  function mountTab(el) {
    tabEl = el;
    el.innerHTML = `
      <div class="toolbar">
        <input type="search" class="shop-q" placeholder="店名・駅・ジャンル・きっかけで検索" enterkeyhint="search" autocomplete="off">
        <button class="icon-btn shop-reload" title="Notionから取り直す" aria-label="Notionから取り直す">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>
        </button>
      </div>
      <div class="filters"><select class="shop-station"></select><select class="shop-genre"></select></div>
      <div class="shop-pending"></div>
      <div class="count-line"><span class="shop-count"></span></div>
      <div class="list shop-list"></div>`;
    const $ = s => el.querySelector(s);
    $('.shop-q').oninput = e => { filt.q = e.target.value; renderList(); };
    $('.shop-station').onchange = e => { filt.station = e.target.value; renderList(); };
    $('.shop-genre').onchange = e => { filt.genre = e.target.value; renderList(); };
    $('.shop-reload').onclick = async () => {
      const b = $('.shop-reload');
      if (b.classList.contains('spin')) return;
      b.classList.add('spin');
      try {
        const r = await ctx.call('shop-sync', { mode: 'wish' });
        if (r && r.error) ctx.toast(r.message || r.error); else ctx.toast(`行きたい店を${r.wish}件取り直しました`);
      } catch (e) { ctx.toast('取り直せませんでした：' + (e.message || e)); }
      finally { await load(); render(); b.classList.remove('spin'); }
    };
    el.onclick = async e => {
      const v = e.target.closest('[data-visited]'), d = e.target.closest('[data-drop]'), t = e.target.closest('[data-retry]');
      if (v) {
        const w = wishes.find(x => x.id === v.dataset.visited);
        if (!confirm(`「${w ? w.name : ''}」を「行った」にしますか？日付が空なら今日の日付を入れます。`)) return;
        v.disabled = true;
        try {
          const r = await ctx.call('shop-sync', { mode: 'visited', id: v.dataset.visited });
          if (r.error) throw new Error(r.message || r.error);
          wishes = wishes.filter(x => x.id !== v.dataset.visited); saveCache(); render();
          ctx.toast('「行った」にしました。参加者や感想はNotionで書き足せます');
        } catch (err) { v.disabled = false; ctx.toast('変えられませんでした：' + (err.message || err)); }
      } else if (d) {
        if (!confirm('この取り込み待ちを取り消しますか？')) return;
        const { error } = await ctx.sb.from('shelf_inbox').delete().eq('id', d.dataset.drop).neq('status', 'done');
        if (error) { ctx.toast('取り消せませんでした：' + error.message); return; }
        pending = pending.filter(r => r.id !== d.dataset.drop); saveCache(); render(); ctx.toast('取り消しました');
      } else if (t) {
        const { data, error } = await ctx.sb.from('shelf_inbox').update({ status: 'pending', error: null, processed_at: null }).eq('id', t.dataset.retry).select().single();
        if (error) { ctx.toast('やり直せませんでした：' + error.message); return; }
        pending = pending.map(r => r.id === data.id ? data : r); saveCache(); render(); ctx.toast('次の取り込みでもう一度登録します');
      }
    };
  }

  async function show() {
    if (!tabEl) return;
    readCache();
    render();
    await load();
    // 取り込みでページができたのに写しにまだないものは、1件ずつ取り直す
    const miss = pending.filter(r => r.status === 'done' && r.notion_page_id && !wishes.some(w => w.id === r.notion_page_id));
    for (const r of miss.slice(0, 5)) {
      try { const x = await ctx.call('shop-sync', { mode: 'page', id: r.notion_page_id }); if (x && x.item && !x.item.removed) wishes = [x.item, ...wishes.filter(w => w.id !== x.item.id)]; } catch (e) {}
    }
    saveCache();
    render();
  }

  function render() { if (!tabEl) return; renderFilters(); renderPending(); renderList(); }

  function renderFilters() {
    const $ = s => tabEl.querySelector(s);
    const count = key => { const m = new Map(); for (const w of wishes) for (const v of key(w)) m.set(v, (m.get(v) || 0) + 1); return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'ja')); };
    const st = count(w => w.station ? [w.station] : []), gn = count(w => w.genres || []);
    if (filt.station && !st.some(([n]) => n === filt.station)) filt.station = '';
    if (filt.genre && !gn.some(([n]) => n === filt.genre)) filt.genre = '';
    $('.shop-station').innerHTML = `<option value="">最寄り駅（すべて）</option>` + st.map(([n, c]) => `<option value="${esc(n)}"${n === filt.station ? ' selected' : ''}>${esc(n)}（${c}）</option>`).join('');
    $('.shop-genre').innerHTML = `<option value="">ジャンル（すべて）</option>` + gn.map(([n, c]) => `<option value="${esc(n)}"${n === filt.genre ? ' selected' : ''}>${esc(n)}（${c}）</option>`).join('');
  }

  function renderPending() {
    const rows = pending.filter(r => r.status !== 'done' || (r.notion_page_id && !wishes.some(w => w.id === r.notion_page_id)));
    const el = tabEl.querySelector('.shop-pending');
    if (!rows.length) { el.innerHTML = ''; return; }
    const label = r => r.status === 'pending' ? '取り込み待ち（毎日の取り込みでNotionに登録します）'
      : r.status === 'failed' ? '登録できませんでした' + (r.error ? '：' + r.error : '')
      : 'Notionに登録済み。もうすぐ一覧に並びます';
    el.innerHTML = `<div class="inbox card"><span class="lbl-mono">取り込み待ち　${rows.length}</span>
      ${rows.map(r => `<div class="inbox-row ${esc(r.status)}">
        <div style="min-width:0;flex:1"><div class="t">${esc(r.title_hint || r.url || r.input)}</div>
          ${r.preset && r.preset.reason ? `<div class="a">${esc(r.preset.reason)}</div>` : ''}
          <div class="a ${r.status === 'failed' ? 'bad' : ''}">${esc(label(r))}</div></div>
        <div class="btn-col">${r.status === 'failed' ? `<button class="ghost sm" data-retry="${esc(r.id)}">もう一度</button>` : ''}
          ${r.status === 'done' ? '' : `<button class="ghost sm" data-drop="${esc(r.id)}">${r.status === 'pending' ? '取り消す' : '消す'}</button>`}</div></div>`).join('')}</div>`;
  }

  function renderList() {
    const q = norm(filt.q);
    const list = wishes.filter(w =>
      (!filt.station || w.station === filt.station) &&
      (!filt.genre || (w.genres || []).includes(filt.genre)) &&
      (!q || norm([w.name, w.station, w.place, w.reason, (w.genres || []).join(' ')].join(' ')).includes(q)));
    tabEl.querySelector('.shop-count').textContent = `行きたい店 ${list.length}${list.length !== wishes.length ? ` / ${wishes.length}` : ''}件`;
    const el = tabEl.querySelector('.shop-list');
    if (!wishes.length) {
      el.innerHTML = `<div class="empty">${loaded ? 'まだ行きたい店はありません。「追加」に食べログのリンクを貼ると、ここに並びます。' : '読み込み中…'}</div>`;
      return;
    }
    el.innerHTML = list.map(w => `<div class="row shop-row">
      <div style="min-width:0;flex:1">
        <div class="t">${esc(w.name || '（店名は取り込み待ち）')}</div>
        <div class="a">${esc([w.station, (w.genres || []).join('・'), w.place].filter(Boolean).join(' ・ '))}</div>
        ${w.reason ? `<div class="a">きっかけ：${esc(w.reason)}</div>` : ''}
      </div>
      <div class="btn-col">
        ${w.url ? `<a class="ghost sm" href="${esc(w.url)}" target="_blank" rel="noopener">食べログ</a>` : ''}
        ${w.notion_url ? `<a class="ghost sm" href="${esc(w.notion_url)}" target="_blank" rel="noopener">Notion</a>` : ''}
        <button class="ghost sm" data-visited="${esc(w.id)}">行った</button>
      </div></div>`).join('') || '<div class="empty">条件に合うお店はありません</div>';
  }

  root.BooksShops = {
    init(c) { ctx = c; readCache(); },
    isShopLink, parseShare, canonical, renderAdd, mountTab, show, load,
  };
})(typeof self !== 'undefined' ? self : this);
