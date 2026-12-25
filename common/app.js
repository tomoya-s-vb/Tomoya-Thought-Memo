/* 全アプリ共通の接続先・ログイン・小さな道具。各ページのいちばん先に読み込む。
   直したら各ページの ?v= の番号を上げる。
   接続先を変えるときは、各ページの <link rel="preconnect"> の URL も書き換える。 */
const SUPABASE_URL = 'https://itvumfppblhirvbuynwt.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_iOkh_MHaXukHHDHV8d8Shw__rwczL54';   // 公開用の鍵
/* ログイン状態が端末に保存される名前（supabase-js の決まり） */
const AUTH_TOKEN_KEY = 'sb-' + new URL(SUPABASE_URL).hostname.split('.')[0] + '-auth-token';

/* cache:'no-store'：データの読み込みに、ブラウザが覚えた古い内容を使わせない */
function createSb() {
  return window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    global: { fetch: (url, opts) => fetch(url, { ...(opts || {}), cache: 'no-store' }) }
  });
}

/* ログイン画面の入力でログインする。成功したら { user, session }、失敗したら画面に理由を出して null */
async function signIn(sb) {
  const err = document.getElementById('login-err');
  err.textContent = '';
  const { data, error } = await sb.auth.signInWithPassword({
    email: document.getElementById('login-email').value.trim(),
    password: document.getElementById('login-pass').value,
  });
  if (error) { err.textContent = 'ログインできませんでした: ' + error.message; return null; }
  return data;
}

function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

/* 画面下の短いお知らせ（#toast があるページで使う） */
function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show'), 2800);
}
