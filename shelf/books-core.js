/* Tomoya Shelf の計算部分（画面に依存しない）。ブラウザでは window.Books、node では require で使う。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Books = factory();
})(typeof self !== 'undefined' ? self : this, function () {

  const KINDS = ['Book', 'Article', 'YouTube/Podcast', 'poem', '映画', '舞台'];
  const KIND_LABEL = { 'Book': '本', 'Article': '記事', 'YouTube/Podcast': '動画・音声', 'poem': '詩', '映画': '映画', '舞台': '舞台' };
  // 見るもの（映画・舞台）。ステータスは「見たい」と「視聴済」を使い、項目の見出しも映画向けにする
  const WATCH_KINDS = ['映画', '舞台'];
  function isWatch(kind) { return WATCH_KINDS.includes(kind); }
  const WATCH_LABEL = { title: '題名', authors: '監督・作者', published_year: '公開年', finished_on: '見た日', acquired_on: '登録日' };
  function labelFor(kind, field, fallback) { return (isWatch(kind) && WATCH_LABEL[field]) || fallback; }
  const STATUS_GROUPS = ['未着手', '読書中', '読了'];
  const DEFAULT_STATUS_GROUP = { '未購入': '未着手', '積読': '未着手', '見たい': '未着手', '読書中': '読書中', '読了扱い': '読了', '完全読破': '読了', '視聴済': '読了' };

  // 写しの列の見出し（詳細・編集画面で使う）
  const FIELD_LABEL = {
    title: '書名', authors: '著者・作者', kind: '種別', status: 'ステータス', storage_place: '保管場所',
    budget_source: '予算源', publisher: '出版社', published_year: '出版年', isbn: 'ISBN', url: 'URL',
    acquired_on: '取得日付', tags: 'Tag', comment: '購入・保存の理由・一言感想',
    needs_check: '要確認', needs_check_reason: '要確認の理由', source_ids: '元ネタ',
  };

  function pad(n) { return String(n).padStart(2, '0'); }
  function isoDay(d) { d = d || new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }

  // 検索用：全角英数を半角に、カタカナをひらがなに、空白を除いて小文字に
  function norm(s) {
    return String(s == null ? '' : s)
      .replace(/[Ａ-Ｚａ-ｚ０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
      .replace(/[ァ-ヶ]/g, c => String.fromCharCode(c.charCodeAt(0) - 0x60))
      .replace(/[\s\u3000・･\-ー]/g, '')
      .toLowerCase();
  }

  function groupOf(item) {
    return item.status_group || DEFAULT_STATUS_GROUP[item.status] || '未着手';
  }

  /* 検索欄の下の「読了・読書中・積読・未購入」。読了と読書中は Notion のステータスのグループ
     （読了＝読了扱い・完全読破・視聴済）、積読と未購入はその名前のステータス。どれも選んでいなければすべて（'all'）。 */
  const GROUP_TABS = [['読了', '読了'], ['読書中', '読書中'], ['積読', '積読'], ['未購入', '未購入']];
  const WATCH_GROUP_TABS = [['読了', '見た'], ['見たい', '見たい']];
  function groupTabsFor(kind) { return isWatch(kind) ? WATCH_GROUP_TABS : GROUP_TABS; }
  function inGroupTab(it, tab) {
    if (tab === 'all') return true;
    if (tab === '読了' || tab === '読書中') return groupOf(it) === tab;
    return it.status === tab;
  }

  /* 絞り込み。f = { kind, q, status, storage, publisher, tag, needsCheck, budget } */
  function filterItems(items, f) {
    f = f || {};
    const q = norm(f.q);
    return items.filter(it => {
      if (it.removed) return false;
      if (f.kind && (it.kind || 'Book') !== f.kind) return false;
      if (f.group && f.group !== 'all' && !inGroupTab(it, f.group)) return false;
      if (f.status && it.status !== f.status) return false;
      if (f.storage && it.storage_place !== f.storage) return false;
      if (f.publisher && it.publisher !== f.publisher) return false;
      if (f.budget && it.budget_source !== f.budget) return false;
      if (f.tag && !(it.tags || []).includes(f.tag)) return false;
      if (f.domain && !(it.domain_ids || []).includes(f.domain)) return false;   // 大分類（Tag_Domain のページid）
      if (f.referrer && it.referrer !== f.referrer) return false;
      if (f.nature && it.nature !== f.nature) return false;   // 本の性質（一般書・専門書など）
      if (f.needsCheck && !it.needs_check) return false;
      if (q) {
        const hay = norm([it.title, it.authors, it.publisher, it.isbn, (it.tags || []).join(' '), it.referrer, it.comment].join(' '));
        // textIds：本文・読書メモで一致した本（サーバー側で探した結果）
        if (!hay.includes(q) && !(f.textIds && f.textIds.has(it.id))) return false;
      }
      return true;
    });
  }

  const SORTS = {
    acquired_desc: { label: '取得日付（新しい順）', key: it => it.acquired_on || '', dir: -1 },
    acquired_asc: { label: '取得日付（古い順）', key: it => it.acquired_on || '9999', dir: 1 },
    year_desc: { label: '出版年（新しい順）', key: it => it.published_year || 0, dir: -1 },
    year_asc: { label: '出版年（古い順）', key: it => it.published_year || 9999, dir: 1 },
    finished_desc: { label: '読了日（新しい順）', key: it => it.finished_on || '', dir: -1 },
    title: { label: 'タイトル', key: it => it.title || '', dir: 1 },
    edited_desc: { label: '最近Notionで更新', key: it => it.notion_edited_at || '', dir: -1 },
  };
  function sortItems(items, sortKey) {
    const s = SORTS[sortKey] || SORTS.acquired_desc;
    const coll = typeof Intl !== 'undefined' ? new Intl.Collator('ja') : null;
    return [...items].sort((a, b) => {
      const x = s.key(a), y = s.key(b);
      let c;
      if (typeof x === 'string' && coll) c = coll.compare(x, y); else c = x < y ? -1 : x > y ? 1 : 0;
      if (c === 0 && coll) c = coll.compare(a.title || '', b.title || '');
      return c * s.dir;
    });
  }

  // YouTube の動画のリンクなら、サムネイル画像の URL（表紙がないときに出す）。再生リストだけのリンクは作れないので ''
  function videoThumb(url) {
    const m = String(url || '').match(/^https?:\/\/(?:(?:www\.|m\.|music\.)?youtube\.com\/(?:watch\?(?:[^#]*&)?v=|shorts\/|live\/|embed\/)|youtu\.be\/)([\w-]{11})(?![\w-])/);
    return m ? `https://i.ytimg.com/vi/${m[1]}/mqdefault.jpg` : '';
  }

  // 共有された文の中の、動画・音声のリンク（YouTube・Spotify・Apple Podcast）。なければ ''
  function mediaLink(text) {
    const m = String(text || '').match(/https?:\/\/(?:(?:www\.|m\.|music\.)?youtube\.com|youtu\.be|open\.spotify\.com|podcasts\.apple\.com)\/[^\s<>"']+/);
    return m ? m[0] : '';
  }

  // 種別ごとの冊数（タブに出す）
  function countByKind(items) {
    const out = {};
    for (const k of KINDS) out[k] = 0;
    for (const it of items) if (!it.removed) out[it.kind || 'Book'] = (out[it.kind || 'Book'] || 0) + 1;
    return out;
  }

  // 項目ごとの冊数（多い順）
  function countBy(items, field) {
    const m = new Map();
    for (const it of items) {
      const vals = Array.isArray(it[field]) ? it[field] : [it[field]];
      for (const v of vals.length ? vals : [null]) {
        const k = v == null || v === '' ? '（空欄）' : v;
        m.set(k, (m.get(k) || 0) + 1);
      }
    }
    return [...m.entries()].map(([name, n]) => ({ name, n })).sort((a, b) => b.n - a.n);
  }

  // 月別の取得冊数（直近 months か月。取得日付のない本は数えない）
  function monthly(items, months, today) {
    today = today || isoDay();
    const [y, m] = today.split('-').map(Number);
    const out = [];
    for (let i = months - 1; i >= 0; i--) {
      const d = new Date(y, m - 1 - i, 1);
      out.push({ ym: `${d.getFullYear()}-${pad(d.getMonth() + 1)}`, n: 0 });
    }
    const idx = new Map(out.map((o, i) => [o.ym, i]));
    for (const it of items) {
      if (!it.acquired_on) continue;
      const i = idx.get(it.acquired_on.slice(0, 7));
      if (i != null) out[i].n++;
    }
    return out;
  }

  // 年別の取得冊数（全期間）
  function yearly(items) {
    const m = new Map();
    for (const it of items) if (it.acquired_on) { const y = it.acquired_on.slice(0, 4); m.set(y, (m.get(y) || 0) + 1); }
    return [...m.entries()].map(([y, n]) => ({ y, n })).sort((a, b) => a.y.localeCompare(b.y));
  }

  // Amazon の商品の目印（二重登録の確認に使う）
  function amazonKey(url) {
    const m = String(url || '').match(/\/dp\/([A-Z0-9]{10})/i);
    return m ? m[1].toUpperCase() : (url ? String(url).replace(/[?#].*$/, '').replace(/\/$/, '') : null);
  }
  // Amazon の商品リンクを https://www.amazon.co.jp/dp/<商品番号> にそろえる（インプットリストの書き方）。
  // 短縮リンク（amzn.asia など）はブラウザでは開けないので、そのまま返す（登録待ちなら毎朝の処理が開いてそろえる）。
  function canonAmazon(url) {
    const s = String(url || '').trim();
    if (!s) return '';
    let host = '';
    try { host = new URL(s).hostname.toLowerCase(); } catch (e) { return s; }
    if (!/(^|\.)amazon\.(co\.jp|com)$/.test(host)) return s;
    const m = s.match(/\/(?:dp|gp\/product|gp\/aw\/d|o\/ASIN|exec\/obidos\/ASIN)\/([A-Z0-9]{10})(?:[/?#]|$)/i);
    return m ? `https://www.amazon.co.jp/dp/${m[1].toUpperCase()}` : s;
  }
  function findDuplicate(items, draft) {
    const isbn = String(draft.isbn || '').replace(/[^0-9Xx]/g, '');
    const key = amazonKey(draft.url);
    return items.find(it => !it.removed && ((isbn && it.isbn === isbn) || (key && amazonKey(it.url) === key))) || null;
  }
  // 登録待ち（book_inbox の pending）に同じものがすでに入っていないか
  function findQueued(rows, draft, input) {
    const isbn = String(draft.isbn || '').replace(/[^0-9Xx]/g, '');
    const key = amazonKey(draft.url);
    const raw = String(input || '').trim();
    return (rows || []).find(r => r.status === 'pending' && (
      (isbn && r.isbn === isbn) || (key && (amazonKey(r.url) === key || amazonKey(r.input) === key)) || (raw && r.input === raw))) || null;
  }

  // 取ってきた出版社名に近い既存の選択肢（表記をそろえるため）
  function bestOption(name, options) {
    if (!name) return null;
    const n = norm(name);
    const exact = options.find(o => norm(o) === n);
    if (exact) return exact;
    const stripped = n.replace(/株式会社|有限会社|\(株\)|（株）|出版部|マーケティング$/g, '');
    const near = options.find(o => norm(o) === stripped) ||
      options.filter(o => norm(o).length >= 2 && (n.startsWith(norm(o)) || norm(o).startsWith(stripped)))
        .sort((a, b) => b.length - a.length)[0];
    return near || null;
  }

  // 2つのオブジェクトで変わった項目だけ（編集で送る分）
  function diff(before, after, fields) {
    const out = {};
    for (const f of fields) {
      const a = before[f], b = after[f];
      const same = Array.isArray(a) || Array.isArray(b)
        ? JSON.stringify(a || []) === JSON.stringify(b || [])
        : (a == null || a === '' ? null : String(a)) === (b == null || b === '' ? null : String(b));
      if (!same) out[f] = b;
    }
    return out;
  }

  // 読書メモ：カーソルの行の頭に印（■ や ※）を入れる。返り値は新しい本文とカーソル位置。
  function insertMark(text, pos, mark) {
    const before = text.slice(0, pos), after = text.slice(pos);
    const lineStart = before.lastIndexOf('\n') + 1;
    const line = before.slice(lineStart);
    if (line.trim() === '') {
      const nb = before.slice(0, lineStart) + mark;
      return { text: nb + after.replace(/^[ \t]*/, ''), pos: nb.length };
    }
    const nb = before + '\n' + mark;
    return { text: nb + after, pos: nb.length };
  }

  function fmtTime(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    const today = isoDay();
    const day = isoDay(d);
    const hm = `${d.getHours()}:${pad(d.getMinutes())}`;
    return day === today ? hm : `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
  }

  return {
    KINDS, KIND_LABEL, WATCH_KINDS, isWatch, labelFor, groupTabsFor, STATUS_GROUPS, DEFAULT_STATUS_GROUP, FIELD_LABEL, SORTS,
    isoDay, norm, groupOf, GROUP_TABS, inGroupTab, filterItems, sortItems, countByKind, videoThumb, mediaLink, countBy, monthly, yearly,
    amazonKey, canonAmazon, findDuplicate, findQueued, bestOption, diff, insertMark, fmtTime,
  };
});
