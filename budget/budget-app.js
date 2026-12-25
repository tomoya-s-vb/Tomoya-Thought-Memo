/* Tomoya Budget の画面：状態・ログイン・読み込み・画面の切り替え。budget-*.js と読み込み順で変数と関数を共有する */
/* ── 接続先（メモアプリと同じ Supabase プロジェクト） ── */
const sb = createSb();

let uid = null;
let categories = [], catById = new Map(), catIndex = new Map();
let rules = [];
let txs = [];
let settings = { data: {} };
let imports = [];
let view = 'list';
const filters = { month: '', cat: '', status: 'all', q: '' };
const selected = new Set();
let shownLimit = 500;
let pendingXlsx = null;

/* ── 小さな道具 ── */
function yen(n) { return (n < 0 ? '-' : '') + '¥' + Math.abs(n).toLocaleString('ja-JP'); }
function fmt(n) { return Number(n || 0).toLocaleString('ja-JP'); }
function monthLabel(yymm) { return `20${yymm.slice(0, 2)}年${Number(yymm.slice(2))}月`; }
/* スマホなど指で操作する端末では、自動で入力欄にフォーカスしない（キーボードが画面をふさぐため） */
function isTouch() { return matchMedia('(pointer: coarse)').matches; }
function kindLabel(k) { return k === 'income' ? '収入' : k === 'saving' ? '貯蓄・投資' : '支出'; }
function catLabel(c) { return c ? `${c.major}／${c.minor}` : '未設定'; }
/* 「au PAY（コード支払/プリペイドカード）」のような長い口座名は、表ではかっこ書きを省く */
function shortAccount(a) { return String(a || '').replace(/[（(].*[)）]$/, '').trim(); }
function chunk(arr, n) { const out = []; for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n)); return out; }

/* ── ログイン（メモアプリと同じアカウント。同じサイト上ならログイン状態も共有される） ── */
async function doLogin() {
  const data = await signIn(sb);
  if (data) enterApp(data.user);
}
async function doLogout() {
  await sb.auth.signOut();
  location.reload();
}
async function enterApp(user) {
  uid = user.id;
  document.getElementById('user-email').textContent = user.email || '';
  document.getElementById('login-screen').classList.add('hide');
  document.getElementById('app').classList.add('show');
  syncHeaderHeight();
  try {
    await loadAll({ first: true });
    if (await ensureDefaults(categories, rules)) await loadAll();
    document.getElementById('loading').style.display = 'none';
    showView(txs.length ? 'list' : 'import');  // 最初は明細を出す（ダッシュボードはタブから）
    // それより前の明細と、au PAY の受け口は、画面を出してから裏で読む・処理する
    ensureFullData().catch(e => toast('古い明細を読み込めませんでした: ' + (e.message || e)));
    // 給与明細・インフラも裏で読み、本会計と合わないものがあればタブに件数を出す
    loadRecords().catch(() => {});
    processInbox();
    if (txs.length && (defaultsAdded.rules || defaultsAdded.categories)) {
      const n = await rerunRules(true);
      toast(`読み替えルールが ${defaultsAdded.rules} 件、カテゴリが ${defaultsAdded.categories} 件増えたので、読み替えをやり直しました（${n} 件を更新）`);
    }
  } catch (e) {
    document.getElementById('loading').textContent = '読み込みに失敗しました: ' + (e.message || e);
  }
}

/* ── カテゴリ表と読み替えルールの初期値 ──
   初回は全部を入れる。2回目以降は、アプリの更新で増えた初期値（カテゴリは大項目／中項目、
   ルールは名前で見分ける）だけを足す。ルールが増えたときは、読み替えを自動でやり直す。 */
let defaultsAdded = { categories: 0, rules: 0 };
/* cats・rs は読み込んだカテゴリとルール。足したものがあれば true を返す（そのときは読み直す） */
async function ensureDefaults(cats, rs) {
  const haveCat = new Set(cats.map(c => Budget.catKey(c.major, c.minor)));
  const newCats = Budget.DEFAULT_CATEGORIES.filter(c => !haveCat.has(Budget.catKey(c.major, c.minor)));
  if (newCats.length) {
    const { error } = await sb.from('budget_categories').insert(newCats.map(c => ({ ...c, user_id: uid })));
    if (error) throw error;
  }
  const haveRule = new Set(rs.map(r => r.name));
  const newRules = Budget.DEFAULT_RULES.filter(r => !haveRule.has(r.name));
  if (newRules.length) {
    const { error } = await sb.from('budget_rules').insert(newRules.map(r => ({ ...r, user_id: uid })));
    if (error) throw error;
  }
  // 初回（何もなかったとき）は「追加」とは数えない
  defaultsAdded = { categories: cats.length ? newCats.length : 0, rules: rs.length ? newRules.length : 0 };
  return newCats.length + newRules.length > 0;
}

/* ── 読み込み ── */
/* 1回に取れるのは 1000 行まで。前回の行数を覚えておき、必要そうなページをまとめて同時に取りに行く
   （明細が数千行あると、1ページずつ順番に待つより速い）。足りなければ続きを取る */
async function fetchAllRows(table, columns, order, filter = null, part = '') {
  const PAGE = 1000;
  const memoKey = 'budgetRows:' + table + (part ? ':' + part : '');
  const guess = Math.max(1, Math.ceil((Number(localStorage.getItem(memoKey)) || 0) / PAGE) + 1);
  const page = async i => {
    let q = sb.from(table).select(columns).range(i * PAGE, i * PAGE + PAGE - 1);
    if (filter) q = filter(q);
    for (const [col, asc] of order) q = q.order(col, { ascending: asc });
    const { data, error } = await q;
    if (error) throw error;
    return data;
  };
  const pages = await Promise.all(Array.from({ length: guess }, (_, i) => page(i)));
  while (pages[pages.length - 1].length === PAGE) pages.push(await page(pages.length));
  const out = pages.flat();
  try { localStorage.setItem(memoKey, String(out.length)); } catch (e) { /* 覚えられなくても動く */ }
  return out;
}
/* 起動を速くするため、最初は直近1年ほど（RECENT_MONTHS か月前の月初から）の明細だけを読んで画面を出し、
   それより前の明細は裏で読む（ensureFullData）。全部の明細が要る処理（取り込み・バックアップ・
   読み替えのやり直し・全期間のグラフなど）は、ensureFullData を待ってから動く。 */
const TX_COLS = 'id,mf_id,source,raw,date,content,amount,account,memo,memo_checked,category_id,status,exclude_reason,edited_fields,needs_review,review_reason,settlement_id,transfer_account,created_at';
const TX_ORDER = [['date', false], ['id', true]];
const RECENT_MONTHS = 13;
let fullLoaded = false, fullLoading = null, recentFrom = null;
function recentCutoff() {
  const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - RECENT_MONTHS);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
}
let loadedAt = 0; // 最後に読み込みを始めた時刻（クイック入力から戻ったときに、読み直すかどうかの目安）
async function loadAll({ first = false } = {}) {
  const startedAt = Date.now();
  const recentOnly = first && !fullLoaded;
  if (recentOnly) recentFrom = recentCutoff();
  const [cats, rs, ts, st, im, stl] = await Promise.all([
    fetchAllRows('budget_categories', '*', [['sort_order', true]]),
    fetchAllRows('budget_rules', '*', [['priority', true]]),
    recentOnly ? fetchAllRows('budget_transactions', TX_COLS, TX_ORDER, q => q.gte('date', recentFrom), 'recent')
      : fetchAllRows('budget_transactions', TX_COLS, TX_ORDER),
    sb.from('budget_settings').select('*').maybeSingle(),
    fetchAllRows('budget_imports', '*', [['created_at', false]]),
    fetchAllRows('budget_settlements', '*', [['created_at', false]]),
  ]);
  categories = cats; rules = rs; txs = ts; imports = im; settlements = stl;
  if (!recentOnly) fullLoaded = true;
  loadedAt = startedAt;
  settings = st.data || { data: {} };
  catById = new Map(categories.map(c => [c.id, c]));
  catIndex = Budget.buildCatIndex(categories);
  memoIndex = null;
  refreshFilterOptions();
  if (!first) renderAll(); // 起動直後は、このあと showView で描く
}
/* それより前の明細を読み足す。何度呼んでも読むのは1回 */
function ensureFullData() {
  if (fullLoaded) return Promise.resolve();
  if (!fullLoading) {
    fullLoading = (async () => {
      const old = await fetchAllRows('budget_transactions', TX_COLS, TX_ORDER, q => q.lt('date', recentFrom), 'old');
      if (fullLoaded) return; // その間に全部を読み直していた
      const have = new Set(txs.map(t => t.id));
      txs = txs.concat(old.filter(t => !have.has(t.id))); // 新しい順のまま（古い分は後ろ）
      fullLoaded = true;
      memoIndex = null; // 古いメモも提案に使う
      afterFullData();
    })().catch(e => { fullLoading = null; throw e; });
  }
  return fullLoading;
}
function afterFullData() {
  refreshFilterOptions();
  updateMemoBadge();
  // 入力中の欄があるときは描き直さない（書きかけを消さないため）
  const a = document.activeElement;
  if (a && a.matches('input:not([type=checkbox]), textarea, select') && !a.closest('.toolbar')) return;
  if (view === 'dash') return; // ダッシュボードは、古い明細を待っているときだけ自分で描き直す
  renderAll();
}

/* ── 画面の切り替え ── */
function showView(v) {
  view = v;
  if (window.BudgetCharts) BudgetCharts.hideTip();
  document.querySelectorAll('nav button').forEach(b => b.classList.toggle('active', b.dataset.view === v));
  // スマホではタブが横スクロールなので、選んだタブを見える位置に
  const tab = document.querySelector(`nav button[data-view="${v}"]`);
  if (tab && tab.parentElement.scrollWidth > tab.parentElement.clientWidth) tab.scrollIntoView({ block: 'nearest', inline: 'center' });
  syncHeaderHeight();
  const panel = (v === 'review') ? 'list' : v;
  document.querySelectorAll('section.view').forEach(s => s.classList.toggle('show', s.id === 'view-' + panel));
  if (v === 'review') { filters.status = 'review'; filters.month = 'all'; }
  else if (v === 'list' && filters.status === 'review') { filters.status = 'all'; }
  document.getElementById('f-status').value = filters.status;
  document.getElementById('f-month').value = filters.month;
  clearSelection(false);
  shownLimit = 500;
  renderAll();
  // 要確認ではメモの入力欄から始められるように（キーボードの端末だけ）
  if (v === 'review' && !isTouch()) { const first = document.querySelector('#tx-body .memo-in'); if (first) first.focus({ preventScroll: true }); }
}
function renderAll() {
  updateMemoBadge();
  if (view === 'dash') renderDash();
  if (view === 'settle') renderSettle();
  if (view === 'list' || view === 'review') renderList();
  if (view === 'import') { renderImportHistory(); renderAuPayBox(); }
  if (view === 'check') renderCheck();
  if (view === 'master') renderMaster();
  if (view === 'salary') renderSalary();
  if (view === 'infra') renderInfra();
  updateRecordBadges(); // 本会計が変わると、給与明細・インフラとの突き合わせも変わる
}
