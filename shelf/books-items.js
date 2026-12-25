/* 持ち物（欲しい・持っている・手放した）。本体 index.html の「持ち物」タブと、「追加」に商品のリンクを貼ったときの登録画面。
   正本は Notion の「現在の所有物一覧」。写しは belonging_items（item-sync が書く。全ページを写す）。
   状態が空のページは「持っている」として扱う。
   商品のリンクを貼ると、item-sync がその場で所有物一覧にページを作る。空の項目名・価格と写真は、毎朝の取り込みがリンク先を読んで埋める。
   Notion につながらないときだけ shelf_inbox（kind = 'item'）に入れ、毎朝の取り込みがページを作る。
   写真は本文の最初の画像の縮小版（book-covers バケットの <ユーザーid>/items/<ページid>.jpg）。
   BooksItems.init(ctx) で使う。ctx = { sb, call(name, body), toast(msg) } */
(function (root) {
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const norm = s => String(s || '').normalize('NFKC').toLowerCase().replace(/\s+/g, '');
  const CACHE_KEY = 'itemsCache', OPT_KEY = 'itemsOptions', PHOTO_KEY = 'itemsPhotoUrls', LAST_KEY = 'itemsAddLast';
  const PHOTO_TTL = 30 * 24 * 3600;
  const STATES = ['欲しい', '持っている', '手放した'];
  let ctx = null, items = [], pending = [], loaded = false, loading = null;
  const filt = { state: '持っている', q: '', tag: '', place: '', sort: 'new' };
  const stateOf = it => it.status || '持っている';
  const readJSON = (k, d) => { try { return JSON.parse(localStorage.getItem(k) || 'null') || d; } catch (e) { return d; } };
  const writeJSON = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} };
  let photoUrls = readJSON(PHOTO_KEY, {});
  let itemOpts = readJSON(OPT_KEY, { tags: [], place: [] });

  /* ── リンク ── */
  const URL_RE = /https?:\/\/[^\s"'<>）)]+/i;
  // 持ち物の登録画面に回すリンクか（食べログと Amazon 以外のリンク。Amazon は本の下見をしてから選べる）
  function isItemLink(text) {
    const m = String(text || '').match(URL_RE);
    if (!m) return false;
    let u; try { u = new URL(m[0]); } catch (e) { return false; }
    return !/(^|\.)tabelog\.com$/.test(u.hostname) && !isAmazon(m[0]);
  }
  function isAmazon(text) { return /https?:\/\/(?:[\w-]+\.)*(?:amazon\.co\.jp|amazon\.com|amzn\.asia|amzn\.to)\//i.test(String(text || '')); }
  // 共有メニューの文（「商品名 | お店」＋リンク）から、リンクと名前を取り出す。追跡用の ? 以下は落とさない（お店によっては商品の指定に使う）
  function parseShare(text) {
    const t = String(text || '');
    const m = t.match(URL_RE);
    const url = m ? m[0] : null;
    let name = m ? (t.slice(0, m.index) + ' ' + t.slice(m.index + m[0].length)).replace(/\s+/g, ' ').trim() : t.trim();
    name = name.replace(/\s*[-－–|｜:：]\s*(楽天市場|Amazon[^|｜]*|Yahoo!ショッピング|無印良品|ユニクロ|UNIQLO|ヨドバシ[^|｜]*)\s*$/i, '').replace(/[「」"]/g, '').trim();
    return { url, name: name.slice(0, 200) };
  }

  /* ── 読み込み ── */
  function readCache() { const c = readJSON(CACHE_KEY, null); if (c && c.items) { items = c.items; pending = c.pending || []; } }
  function saveCache() { writeJSON(CACHE_KEY, { items, pending }); }
  async function load() {
    if (loading) return loading;
    loading = (async () => {
      try {
        const [w, p] = await Promise.all([
          ctx.sb.from('belonging_items').select('*').eq('removed', false),
          ctx.sb.from('shelf_inbox').select('*').eq('kind', 'item')
            .or(`status.in.(pending,failed),processed_at.gte.${new Date(Date.now() - 3 * 86400e3).toISOString()}`)
            .order('created_at', { ascending: false }),
        ]);
        if (w.error) throw w.error;
        if (p.error) throw p.error;
        items = w.data || []; pending = p.data || []; loaded = true; saveCache();
      } catch (e) {
        if (!loaded) ctx.toast('持ち物を読み込めませんでした：' + (e.message || e));
      } finally { loading = null; }
    })();
    return loading;
  }
  function upsertLocal(it) { if (!it) return; items = [it, ...items.filter(x => x.id !== it.id)]; if (it.removed) items = items.filter(x => x.id !== it.id); saveCache(); }
  function loadOptions() {
    return ctx.call('item-sync', { mode: 'status' }).then(r => {
      if (r && r.options) { itemOpts = r.options; writeJSON(OPT_KEY, itemOpts); }
      return r;
    }).catch(() => null);
  }

  /* ── 写真の一時URL ── */
  let signing = false;
  async function signPhotos(scope) {
    if (signing) return;
    const imgs = [...(scope || document).querySelectorAll('img[data-ipath]:not([src])')];
    const want = imgs.filter(i => { const c = photoUrls[i.dataset.ipath]; return !(c && c.k === i.dataset.k && c.exp > Date.now() / 1000 + 3600); });
    imgs.forEach(i => { const c = photoUrls[i.dataset.ipath]; if (c && c.k === i.dataset.k && c.exp > Date.now() / 1000 + 3600) i.src = c.u; });
    const paths = [...new Set(want.map(i => i.dataset.ipath))];
    if (!paths.length) return;
    signing = true;
    try {
      const keyOf = new Map(items.filter(x => x.photo_path).map(x => [x.photo_path, x.photo_key || '']));
      for (let i = 0; i < paths.length; i += 100) {
        const { data, error } = await ctx.sb.storage.from('book-covers').createSignedUrls(paths.slice(i, i + 100), PHOTO_TTL);
        if (error) throw error;
        const exp = Math.floor(Date.now() / 1000) + PHOTO_TTL;
        for (const r of data || []) if (r.signedUrl) photoUrls[r.path] = { u: r.signedUrl, exp, k: keyOf.get(r.path) || '' };
      }
      const now = Date.now() / 1000;
      for (const k of Object.keys(photoUrls)) if (photoUrls[k].exp < now) delete photoUrls[k];
      writeJSON(PHOTO_KEY, photoUrls);
      want.forEach(img => { const c = photoUrls[img.dataset.ipath]; if (c) img.src = c.u; });
    } catch (e) { /* 写真が出なくても一覧は使える */ }
    finally { signing = false; }
  }

  /* ── 追加：商品のリンクを貼ったとき（text が空なら手で入れる） ── */
  const todayStr = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  function renderAdd(el, text, hooks) {
    const { url, name } = text ? parseShare(text) : { url: null, name: '' };
    const last = readJSON(LAST_KEY, {});
    let status = last.status === '持っている' ? '持っている' : '欲しい', force = false, tags = [];
    const sameUrl = url ? items.find(x => x.url && x.url === url) : null;
    const draw = () => {
      const kept = {};
      el.querySelectorAll('[data-f]').forEach(i => { kept[i.dataset.f] = i.value; });
      const v = (k, d) => esc(kept[k] != null ? kept[k] : (d || ''));
      const have = status === '持っている';
      const places = itemOpts.place && itemOpts.place.length ? itemOpts.place.filter(p => p !== '廃棄済') : ['自宅', '実家', '研究室'];
      el.innerHTML = `
        ${sameUrl ? `<div class="banner">同じリンクの持ち物があります：<b>${esc(sameUrl.name || sameUrl.url)}</b>（${esc(stateOf(sameUrl))}）</div>` : ''}
        <div class="banner item-dup" hidden></div>
        <div class="card form">
          <div class="seg item-status"><button data-s="欲しい" class="${have ? '' : 'on'}">欲しい</button><button data-s="持っている" class="${have ? 'on' : ''}">持っている</button></div>
          <label class="f">項目名<input type="text" data-f="name" value="${v('name', name)}" placeholder="${url ? '空のままなら、毎朝の取り込みで埋まります' : '例：電気ケトル'}"></label>
          ${url ? '' : `<label class="f">リンク（あれば）<input type="url" data-f="url" value="${v('url')}" placeholder="https://…"></label>`}
          <div class="two">
            <label class="f">価格<input type="number" data-f="price" inputmode="numeric" value="${v('price')}" placeholder="${url ? '空なら取り込みで埋まります' : ''}"></label>
            ${have ? `<label class="f">入手時期<input type="date" data-f="acquired_on" value="${v('acquired_on', todayStr())}"></label>` : '<span></span>'}
          </div>
          ${have ? `<label class="f">保管場所<select data-f="place"><option value="">（なし）</option>${places.map(o => `<option${(kept.place != null ? kept.place : (last.place || '自宅')) === o ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select></label>` : ''}
          <div class="f"><span>タグ</span><div class="chips item-tags">${(itemOpts.tags || []).map(t => `<button class="chip${tags.includes(t) ? ' on' : ''}" data-tag="${esc(t)}">${esc(t)}</button>`).join('')}</div></div>
          <label class="f">${have ? '入手経路・経緯・特徴など' : '欲しい理由・メモ'}<textarea data-f="note">${v('note')}</textarea></label>
          ${url ? `<div class="muted">空のままの項目名・価格と商品の写真は、毎朝の取り込みがリンク先を読んで埋めます。<a href="${esc(url)}" target="_blank" rel="noopener">リンク先を見る</a></div>` : ''}
          <div class="form-actions">
            <button class="ghost item-cancel">やめる</button>
            <button class="primary item-save">${force ? 'それでも登録' : 'Notionに登録'}</button>
          </div>
        </div>`;
      const $ = s => el.querySelector(s);
      $('.item-status').onclick = e => { const b = e.target.closest('[data-s]'); if (!b) return; e.preventDefault(); status = b.dataset.s; draw(); };
      $('.item-tags').onclick = e => { const b = e.target.closest('[data-tag]'); if (!b) return; e.preventDefault(); const t = b.dataset.tag; tags = tags.includes(t) ? tags.filter(x => x !== t) : [...tags, t]; b.classList.toggle('on'); };
      $('.item-cancel').onclick = () => hooks.onCancel && hooks.onCancel();
      $('.item-save').onclick = save;
    };
    async function save() {
      const btn = el.querySelector('.item-save');
      if (btn.disabled) return;
      const f = {};
      el.querySelectorAll('[data-f]').forEach(i => { f[i.dataset.f] = i.value.trim(); });
      const link = url || f.url || null;
      if (!link && !f.name) { ctx.toast('項目名かリンクを入れてください'); return; }
      const item = { status, name: f.name || null, url: link, price: f.price ? Number(f.price) : null, tags, note: f.note || null };
      if (status === '持っている') Object.assign(item, { acquired_on: f.acquired_on || null, place: f.place || null });
      writeJSON(LAST_KEY, { status, place: item.place || readJSON(LAST_KEY, {}).place });
      btn.disabled = true; btn.textContent = '登録中…';
      try {
        const r = await ctx.call('item-sync', { mode: 'create', item, force, input: String(text || link || '').slice(0, 2000) });
        if (r.duplicate) {
          force = true; draw();
          const b = el.querySelector('.item-dup'); b.innerHTML = `同じリンクの持ち物があります：<b>${esc(r.duplicate.name || link)}</b>（${esc(r.duplicate.status)}）`; b.hidden = false;
          return;
        }
        if (r.error) throw new Error(r.message || r.error);
        upsertLocal(r.item);
        filt.state = status;
        ctx.toast(status === '欲しい' ? '欲しいものとして所有物一覧に登録しました' : '持っているものとして所有物一覧に登録しました');
        hooks.onCreated && hooks.onCreated(r.item);
      } catch (e) {
        // Notion につながらないとき（連携に所有物一覧をつなぐ前など）は、受け箱に入れて毎朝の取り込みに作ってもらう
        if (!link) { ctx.toast('登録できませんでした：' + (e.message || e)); btn.disabled = false; btn.textContent = 'Notionに登録'; return; }
        try {
          const { data, error } = await ctx.sb.from('shelf_inbox').insert({ kind: 'item', input: String(text || link).slice(0, 2000), url: link, title_hint: item.name, preset: item }).select().single();
          if (error) throw error;
          pending = [data, ...pending]; saveCache();
          filt.state = status;
          ctx.toast('今はNotionにつながらないので、取り込み待ちに入れました。毎朝の取り込みで登録されます');
          hooks.onQueued && hooks.onQueued(data);
        } catch (e2) {
          ctx.toast('登録できませんでした：' + (e.message || e));
          btn.disabled = false; btn.textContent = 'Notionに登録';
        }
      }
    }
    draw();
    loadOptions().then(() => { const b = el.querySelector('.item-save'); if (b && !b.disabled) draw(); });
    if (!loaded) load();
  }

  /* ── 持ち物タブ ── */
  let tabEl = null;
  function mountTab(el) {
    tabEl = el;
    el.innerHTML = `
      <div class="toolbar">
        <div class="seg item-state">${STATES.map(s => `<button data-st="${s}">${s}</button>`).join('')}</div>
        <button class="icon-btn item-reload" title="Notionから取り直す" aria-label="Notionから取り直す">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>
        </button>
      </div>
      <div class="toolbar"><input type="search" class="item-q" placeholder="名前・メモ・タグで検索" enterkeyhint="search" autocomplete="off"></div>
      <div class="filters"><select class="item-tag"></select><select class="item-place"></select>
        <select class="item-sort"><option value="new">新しい順</option><option value="deadline">期限が近い順</option><option value="price">価格が高い順</option></select></div>
      <div class="item-pending"></div>
      <div class="count-line"><span class="item-count"></span></div>
      <div class="list item-list"></div>`;
    const $ = s => el.querySelector(s);
    $('.item-state').onclick = e => { const b = e.target.closest('[data-st]'); if (!b) return; filt.state = b.dataset.st; render(); };
    $('.item-q').oninput = e => { filt.q = e.target.value; renderList(); };
    $('.item-tag').onchange = e => { filt.tag = e.target.value; renderList(); };
    $('.item-place').onchange = e => { filt.place = e.target.value; renderList(); };
    $('.item-sort').onchange = e => { filt.sort = e.target.value; renderList(); };
    $('.item-reload').onclick = async () => {
      const b = $('.item-reload');
      if (b.classList.contains('spin')) return;
      b.classList.add('spin');
      try {
        const r = await ctx.call('item-sync', { mode: 'delta', photos: true });
        if (r && r.error) ctx.toast(r.message || r.error); else ctx.toast(`Notionから${r.fetched}件取り直しました`);
      } catch (e) { ctx.toast('取り直せませんでした：' + (e.message || e)); }
      finally { await load(); render(); b.classList.remove('spin'); }
    };
    el.onclick = async e => {
      const s = e.target.closest('[data-set]'), d = e.target.closest('[data-drop]'), t = e.target.closest('[data-retry]');
      if (s) {
        const it = items.find(x => x.id === s.dataset.id);
        const action = s.dataset.set;
        const q = action === 'bought' ? `「${it ? it.name : ''}」を「持っている」にしますか？入手時期が空なら今日の日付を入れます。` : `「${it ? it.name : ''}」を「手放した」にしますか？`;
        if (!confirm(q)) return;
        s.disabled = true;
        try {
          const r = await ctx.call('item-sync', { mode: 'set', id: s.dataset.id, action });
          if (r.error) throw new Error(r.message || r.error);
          upsertLocal(r.item); render();
          ctx.toast(action === 'bought' ? '「持っている」にしました。価格や保管場所はNotionで直せます' : '「手放した」にしました');
        } catch (err) { s.disabled = false; ctx.toast('変えられませんでした：' + (err.message || err)); }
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
    const miss = pending.filter(r => r.status === 'done' && r.notion_page_id && !items.some(w => w.id === r.notion_page_id));
    for (const r of miss.slice(0, 5)) {
      try { const x = await ctx.call('item-sync', { mode: 'page', id: r.notion_page_id }); if (x && x.item) upsertLocal(x.item); } catch (e) {}
    }
    render();
  }

  function render() {
    if (!tabEl) return;
    tabEl.querySelectorAll('.item-state [data-st]').forEach(b => {
      const n = items.filter(x => stateOf(x) === b.dataset.st).length;
      b.classList.toggle('on', b.dataset.st === filt.state);
      b.textContent = `${b.dataset.st} ${n}`;
    });
    renderFilters(); renderPending(); renderList();
  }

  function renderFilters() {
    const $ = s => tabEl.querySelector(s);
    const pool = items.filter(x => stateOf(x) === filt.state);
    const count = key => { const m = new Map(); for (const w of pool) for (const v of key(w)) m.set(v, (m.get(v) || 0) + 1); return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'ja')); };
    const tg = count(w => w.tags || []), pl = count(w => w.place ? [w.place] : []);
    if (filt.tag && !tg.some(([n]) => n === filt.tag)) filt.tag = '';
    if (filt.place && !pl.some(([n]) => n === filt.place)) filt.place = '';
    $('.item-tag').innerHTML = `<option value="">タグ（すべて）</option>` + tg.map(([n, c]) => `<option value="${esc(n)}"${n === filt.tag ? ' selected' : ''}>${esc(n)}（${c}）</option>`).join('');
    $('.item-place').innerHTML = `<option value="">保管場所（すべて）</option>` + pl.map(([n, c]) => `<option value="${esc(n)}"${n === filt.place ? ' selected' : ''}>${esc(n)}（${c}）</option>`).join('');
    $('.item-place').hidden = filt.state === '欲しい';
  }

  function renderPending() {
    const rows = pending.filter(r => r.status !== 'done');
    const el = tabEl.querySelector('.item-pending');
    if (!rows.length) { el.innerHTML = ''; return; }
    const label = r => r.status === 'pending' ? '取り込み待ち（毎朝の取り込みでNotionに登録します）'
      : r.status === 'failed' ? '登録できませんでした' + (r.error ? '：' + r.error : '') : '';
    el.innerHTML = `<div class="inbox card"><span class="lbl-mono">取り込み待ち　${rows.length}</span>
      ${rows.map(r => `<div class="inbox-row ${esc(r.status)}">
        <div style="min-width:0;flex:1"><div class="t">${esc(r.title_hint || r.url || r.input)}</div>
          <div class="a ${r.status === 'failed' ? 'bad' : ''}">${esc(label(r))}</div></div>
        <div class="btn-col">${r.status === 'failed' ? `<button class="ghost sm" data-retry="${esc(r.id)}">もう一度</button>` : ''}
          <button class="ghost sm" data-drop="${esc(r.id)}">${r.status === 'pending' ? '取り消す' : '消す'}</button></div></div>`).join('')}</div>`;
  }

  // 期限までの日数（今日を0日）
  function daysLeft(d) {
    if (!d) return null;
    const t = new Date(todayStr() + 'T00:00:00'), x = new Date(String(d).slice(0, 10) + 'T00:00:00');
    return Math.round((x - t) / 86400e3);
  }
  const yen = n => n == null ? '' : '¥' + Number(n).toLocaleString('ja-JP');

  function renderList() {
    const q = norm(filt.q);
    const pool = items.filter(x => stateOf(x) === filt.state);
    const list = pool.filter(w =>
      (!filt.tag || (w.tags || []).includes(filt.tag)) &&
      (!filt.place || w.place === filt.place) &&
      (!q || norm([w.name, w.note, w.place, (w.tags || []).join(' ')].join(' ')).includes(q)));
    const dateOf = w => (filt.state === '持っている' ? w.acquired_on : null) || (w.notion_created_at || '').slice(0, 10);
    if (filt.sort === 'deadline') list.sort((a, b) => (a.deadline ? 0 : 1) - (b.deadline ? 0 : 1) || String(a.deadline || '').localeCompare(String(b.deadline || '')));
    else if (filt.sort === 'price') list.sort((a, b) => (b.price ?? -1) - (a.price ?? -1));
    else if (filt.state === '手放した') list.sort((a, b) => String(b.notion_edited_at || '').localeCompare(String(a.notion_edited_at || '')));
    else list.sort((a, b) => String(dateOf(b) || '').localeCompare(String(dateOf(a) || '')) || String(b.notion_created_at || '').localeCompare(String(a.notion_created_at || '')));
    const total = pool.length;
    const sum = list.reduce((s, w) => s + (w.price || 0), 0);
    tabEl.querySelector('.item-count').textContent = `${filt.state} ${list.length}${list.length !== total ? ` / ${total}` : ''}件${sum ? `・合計 ${yen(sum)}` : ''}`;
    const el = tabEl.querySelector('.item-list');
    if (!items.length) {
      el.innerHTML = `<div class="empty">${loaded ? 'まだ持ち物がありません。Notionの連携に所有物一覧をつなぐと、ここに並びます。' : '読み込み中…'}</div>`;
      return;
    }
    el.innerHTML = list.map(w => {
      const dl = filt.state === '持っている' ? daysLeft(w.deadline) : null;
      const due = dl == null ? '' : dl < 0 ? `<span class="item-due bad">期限を${-dl}日過ぎています</span>` : dl <= 30 ? `<span class="item-due warn">期限まであと${dl}日</span>` : `<span class="item-due">期限 ${esc(w.deadline)}</span>`;
      const meta = [yen(w.price), filt.state === '持っている' && w.acquired_on ? w.acquired_on.slice(0, 7).replace('-', '年') + '月' : '', filt.state !== '欲しい' ? w.place : '', (w.tags || []).join('・')].filter(Boolean);
      return `<div class="row item-row">
        <div class="item-photo">${w.photo_path ? `<img data-ipath="${esc(w.photo_path)}" data-k="${esc(w.photo_key || '')}" alt="" loading="lazy" decoding="async" onerror="this.remove()">` : ''}</div>
        <div style="min-width:0;flex:1">
          <div class="t">${esc(w.name || '（項目名は取り込み待ち）')}</div>
          <div class="a">${esc(meta.join(' ・ '))}</div>
          ${due ? `<div class="a">${due}</div>` : ''}
          ${w.note ? `<details class="a"><summary>メモ</summary>${esc(w.note)}</details>` : ''}
        </div>
        <div class="btn-col">
          ${w.url ? `<a class="ghost sm" href="${esc(w.url)}" target="_blank" rel="noopener">リンク</a>` : ''}
          ${w.notion_url ? `<a class="ghost sm" href="${esc(w.notion_url)}" target="_blank" rel="noopener">Notion</a>` : ''}
          ${filt.state === '欲しい' ? `<button class="ghost sm" data-set="bought" data-id="${esc(w.id)}">買った</button>` : ''}
          ${filt.state === '持っている' ? `<button class="ghost sm" data-set="let_go" data-id="${esc(w.id)}">手放した</button>` : ''}
        </div></div>`;
    }).join('') || `<div class="empty">${pool.length ? '条件に合う持ち物はありません' : `「${esc(filt.state)}」の持ち物はまだありません`}</div>`;
    signPhotos(el);
  }

  root.BooksItems = {
    init(c) { ctx = c; readCache(); },
    isItemLink, isAmazon, parseShare, renderAdd, mountTab, show, load,
  };
})(typeof self !== 'undefined' ? self : this);
