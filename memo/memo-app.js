/* Tomoya Memo：状態・ログイン・書き出し。memo-*.js はこの順に読み込み、変数と関数を共有する */
let lastGridKey = null; // renderGrid が最後に描いた一覧の並び（renderGridRow で使う）
/* ── Script map ──（このページの処理は memo-*.js に分かれている。一覧は README.md）
   Auth & boot ............. login, session, initial data load, realtime wiring
   Offline drafts ........... localStorage-backed draft queue + sync/conflict logic
   Settings ................. per-account sort preferences (synced via Supabase)
   Tag filter ................ sidebar/mobile tag chips, filtering, manual order
   Grid rendering ............ pinned/unpinned groups, card vs list layout
   Drag to folder ............ pointer-based drag (mouse + long-press touch)
   Editor ..................... open/close, tag chips, save, offline-aware create
   Trash ...................... delete/restore
   Small helpers ............. esc/rel/setStatus etc

   Note: the database column is called "theme" (kept from an earlier design),
   but the UI presents it to the user as "tag" (タグ). Variable/function names
   below mostly follow the DB column name — this comment is the only place
   that mapping is spelled out. */

const sb = createSb();

let notes = [], trashList = [], currentId = null, inTrash = false, saveTimer = null;
let query = '', activeTheme = null, dragMoved = false;
let uid = null;
/* Identifies this one continuous page load — not persisted, so a reload gets
   a fresh id. Written alongside every save so a later conflict can tell
   "this exact browsing session made both versions" (a flaky connection
   retrying/continuing on top of its own not-yet-confirmed write — safe to
   just overwrite) apart from "something else changed the note in between"
   (a genuine conflict, still worth forking a copy for rather than guessing).
   See attemptSyncNote's conflict branch below. */
const sessionId = crypto.randomUUID();

/* Folder filter state: FOLDER_ALL means "no folder filter" (default, shows
   everything); FOLDER_UNFILED is a pseudo-folder id for notes with no
   folder_id. Both are fixed entries always shown above the real folders. */
const FOLDER_ALL = null;
const FOLDER_UNFILED = '__unfiled__';
/* FOLDER_TEMPLATE is the built-in "テンプレ" entry, listed right above 未分類.
   Unlike the other two it does have a real row in the `folders` table (created
   on first use — see ensureTemplateFolder) so notes can point at it through
   folder_id like any folder; the UI just hides that row from the user's own
   folder list and shows it as a fixed, un-renamable, un-deletable entry. */
const FOLDER_TEMPLATE = '__template__';
const TEMPLATE_FOLDER_NAME = 'テンプレ';
/* FOLDER_DAILY is a second built-in entry, pinned to the very top of the list,
   backed by a real folder row the same lazy way. Its notes ("10月21日：…") are
   always listed in date order instead of the normal sort — see dailySortKey. */
const FOLDER_DAILY = '__daily__';
const DAILY_FOLDER_NAME = '🌟Daily';
/* FOLDER_URLS: third built-in, right under Daily. Same mechanics and same
   title ordering; its notes open in a clickable-links view (see setUrlView). */
const FOLDER_URLS = '__urls__';
const URLS_FOLDER_NAME = '🔗URLs';
let folders = [];
let activeFolder = FOLDER_DAILY; // default view after (re)load

/* ── Auth ──
   Realtime with RLS needs the session's access token explicitly handed to the
   realtime client (sb.realtime.setAuth). Without this, postgres_changes events
   are silently dropped for RLS-protected tables — this was missing before and
   is why changes weren't syncing across devices. */
async function doLogin() {
  const data = await signIn(sb);
  if (!data) return;
  uid = data.user.id;
  await sb.realtime.setAuth(data.session.access_token);
  enterApp();
}
async function doLogout() {
  await sb.auth.signOut();
  uid = null;
  document.getElementById('app').classList.remove('show');
  document.getElementById('login-screen').classList.remove('hide');
}

/* Force a fresh fetch of index.html etc, bypassing any HTTP cache, so a just-
   pushed deploy shows up immediately instead of a possibly-cached old copy. */
function hardRefresh() {
  location.href = location.pathname + '?_=' + Date.now();
}

/* ── Export ──
   Always exports every note (not just whatever's currently filtered/visible),
   since this is meant as a full backup/handoff, not a filtered printout. */
function toggleExportMenu(menuId) {
  const menu = document.getElementById(menuId);
  const wasOpen = menu.classList.contains('show');
  document.querySelectorAll('.export-menu').forEach(m => m.classList.remove('show'));
  if (!wasOpen) menu.classList.add('show');
}
document.addEventListener('click', e => {
  if (!e.target.closest('.export-menu-wrap')) {
    document.querySelectorAll('.export-menu').forEach(m => m.classList.remove('show'));
  }
});

function noteMatchesFolderFilter(n) {
  if (activeFolder === FOLDER_ALL) return true;
  if (activeFolder === FOLDER_UNFILED) return !n.folder_id;
  if (activeFolder === FOLDER_TEMPLATE) return isTemplateFolderId(n.folder_id);
  if (activeFolder === FOLDER_DAILY) return isDailyFolderId(n.folder_id);
  if (activeFolder === FOLDER_URLS) return isUrlsFolderId(n.folder_id);
  return n.folder_id === activeFolder;
}

function folderNameFor(folderId) {
  if (!folderId) return '';
  const f = folders.find(x => x.id === folderId);
  return f ? f.name : '';
}

function exportNotes(format) {
  document.querySelectorAll('.export-menu').forEach(m => m.classList.remove('show'));
  const sorted = [...notes].sort((a,b) => new Date(b.updated_at) - new Date(a.updated_at));

  let text, mime, ext;
  if (format === 'json') {
    text = JSON.stringify(sorted.map(n => ({
      title: n.title || '',
      content: n.content || '',
      tags: n.theme || [],
      folder: folderNameFor(n.folder_id) || null,
      pinned: !!n.pinned,
      updated_at: n.updated_at
    })), null, 2);
    mime = 'application/json';
    ext = 'json';
  } else if (format === 'md') {
    text = sorted.map(n => {
      const meta = [];
      if (n.theme && n.theme.length) meta.push('タグ: ' + n.theme.join(', '));
      const fn = folderNameFor(n.folder_id);
      if (fn) meta.push('フォルダ: ' + fn);
      return '# ' + (n.title || '無題のメモ') + '\n\n' + (meta.length ? '_' + meta.join(' / ') + '_\n\n' : '') + (n.content || '');
    }).join('\n\n---\n\n');
    mime = 'text/markdown';
    ext = 'md';
  } else {
    text = sorted.map(n => {
      const meta = [];
      if (n.theme && n.theme.length) meta.push('タグ: ' + n.theme.join(', '));
      const fn = folderNameFor(n.folder_id);
      if (fn) meta.push('フォルダ: ' + fn);
      return (n.title || '無題のメモ') + '\n' + '-'.repeat(30) + (meta.length ? '\n' + meta.join(' / ') : '') + '\n\n' + (n.content || '');
    }).join('\n\n\n');
    mime = 'text/plain';
    ext = 'txt';
  }

  const blob = new Blob([text], { type: mime + ';charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'tomoya-memo-export-' + new Date().toISOString().slice(0, 10) + '.' + ext;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
