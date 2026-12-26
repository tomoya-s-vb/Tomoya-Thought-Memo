/* Tomoya Shelf の本体。本棚・詳細・編集・集計・設定。
   読むのは Supabase の写し（book_items など）から、書くのは Edge Function（book-write ほか）経由で Notion へ。 */
const sb = createSb();
const B = window.Books;
const call = (name, body) => window.BooksAdd.call(sb, name, body);

const CACHE_KEY = 'booksCache';        // 写しを端末にも置いて、開いた瞬間に本棚を出す
const COVER_KEY = 'booksCoverUrls';    // 表紙の一時URL（30日）を端末に覚えておく。同じURLならブラウザに残った画像をそのまま使える
const PREF_KEY = 'booksPrefs';         // 開いていたタブ・並べ方など
const COVER_TTL = 30 * 24 * 3600;
const COVER_RENEW = 2 * 24 * 3600;     // 期限まで2日を切ったら署名し直す
// 画面で使う列だけを読む（本文の文字 body_text や Notion の一時URLは読まない）
const ITEM_COLS = 'id,kind,title,authors,isbn,publisher,published_year,url,status,status_group,source_ids,tags,budget_source,storage_place,acquired_on,comment,needs_check,needs_check_reason,domain_ids,referrer,nature,finished_on,cover_path,cover_key,notion_url,notion_created_at,notion_edited_at,removed,changed_at';

let uid = null;
let items = [], byId = new Map(), options = [];
let syncInfo = { notion_connected: null, state: null };
const prefs = Object.assign({ mediaKind: '', group: 'all', sort: 'acquired_desc', layout: 'grid', statsKind: 'Book' }, readJSON(PREF_KEY, {}));
if (prefs.layout !== 'list') prefs.layout = 'grid';
prefs.group = 'all';   // 開いたときは、ステータスのタブを選ばない（すべての本）   // 以前の「段」の並べ方は廃止したので表紙の並びに戻す
const PIN_KEY = 'booksPins';          // ピン留め（上の段に出す読書中の本）。正は Supabase の book_pins、端末にも控え
let pins = new Set(readJSON(PIN_KEY, []));
const filt = { q: '', status: '', storage: '', publisher: '', tag: '', budget: '', domain: '', referrer: '', nature: '', needsCheck: false };
let shown = 90;
let coverUrls = readJSON(COVER_KEY, {});
let addUI = null;

/* ── 小さな道具 ── */
function readJSON(k, d) { try { return JSON.parse(localStorage.getItem(k) || '') ?? d; } catch (e) { return d; } }
function writeJSON(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
const $ = id => document.getElementById(id);
function opts(prop) { return options.filter(o => o.prop === prop).sort((a, b) => a.sort - b.sort); }
function optNames(prop) { return opts(prop).map(o => o.name); }
function savePrefs() { writeJSON(PREF_KEY, prefs); }
function groupColor(g) { return g === '読書中' ? 'var(--g-doing)' : g === '読了' ? 'var(--g-done)' : 'var(--g-todo)'; }
function setItems(list) {
  items = list;
  byId = new Map(items.map(i => [i.id, i]));
}
function upsertLocal(item) {
  if (!item) return;
  const old = byId.get(item.id);
  const merged = Object.assign({}, old || {}, item);
  if (old) items = items.map(i => i.id === item.id ? merged : i); else items = [merged, ...items];
  byId.set(item.id, merged);
  saveCache();
}
function maxChanged() { return items.reduce((m, i) => (i.changed_at && i.changed_at > m ? i.changed_at : m), ''); }
function saveCache() { writeJSON(CACHE_KEY, { items, options, at: new Date().toISOString(), changed: maxChanged() }); }

/* ── ログイン（メモと同じアカウント） ── */
async function doLogin() {
  const data = await signIn(sb);
  if (data) enterApp(data.user);
}
$('login-btn').onclick = doLogin;
$('login-pass').addEventListener('keydown', e => { if (e.key === 'Enter') doLogin(); });
async function doLogout() { await sb.auth.signOut(); localStorage.removeItem(CACHE_KEY); localStorage.removeItem(COVER_KEY); location.reload(); }

async function enterApp(user) {
  uid = user.id;
  $('login-screen').classList.add('hide');
  $('app').classList.add('show');
  const cached = readJSON(CACHE_KEY, null);
  if (cached && cached.items) { setItems(cached.items); options = cached.options || []; renderAll(); }
  else $('shelf-area').innerHTML = '<div class="empty">読み込み中…</div>';
  addUI = window.BooksAdd.mount($('add-root'), {
    sb, options: prop => opts(prop), items: () => items, inbox: () => inbox, toast,
    onCreated: item => {
      upsertLocal(item);
      const book = (item.kind || 'Book') === 'Book';
      showView(book ? 'shelf' : 'media');
      if (!book) { prefs.mediaKind = item.kind; savePrefs(); renderShelf(); }
      openDetail(item.id);
    },
    onQueued: row => { inbox = [row, ...inbox]; renderInbox(); },
    onOpenExisting: item => openDetail(item.id),
    refresh: id => refreshOne(id),
    onShopQueued: () => showView('shops'),
    onItemDone: () => showView('items'),
  });
  window.BooksShops.init({ sb, call, toast });
  window.BooksShops.mountTab($('shops-root'));
  window.BooksItems.init({ sb, call, toast });
  window.BooksItems.mountTab($('items-root'));
  window.BooksNotes.init({ sb, call, toast, byId: id => byId.get(id), onPushed: id => refreshOne(id), sheetOpen, sheetClose });
  await loadAll();
  loadInbox();
  refreshStatus();
  // ほかのアプリの「共有」などから ?add=URL で開いたとき。?view=add は追加タブを開くだけ（前のクイック追加 quick.html から移ってきたとき）
  const qs = new URLSearchParams(location.search);
  const add = qs.get('add');
  if (add) { showView('add'); addUI.prefill(add); history.replaceState(null, '', location.pathname); }
  else if (qs.get('view') === 'add') { showView('add'); history.replaceState(null, '', location.pathname); }
}

/* 写しを読む。端末に控えがあれば、前回より後に変わった行（changed_at）だけを読んで足す。 */
async function loadAll(forceFull) {
  try {
    const since = !forceFull && items.length ? maxChanged() : '';
    let list;
    if (since) {
      const { data, error } = await sb.from('book_items').select(ITEM_COLS).gt('changed_at', since).range(0, 999);
      if (error) throw error;
      const map = new Map(items.map(i => [i.id, i]));
      for (const r of data) { if (r.removed) map.delete(r.id); else map.set(r.id, r); }
      list = [...map.values()];
    } else {
      list = [];
      for (let from = 0; ; from += 1000) {
        const { data, error } = await sb.from('book_items').select(ITEM_COLS).eq('removed', false).range(from, from + 999);
        if (error) throw error;
        list.push(...data);
        if (data.length < 1000) break;
      }
    }
    const { data: o, error: e2 } = await sb.from('book_options').select('prop,name,color,grp,sort,ref_id');
    if (e2) throw e2;
    setItems(list); options = o || [];
    saveCache();
    await loadPins();
    renderAll();
  } catch (e) {
    toast('読み込めませんでした：' + (e.message || e));
  }
}

/* ── 登録待ち（book_inbox）──
   リンクから追加したものは、毎朝の処理が Notion にページを作るまでここに並ぶ。
   作り終わった行（done）は、その本が本棚の写しに入った時点で表示から消える。 */
let inbox = [];
async function loadInbox() {
  try {
    const since = new Date(Date.now() - 3 * 86400e3).toISOString();
    const { data, error } = await sb.from('book_inbox').select('*')
      .or(`status.in.(pending,failed),processed_at.gte.${since}`).order('created_at', { ascending: false });
    if (error) throw error;
    inbox = data || [];
    // ページはできたのに写しにまだないもの（夜の取り込み前）は、1冊ずつ写しを読み直してみる
    for (const r of inbox.filter(r => r.status === 'done' && r.notion_page_id && !byId.has(r.notion_page_id))) await refreshOne(r.notion_page_id);
    renderInbox();
  } catch (e) { inbox = []; }
}
function renderInbox() {
  const rows = inbox.filter(r => r.status !== 'done' || (r.notion_page_id && !byId.has(r.notion_page_id)));
  const el = $('inbox-area');
  if (!rows.length) { el.innerHTML = ''; return; }
  const label = r => r.status === 'pending' ? '明日の朝、Notionに登録します'
    : r.status === 'failed' ? '登録できませんでした' + (r.error ? '：' + r.error : '')
    : 'Notionに登録済み。本棚には夜の取り込みで並びます';
  el.innerHTML = `<div class="inbox card"><span class="lbl-mono">登録待ち　${rows.length}</span>
    ${rows.map(r => {
      const p = r.preset || {};
      const cover = p.cover_url ? `<img src="${esc(p.cover_url)}" alt="" referrerpolicy="no-referrer">` : `<div class="ph"><b>${esc(r.title_hint || '登録待ち')}</b><span></span></div>`;
      return `<div class="inbox-row ${esc(r.status)}"><div class="cover">${cover}</div>
        <div style="min-width:0;flex:1"><div class="t">${esc(r.title_hint || r.url || r.input)}</div>
          <div class="a">${esc([r.authors_hint, p.status, p.storage_place].filter(Boolean).join(' ・ '))}</div>
          <div class="a ${r.status === 'failed' ? 'bad' : ''}">${esc(label(r))}</div></div>
        <div class="btn-col">${r.status === 'failed' ? `<button class="ghost sm" data-retry="${esc(r.id)}">もう一度</button>` : ''}
          ${r.status === 'done' ? '' : `<button class="ghost sm" data-drop="${esc(r.id)}">${r.status === 'pending' ? '取り消す' : '消す'}</button>`}</div></div>`;
    }).join('')}</div>`;
}
$('inbox-area').onclick = async e => {
  const d = e.target.closest('[data-drop]'), t = e.target.closest('[data-retry]');
  if (d) {
    if (!confirm('この登録待ちを取り消しますか？')) return;
    const { error } = await sb.from('book_inbox').delete().eq('id', d.dataset.drop).neq('status', 'done');
    if (error) { toast('取り消せませんでした：' + error.message); return; }
    inbox = inbox.filter(r => r.id !== d.dataset.drop); renderInbox(); toast('取り消しました');
  } else if (t) {
    const { data, error } = await sb.from('book_inbox').update({ status: 'pending', error: null, processed_at: null }).eq('id', t.dataset.retry).select().single();
    if (error) { toast('やり直せませんでした：' + error.message); return; }
    inbox = inbox.map(r => r.id === data.id ? data : r); renderInbox(); toast('明日の朝にもう一度登録します');
  }
};

/* ── ピン留め ── */
async function loadPins() {
  const { data, error } = await sb.from('book_pins').select('page_id');
  if (error) return;   // 表がまだなければ、この端末の控えだけで動く
  const server = new Set(data.map(r => r.page_id));
  // 表ができる前にこの端末で付けたピンは、表に移す
  const onlyLocal = [...pins].filter(id => !server.has(id));
  if (onlyLocal.length && !readJSON(PIN_KEY + 'Moved', false)) {
    const { error: e2 } = await sb.from('book_pins').upsert(onlyLocal.map(page_id => ({ page_id })), { onConflict: 'page_id' });
    if (!e2) { onlyLocal.forEach(id => server.add(id)); writeJSON(PIN_KEY + 'Moved', true); }
  }
  pins = server; writeJSON(PIN_KEY, [...pins]);
}
async function togglePin(id) {
  const on = !pins.has(id);
  if (on) pins.add(id); else pins.delete(id);
  writeJSON(PIN_KEY, [...pins]);
  renderShelf(); if (detailId === id) renderDetail();
  const r = on ? await sb.from('book_pins').upsert({ page_id: id }, { onConflict: 'page_id' })
               : await sb.from('book_pins').delete().eq('page_id', id);
  if (r.error) toast('この端末にだけ覚えました（ほかの端末には出ません）');
}

async function refreshOne(id) {
  const { data } = await sb.from('book_items').select(ITEM_COLS).eq('id', id).maybeSingle();
  if (data) { upsertLocal(data); renderAll(); }
}

async function refreshStatus() {
  try { syncInfo = await call('book-sync', { mode: 'status' }); } catch (e) { syncInfo = { notion_connected: null, state: null, error: e.message }; }
  renderBanner();
  if (currentView === 'settings') renderSettings();
}

function renderBanner() {
  const el = $('top-banner');
  if (syncInfo.notion_connected === false) {
    el.innerHTML = `<div class="banner">Notionとの接続がまだ設定されていません。設定がすむと、本棚・追加・読書メモの反映が動き出します。<button class="linklike" onclick="showView('settings')">設定を見る</button></div>`;
  } else el.innerHTML = '';
}

/* ── 画面の切り替え ── */
let currentView = 'shelf';
let listView = 'shelf';   // 最後に開いた一覧（本棚かメディア）
const isList = v => v === 'shelf' || v === 'media';
const isBook = it => (it.kind || 'Book') === 'Book';
/* いまの一覧に出すもの */
function inList(it) {
  if (listView === 'shelf') return isBook(it);
  return !isBook(it) && (!prefs.mediaKind || it.kind === prefs.mediaKind);
}
function resetFilters() {
  Object.assign(filt, { status: '', storage: '', publisher: '', tag: '', budget: '', domain: '', referrer: '', nature: '', needsCheck: false });
  prefs.group = 'all'; shown = 90;
}
function showView(v) {
  // 本棚（本だけ）とメディア（本以外）は同じ画面を使う。行き来するときは絞り込みを外す
  if (isList(v) && isList(currentView) && v !== currentView) resetFilters();
  if (isList(v)) listView = v;
  currentView = v;
  document.querySelectorAll('header [data-view]').forEach(b => b.classList.toggle('active', b.dataset.view === v));
  document.querySelectorAll('section.view').forEach(s => s.classList.toggle('show', s.id === 'view-' + (isList(v) ? 'shelf' : v)));
  if (v === 'stats') renderStats();
  if (v === 'settings') renderSettings();
  if (isList(v)) renderShelf();
  if (v === 'add') renderInbox();
  if (v === 'shops') window.BooksShops.show();
  if (v === 'items') window.BooksItems.show();
  window.scrollTo(0, 0);
}
document.querySelectorAll('header [data-view]').forEach(b => b.onclick = () => showView(b.dataset.view));

function renderAll() {
  if (isList(currentView)) renderShelf();
  else if (currentView === 'stats') renderStats();
}

/* ── 表紙 ── */
function coverHtml(it, withFlag) {
  const c = it.cover_path ? coverUrls[it.cover_path] : null;
  const ok = c && c.k === (it.cover_key || '') && c.exp > Date.now() / 1000 + COVER_RENEW;
  const ph = `<div class="ph"><b>${esc(it.title || '（無題）')}</b><span>${esc(it.authors)}</span></div>`;
  const thumb = it.cover_path ? '' : B.videoThumb(it.url);
  const img = thumb ? `<img class="wide" src="${esc(thumb)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" onerror="this.remove()">`
    : it.cover_path
    ? `<img data-path="${esc(it.cover_path)}" data-k="${esc(it.cover_key || '')}" ${ok ? `src="${esc(c.u)}"` : ''} alt="" loading="lazy" decoding="async" onerror="this.remove()">`
    : '';
  const flag = withFlag && it.needs_check ? `<span class="flag" title="要確認">!</span>` : '';
  const wide = it.kind === 'YouTube/Podcast' ? ' media' : '';   // 横長の画像は切らずに全体を出す
  return `<div class="cover${wide}">${ph}${img}${flag}</div>`;
}

// 表示した分の表紙の一時URLを、まとめて発行する
let signing = false, signAgain = false;
async function signCovers() {
  // 署名している間に画面が描き直されたら、終わってからもう一度（新しく出た表紙を取りこぼさない）
  if (signing) { signAgain = true; return; }
  const imgs = [...document.querySelectorAll('img[data-path]:not([src])')];
  const paths = [...new Set(imgs.map(i => i.dataset.path))];
  if (!paths.length) return;
  signing = true;
  try {
    const keyOf = new Map(items.filter(x => x.cover_path).map(x => [x.cover_path, x.cover_key || '']));
    for (let i = 0; i < paths.length; i += 100) {
      const chunk = paths.slice(i, i + 100);
      const { data, error } = await sb.storage.from('book-covers').createSignedUrls(chunk, COVER_TTL);
      if (error) throw error;
      const exp = Math.floor(Date.now() / 1000) + COVER_TTL;
      for (const r of data || []) {
        if (!r.signedUrl) continue;
        coverUrls[r.path] = { u: r.signedUrl, exp, k: keyOf.get(r.path) || '' };
      }
    }
    // 古いものを捨てて保存
    const now = Date.now() / 1000;
    for (const k of Object.keys(coverUrls)) if (coverUrls[k].exp < now) delete coverUrls[k];
    writeJSON(COVER_KEY, coverUrls);
    document.querySelectorAll('img[data-path]:not([src])').forEach(img => {
      const c = coverUrls[img.dataset.path];
      if (c) img.src = c.u;
    });
  } catch (e) { /* 表紙が出なくても本棚は使える */ }
  finally {
    signing = false;
    if (signAgain) { signAgain = false; signCovers(); }
  }
}

/* ── 本棚 ── */
function fillSelect(el, label, list, value) {
  // list は名前の配列か、{ v: 値, t: 表示 } の配列
  el.innerHTML = `<option value="">${esc(label)}（すべて）</option>` + list.map(o => {
    const v = typeof o === 'object' ? o.v : o, t = typeof o === 'object' ? o.t : o;
    return `<option value="${esc(v)}"${v === value ? ' selected' : ''}>${esc(t)}</option>`;
  }).join('');
  el.hidden = !list.length && !value;   // 使われていない絞り込みは出さない
}
// 大分類（Tag_Domain）の名前。写しにあるのはページidなので、選択肢の写し（prop 'domain'）で名前に直す
function domainName(id) { const o = options.find(x => x.prop === 'domain' && x.ref_id === id); return o ? o.name : ''; }
function domainNames(it) { return (it.domain_ids || []).map(domainName).filter(Boolean); }
function renderFilters() {
  const inKind = items.filter(inList);
  const used = f => [...new Set(inKind.flatMap(i => Array.isArray(i[f]) ? i[f] : [i[f]]).filter(Boolean))];
  const order = (prop, f) => { const u = new Set(used(f)); return optNames(prop).filter(n => u.has(n)).concat(used(f).filter(n => !optNames(prop).includes(n))); };
  const usedDomains = new Set(inKind.flatMap(i => i.domain_ids || []));
  fillSelect($('f-domain'), '分類', opts('domain').filter(o => usedDomains.has(o.ref_id)).map(o => ({ v: o.ref_id, t: o.name })), filt.domain);
  fillSelect($('f-status'), 'ステータス', order('status', 'status'), filt.status);
  fillSelect($('f-storage'), '保管場所', order('storage_place', 'storage_place'), filt.storage);
  fillSelect($('f-publisher'), '出版社', used('publisher').sort((a, b) => a.localeCompare(b, 'ja')), filt.publisher);
  fillSelect($('f-tag'), 'Tag', order('tags', 'tags'), filt.tag);
  fillSelect($('f-budget'), '予算源', order('budget_source', 'budget_source'), filt.budget);
  fillSelect($('f-referrer'), '紹介元', order('referrer', 'referrer'), filt.referrer);
  fillSelect($('f-nature'), '本の性質', order('nature', 'nature'), filt.nature);
  $('f-sort').innerHTML = Object.entries(B.SORTS).map(([k, s]) => `<option value="${k}"${k === prefs.sort ? ' selected' : ''}>並べ替え：${esc(s.label)}</option>`).join('');
  $('f-check').checked = filt.needsCheck;
  const n = ['domain', 'nature', 'status', 'storage', 'publisher', 'tag', 'budget', 'referrer'].filter(k => filt[k]).length + (filt.needsCheck ? 1 : 0);
  $('filter-btn').textContent = n ? `絞り込み（${n}）` : '絞り込み';
}

function renderShelf() {
  // 読書中の列
  // 上の段：読書中の本のうち、ピン留めしたものだけ
  const reading = items.filter(i => pins.has(i.id) && B.groupOf(i) === '読書中' && isBook(i) === (listView === 'shelf'));
  $('reading').hidden = !reading.length;
  $('reading-row').innerHTML = reading.sort((a, b) => (b.notion_edited_at || '').localeCompare(a.notion_edited_at || ''))
    .map(it => `<button class="book" data-notes="${esc(it.id)}">${coverHtml(it)}<span class="t">${esc(it.title)}</span></button>`).join('');
  // 種別のタブ（メディアだけ。「すべて」と本以外の種別）
  const counts = B.countByKind(items);
  const kinds = [...B.KINDS, ...Object.keys(counts).filter(k => !B.KINDS.includes(k))].filter(k => k !== 'Book');
  const allMedia = kinds.reduce((n, k) => n + (counts[k] || 0), 0);
  $('kind-tabs').hidden = listView === 'shelf';
  $('kind-tabs').innerHTML = ['', ...kinds].map(k => `<button data-kind="${esc(k)}" class="${k === prefs.mediaKind ? 'on' : ''}">${k ? esc(B.KIND_LABEL[k] || k) : 'すべて'}<span class="n">${k ? counts[k] || 0 : allMedia}</span></button>`).join('');
  $('q').placeholder = listView === 'shelf' ? '書名・著者・本文・読書メモで検索' : '題名・作者・本文・メモで検索';
  renderFilters();
  document.querySelectorAll('#layout-seg button').forEach(b => b.classList.toggle('on', b.dataset.l === prefs.layout));

  // 読了・読書中・積読・未購入（件数は今の種別の中で）。どれも選んでいなければすべて
  const inKindAll = items.filter(inList);
  // 読了などの区切りは種別ごとに違うので、メディアの「すべて」では出さない
  const kind = listView === 'shelf' ? 'Book' : prefs.mediaKind;
  const gtabs = kind ? B.groupTabsFor(kind) : [];   // 映画・舞台は「見た・見たい」
  if (prefs.group !== 'all' && !gtabs.some(([k]) => k === prefs.group)) prefs.group = 'all';
  $('group-tabs').innerHTML = gtabs.map(([k, label]) => `<button data-group="${esc(k)}" class="${k === prefs.group ? 'on' : ''}">${esc(label)}<span class="n">${inKindAll.filter(i => B.inGroupTab(i, k)).length}</span></button>`).join('');
  const list = B.sortItems(B.filterItems(inKindAll, { ...filt, group: prefs.group }), prefs.sort);
  $('count').textContent = `${list.length}件` + (filt.q && filt.textIds && filt.textIds.size ? '（本文・読書メモの中も探しました）' : '');
  const area = $('shelf-area');
  if (!items.length) {
    area.innerHTML = `<div class="empty">本棚はまだ空です。<br>${syncInfo.notion_connected === false ? 'Notionとの接続を設定すると、インプットリストが写されます。' : '設定の「全件取り直し」でNotionから写せます。'}</div>`;
    return;
  }
  if (!list.length) { area.innerHTML = '<div class="empty">条件に合うものがありません</div>'; return; }
  const book = it => `<button class="book" data-id="${esc(it.id)}">${coverHtml(it, true)}<span class="t">${esc(it.title || '（取り込み待ち）')}</span><span class="a">${esc(it.authors)}</span></button>`;
  if (prefs.layout === 'list') {
    area.innerHTML = `<div class="list">${list.slice(0, shown).map(it => `<button class="row" data-id="${esc(it.id)}">${coverHtml(it, true)}
      <span style="min-width:0"><div class="t">${esc(it.title || '（取り込み待ち）')}</div><div class="a">${esc([it.authors, it.publisher, it.published_year].filter(Boolean).join(' ・ '))}</div>
      <div class="a"><span class="dot" style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${groupColor(B.groupOf(it))};margin-right:5px"></span>${esc(it.status || '')}${it.acquired_on ? ' ・ ' + esc(it.acquired_on) : ''}</div></span></button>`).join('')}</div>`;
  } else {
    // メディアは横長のサムネイルが多いので、大きめの2列にする（映画・舞台だけを見るときは縦長のまま）
    const wideGrid = listView === 'media' && !B.isWatch(prefs.mediaKind);
    area.innerHTML = `<div class="shelf${wideGrid ? ' wide' : ''}">${list.slice(0, shown).map(book).join('')}</div>`;
  }
  if (list.length > shown) area.insertAdjacentHTML('beforeend', `<button class="ghost more" id="more-btn">もっと見る（残り${list.length - shown}件）</button>`);
  signCovers();
}

$('group-tabs').onclick = e => {
  const b = e.target.closest('[data-group]'); if (!b) return;
  // 選んでいるタブをもう一度押すと外れて、すべての本に戻る
  prefs.group = prefs.group === b.dataset.group ? 'all' : b.dataset.group; savePrefs(); shown = 90;
  renderShelf();
};
$('kind-tabs').onclick = e => {
  const b = e.target.closest('[data-kind]'); if (!b) return;
  prefs.mediaKind = b.dataset.kind; resetFilters(); savePrefs();
  renderShelf();
};
let qT;
$('q').oninput = () => {
  clearTimeout(qT);
  qT = setTimeout(() => { filt.q = $('q').value; filt.textIds = null; shown = 90; renderShelf(); searchText(filt.q); }, 150);
};
/* 本文（Notionのページの文字）と読書メモの中も探す。文字はサーバー側にだけあるので、一致した本のidだけを受け取る。 */
let textSeq = 0;
async function searchText(q) {
  q = (q || '').trim();
  if (q.length < 2) return;
  const seq = ++textSeq;
  const pat = '%' + q.replace(/[\\%_]/g, m => '\\' + m) + '%';
  try {
    const [a, b] = await Promise.all([
      sb.from('book_items').select('id').eq('removed', false).ilike('body_text', pat).limit(500),
      sb.from('book_notes').select('page_id').ilike('body', pat).limit(500),
    ]);
    if (seq !== textSeq || filt.q.trim() !== q) return;   // 打ち直されていたら捨てる
    filt.textIds = new Set([...(a.data || []).map(r => r.id), ...(b.data || []).map(r => r.page_id)]);
    renderShelf();
  } catch (e) { /* 本文での検索ができなくても、書名などでの検索は使える */ }
}
$('filter-btn').onclick = () => { $('filters').hidden = !$('filters').hidden; };
[['f-status', 'status'], ['f-storage', 'storage'], ['f-publisher', 'publisher'], ['f-tag', 'tag'], ['f-budget', 'budget'], ['f-domain', 'domain'], ['f-nature', 'nature'], ['f-referrer', 'referrer']].forEach(([id, k]) => {
  $(id).onchange = () => { filt[k] = $(id).value; shown = 90; renderShelf(); };
});
$('f-sort').onchange = () => { prefs.sort = $('f-sort').value; savePrefs(); renderShelf(); };
$('f-check').onchange = () => { filt.needsCheck = $('f-check').checked; renderShelf(); };
$('f-clear').onclick = () => { Object.assign(filt, { status: '', storage: '', publisher: '', tag: '', budget: '', domain: '', referrer: '', nature: '', needsCheck: false }); renderShelf(); };
$('layout-seg').onclick = e => { const b = e.target.closest('[data-l]'); if (!b) return; prefs.layout = b.dataset.l; savePrefs(); renderShelf(); };
$('shelf-area').onclick = e => {
  if (e.target.id === 'more-btn') { shown += 120; renderShelf(); return; }
  const b = e.target.closest('[data-id]'); if (b) openDetail(b.dataset.id);
};
$('reading-row').onclick = e => { const b = e.target.closest('[data-notes]'); if (b) window.BooksNotes.open(b.dataset.notes); };

/* ── 再読み込み ── */
$('reload-btn').onclick = async () => {
  const btn = $('reload-btn');
  if (btn.classList.contains('spin')) return;
  btn.classList.add('spin');
  try {
    const r = await call('book-sync', { mode: 'delta' });
    if (r && r.error) toast(r.message || r.error);
    else toast(`Notionから${r.fetched}件を取り直しました` + (r.covers_pending ? `（表紙の残り${r.covers_pending}件）` : ''));
    await loadAll();
    await loadInbox();
    refreshStatus();
  } catch (e) { toast('再読み込みできませんでした：' + e.message); }
  finally { btn.classList.remove('spin'); }
};

/* ── 詳細 ── */
let detailId = null;
function sheetOpen(id) { $(id).hidden = false; document.body.style.overflow = 'hidden'; history.pushState({ sheet: id }, ''); }
function sheetClose(id, fromPop) { $(id).hidden = true; if ($('detail-sheet').hidden && $('notes-sheet').hidden) document.body.style.overflow = ''; if (!fromPop) history.back(); }
addEventListener('popstate', () => {
  if (!$('notes-sheet').hidden) { window.BooksNotes.close(true); return; }
  if (!$('detail-sheet').hidden) { detailId = null; sheetClose('detail-sheet', true); renderAll(); }
});
$('detail-back').onclick = () => { detailId = null; sheetClose('detail-sheet'); renderAll(); };
// PC では詳細を重ねて開くので、外側（暗いところ）を押すか Esc で閉じる。スマホは今までどおり全画面
const popupMode = matchMedia('(min-width: 900px) and (hover: hover) and (pointer: fine)');
$('detail-sheet').addEventListener('click', e => { if (popupMode.matches && e.target === $('detail-sheet')) $('detail-back').click(); });
addEventListener('keydown', e => { if (e.key === 'Escape' && popupMode.matches && !$('detail-sheet').hidden && $('notes-sheet').hidden) $('detail-back').click(); });

function openDetail(id) {
  const it = byId.get(id); if (!it) return;
  detailId = id;
  if ($('detail-sheet').hidden) sheetOpen('detail-sheet');
  renderDetail();
  $('detail-sheet').scrollTop = 0; $('detail-body').scrollTop = 0;   // PC のポップアップでは中身の側がスクロールする
}

function propRow(label, html) { return html ? `<tr><th>${esc(label)}</th><td>${html}</td></tr>` : ''; }
function linkTitles(ids) {
  return (ids || []).map(id => { const x = byId.get(id); return x ? `<button class="linklike" data-open="${esc(id)}">${esc(x.title)}</button>` : ''; }).filter(Boolean).join('<br>');
}

function renderDetail() {
  const it = byId.get(detailId); if (!it) return;
  $('detail-ttl').textContent = it.title;
  const derived = items.filter(x => (x.source_ids || []).includes(it.id));
  const isBook = (it.kind || 'Book') === 'Book';
  const watch = B.isWatch(it.kind);   // 映画・舞台は本向けの項目を出さない
  const L = (f, d) => B.labelFor(it.kind, f, d);
  $('detail-body').innerHTML = `
    ${it.needs_check ? `<div class="banner">要確認${it.needs_check_reason ? '：' + esc(it.needs_check_reason) : ''}</div>` : ''}
    <div class="detail-top">
      ${coverHtml(it)}
      <div style="min-width:0">
        <h2>${esc(it.title)}</h2>
        <div class="who">${esc(it.authors)}</div>
        <div class="who">${esc([it.publisher, it.published_year].filter(Boolean).join(' ・ '))}</div>
        <div style="margin-top:8px"><span class="tag" style="background:color-mix(in srgb, ${groupColor(B.groupOf(it))} 20%, transparent);color:var(--text)">${esc(it.status || 'ステータスなし')}</span>${domainNames(it).map(d => `<span class="tag domain">${esc(d)}</span>`).join('')}${(it.tags || []).map(t => `<span class="tag">${esc(t)}</span>`).join('')}</div>
      </div>
    </div>
    <div class="detail-actions">
      <button class="primary" id="d-notes">${watch ? '感想メモを書く' : '読書メモを書く'}</button>
      <button class="ghost" id="d-edit">編集</button>
      ${B.groupOf(it) === '読書中' || pins.has(it.id) ? `<button class="ghost pin-btn${pins.has(it.id) ? ' on' : ''}" id="d-pin">${pins.has(it.id) ? 'ピン留めを外す' : '上にピン留め'}</button>` : ''}
      ${it.url ? `<a class="ghost" href="${esc(it.url)}" target="_blank" rel="noopener">${/amazon|amzn/.test(it.url) ? 'Amazonを開く' : 'リンクを開く'}</a>` : ''}
      ${it.notion_url ? `<a class="ghost" href="${esc(it.notion_url)}" target="_blank" rel="noopener">Notionで開く</a>` : ''}
    </div>
    ${it.comment ? `<div class="card"><h3>購入・保存の理由・一言感想</h3><div class="prose">${esc(it.comment)}</div></div>` : ''}
    <div class="card"><table class="props">
      ${propRow('種別', esc(B.KIND_LABEL[it.kind] ? `${it.kind}（${B.KIND_LABEL[it.kind]}）` : it.kind))}
      ${propRow('ステータス', esc(it.status))}
      ${propRow(L('finished_on', '読了日'), esc(it.finished_on))}
      ${propRow('分類', esc(domainNames(it).join('、')))}
      ${propRow('本の性質', esc(it.nature))}
      ${propRow('紹介元', esc(it.referrer))}
      ${propRow('保管場所', esc(it.storage_place))}
      ${propRow('予算源', esc(it.budget_source))}
      ${propRow(L('acquired_on', '取得日付'), esc(it.acquired_on))}
      ${propRow('出版社', esc(it.publisher))}
      ${propRow(L('published_year', '出版年'), esc(it.published_year))}
      ${propRow(isBook ? 'ISBN' : '', esc(it.isbn))}
      ${propRow('元ネタ', linkTitles(it.source_ids))}
      ${propRow('これが元ネタ', linkTitles(derived.map(d => d.id)))}
      ${propRow('Notionの更新', esc(B.fmtTime(it.notion_edited_at)))}
    </table></div>
    <div class="card"><h3>本文（Notionから）</h3><div class="blocks" id="d-blocks"><span class="muted">読み込み中…</span></div></div>`;
  $('d-edit').onclick = () => renderEdit(it);
  const pb = $('d-pin'); if (pb) pb.onclick = () => togglePin(it.id);
  $('d-notes').onclick = () => window.BooksNotes.open(it.id);
  $('detail-body').querySelectorAll('[data-open]').forEach(b => b.onclick = () => openDetail(b.dataset.open));
  signCovers();
  loadBody(it.id);
}

async function loadBody(id) {
  const el = () => $('d-blocks');
  try {
    const r = await call('book-sync', { mode: 'body', id });
    if (detailId !== id || !el()) return;
    if (r.error) { el().innerHTML = `<span class="muted">${esc(r.message || r.error)}</span>`; return; }
    el().innerHTML = renderBlocks(r.blocks || []) || '<span class="muted">本文はありません</span>';
  } catch (e) {
    if (el()) el().innerHTML = `<span class="muted">本文を読めませんでした（${esc(e.message)}）</span>`;
  }
}

function renderBlocks(blocks) {
  let html = '', listOpen = false;
  const close = () => { if (listOpen) { html += '</ul>'; listOpen = false; } };
  for (const b of blocks) {
    const kids = b.children ? renderBlocks(b.children) : '';
    if (b.type === 'bulleted_list_item' || b.type === 'numbered_list_item' || b.type === 'to_do') {
      if (!listOpen) { html += '<ul>'; listOpen = true; }
      html += `<li>${b.type === 'to_do' ? (b.checked ? '☑ ' : '☐ ') : ''}${esc(b.text)}${kids}</li>`;
      continue;
    }
    close();
    if (/^heading_/.test(b.type)) html += `<h4>${esc(b.text)}</h4>`;
    else if (b.type === 'column_list') html += `<div class="cols">${(b.children || []).map(c => `<div>${renderBlocks(c.children || [])}</div>`).join('')}</div>`;
    else if (b.type === 'column') html += kids;
    else if (b.type === 'image') html += b.url ? `<img src="${esc(b.url)}" alt="" loading="lazy">` : '';
    else if (b.type === 'quote' || b.type === 'callout') html += `<blockquote>${esc(b.text)}${kids}</blockquote>`;
    else if (b.type === 'divider') html += '<hr style="border:none;border-top:1px solid var(--border);margin:8px 0">';
    else if (['bookmark', 'embed', 'video', 'link_preview'].includes(b.type)) html += b.url ? `<p><a href="${esc(b.url)}" target="_blank" rel="noopener">${esc(b.url)}</a></p>` : '';
    else if (b.type === 'toggle') html += `<details><summary>${esc(b.text)}</summary>${kids}</details>`;
    else html += `<p>${esc(b.text)}</p>${kids}`;
  }
  close();
  return html;
}

/* ── 編集 ── */
const EDIT_FIELDS = ['title', 'authors', 'kind', 'status', 'finished_on', 'storage_place', 'budget_source', 'publisher', 'published_year', 'isbn', 'url', 'acquired_on', 'domain_ids', 'nature', 'referrer', 'tags', 'source_ids', 'comment', 'needs_check', 'needs_check_reason'];

function renderEdit(orig) {
  const it = JSON.parse(JSON.stringify(orig));
  let tags = [...(it.tags || [])], sources = [...(it.source_ids || [])];
  const sel = (f, prop, empty) => {
    const list = optNames(prop);
    if (it[f] && !list.includes(it[f])) list.push(it[f]);
    return `<select data-f="${f}">${empty ? '<option value="">（なし）</option>' : ''}${list.map(o => `<option${o === it[f] ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select>`;
  };
  const watch = B.isWatch(it.kind);   // 映画・舞台は本向けの項目（保管場所・予算源・本の性質・紹介元・出版社・ISBN）を隠す
  const L = (f, d) => B.labelFor(it.kind, f, d);
  const hide = watch ? ' hidden' : '';
  $('detail-body').innerHTML = `
    <div class="form">
      <label class="f">${L('title', '書名')}<input type="text" data-f="title" value="${esc(it.title)}"></label>
      <label class="f">${L('authors', '著者・作者')}<input type="text" data-f="authors" value="${esc(it.authors)}"></label>
      <div class="two"><label class="f">種別${sel('kind', 'kind')}</label><label class="f">ステータス${sel('status', 'status')}</label></div>
      <div class="two"><label class="f">${L('finished_on', '読了日')}<input type="date" data-f="finished_on" value="${esc(it.finished_on)}"></label>
        <label class="f">分類<select data-x="domain"><option value="">（なし）</option>${opts('domain').map(o => `<option value="${esc(o.ref_id)}"${(it.domain_ids || [])[0] === o.ref_id ? ' selected' : ''}>${esc(o.name)}</option>`).join('')}</select></label></div>
      <div class="two"${hide}><label class="f">保管場所${sel('storage_place', 'storage_place', true)}</label><label class="f">予算源${sel('budget_source', 'budget_source', true)}</label></div>
      <label class="f"${hide}>本の性質${sel('nature', 'nature', true)}</label>
      <label class="f"${hide}>紹介元（要約動画などで知ったとき）${sel('referrer', 'referrer', true)}</label>
      <div class="two"><label class="f"${hide}>出版社<input type="text" data-f="publisher" list="e-pubs" value="${esc(it.publisher)}"></label>
        <label class="f">${L('published_year', '出版年')}<input type="number" data-f="published_year" value="${esc(it.published_year)}" inputmode="numeric"></label></div>
      <datalist id="e-pubs">${optNames('publisher').map(p => `<option value="${esc(p)}">`).join('')}</datalist>
      <div class="two"><label class="f"${hide}>ISBN<input type="text" data-f="isbn" value="${esc(it.isbn)}" inputmode="numeric"></label>
        <label class="f">${L('acquired_on', '取得日付')}<input type="date" data-f="acquired_on" value="${esc(it.acquired_on)}"></label></div>
      <label class="f">URL<input type="url" data-f="url" value="${esc(it.url)}"></label>
      <div class="f tag-picker"><span class="muted">Tag</span><input type="search" id="e-tag-q" placeholder="Tagをさがす" style="margin:4px 0 6px"><div class="chips" id="e-tags"></div></div>
      <div class="f"><span class="muted">元ネタ（つながっている本）</span><div id="e-sources" style="margin:6px 0"></div>
        <input type="search" id="e-src-q" placeholder="書名でさがして足す"><div class="list" id="e-src-hits"></div></div>
      <label class="f">購入・保存の理由・一言感想<textarea data-f="comment">${esc(it.comment)}</textarea></label>
      <label class="check"><input type="checkbox" data-f="needs_check" ${it.needs_check ? 'checked' : ''}> 要確認</label>
      <label class="f">要確認の理由<input type="text" data-f="needs_check_reason" value="${esc(it.needs_check_reason)}"></label>
      <div id="e-msg"></div>
      <div class="form-actions"><button class="ghost" id="e-cancel">やめる</button><button class="primary" id="e-save">Notionに保存</button></div>
    </div>`;
  const renderTags = () => {
    const q = B.norm($('e-tag-q').value);
    const all = optNames('tags');
    $('e-tags').innerHTML = all.filter(t => tags.includes(t) || !q || B.norm(t).includes(q))
      .map(t => `<button class="chip${tags.includes(t) ? ' on' : ''}" data-t="${esc(t)}">${esc(t)}</button>`).join('');
  };
  $('e-tag-q').oninput = renderTags;
  $('e-tags').onclick = e => { const b = e.target.closest('[data-t]'); if (!b) return; e.preventDefault(); const t = b.dataset.t; tags = tags.includes(t) ? tags.filter(x => x !== t) : [...tags, t]; renderTags(); };
  renderTags();
  const renderSources = () => {
    $('e-sources').innerHTML = sources.map(id => `<span class="tag">${esc(byId.get(id) ? byId.get(id).title : id)} <button class="linklike" data-rm="${esc(id)}">✕</button></span>`).join('') || '<span class="muted">なし</span>';
  };
  $('e-sources').onclick = e => { const b = e.target.closest('[data-rm]'); if (!b) return; e.preventDefault(); sources = sources.filter(x => x !== b.dataset.rm); renderSources(); };
  $('e-src-q').oninput = () => {
    const q = $('e-src-q').value;
    const hits = q ? B.filterItems(items, { q }).filter(x => x.id !== it.id && !sources.includes(x.id)).slice(0, 8) : [];
    $('e-src-hits').innerHTML = hits.map(h => `<button class="row" data-add="${esc(h.id)}"><span><div class="t">${esc(h.title)}</div><div class="a">${esc(h.authors)}</div></span></button>`).join('');
  };
  $('e-src-hits').onclick = e => { const b = e.target.closest('[data-add]'); if (!b) return; sources.push(b.dataset.add); $('e-src-q').value = ''; $('e-src-hits').innerHTML = ''; renderSources(); };
  renderSources();
  // 読了のグループに変えたら、空の読了日に今日を入れておく（保存前に直せる）
  const stSel = $('detail-body').querySelector('[data-f="status"]'), finIn = $('detail-body').querySelector('[data-f="finished_on"]');
  stSel.onchange = () => {
    const g = (opts('status').find(o => o.name === stSel.value) || {}).grp || B.groupOf({ status: stSel.value });
    if (g === '読了' && B.groupOf(orig) !== '読了' && !finIn.value) finIn.value = B.isoDay();
  };
  $('e-cancel').onclick = () => renderDetail();
  $('e-save').onclick = async () => {
    const dsel = $('detail-body').querySelector('[data-x="domain"]');
    // 大分類は1冊に1つ。今の値が写しにない分類（Notionで2つ付けたなど）なら、触っていない限りそのまま
    const curDomains = orig.domain_ids || [];
    const pickedDomain = dsel.value;
    const domain_ids = pickedDomain === (curDomains[0] || '') ? curDomains : (pickedDomain ? [pickedDomain] : []);
    const after = { ...orig, tags, source_ids: sources, domain_ids };
    $('detail-body').querySelectorAll('[data-f]').forEach(i => {
      const f = i.dataset.f;
      after[f] = i.type === 'checkbox' ? i.checked : i.value.trim();
    });
    if (after.published_year !== '' && after.published_year != null) after.published_year = Number(after.published_year);
    if (after.isbn) after.isbn = String(after.isbn).replace(/[^0-9Xx]/g, '');
    if (after.url) after.url = B.canonAmazon(after.url);
    const changes = B.diff(orig, after, EDIT_FIELDS);
    if (!Object.keys(changes).length) { renderDetail(); return; }
    const btn = $('e-save'); btn.disabled = true; btn.textContent = '保存中…';
    try {
      const r = await call('book-write', { op: 'update', id: orig.id, base_edited_at: orig.notion_edited_at, changes });
      if (r.conflict) {
        upsertLocal(r.item);
        $('e-msg').innerHTML = `<div class="banner bad">Notionで更新されています。最新の内容を読み込み直したので、もう一度直してから保存してください。</div>`;
        setTimeout(() => renderEdit(byId.get(orig.id)), 1800);
        return;
      }
      upsertLocal(r.item);
      toast('Notionに保存しました');
      renderDetail();
    } catch (e) {
      $('e-msg').innerHTML = `<div class="banner bad">保存できませんでした：${esc(e.message)}</div>`;
      btn.disabled = false; btn.textContent = 'Notionに保存';
    }
  };
}

/* ── 集計 ── */
function renderStats() {
  const counts = B.countByKind(items);
  $('stats-kinds').innerHTML = ['', ...B.KINDS].map(k => `<button data-k="${esc(k)}" class="${k === prefs.statsKind ? 'on' : ''}">${k ? esc(B.KIND_LABEL[k] || k) : 'すべて'}<span class="n">${k ? counts[k] || 0 : items.length}</span></button>`).join('');
  const list = items.filter(i => !prefs.statsKind || (i.kind || 'Book') === prefs.statsKind);
  const year = String(new Date().getFullYear());
  const thisYear = list.filter(i => (i.acquired_on || '').startsWith(year)).length;
  const done = list.filter(i => B.groupOf(i) === '読了').length;
  const months = B.monthly(list, 24);
  const max = Math.max(1, ...months.map(m => m.n));
  const W = 600, H = 170, pad = 22, bw = (W - pad) / months.length;
  const svg = `<svg viewBox="0 0 ${W} ${H + 18}" role="img" aria-label="月別の取得冊数">
    ${[0, .5, 1].map(f => `<line x1="${pad}" x2="${W}" y1="${H - f * (H - 10)}" y2="${H - f * (H - 10)}" stroke="var(--grid)"/><text x="0" y="${H - f * (H - 10) + 3}">${Math.round(max * f)}</text>`).join('')}
    ${months.map((m, i) => { const h = (m.n / max) * (H - 10); return `<rect x="${pad + i * bw + 2}" y="${H - h}" width="${bw - 4}" height="${h}" rx="2" fill="var(--s1)"><title>${m.ym}：${m.n}件</title></rect>`
      + (i % 3 === 0 ? `<text x="${pad + i * bw + bw / 2}" y="${H + 14}" text-anchor="middle">${m.ym.slice(2).replace('-', '/')}</text>` : ''); }).join('')}
  </svg>`;
  const bars = (field, title) => {
    const rows = B.countBy(list, field).slice(0, 12);
    const mx = Math.max(1, ...rows.map(r => r.n));
    return `<div class="card"><h3>${esc(title)}</h3><div class="bars">${rows.map(r => `<div class="bar-row"><span class="nm">${esc(r.name)}</span><span class="tr"><i style="width:${(r.n / mx) * 100}%"></i></span><span class="v">${r.n}</span></div>`).join('')}</div></div>`;
  };
  const yrs = B.yearly(list);
  $('stats-root').innerHTML = `
    <div class="kpis">
      <div class="kpi"><span class="lbl-mono">ぜんぶ</span><b>${list.length}</b></div>
      <div class="kpi"><span class="lbl-mono">${year}年に取得</span><b>${thisYear}</b></div>
      <div class="kpi"><span class="lbl-mono">読了</span><b>${done}</b></div>
    </div>
    <div class="card chart"><h3>月別の取得冊数（直近24か月・取得日付）</h3>${svg}</div>
    ${yrs.length ? `<div class="card"><h3>年別の取得冊数</h3><div class="bars">${yrs.map(r => `<div class="bar-row"><span class="nm">${r.y}年</span><span class="tr"><i style="width:${(r.n / Math.max(...yrs.map(x => x.n))) * 100}%"></i></span><span class="v">${r.n}</span></div>`).join('')}</div></div>` : ''}
    ${bars('status', 'ステータス別')}
    ${bars('budget_source', '予算源別')}
    ${bars('storage_place', '保管場所別')}
    ${bars('publisher', '出版社（多い順に12社）')}`;
}
$('stats-kinds').onclick = e => { const b = e.target.closest('[data-k]'); if (!b) return; prefs.statsKind = b.dataset.k; savePrefs(); renderStats(); };

/* ── 設定 ── */
const WEBHOOK_URL = SUPABASE_URL + '/functions/v1/book-webhook';
function renderSettings() {
  const st = syncInfo.state || {};
  const res = st.last_result || {};
  const conn = syncInfo.notion_connected;
  $('settings-root').innerHTML = `
    <div class="card">
      <h3>Notionとの接続</h3>
      ${conn === true ? '<div class="banner good">つながっています</div>'
        : conn === false ? '<div class="banner">まだ設定されていません。PCで、Notionの連携を作ってトークンをSupabaseの Secrets に「NOTION_TOKEN」の名前で保存すると、つながります。</div>'
        : '<div class="muted">確認中…</div>'}
      <dl class="kv">
        <dt>最後の全件取り直し</dt><dd>${esc(B.fmtTime(st.last_full_at) || 'まだ')}</dd>
        <dt>最後の再読み込み</dt><dd>${esc(B.fmtTime(st.last_delta_at) || 'まだ')}</dd>
        <dt>前回の結果</dt><dd>${res.error ? `<span style="color:var(--red)">${esc(res.message || res.error)}</span>` : res.fetched != null ? `${res.fetched}件を取り直し${res.hidden ? `、${res.hidden}件を隠しました` : ''}${res.covers_pending ? `（表紙の残り${res.covers_pending}件）` : ''}` : '—'}</dd>
        <dt>写しの冊数</dt><dd>${items.length}件</dd>
      </dl>
      <div class="btn-row">
        <button class="ghost" id="s-delta">再読み込み（差分）</button>
        <button class="ghost" id="s-full">全件取り直し</button>
        <button class="ghost" id="s-notes">読書メモをまとめて反映</button>
      </div>
      <div class="muted" id="s-prog" style="margin-top:8px"></div>
    </div>
    <div class="card">
      <h3>Notionからの自動の反映（Webhook）</h3>
      <div class="muted">Notionの連携の画面の Webhooks で、次のURLを登録します。届いた検証用の値がここに出るので、それを Notion の画面に貼って確定します。</div>
      <div class="copy-line" style="margin-top:8px"><span>${esc(WEBHOOK_URL)}</span><button class="ghost sm" data-copy="${esc(WEBHOOK_URL)}">コピー</button></div>
      ${st.webhook_verification_token ? `<div class="muted" style="margin-top:10px">検証用の値（${esc(B.fmtTime(st.webhook_token_at))}に届きました）</div>
        <div class="copy-line"><span>${esc(st.webhook_verification_token)}</span><button class="ghost sm" data-copy="${esc(st.webhook_verification_token)}">コピー</button></div>` : '<div class="muted" style="margin-top:10px">検証用の値はまだ届いていません。</div>'}
      <div class="muted" style="margin-top:8px">最後に通知が届いた時刻：${esc(B.fmtTime(st.webhook_last_event_at) || 'まだ')}</div>
    </div>
    <div class="card">
      <h3>アカウント</h3>
      <div class="btn-row"><button class="ghost bad" id="s-logout">ログアウト</button></div>
    </div>`;
  $('settings-root').querySelectorAll('[data-copy]').forEach(b => b.onclick = async () => {
    try { await navigator.clipboard.writeText(b.dataset.copy); toast('コピーしました'); } catch (e) { toast('コピーできませんでした'); }
  });
  $('s-logout').onclick = doLogout;
  $('s-delta').onclick = () => $('reload-btn').click();
  $('s-full').onclick = fullSync;
  $('s-notes').onclick = async () => {
    try { const r = await call('book-notes-push', { mode: 'pending' }); toast(r.error ? (r.message || r.error) : `${r.pending}冊の読書メモを反映しました`); }
    catch (e) { toast('反映できませんでした：' + e.message); }
  };
}

async function fullSync() {
  const prog = $('s-prog');
  const btn = $('s-full'); btn.disabled = true;
  try {
    prog.textContent = 'Notionから全件を取り直しています…';
    let r = await call('book-sync', { mode: 'full' });
    if (r.error) { prog.textContent = r.message || r.error; return; }
    prog.textContent = `${r.fetched}件を取り直しました。表紙の残り${r.covers_pending}件、本文の残り${r.bodies_pending || 0}件`;
    // 表紙（縮小に時間がかかるので1回8枚まで）と検索用の本文が残っていれば、なくなるまで続ける。
    // 画面を閉じても、15分ごとの定時実行が続きを進める。
    let guard = 0;
    while ((r.covers_pending > 0 || r.bodies_pending > 0) && guard++ < 120) {
      if (guard % 5 === 0) await loadAll();
      r = await call('book-sync', { mode: 'covers' });
      if (r.error) break;
      prog.textContent = `表紙と本文を取り込んでいます…（表紙の残り${r.covers_pending}件、本文の残り${r.bodies_pending}件）`;
      if (!r.covers_done && !r.bodies_done) break;
    }
    prog.textContent = '全件取り直しが終わりました' + (r.covers_failed ? `（表紙を取れなかったもの${r.covers_failed}件）` : '');
    await loadAll(true);
    refreshStatus();
  } catch (e) { prog.textContent = '取り直せませんでした：' + e.message; }
  finally { btn.disabled = false; }
}

/* ── 起動 ── */
(async () => {
  const { data } = await sb.auth.getSession();
  if (data.session) enterApp(data.session.user);
  else $('login-screen').classList.remove('hide');
})();
// 戻ってきたら写しを読み直す（Notion で直した分を出すため）
document.addEventListener('visibilitychange', () => { if (!document.hidden && uid && $('detail-sheet').hidden && $('notes-sheet').hidden) loadAll(); });
