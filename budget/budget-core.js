/* budget-core.js — 家計簿アプリの「画面を持たない」処理だけを集めたファイル。
   ブラウザでは window.Budget として、テスト（node）では require() で使う。
   Supabase にも DOM にも触らないので、ここだけを単体で確かめられる。

   主な中身
   - DEFAULT_CATEGORIES : 2026年の新体系（「毎月収支まとめ」の 2026～ 列が元）
   - DEFAULT_RULES      : 旧カテゴリ → 新体系の読み替えルール
   - parseMonthlySheets : スプレッドシートを書き出した Excel から 4桁名（YYMM）のシートを読む
   - parseSummarySheet  : 「毎月収支まとめ」を照合用に読む
   - classify           : ルールで1件の明細のカテゴリ／対象外／要確認を決める
   - monthlyTotals      : 月ごとの集計（照合や可視化で使う） */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Budget = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* ── カテゴリ（新体系） ──
     summary_group は「毎月収支まとめ」の大きな区分（～2025 列の名前）。
     合計(その他不含) は summary_group が「その他」のもの（立替払い・その他）を除いた合計。 */
  const DEFAULT_CATEGORIES = [
    ['income', '収入', '給与', '給与', '収入'],
    ['income', '収入', 'その他入金', '給与以外', '収入'],
    ['income', '収入', 'その他立替分', '立替の戻り（精算で相殺）', '収入'],
    ['expense', '食費', '食費', '定常的な三食', '食費'],
    ['expense', '食費', '食料品', '三食以外の食品', '食費'],
    ['expense', '交際費', '交際費', '飲み会・コミュニティ等', '趣味・娯楽'],
    ['expense', '教養・教育', 'インプット', 'インプット以外は他へ', '教養・教育'],
    ['expense', '交通費', '電車', '日常使用', '交通費'],
    ['expense', '交通費', 'バス', '日常使用', '交通費'],
    ['expense', '交通費', 'その他交通費', '遠方移動・定期代等', '交通費'],
    ['expense', '通信費', '通信費', 'Wi-Fi等', '通信費'],
    ['expense', '住宅', '住宅', '家賃', '住宅'],
    ['expense', '水道・光熱費', 'インフラ', '電気・水道・ガス', '水道・光熱費'],
    ['expense', '税・社会保障', '生命保険', '生命保険', '税・社会保障'],
    ['expense', '税・社会保障', '所得税・住民税', '給与天引き以外の税金', '税・社会保障'],
    ['expense', 'その他', '奨学金返済', '奨学金返済', 'その他固定費'],
    ['expense', 'その他', '寄付金', '寄付・クラファン・支援', 'その他固定費'],
    ['expense', 'その他', '立替払い', '経費申請等', 'その他'],
    ['expense', 'その他', 'その他', '上記以外全て', 'その他'],
    // 貯蓄・投資は支出に含めない（kind='saving'）。もとは「その他／投資信託」だった
    ['saving', '貯蓄・投資', '積立NISA', 'NISA の積立。支出には含めない', '貯蓄・投資'],
  ].map(([kind, major, minor, description, summary_group], i, all) => {
    // あとから足したものは、既存の並び（10刻み）を崩さないよう決まった番号にする
    const fixed = { '所得税・住民税': 145, '積立NISA': 200 }[minor];
    const before = all.slice(0, i).filter(x => x[2] === '所得税・住民税').length;
    // 投資信託を抜いた分、奨学金返済より後ろは1つ詰まるので、もとの番号に戻す
    const shift = i > all.findIndex(x => x[2] === '奨学金返済') ? 1 : 0;
    return { kind, major, minor, description, summary_group, sort_order: fixed || (i + 1 - before + shift) * 10 };
  });

  /* ── 読み替えルール ──
     上から順に（priority の小さい順に）調べ、最初に当てはまったものを使う。
     conditions: major / minor（配列。省略=何でも）, memo_any / content_any（どれかを含む）,
                 date_before（この日より前の明細だけ）, sign（'income' | 'expense'）
     action.type: category（大項目・中項目を付ける。review:true なら要確認も付ける）
                  exclude（集計から外す）, identity（今の大項目・中項目が新体系にあればそのまま）,
                  review（カテゴリなしで要確認）
     メモで判定するルールは 2025年以前（date_before 2026-01-01）だけに効かせる。
     2026年の行はすでに新体系で手分類されているので、それを尊重する。 */
  const OLD = '2026-01-01';
  const DEFAULT_RULES = [
    { name: 'PASMOチャージは集計対象外', conditions: { memo_any: ['PASMOチャージ'], date_before: OLD }, action: { type: 'exclude', reason: 'charge' } },
    { name: '立替の戻り（旧）', conditions: { major: ['収入'], memo_any: ['立替', '出張旅費'], date_before: OLD }, action: { type: 'category', major: '収入', minor: 'その他立替分' } },
    { name: '食料品のうち三食（旧）', conditions: { major: ['食費'], minor: ['食料品', 'カフェ'], memo_any: ['学食', '昼食', '夕食', '朝食', '弁当'], date_before: OLD }, action: { type: 'category', major: '食費', minor: '食費' } },
    { name: 'note・COTEN はインプット（旧）', conditions: { major: ['趣味・娯楽'], memo_any: ['note', 'COTEN'], date_before: OLD }, action: { type: 'category', major: '教養・教育', minor: 'インプット' } },
    { name: '投資信託（旧）', conditions: { major: ['その他'], minor: ['その他'], memo_any: ['投資信託', 'NISA'], date_before: OLD }, action: { type: 'category', major: '貯蓄・投資', minor: '積立NISA' } },
    { name: '寄付・クラファン（旧）', conditions: { major: ['その他'], minor: ['その他'], memo_any: ['寄付', 'クラファン'], date_before: OLD }, action: { type: 'category', major: 'その他', minor: '寄付金' } },
    { name: '出張・立替（旧）', conditions: { major: ['その他'], minor: ['その他'], memo_any: ['出張', '立替'], date_before: OLD }, action: { type: 'category', major: 'その他', minor: '立替払い' } },
    { name: '新体系のカテゴリはそのまま', conditions: {}, action: { type: 'identity' } },
    { name: '収入：中項目が立替', priority: 81, conditions: { major: ['収入', 'その他収入'], minor_any: ['立替'] }, action: { type: 'category', major: '収入', minor: 'その他立替分' } },
    { name: 'その他収入：メモが立替', priority: 82, conditions: { major: ['その他収入'], memo_any: ['立替'] }, action: { type: 'category', major: '収入', minor: 'その他立替分' } },
    { name: 'その他収入はその他入金', priority: 83, conditions: { major: ['その他収入'] }, action: { type: 'category', major: '収入', minor: 'その他入金' } },
    { name: '食費：おやつは食料品', priority: 84, conditions: { major: ['食費'], minor: ['おやつ'] }, action: { type: 'category', major: '食費', minor: '食料品' } },
    { name: '食費：PROGRESS は交際費', priority: 85, conditions: { major: ['食費'], minor: ['PROGRESS'] }, action: { type: 'category', major: '交際費', minor: '交際費' } },
    { name: 'その他固定費：投資', priority: 86, conditions: { major: ['その他固定費'], minor: ['投資'] }, action: { type: 'category', major: '貯蓄・投資', minor: '積立NISA' } },
    { name: 'その他固定費：寄付金', priority: 87, conditions: { major: ['その他固定費'], minor: ['寄付金'] }, action: { type: 'category', major: 'その他', minor: '寄付金' } },
    { name: '交通費：交通費（遠方）', priority: 88, conditions: { major: ['交通費'], minor: ['交通費'] }, action: { type: 'category', major: '交通費', minor: 'その他交通費' } },
    { name: '衣服・美容と日用品はその他', priority: 89, conditions: { major: ['衣服・美容', '日用品'] }, action: { type: 'category', major: 'その他', minor: 'その他' } },
    { name: '収入：給与', conditions: { major: ['収入'], minor: ['給与'] }, action: { type: 'category', major: '収入', minor: '給与' } },
    { name: '収入：その他', conditions: { major: ['収入'] }, action: { type: 'category', major: '収入', minor: 'その他入金', review: true } },
    { name: '食費：三食', conditions: { major: ['食費'], minor: ['夜ご飯', '昼ご飯', '朝ご飯', '外食', '食費'] }, action: { type: 'category', major: '食費', minor: '食費' } },
    { name: '食費：食料品・カフェ', conditions: { major: ['食費'], minor: ['食料品', 'カフェ'] }, action: { type: 'category', major: '食費', minor: '食料品' } },
    { name: '食費：飲み会代は交際費', conditions: { major: ['食費'], minor: ['飲み会代'] }, action: { type: 'category', major: '交際費', minor: '交際費' } },
    { name: '食費：その他', conditions: { major: ['食費'] }, action: { type: 'category', major: '食費', minor: '食料品', review: true } },
    { name: 'PROGRESS・劇場は交際費', conditions: { major: ['趣味・娯楽'], minor: ['PROGRESS', 'おやこ劇場'] }, action: { type: 'category', major: '交際費', minor: '交際費' } },
    { name: '趣味・娯楽：その他', conditions: { major: ['趣味・娯楽'] }, action: { type: 'category', major: 'その他', minor: 'その他', review: true } },
    { name: '教養・教育はインプット', conditions: { major: ['教養・教育'] }, action: { type: 'category', major: '教養・教育', minor: 'インプット' } },
    { name: 'タクシー等はその他交通費', conditions: { major: ['交通費'], minor: ['タクシー', 'その他交通費'] }, action: { type: 'category', major: '交通費', minor: 'その他交通費' } },
    { name: '交通費：その他', conditions: { major: ['交通費'] }, action: { type: 'category', major: '交通費', minor: 'その他交通費', review: true } },
    { name: '通信費', conditions: { major: ['通信費'] }, action: { type: 'category', major: '通信費', minor: '通信費' } },
    { name: '住宅', conditions: { major: ['住宅'] }, action: { type: 'category', major: '住宅', minor: '住宅' } },
    { name: '水道・光熱費はインフラ', conditions: { major: ['水道・光熱費'] }, action: { type: 'category', major: '水道・光熱費', minor: 'インフラ' } },
    { name: '税・社会保障は生命保険', conditions: { major: ['税・社会保障'] }, action: { type: 'category', major: '税・社会保障', minor: '生命保険' } },
    { name: '奨学金返済', conditions: { major: ['その他固定費'], minor: ['奨学金返済'] }, action: { type: 'category', major: 'その他', minor: '奨学金返済' } },
    { name: 'その他固定費：その他', conditions: { major: ['その他固定費'] }, action: { type: 'category', major: 'その他', minor: 'その他', review: true } },
    { name: 'その他：その他', conditions: { major: ['その他'] }, action: { type: 'category', major: 'その他', minor: 'その他' } },
    { name: '未分類は要確認', conditions: { major: ['未分類'] }, action: { type: 'review' } },
    { name: 'どれにも当てはまらない', conditions: {}, action: { type: 'review' } },
  ];
  /* 優先度：最初の28件は 10, 20, … 280。あとから足したルールは、既存の利用者の DB と
     順番がずれないよう、priority を明示して間に差し込む（例：81〜89）。 */
  {
    let k = 0;
    DEFAULT_RULES.forEach((r, i) => {
      if (r.priority == null) r.priority = (++k) * 10;
      DEFAULT_RULES[i] = { purpose: 'migration', enabled: true, ...r };
    });
  }

  const EXCLUDE_REASONS = {
    transfer: '口座間の移動',
    not_target: 'MFで計算対象外',
    charge: 'チャージ',
    settled: '精算で相殺',
    manual: '手動で除外',
    duplicate: '自動取得と重複',
  };

  /* ── 小さな道具 ── */
  function norm(s) { return String(s == null ? '' : s).trim(); }

  function parseAmount(v) {
    if (typeof v === 'number') return Math.round(v);
    const s = norm(v).replace(/[^\d.\-−]/g, '').replace('−', '-');
    if (!s || s === '-') return null;
    const n = Number(s);
    return Number.isFinite(n) ? Math.round(n) : null;
  }

  /* Excel の日付は、文字列（2026/11/30）か、シリアル値（数値）のどちらかで来る。 */
  function parseDate(v) {
    if (typeof v === 'number' && Number.isFinite(v)) {
      const d = new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 86400000);
      return d.toISOString().slice(0, 10);
    }
    if (v instanceof Date && !isNaN(v)) {
      const y = v.getFullYear(), m = v.getMonth() + 1, d = v.getDate();
      return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
    const m = norm(v).match(/^(\d{4})[\/\-.年](\d{1,2})[\/\-.月](\d{1,2})/);
    if (!m) return null;
    return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  }

  /* ID が空の行のための代わりの鍵。同じ内容が同じシートに複数あっても区別できるよう、
     呼び出し側で出現回数を付け足す。 */
  function hashKey(s) {
    let h1 = 0x811c9dc5, h2 = 0x01000193;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 16777619) >>> 0;
      h2 = Math.imul(h2 ^ c, 2246822519) >>> 0;
    }
    return h1.toString(36) + h2.toString(36);
  }

  /* 見出し行から列の位置を見つける。少し表記が違っても拾えるようにしておく。 */
  const COLS = {
    target: h => h === '計算対象',
    date: h => h === '日付',
    content: h => h === '内容',
    amount: h => h.startsWith('金額'),
    account: h => h.startsWith('保有金融機関'),
    major: h => h === '大項目',
    minor: h => h === '中項目',
    memo: h => h === 'メモ',
    transfer: h => h === '振替',
    id: h => h === 'ID',
  };
  function findHeader(rows) {
    for (let r = 0; r < Math.min(rows.length, 10); r++) {
      const cells = (rows[r] || []).map(norm);
      if (!cells.includes('日付') || !cells.some(c => c.startsWith('金額'))) continue;
      const idx = {};
      for (const [key, test] of Object.entries(COLS)) idx[key] = cells.findIndex(test);
      return { row: r, idx };
    }
    return null;
  }

  /* ── 月別シート（YYMM）を読む ──
     workbook は SheetJS の形（SheetNames と Sheets）。sheetToRows は
     「シート → 行の配列の配列」に変える関数（ブラウザでは XLSX.utils.sheet_to_json(.., {header:1})）。
     戻り値 rows の1件は、DB に入れる前の明細（カテゴリはまだ付けない）。 */
  /* 表（行の配列の配列）1つ分を明細にする。シートでも CSV でも同じ。
     where はメッセージ用の名前（「シート 2611」「ファイル xxx.csv」）、tag は raw に残す出どころ。 */
  function readGrid(grid, where, tag, seen, warnings) {
    const head = findHeader(grid);
    const stat = { rows: 0, skipped: 0, duplicates: 0, noId: 0 };
    const rows = [];
    if (!head) { warnings.push(`${where}：見出し行が見つからないので読み飛ばしました`); return { stat, rows, ok: false }; }
    const ix = head.idx;
    const occurrences = new Map();
    for (let r = head.row + 1; r < grid.length; r++) {
      const line = grid[r] || [];
      const cell = k => (ix[k] >= 0 ? line[ix[k]] : '');
      const date = parseDate(cell('date'));
      const amount = parseAmount(cell('amount'));
      if (!date && amount == null && !norm(cell('content'))) continue; // 空行
      if (!date || amount == null) { stat.skipped++; warnings.push(`${where} の ${r + 1} 行目：日付か金額が読めないので読み飛ばしました`); continue; }
      const raw = {
        計算対象: norm(cell('target')), 日付: norm(cell('date')), 内容: norm(cell('content')),
        金額: amount, 保有金融機関: norm(cell('account')), 大項目: norm(cell('major')),
        中項目: norm(cell('minor')), メモ: norm(cell('memo')), 振替: norm(cell('transfer')),
        ID: norm(cell('id')), ...tag,
      };
      let mfId = raw.ID;
      if (!mfId) {
        const base = [date, raw.内容, amount, raw.保有金融機関].join('|');
        const n = (occurrences.get(base) || 0) + 1;
        occurrences.set(base, n);
        mfId = `local:${tag.シート || 'csv'}:${hashKey(base)}:${n}`;
        stat.noId++;
      }
      if (seen.has(mfId)) { stat.duplicates++; warnings.push(`${where}：ID ${mfId} は${seen.get(mfId)}にもあるので2つ目を読み飛ばしました`); continue; }
      seen.set(mfId, where);
      rows.push({ mf_id: mfId, raw, date, content: raw.内容, amount, account: raw.保有金融機関, memo: raw.メモ });
      stat.rows++;
    }
    return { stat, rows, ok: true };
  }

  function parseMonthlySheets(workbook, sheetToRows) {
    const sheets = workbook.SheetNames.filter(n => /^\d{4}$/.test(norm(n))).sort();
    const rows = [], perSheet = [], seen = new Map(), warnings = [];
    for (const name of sheets) {
      const res = readGrid(sheetToRows(workbook.Sheets[name]), `シート ${name}`, { シート: name }, seen, warnings);
      perSheet.push({ sheet: name, ...res.stat });
      rows.push(...res.rows);
    }
    return { sheets, rows, perSheet, warnings };
  }

  /* ── MF の CSV ──
     MF の CSV は Shift_JIS。UTF-8 で保存し直したものも読めるようにする。 */
  function decodeCsvBytes(bytes) {
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(u8).replace(/^﻿/, '');
    } catch (e) {
      return new TextDecoder('shift_jis').decode(u8);
    }
  }
  /* 引用符つき CSV を行の配列の配列にする（項目の中の改行・カンマ・"" に対応） */
  function parseCsv(text) {
    const rows = [];
    let row = [], field = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) {
        if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else q = false; }
        else field += c;
      } else if (c === '"') q = true;
      else if (c === ',') { row.push(field); field = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        row.push(field); rows.push(row); row = []; field = '';
      } else field += c;
    }
    if (field !== '' || row.length) { row.push(field); rows.push(row); }
    return rows;
  }
  /* files: [{ name, text }] */
  function parseMfCsvFiles(files) {
    const rows = [], perFile = [], seen = new Map(), warnings = [];
    for (const f of files) {
      const res = readGrid(parseCsv(f.text), `ファイル ${f.name}`, { ファイル: f.name }, seen, warnings);
      perFile.push({ file: f.name, ...res.stat });
      rows.push(...res.rows);
    }
    return { rows, perFile, warnings };
  }

  /* ── メモの提案 ──
     これまでの明細から「同じ内容（お店など）のとき、どんなメモを書いていたか」を覚えておき、
     メモが空の明細に提案する。内容の数字（カード番号・店舗番号など）は無視して比べる。
     1. 同じ内容の過去の明細：同じ金額のものを優先し、次に回数、次に新しさ。
        いちばん多いメモが過半なら「高」、そうでなければ「中」。
     2. 同じ内容がなければ、直近1年の「同じ元の中項目・同じ口座」→「同じ元の中項目」で多いメモ（「低」）。
     候補（candidates）は、ボタンで選べるように最大5つまで並べる（カテゴリからの補いは3つまで）。 */
  function contentKey(content) {
    return norm(content).replace(/[0-9０-９]+/g, '').replace(/\s+/g, ' ').trim();
  }
  function buildMemoIndex(transactions) {
    const byContent = new Map(), byMinorAcc = new Map(), byMinor = new Map();
    const add = (map, key, t) => { if (!map.has(key)) map.set(key, []); map.get(key).push(t); };
    for (const t of transactions) {
      if (t.source === 'manual' || t.memo_checked === false) continue;
      const memo = norm(t.memo);
      if (!memo) continue;
      const e = { memo, amount: t.amount, date: t.date };
      add(byContent, contentKey(t.content), e);
      const mi = norm((t.raw || {}).中項目);
      add(byMinorAcc, mi + '|' + norm(t.account), e);
      add(byMinor, mi, e);
    }
    return { byContent, byMinorAcc, byMinor };
  }
  function rankMemos(entries, amount, since) {
    const m = new Map();
    for (const e of entries) {
      if (since && e.date < since) continue;
      const o = m.get(e.memo) || { memo: e.memo, n: 0, same: 0, last: '' };
      o.n++; if (amount != null && e.amount === amount) o.same++; if (e.date > o.last) o.last = e.date;
      m.set(e.memo, o);
    }
    return [...m.values()].sort((a, b) => b.same - a.same || b.n - a.n || (a.last < b.last ? 1 : -1));
  }
  function suggestMemo(index, tx) {
    const out = { memo: '', level: null, candidates: [] };
    const push = list => { for (const o of list) if (out.candidates.length < 5 && !out.candidates.includes(o.memo)) out.candidates.push(o.memo); };
    const hist = index.byContent.get(contentKey(tx.content)) || [];
    if (hist.length) {
      const ranked = rankMemos(hist, tx.amount);
      out.memo = ranked[0].memo;
      const share = ranked[0].n / hist.length;
      out.level = (share > 0.5 && (ranked[0].same > 0 || hist.length >= 2)) ? 'high' : 'mid';
      push(ranked);
    }
    const d = new Date((tx.date || '2000-01-01') + 'T00:00:00Z'); d.setUTCFullYear(d.getUTCFullYear() - 1);
    const since = d.toISOString().slice(0, 10);
    // 同じ内容の候補が少ないときだけ、カテゴリ・口座の傾向から足す（関係の薄い候補で埋めない）
    const mi = norm((tx.raw || {}).中項目);
    for (const list of [index.byMinorAcc.get(mi + '|' + norm(tx.account)), index.byMinor.get(mi)]) {
      if (out.candidates.length >= 3) break;
      if (!list) continue;
      const ranked = rankMemos(list, null, since);
      if (!ranked.length) continue;
      if (!out.memo) { out.memo = ranked[0].memo; out.level = 'low'; }
      for (const o of ranked.slice(0, 3)) if (out.candidates.length < 3 && !out.candidates.includes(o.memo)) out.candidates.push(o.memo);
    }
    return out;
  }

  /* ── 立替精算 ──
     立替払い（その他／立替払い の出金）と、戻ってきたお金（収入／その他立替分 の入金）を
     「精算」にまとめる。まとめていないものが未精算。 */
  function tatekaeKind(t, categoriesById) {
    if (t.status !== 'active') return null;
    const c = t.category_id ? categoriesById.get(t.category_id) : null;
    if (!c) return null;
    if (c.minor === '立替払い' && t.amount < 0) return 'out';
    if (c.minor === 'その他立替分' && t.amount > 0) return 'back';
    return null;
  }
  function tatekaeLists(transactions, categoriesById) {
    const outs = [], backs = [];
    for (const t of transactions) {
      if (t.settlement_id) continue;
      const k = tatekaeKind(t, categoriesById);
      if (k === 'out') outs.push(t); else if (k === 'back') backs.push(t);
    }
    const byDate = (a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0;
    return { outs: outs.sort(byDate), backs: backs.sort(byDate) };
  }
  function daysBetween(a, b) { return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000); }
  /* 戻り1件ごとに、合計がちょうど同じになる立替払いの組み合わせを探す。
     対象は戻りの日付の180日前〜7日後の立替払い（近い順に最大18件）。件数の少ない組み合わせを優先。 */
  function suggestSettlements(outs, backs, { before = 180, after = 7, maxCands = 18 } = {}) {
    const used = new Set(), out = [];
    for (const b of backs) {
      const target = b.amount;
      const cands = outs.filter(o => !used.has(o.id) && daysBetween(o.date, b.date) <= before && daysBetween(b.date, o.date) <= after)
        .sort((x, y) => Math.abs(daysBetween(x.date, b.date)) - Math.abs(daysBetween(y.date, b.date)))
        .slice(0, maxCands)
        .map(o => ({ o, v: -o.amount }))
        .sort((x, y) => y.v - x.v);
      let best = null;
      const pick = [];
      const rest = []; // rest[i] = i 以降の合計（枝刈り用）
      for (let i = cands.length - 1, acc = 0; i >= 0; i--) { acc += cands[i].v; rest[i] = acc; }
      (function dfs(i, sum) {
        if (sum === target) { if (!best || pick.length < best.length) best = pick.slice(); return; }
        if (i >= cands.length || sum > target || sum + rest[i] < target) return;
        if (best && pick.length + 1 >= best.length) return;
        pick.push(cands[i]); dfs(i + 1, sum + cands[i].v); pick.pop();
        dfs(i + 1, sum);
      })(0, 0);
      if (best) {
        best.forEach(x => used.add(x.o.id));
        out.push({ back: b, outs: best.map(x => x.o).sort((x, y) => x.date < y.date ? -1 : 1) });
      }
    }
    return out;
  }
  function settlementTotals(rows, categoriesById) {
    let out = 0, back = 0;
    for (const t of rows) {
      const k = tatekaeKind(t, categoriesById);
      if (k === 'out') out += -t.amount; else if (k === 'back') back += t.amount;
      else if (t.amount < 0) out += -t.amount; else back += t.amount;
    }
    return { out, back, diff: back - out };
  }

  /* ── CSV の取り込み計画 ──
     既にある明細とは ID（mf_id）で突き合わせる。
     ・新しい行：ルールでカテゴリを付けて足す。スプレッドシートから取り込んだ月に新しく出てきた行は、
       シートで手で消した行（口座間の移動など）かもしれないので要確認にする（集計対象外になった行は除く）。
     ・スプレッドシートから取り込んだ行：シートで手直しした値を守るため、変えない（違いは数えて見せる）。
     ・前に CSV から取り込んだ行：内容が変わっていれば新しい値にする。手で直した項目は変えない。
     ・CSV の期間内にあるのに CSV にない行：要確認にする（MF 側で消えた・まとめられたなど）。 */
  const SAME_KEYS = ['計算対象', '日付', '内容', '金額', '保有金融機関', '大項目', '中項目', 'メモ', '振替'];
  const REVIEW_DUP_MANUAL = '手入力した明細と同じかもしれません（日付が近く金額が同じ）。同じなら、どちらかを集計から外してください';
  const REVIEW_NEW_IN_SHEET_MONTH = 'スプレッドシートの月別シートになかった行（シートで手で消した行かもしれません）';
  const REVIEW_MISSING_IN_CSV = 'MF の CSV にない行（MF 側で消えた・まとめられた可能性）';
  function planCsvImport(csvRows, existingTxs, rules, catIndex) {
    const plan = { from: null, to: null, inserts: [], updates: [], unchanged: 0, keptSheet: [], keptEdited: 0, missing: [] };
    if (!csvRows.length) return plan;
    const dates = csvRows.map(r => r.date).sort();
    plan.from = dates[0]; plan.to = dates[dates.length - 1];
    const byId = new Map(existingTxs.map(t => [t.mf_id, t]));
    const sheetMonths = new Set(existingTxs.filter(t => t.source === 'sheet_import').map(t => yymmOf(t.date)));
    const csvIds = new Set(csvRows.map(r => r.mf_id));
    // 手入力（クイック入力など）した明細は、あとで CSV にも同じものが載ることがある。
    // 金額が同じで日付が3日以内なら同じかもしれないので、CSV 側の行を要確認にする（1件の手入力につき1行まで）
    const manualPool = existingTxs.filter(t => t.source === 'manual' && t.status === 'active' && !String(t.mf_id).startsWith('fill:'));
    const usedManual = new Set();
    const autoPool = existingTxs.filter(t => (t.source === 'aupay_mail' || t.source === 'bank_csv') && t.status === 'active');
    const usedAuto = new Set();
    const dayDiff = (a, b) => Math.abs((Date.parse(a) - Date.parse(b)) / 86400000);
    for (const r of csvRows) {
      const t = byId.get(r.mf_id);
      if (!t) {
        const c = classify(r, rules, catIndex);
        const row = { ...r, category_id: c.category_id, status: c.status, exclude_reason: c.exclude_reason, needs_review: c.needs_review, review_reason: c.review_reason, rule: c.rule };
        // メモが空の集計対象の行は「メモ確認」に回す（提案は画面で出す）
        row.memo_checked = !(row.status === 'active' && !norm(r.memo));
        if (sheetMonths.has(yymmOf(r.date)) && row.status === 'active' && !row.needs_review) {
          row.needs_review = true; row.review_reason = REVIEW_NEW_IN_SHEET_MONTH;
        }
        // 移行期間：au PAY のメールや銀行 CSV から取り込んだ明細と同じ行は、二重に数えないよう対象外にする
        const auto = row.status === 'active' && autoPool.find(t => !usedAuto.has(t.id) && sameAutoTx(t, r));
        if (auto) {
          usedAuto.add(auto.id);
          Object.assign(row, { status: 'excluded', exclude_reason: 'duplicate', needs_review: false, review_reason: null, memo_checked: true });
          plan.dupAuto = (plan.dupAuto || 0) + 1;
        }
        if (row.status === 'active') {
          const m = manualPool.find(t => !usedManual.has(t.id) && t.amount === r.amount && dayDiff(t.date, r.date) <= 3);
          if (m) {
            usedManual.add(m.id);
            row.needs_review = true;
            row.review_reason = `${REVIEW_DUP_MANUAL}：${m.date.slice(5).replace('-', '/')} ${m.content || '（内容なし）'}`;
            plan.dupManual = (plan.dupManual || 0) + 1;
          }
        }
        plan.inserts.push(row);
        continue;
      }
      const old = t.raw || {};
      const diff = SAME_KEYS.filter(k => String(old[k] ?? '') !== String(r.raw[k] ?? ''));
      // 日付の書き方（2026/11/01 と 2026-11-01 など）だけの違いは、同じとみなす
      const realDiff = diff.filter(k => !(k === '日付' && t.date === r.date));
      if (!realDiff.length) { plan.unchanged++; continue; }
      if (t.source === 'sheet_import' || t.source === 'manual') { plan.keptSheet.push({ tx: t, row: r, diff: realDiff }); continue; }
      const ef = t.edited_fields || [];
      const patch = { raw: r.raw };
      for (const [f, v] of [['date', r.date], ['content', r.content], ['amount', r.amount], ['account', r.account], ['memo', r.memo]]) {
        if (!ef.includes(f)) patch[f] = v;
      }
      if (patch.memo) patch.memo_checked = true; // MF 側でメモが書かれた
      if (!ef.includes('category') && !ef.includes('status') && !ef.includes('review')) {
        const c = classify({ ...t, ...patch }, rules, catIndex);
        Object.assign(patch, { category_id: c.category_id, status: c.status, exclude_reason: c.exclude_reason, needs_review: c.needs_review, review_reason: c.review_reason });
      } else plan.keptEdited++;
      plan.updates.push({ tx: t, patch, diff: realDiff });
    }
    for (const t of existingTxs) {
      if (!(t.source === 'mf_csv' || t.source === 'sheet_import') || String(t.mf_id).startsWith('local:')) continue;
      if (t.date < plan.from || t.date > plan.to || csvIds.has(t.mf_id)) continue;
      if (t.needs_review || (t.edited_fields || []).includes('review')) continue;
      plan.missing.push(t);
    }
    return plan;
  }

  /* ── au PAY の利用通知メール ──
     Gmail のスクリプトが送ってきたメール本文を読み、明細にする。
     本文は「■見出し」の次の行に値が来る形（全角スペースで字下げ）。
     例：■利用店舗／ローソン…／■種別／支払／■利用日時／2026年10月21日(水) 21:27:37／■支払金額／190円／■伝票番号／2000… */
  const AUPAY_ACCOUNT = 'au PAY（コード支払/プリペイドカード）';
  function parseAuPayMail(body) {
    const sec = {};
    let cur = null;
    for (const line of String(body || '').replace(/\r/g, '').split('\n')) {
      const s = line.normalize('NFKC').trim();
      const m = s.match(/^■\s*(.+)$/);
      if (m) { cur = m[1].trim(); sec[cur] = []; continue; }
      if (cur && s) sec[cur].push(s);
    }
    const first = k => (sec[k] || []).find(v => !/^(問合先|問い合わせ先|お問い合わせ)/.test(v)) || '';
    const kind = first('種別');
    const amtKey = Object.keys(sec).find(k => /金額/.test(k) && !/残高/.test(k));
    const amount = amtKey ? parseInt(first(amtKey).replace(/[^0-9]/g, ''), 10) : NaN;
    const dm = first('利用日時').match(/(\d{4})年\s*(\d{1,2})月\s*(\d{1,2})日[^0-9]*(\d{1,2}:\d{2}(?::\d{2})?)?/);
    if (!kind || !dm || !Number.isFinite(amount)) return null;
    const p2 = n => String(n).padStart(2, '0');
    const bal = parseInt(first('決済後残高').replace(/[^0-9]/g, ''), 10);
    return {
      kind, store: first('利用店舗'), amount,
      date: `${dm[1]}-${p2(dm[2])}-${p2(dm[3])}`, time: dm[4] || '',
      slip: first('伝票番号').replace(/\s/g, ''), balance: Number.isFinite(bal) ? bal : null,
    };
  }
  function sameAutoTx(a, b) {
    return a.amount === b.amount && Math.abs(daysBetween(a.date, b.date)) <= 1 && contentKey(a.content) === contentKey(b.content);
  }
  /* 内容ごとに、これまで付けたカテゴリを数える（自動取得の明細のカテゴリ決めに使う） */
  function buildCategoryHistory(transactions) {
    const m = new Map();
    for (const t of transactions) {
      if (t.status !== 'active' || !t.category_id || isFill(t)) continue;
      const k = contentKey(t.content);
      if (!k) continue;
      if (!m.has(k)) m.set(k, new Map());
      const c = m.get(k);
      c.set(t.category_id, (c.get(t.category_id) || 0) + 1);
    }
    return m;
  }
  /* 内容が同じ過去の明細でいちばん多いカテゴリ。6割以上なら「決まり」、それ未満なら候補だけ */
  function suggestCategory(history, content) {
    const c = history.get(contentKey(content));
    if (!c) return null;
    const list = [...c.entries()].sort((a, b) => b[1] - a[1]);
    const total = list.reduce((s, x) => s + x[1], 0);
    return { category_id: list[0][0], n: list[0][1], total, sure: list[0][1] / total >= 0.6 };
  }
  const REVIEW_AUTO_NEW = '自動取得：はじめての内容なので、カテゴリを決めてください';
  const REVIEW_AUTO_UNSURE = '自動取得：過去の記録でカテゴリが分かれています。合っているか確かめてください';
  /* items: budget_inbox の行（source='aupay_mail'）。categories はカテゴリ表。
     返すもの：inserts（明細にする行）と done（受け口の各行の結果）。 */
  function planAuPayInbox(items, existingTxs, rules, catIndex, categories) {
    const catById = new Map(categories.map(c => [c.id, c]));
    const history = buildCategoryHistory(existingTxs);
    const byMfId = new Set(existingTxs.map(t => t.mf_id));
    const others = existingTxs.filter(t => t.source !== 'aupay_mail' && String(t.account).startsWith('au PAY'));
    const usedOthers = new Set();
    const plan = { inserts: [], done: [] };
    for (const it of items) {
      const p = parseAuPayMail(it.body);
      if (!p) { plan.done.push({ id: it.id, result: '明細の形ではないメール（読み飛ばし）' }); continue; }
      const mf_id = 'aupay:' + (p.slip || it.ext_id);
      if (byMfId.has(mf_id)) { plan.done.push({ id: it.id, result: '取り込み済み' }); continue; }
      byMfId.add(mf_id);
      const isPay = /支払/.test(p.kind), isCharge = /チャージ/.test(p.kind), isBack = /返金|取消|取り消し|キャンセル/.test(p.kind);
      const amount = (isCharge || isBack) ? p.amount : -p.amount;
      const content = `${isPay ? '支払い' : p.kind}${p.store ? ' ' + p.store : ''}`;
      const base = { mf_id, date: p.date, content, amount, account: AUPAY_ACCOUNT, memo: '' };
      // MF の CSV で同じ明細がもう入っていれば、足さない
      const dup = others.find(t => !usedOthers.has(t.id) && sameAutoTx(t, base));
      if (dup) { usedOthers.add(dup.id); plan.done.push({ id: it.id, result: 'MF から取り込み済みの明細と同じ（読み飛ばし）' }); continue; }
      const sug = isCharge ? null : suggestCategory(history, p.store ? '支払い ' + p.store : content); // 返金も元のお店のカテゴリで
      const cat = sug && catById.get(sug.category_id);
      const raw = {
        自動取得: 'au PAY メール', 種別: p.kind, 利用店舗: p.store, 利用日時: `${p.date} ${p.time}`.trim(), 伝票番号: p.slip,
        決済後残高: p.balance, 大項目: cat ? cat.major : '未分類', 中項目: cat ? cat.minor : '未分類',
      };
      const row = { ...base, raw };
      const c = classify(row, rules, catIndex);
      Object.assign(row, { category_id: c.category_id, status: c.status, exclude_reason: c.exclude_reason, needs_review: c.needs_review, review_reason: c.review_reason });
      if (isCharge) Object.assign(row, { status: 'excluded', exclude_reason: 'charge', needs_review: false, review_reason: null });
      else if (isBack) Object.assign(row, { needs_review: true, review_reason: `自動取得：${p.kind}。元の支払いと合わせて確かめてください` });
      else if (!isPay) Object.assign(row, { needs_review: true, review_reason: `自動取得：はじめて見る種別「${p.kind}」です。金額の向きとカテゴリを確かめてください` });
      else if (!row.category_id) Object.assign(row, { needs_review: true, review_reason: REVIEW_AUTO_NEW });
      else if (!sug.sure) Object.assign(row, { needs_review: true, review_reason: REVIEW_AUTO_UNSURE });
      row.memo_checked = row.status !== 'active';
      plan.inserts.push(row);
      plan.done.push({ id: it.id, result: '明細に取り込み', mf_id });
    }
    return plan;
  }

  /* ── 銀行の明細 CSV（いまは三菱UFJ） ──
     列：日付,摘要,摘要内容,支払い金額,預かり金額,差引残高,メモ,未資金化区分,入払区分（Shift_JIS）。
     内容は「摘要 摘要内容」を半角にしたもの。MF が同じ口座から取った内容と同じ形になる
     （例：デビット１／１７１７９９　ＮＰＯ → デビット1 171799 NPO）。
     同じ明細は「日付・金額・差引残高」で見分ける（何度ダウンロードしても二重にならない）。 */
  const BANK_FORMATS = [
    { id: 'ufj', bank: '三菱UFJ', account: '三菱UFJ銀行', headers: ['日付', '摘要', '摘要内容', '支払い金額', '預かり金額', '差引残高'] },
  ];
  function half(s) { return norm(s).normalize('NFKC').replace(/\s+/g, ' ').trim(); }
  function detectBankCsv(text) {
    const head = (parseCsv(String(text).split(/\r?\n/)[0] || '')[0] || []).map(half);
    return BANK_FORMATS.find(f => f.headers.every(h => head.includes(h))) || null;
  }
  function parseBankCsv(text, fileName) {
    const fmt = detectBankCsv(text);
    const out = { format: fmt, rows: [], warnings: [] };
    if (!fmt) return out;
    const grid = parseCsv(text).filter(r => r.some(c => norm(c)));
    const head = grid[0].map(half);
    const col = k => head.indexOf(k);
    const get = (r, k) => (col(k) >= 0 ? norm(r[col(k)]) : '');
    const seen = new Set();
    grid.slice(1).forEach((r, i) => {
      const where = `${fileName || 'CSV'} の ${i + 2} 行目`;
      const date = parseDate(get(r, '日付'));
      const pay = parseAmount(get(r, '支払い金額')), dep = parseAmount(get(r, '預かり金額'));
      if (!date) { out.warnings.push(`${where}：日付が読めないので飛ばしました`); return; }
      const amount = (Number.isFinite(dep) && dep ? dep : 0) - (Number.isFinite(pay) && pay ? pay : 0);
      if (!amount) { out.warnings.push(`${where}：金額が 0 なので飛ばしました`); return; }
      const content = [half(get(r, '摘要')), half(get(r, '摘要内容'))].filter(Boolean).join(' ');
      const balance = get(r, '差引残高').replace(/[^0-9-]/g, '');
      let mf_id = `${fmt.id}:${date}:${amount}:${balance || content}`;
      if (seen.has(mf_id)) { let n = 2; while (seen.has(mf_id + ':' + n)) n++; mf_id += ':' + n; }
      seen.add(mf_id);
      out.rows.push({
        mf_id, date, content, amount, account: fmt.account, memo: '',
        raw: { 取り込み元: '銀行CSV', 銀行: fmt.bank, 日付: get(r, '日付'), 摘要: get(r, '摘要'), 摘要内容: get(r, '摘要内容'),
          差引残高: balance, 入払区分: get(r, '入払区分'), 銀行のメモ: get(r, 'メモ'), ファイル: fileName || '' },
      });
    });
    return out;
  }
  /* 内容ごとに、これまでの扱い（カテゴリ、または集計対象外とその理由）と金額を覚えておく */
  function buildOutcomeHistory(transactions) {
    const m = new Map();
    for (const t of transactions) {
      if (isFill(t) || t.needs_review || t.exclude_reason === 'duplicate') continue;
      if (t.status === 'active' && !t.category_id) continue;
      const k = contentKey(t.content);
      if (!k) continue;
      const outcome = t.status === 'excluded' ? `x|${t.exclude_reason || 'manual'}|${t.category_id || ''}` : `c|${t.category_id}`;
      if (!m.has(k)) m.set(k, []);
      m.get(k).push({ outcome, amount: t.amount, date: t.date });
    }
    return m;
  }
  /* 同じ内容の過去の扱いから提案する。同じ金額の記録があればそれを優先（サブスクなど）。
     いちばん多い扱いが6割以上で、同じ金額の記録があるか2回以上の記録があり、いちばん新しい記録も同じなら「決まり」 */
  function suggestOutcome(history, content, amount) {
    const all = history.get(contentKey(content));
    if (!all || !all.length) return null;
    const same = all.filter(e => e.amount === amount);
    const pool = same.length ? same : all;
    const cnt = new Map();
    for (const e of pool) { const o = cnt.get(e.outcome) || { n: 0, last: '' }; o.n++; if (e.date > o.last) o.last = e.date; cnt.set(e.outcome, o); }
    const [outcome, top] = [...cnt.entries()].sort((a, b) => b[1].n - a[1].n || (a[1].last < b[1].last ? 1 : -1))[0];
    // いちばん新しい記録が違う扱いなら、最近やり方が変わったかもしれないので「決まり」にしない（出張の新幹線など）
    const latest = pool.reduce((x, e) => (e.date > x.date ? e : x), pool[0]);
    const [kind, a, b] = outcome.split('|');
    const res = kind === 'x' ? { status: 'excluded', exclude_reason: a, category_id: b || null } : { status: 'active', exclude_reason: null, category_id: a };
    return { ...res, n: top.n, total: pool.length, sameAmount: same.length > 0, sure: top.n / pool.length >= 0.6 && (same.length > 0 || pool.length >= 2) && latest.outcome === outcome };
  }
  /* 過去の記録がないときの決まった形（チャージ・ATM の引き出しは、使った先で数えるので対象外） */
  const BANK_BUILTIN = [
    { test: c => /^JD支払/.test(c) && /AU ?PAY/i.test(c), status: 'excluded', exclude_reason: 'charge', why: 'au PAY へのチャージ', to: AUPAY_ACCOUNT },
    { test: c => /ペイペイ|PAYPAY/i.test(c), status: 'excluded', exclude_reason: 'charge', why: 'PayPay へのチャージ', to: 'Paypay' },
    { test: c => /^カードC/.test(c), status: 'excluded', exclude_reason: 'transfer', why: 'ATM で現金を引き出し（財布へ）', to: '財布' },
  ];
  const REVIEW_BANK_NEW = '銀行CSV：はじめての内容なので、カテゴリを決めてください';
  const REVIEW_BANK_UNSURE = '銀行CSV：過去の記録で扱いが分かれています。合っているか確かめてください';
  /* rows: parseBankCsv の rows。返すもの：
     inserts（新しく足す行）、already（MF・スプレッドシートなどで記録済みとみなした行。{row, tx}）、
     imported（銀行 CSV から取り込み済みの行の数）、from・to */
  function planBankImport(rows, existingTxs, rules, catIndex, categories) {
    const plan = { from: null, to: null, inserts: [], already: [], imported: 0 };
    if (!rows.length) return plan;
    const dates = rows.map(r => r.date).sort();
    plan.from = dates[0]; plan.to = dates[dates.length - 1];
    const catById = new Map(categories.map(c => [c.id, c]));
    const byMfId = new Set(existingTxs.map(t => t.mf_id));
    const history = buildOutcomeHistory(existingTxs);
    const sheetMonths = new Set(existingTxs.filter(t => t.source === 'sheet_import').map(t => yymmOf(t.date)));
    const account = rows[0].account;
    const others = existingTxs.filter(t => t.source !== 'bank_csv' && t.account === account && !isFill(t));
    const used = new Set();
    const near = (t, r) => Math.abs(daysBetween(t.date, r.date)) <= 2;
    for (const r of rows) {
      if (byMfId.has(r.mf_id)) { plan.imported++; continue; }
      // MF やスプレッドシートで記録済みか：内容がまったく同じ（承認番号まで同じ）か、数字を除いた内容と金額が同じ
      const free = others.filter(t => !used.has(t.id) && near(t, r));
      const hit = free.find(t => half(t.content) === r.content && t.amount === r.amount)
        || free.find(t => contentKey(t.content) === contentKey(r.content) && t.amount === r.amount)
        || free.find(t => half(t.content) === r.content);
      if (hit) { used.add(hit.id); plan.already.push({ row: r, tx: hit, amountDiff: hit.amount !== r.amount }); continue; }
      const sug = suggestOutcome(history, r.content, r.amount);
      const builtin = !sug && BANK_BUILTIN.find(b => b.test(r.content));
      const cat = sug && sug.category_id && catById.get(sug.category_id);
      const raw = { ...r.raw, 大項目: cat ? cat.major : '未分類', 中項目: cat ? cat.minor : '未分類' };
      const row = { ...r, raw };
      const c = classify(row, rules, catIndex);
      Object.assign(row, { category_id: c.category_id, status: c.status, exclude_reason: c.exclude_reason, needs_review: c.needs_review, review_reason: c.review_reason, suggest: sug, builtin: builtin ? builtin.why : null });
      if (builtin) Object.assign(row, { status: builtin.status, exclude_reason: builtin.exclude_reason, needs_review: false, review_reason: null });
      else if (sug && sug.status === 'excluded') Object.assign(row, { status: 'excluded', exclude_reason: sug.exclude_reason, category_id: sug.category_id || row.category_id, needs_review: !sug.sure, review_reason: sug.sure ? null : REVIEW_BANK_UNSURE });
      else if (!row.category_id) Object.assign(row, { needs_review: true, review_reason: REVIEW_BANK_NEW });
      else if (!sug || !sug.sure) Object.assign(row, { needs_review: true, review_reason: REVIEW_BANK_UNSURE });
      else Object.assign(row, { needs_review: false, review_reason: null });
      // スプレッドシートで手直しした月に、記録にない集計対象の明細が出てきたら確かめる（シートで消した行かもしれない）
      if (row.status === 'active' && !row.needs_review && sheetMonths.has(yymmOf(r.date))) {
        row.needs_review = true; row.review_reason = REVIEW_NEW_IN_SHEET_MONTH;
      }
      row.memo_checked = row.status !== 'active';
      // チャージ・引き出しは、お金が移った先の口座も覚えておく（手持ち金額の計算に使う）
      const dest = BANK_BUILTIN.find(b => b.test(r.content));
      row.transfer_account = dest && row.status === 'excluded' ? dest.to : null;
      plan.inserts.push(row);
    }
    return plan;
  }

  /* ── 「毎月収支まとめ」を読む ──
     「年／月」の下にある YYMM の行を見出しにし、収入と支出の区画の各行を
     { yymm: { ラベル: 金額 } } にする。ラベルは「2026～」列（無ければ「～2025」列）。 */
  function parseSummarySheet(workbook, sheetToRows, sheetName = '毎月収支まとめ') {
    const sheet = workbook.Sheets[sheetName];
    if (!sheet) return null;
    const grid = sheetToRows(sheet).map(r => (r || []).map(norm));
    let codeRow = -1;
    for (let r = 0; r < Math.min(grid.length, 30); r++) {
      const row = grid[r];
      const nCodes = row.filter(c => /^\d{4}$/.test(c)).length;
      if (nCodes && (row.includes('～2025') || row.includes('2026～') || nCodes >= 3)) { codeRow = r; break; }
    }
    if (codeRow < 0) return null;
    const head = grid[codeRow];
    const colOld = head.indexOf('～2025'), colNew = head.indexOf('2026～');
    const months = [];
    head.forEach((c, i) => { if (/^\d{4}$/.test(c)) months.push([c, i]); });
    const sectionCol = colOld > 0 ? colOld - 1 : 2;
    const out = {};
    for (const [m] of months) out[m] = { 収入: {}, 支出: {}, 旧支出: {} };
    let section = null;
    for (let r = codeRow + 1; r < grid.length; r++) {
      const line = grid[r];
      const sec = line[sectionCol];
      if (sec === '収入' || sec === '支出') section = sec;
      else if (sec) section = null; // 「割合」などの区画に入ったら終わり
      if (!section) continue;
      const label = (colNew >= 0 && line[colNew]) || (colOld >= 0 && line[colOld]) || '';
      const oldLabel = colOld >= 0 ? line[colOld] : '';
      if (!label && !oldLabel) continue;
      for (const [m, i] of months) {
        const v = parseAmount(line[i]);
        if (v == null) continue;
        if (label) out[m][section][label] = v;
        // 2025年以前の列は「～2025」列の区分（＝元の大項目）で数えた値なので、その名前でも持っておく
        if (section === '支出' && oldLabel) out[m].旧支出[oldLabel] = v;
      }
    }
    return out;
  }

  /* ── ルールで判定する ──
     tx は { date, amount, memo, content, raw:{大項目,中項目,計算対象,振替} }。
     catIndex は "大項目／中項目" → カテゴリ（id を持つ）の Map。
     戻り値 { category_id, status, exclude_reason, needs_review, review_reason, rule } */
  function catKey(major, minor) { return `${major}／${minor}`; }

  function matches(rule, tx) {
    const c = rule.conditions || {};
    const major = norm(tx.raw && tx.raw.大項目), minor = norm(tx.raw && tx.raw.中項目);
    if (c.major && !c.major.includes(major)) return false;
    if (c.minor && !c.minor.includes(minor)) return false;
    if (c.minor_any && !c.minor_any.some(w => minor.includes(w))) return false;
    if (c.date_before && !(tx.date < c.date_before)) return false;
    if (c.sign === 'income' && !(tx.amount > 0)) return false;
    if (c.sign === 'expense' && !(tx.amount < 0)) return false;
    const has = (text, words) => words.some(w => text.toLowerCase().includes(String(w).toLowerCase()));
    if (c.memo_any && !has(norm(tx.memo), c.memo_any)) return false;
    if (c.content_any && !has(norm(tx.content), c.content_any)) return false;
    return true;
  }

  function classify(tx, rules, catIndex) {
    const out = { category_id: null, status: 'active', exclude_reason: null, needs_review: false, review_reason: null, rule: null };
    const raw = tx.raw || {};
    if (norm(raw.振替) === '1') { out.status = 'excluded'; out.exclude_reason = 'transfer'; }
    else if (norm(raw.計算対象) === '0') { out.status = 'excluded'; out.exclude_reason = 'not_target'; }
    const ordered = rules.filter(r => r.enabled !== false).slice().sort((a, b) => a.priority - b.priority);
    const original = catKey(norm(raw.大項目), norm(raw.中項目));
    for (const rule of ordered) {
      if (!matches(rule, tx)) continue;
      const a = rule.action || {};
      if (a.type === 'identity') {
        const c = catIndex.get(original);
        if (!c) continue;
        out.category_id = c.id;
      } else if (a.type === 'category') {
        const c = catIndex.get(catKey(a.major, a.minor));
        if (!c) { out.needs_review = true; out.review_reason = `ルール「${rule.name}」の行き先 ${catKey(a.major, a.minor)} がカテゴリ表にない`; }
        else out.category_id = c.id;
        if (a.review) { out.needs_review = true; out.review_reason = `読み替えが曖昧（元：${original}）`; }
      } else if (a.type === 'exclude') {
        out.status = 'excluded';
        out.exclude_reason = a.reason || 'manual';
        // カテゴリは、残りのルールの「そのまま」と同じ考え方で付けておく（戻すとき用）
        const c = catIndex.get(original);
        if (c) out.category_id = c.id;
      } else if (a.type === 'review') {
        out.needs_review = true;
        out.review_reason = `新体系に当てはまらない（元：${original}）`;
      }
      out.rule = rule.name;
      break;
    }
    // 集計から外れる行（口座間の移動など）は、カテゴリが無くても確認不要
    if (out.status === 'excluded' && !out.category_id && out.needs_review) {
      out.needs_review = false; out.review_reason = null;
    }
    return out;
  }

  function buildCatIndex(categories) {
    const m = new Map();
    for (const c of categories) m.set(catKey(c.major, c.minor), c);
    return m;
  }

  /* ── 月ごとの集計 ──
     集計対象（status=active）の明細だけを、カテゴリの中項目ごとに足す。
     支出は正の数で返す（まとめ表と同じ向き）。
     照合でまとめ表（NISA を支出に入れている）と比べるための集計なので、貯蓄・投資も支出側に足す。 */
  function yymmOf(date) { return date.slice(2, 4) + date.slice(5, 7); }

  function monthlyTotals(transactions, categoriesById) {
    const out = {};
    for (const t of transactions) {
      if (t.status !== 'active') continue;
      const m = yymmOf(t.date);
      const o = out[m] || (out[m] = { income: {}, expense: {}, incomeTotal: 0, expenseTotal: 0, expenseCore: 0, uncategorized: 0 });
      const c = t.category_id ? categoriesById.get(t.category_id) : null;
      if (!c) { o.uncategorized += t.amount; continue; }
      if (c.kind === 'income') {
        o.income[c.minor] = (o.income[c.minor] || 0) + t.amount;
        if (c.minor !== 'その他立替分') o.incomeTotal += t.amount;
      } else {
        const v = -t.amount;
        o.expense[c.minor] = (o.expense[c.minor] || 0) + v;
        o.expenseTotal += v;
        if (c.summary_group !== 'その他') o.expenseCore += v;
      }
    }
    return out;
  }

  /* ── まとめ表の数え方を再現する ──
     「毎月収支まとめ」は、月別シートの行を元のカテゴリ名で足している（集計対象外の印は見ない）。
     - 2026年以降（2601〜）：元の「中項目」が、まとめ表の行名（2026～ 列）と同じ行を足す
     - 2025年以前：元の「大項目」が、まとめ表の行名（～2025 列）と同じ行を足す
     これで足した額がまとめ表と一致すれば、取り込みは正しい。アプリ自身の集計は、
     読み替え（夜ご飯→食費 など）と口座間移動の除外をするので、まとめ表とは別の数字になる。 */
  const NEW_ERA = '2601';
  function isTotalLabel(l) { return l.startsWith('合計'); }
  /* 前の版で取り込んだまとめ表には「～2025」列の名前（旧支出）がない。行の対応は決まっているので、
     2026～ 列の名前から作り直す。 */
  const NEW_TO_OLD_LABEL = {
    '食費': '食費', '趣味・娯楽': '趣味・娯楽', 'インプット': '教養・教育', '電車': '交通費', '通信費': '通信費',
    '住宅': '住宅', 'インフラ': '水道・光熱費', '生命保険': '税・社会保障', '奨学金返済': 'その他固定費', '立替払い': 'その他',
  };
  function oldLabels(sm) {
    if (sm.旧支出 && Object.keys(sm.旧支出).length) return sm.旧支出;
    const o = {};
    for (const [n, l] of Object.entries(NEW_TO_OLD_LABEL)) if (sm.支出[n] != null) o[l] = sm.支出[n];
    return o;
  }
  function summaryLabels(sm, m) {
    const src = m >= NEW_ERA ? sm.支出 : oldLabels(sm);
    return Object.keys(src).filter(l => !isTotalLabel(l));
  }
  function summaryStyleTotals(transactions, summary) {
    const out = {};
    for (const m of Object.keys(summary || {})) {
      out[m] = { total: 0, byLabel: {} };
      for (const l of summaryLabels(summary[m], m)) out[m].byLabel[l] = 0;
    }
    for (const t of transactions) {
      const m = yymmOf(t.date);
      const o = out[m];
      if (!o) continue;
      const raw = t.raw || {};
      const key = m >= NEW_ERA ? norm(raw.中項目) : norm(raw.大項目);
      if (!(key in o.byLabel)) continue;
      o.byLabel[key] -= t.amount;
      o.total -= t.amount;
    }
    return out;
  }

  /* 照合：月ごとに「まとめ表の数え方で数えた額」とまとめ表を比べる（＝取り込みの確認）。
     あわせてアプリ自身の集計（読み替え・除外のあと）も返す。 */
  function compareWithSummary(transactions, categoriesById, summary) {
    const style = summaryStyleTotals(transactions, summary);
    const app = monthlyTotals(transactions, categoriesById);
    const rows = [];
    for (const m of Object.keys(summary || {}).sort().reverse()) {
      const s = summary[m], st = style[m];
      const a = app[m] || { income: {}, expense: {}, incomeTotal: 0, expenseTotal: 0, expenseCore: 0 };
      const items = [];
      const push = (label, sheetVal, v) => { if (sheetVal != null) items.push({ label, sheet: sheetVal, app: v || 0, diff: (v || 0) - sheetVal }); };
      push('給与', s.収入['給与'], a.income['給与']);
      push('支出 合計(その他含)', s.支出['合計(その他含)'], st.total);
      const src = m >= NEW_ERA ? s.支出 : oldLabels(s);
      // 2025年以前の行の値は、合計と食い違うことがある（手入力の調整）ので、合計だけで判定する
      for (const l of summaryLabels(s, m)) push(l, src[l], st.byLabel[l]);
      const judged = m >= NEW_ERA ? items : items.slice(0, 2);
      rows.push({
        month: m, items, ok: judged.every(i => i.diff === 0),
        appExpense: a.expenseTotal, sheetExpense: s.支出['合計(その他含)'],
      });
    }
    return rows;
  }

  /* ── まとめ表との差を補完する行を作る ──
     まとめ表の合計の方が多い月だけ、差額ぶんの行を作る（月別シートに行がない支出。奨学金など）。
     差額は、まとめ表の行のうち足りない行に、決まった順で割り当て、残りは「その他」にする。
     補完の行は元の大項目・中項目にまとめ表の行名を入れるので、まとめ表の数え方でも数えられる。
     既存の補完行（source=manual, raw.補完）は計算から外し、作り直す。 */
  const FILL_ORDER_NEW = ['生命保険', '奨学金返済', '通信費', '住宅', 'インフラ'];
  const FILL_ORDER_OLD = ['税・社会保障', 'その他固定費', '通信費', '住宅', '水道・光熱費'];
  const OLD_LABEL_TO_CAT = {
    '食費': ['食費', '食費'], '趣味・娯楽': ['交際費', '交際費'], '教養・教育': ['教養・教育', 'インプット'],
    '交通費': ['交通費', 'その他交通費'], '通信費': ['通信費', '通信費'], '住宅': ['住宅', '住宅'],
    '水道・光熱費': ['水道・光熱費', 'インフラ'], '税・社会保障': ['税・社会保障', '生命保険'],
    'その他固定費': ['その他', '奨学金返済'], 'その他': ['その他', 'その他'],
  };
  function isFill(t) { return t.source === 'manual' && t.raw && t.raw.補完; }
  function lastDay(m) {
    const y = 2000 + Number(m.slice(0, 2)), mo = Number(m.slice(2));
    const d = new Date(Date.UTC(y, mo, 0)).getUTCDate();
    return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  }
  function planFill(transactions, summary, catIndex, categories) {
    const base = transactions.filter(t => !isFill(t));
    const style = summaryStyleTotals(base, summary);
    const plan = [];
    for (const m of Object.keys(summary || {}).sort()) {
      const s = summary[m], st = style[m];
      const sheetTotal = s.支出['合計(その他含)'];
      if (sheetTotal == null) continue;
      let gap = sheetTotal - st.total;
      if (gap <= 0) continue;
      const newEra = m >= NEW_ERA;
      const src = newEra ? s.支出 : oldLabels(s);
      const order = newEra ? FILL_ORDER_NEW : FILL_ORDER_OLD;
      const labels = summaryLabels(s, m);
      const deficits = labels
        .map(l => ({ l, d: (src[l] || 0) - (st.byLabel[l] || 0) }))
        .filter(x => x.d > 0)
        .sort((x, y) => {
          const ix = order.indexOf(x.l), iy = order.indexOf(y.l);
          return (ix < 0 ? 99 : ix) - (iy < 0 ? 99 : iy) || y.d - x.d;
        });
      const parts = [];
      for (const { l, d } of deficits) {
        if (gap <= 0) break;
        const v = Math.min(d, gap);
        parts.push([l, v]); gap -= v;
      }
      if (gap > 0) parts.push([newEra ? 'その他' : 'その他', gap]);
      for (const [label, v] of parts) {
        const [major, minor] = newEra
          ? (label === '投資信託' ? ['貯蓄・投資', '積立NISA']
            : categories.find(c => c.kind === 'expense' && c.minor === label) ? [categories.find(c => c.kind === 'expense' && c.minor === label).major, label] : ['その他', 'その他'])
          : (OLD_LABEL_TO_CAT[label] || ['その他', 'その他']);
        const cat = catIndex.get(catKey(major, minor)) || catIndex.get(catKey('その他', 'その他'));
        plan.push({
          mf_id: `fill:${m}:${label}`, month: m, label, amount: -v,
          date: lastDay(m), content: `まとめ表から補完（${label}）`, account: '', memo: 'まとめ表との差を補完',
          category_id: cat ? cat.id : null,
          raw: newEra ? { 補完: true, シート: m, 大項目: major, 中項目: label } : { 補完: true, シート: m, 大項目: label, 中項目: '' },
        });
      }
    }
    return plan;
  }

  /* ── グラフ用の集計 ──
     支出は「可視化グループ」（最大8つ、色の順番は固定）にまとめる。立替払いは精算で戻ってくるお金なので、
     既定では支出に含めない（含めると8つ目のグループになる）。
     収入は「その他立替分」（立替の戻り）を除く。
     貯蓄・投資（kind='saving'）は支出に入れず saving に分ける。収支 net は 収入−支出（貯蓄・投資の前）。 */
  const VIZ_GROUPS = ['食費', '交際費', '教養・教育', '交通費', '住まい・通信', 'その他固定費', 'その他', '立替払い'];
  function vizGroupOf(c) {
    if (!c) return 'その他';
    if (c.minor === '立替払い') return '立替払い';
    switch (c.summary_group) {
      case '食費': return '食費';
      case '趣味・娯楽': return '交際費';
      case '教養・教育': return '教養・教育';
      case '交通費': return '交通費';
      case '住宅': case '水道・光熱費': case '通信費': return '住まい・通信';
      case '税・社会保障': case 'その他固定費': return 'その他固定費';
      default: return 'その他';
    }
  }
  function monthRange(from, to) {
    const out = [];
    let y = Number(from.slice(0, 2)), m = Number(from.slice(2));
    const ty = Number(to.slice(0, 2)), tm = Number(to.slice(2));
    while (y < ty || (y === ty && m <= tm)) {
      out.push(String(y).padStart(2, '0') + String(m).padStart(2, '0'));
      if (++m > 12) { m = 1; y++; }
    }
    return out;
  }
  function dashboardData(transactions, categoriesById, { from, to, includeTatekae = false }) {
    const months = monthRange(from, to);
    const ix = new Map(months.map((m, i) => [m, i]));
    const zeros = () => months.map(() => 0);
    const income = zeros(), expense = zeros(), tatekaeBack = zeros(), saving = zeros();
    const groups = new Map(VIZ_GROUPS.map(g => [g, zeros()]));
    const byCat = new Map(); // "大項目／中項目" → 月ごとの支出
    for (const t of transactions) {
      if (t.status !== 'active') continue;
      const i = ix.get(yymmOf(t.date));
      if (i == null) continue;
      const c = t.category_id ? categoriesById.get(t.category_id) : null;
      if (c && c.kind === 'income') {
        if (c.minor === 'その他立替分') tatekaeBack[i] += t.amount; else income[i] += t.amount;
        continue;
      }
      // 貯蓄・投資は支出に含めず、別に数える（出ていったお金を正の数で）
      if (c && c.kind === 'saving') { saving[i] -= t.amount; continue; }
      if (!c && t.amount > 0) continue; // カテゴリのない入金は数えない
      const g = vizGroupOf(c);
      if (g === '立替払い' && !includeTatekae) continue;
      const v = -t.amount;
      expense[i] += v;
      groups.get(g)[i] += v;
      const key = c ? catKey(c.major, c.minor) : '未設定';
      if (!byCat.has(key)) byCat.set(key, zeros());
      byCat.get(key)[i] += v;
    }
    const groupList = VIZ_GROUPS.filter(g => g !== '立替払い' || includeTatekae).map(g => ({ name: g, values: groups.get(g) }));
    return { months, income, expense, saving, net: income.map((v, i) => v - expense[i]), tatekaeBack, groups: groupList, byCat };
  }

  /* ── 手持ち金額（口座ごとの残高） ──
     base: { at: ISO 日時, accounts: [{ account, label, amount }] }。基準の時点の金額に、
     そのあとの明細を足し引きする。「そのあと」＝基準日より後の日付の明細と、基準日と同じ日付で
     基準の時刻より後に記録した明細。移し先（transfer_account）のある明細は、移し先の口座にも
     逆向きに数える（チャージ・引き出し・振替）。ただし移し先の口座に、入ってきた側の明細
     （集計対象外・金額が逆・3日以内）がすでにあれば、そちらで数える。照合の補完行と重複の明細は数えない。 */
  function isoDateOf(at) {
    const d = new Date(at), p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }
  function computeBalances(transactions, base, now = new Date()) {
    if (!base || !base.at || !Array.isArray(base.accounts)) return null;
    const baseDate = isoDateOf(base.at), baseMs = new Date(base.at).getTime();
    const after = t => t.date > baseDate || (t.date === baseDate && (t.created_at ? new Date(t.created_at).getTime() : now.getTime()) > baseMs);
    const rows = base.accounts.map(a => ({ ...a, change: 0, current: Number(a.amount) || 0, txs: [] }));
    const byName = new Map(rows.map(r => [r.account, r]));
    const counted = transactions.filter(t => !isFill(t) && t.exclude_reason !== 'duplicate' && after(t));
    // 移し先の口座にも、入ってきた側の明細（MF などで記録済み）があれば、移し先には足さない（二重に数えない）
    const used = new Set();
    const mirrorOf = t => counted.find(u => !used.has(u) && u !== t && u.account === t.transfer_account && u.amount === -t.amount && u.status !== 'active' && Math.abs(daysBetween(u.date, t.date)) <= 3);
    for (const t of counted) {
      let toName = t.transfer_account && t.transfer_account !== t.account ? t.transfer_account : null;
      if (toName) { const m = mirrorOf(t); if (m) { used.add(m); toName = null; } }
      const from = byName.get(t.account), to = toName ? byName.get(toName) : null;
      if (from) { from.change += t.amount; from.txs.push({ t, amount: t.amount }); }
      if (to) { to.change -= t.amount; to.txs.push({ t, amount: -t.amount }); }
    }
    for (const r of rows) { r.current = (Number(r.amount) || 0) + r.change; r.txs.sort((a, b) => a.t.date < b.t.date ? 1 : a.t.date > b.t.date ? -1 : 0); }
    return { at: base.at, baseDate, rows, total: rows.reduce((s, r) => s + r.current, 0) };
  }

  /* ── 給与明細・インフラと本会計の突き合わせ ──
     結果は記録ごとに { status, tx, diff }。status：'ok'（金額が一致）、'diff'（それらしい明細はあるが金額が違う）、
     'wait'（まだ見つからないが、支払い・振込の時期が来ていない）、'none'（時期を過ぎても見つからない）。 */
  const PAYROLL_ACCOUNT = '三菱UFJ銀行';
  const ymOfDate = d => String(d).slice(0, 7);
  function ymShift(ym, n) {
    let y = Number(ym.slice(0, 4)), m = Number(ym.slice(5, 7)) + n;
    while (m > 12) { m -= 12; y++; }
    while (m < 1) { m += 12; y--; }
    return `${y}-${String(m).padStart(2, '0')}`;
  }
  function monthGap(a, b) { return (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 + Number(b.slice(5, 7)) - Number(a.slice(5, 7)); }
  const lineSum = items => (items || []).reduce((s, x) => s + (Number(x.amount) || 0), 0);
  function payslipNet(p) { return lineSum(p.earnings) - lineSum(p.deductions); }
  const isBonusTx = t => /賞与|ボーナス/.test(`${t.content || ''} ${t.memo || ''}`);
  function matchPayslips(payslips, transactions, catById, today = new Date()) {
    const nowYm = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}`;
    const pool = transactions.filter(t => t.amount > 0 && t.account === PAYROLL_ACCOUNT && t.exclude_reason !== 'duplicate' && !isFill(t) &&
      ((catById.get(t.category_id) || {}).minor === '給与' || /給料|給与|賞与/.test(t.content || '')));
    const used = new Set(), out = new Map();
    const list = payslips.slice().sort((a, b) => a.pay_month < b.pay_month ? -1 : a.pay_month > b.pay_month ? 1 : (a.kind === 'bonus' ? 1 : -1));
    // 金額が一致するものを先に全部決めてから、残りを「違う」に当てる
    for (const pass of ['exact', 'near']) {
      for (const p of list) {
        if (out.has(p.id)) continue;
        const ym = ymOfDate(p.pay_month), net = payslipNet(p);
        const cands = pool.filter(t => !used.has(t.id) && ymOfDate(t.date) === ym);
        const same = cands.filter(t => isBonusTx(t) === (p.kind === 'bonus'));
        const tx = pass === 'exact' ? cands.find(t => t.amount === net) : (same[0] || null);
        if (tx) { used.add(tx.id); out.set(p.id, { status: tx.amount === net ? 'ok' : 'diff', tx, diff: tx.amount - net }); }
      }
    }
    for (const p of list) if (!out.has(p.id)) out.set(p.id, { status: ymOfDate(p.pay_month) >= nowYm ? 'wait' : 'none', tx: null, diff: null });
    return out;
  }
  // インフラ：本会計の「インフラ」の明細を、内容・メモから電力・ガス・水道に分ける。
  // 支払いの月は、電力・水道は使った月と同じ、ガスは翌月（これまでの記録から）
  const UTILITY_RULES = [
    { kind: 'electricity', test: s => /TEPCO|HACHIDOR|電力|電気|でんき/i.test(s), lag: 0 },
    { kind: 'gas', test: s => /ガス/.test(s), lag: 1 },
    { kind: 'water', test: s => /水道/.test(s), lag: 0 },
  ];
  function utilityKindOf(t) {
    const s = `${t.content || ''} ${t.memo || ''}`;
    const r = UTILITY_RULES.find(x => x.test(s));
    return r ? r.kind : null;
  }
  function matchUtilities(utilities, transactions, catById, today = new Date()) {
    const nowYm = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}`;
    const pool = transactions.filter(t => t.amount < 0 && t.exclude_reason !== 'duplicate' && !isFill(t) && (catById.get(t.category_id) || {}).minor === 'インフラ')
      .map(t => ({ t, kind: utilityKindOf(t) })).filter(x => x.kind);
    const used = new Set(), out = new Map();
    const list = utilities.filter(u => u.amount != null).slice().sort((a, b) => a.month < b.month ? -1 : 1);
    for (const pass of ['exact', 'near']) {
      for (const u of list) {
        if (out.has(u.id)) continue;
        const rule = UTILITY_RULES.find(r => r.kind === u.kind), ym = ymOfDate(u.month), payYm = ymShift(ym, rule.lag);
        // 支払いの月を中心に、前後1か月まで探す（近い月を優先）
        const cands = pool.filter(x => x.kind === u.kind && !used.has(x.t.id) && Math.abs(monthGap(payYm, ymOfDate(x.t.date))) <= 1)
          .sort((a, b) => Math.abs(monthGap(payYm, ymOfDate(a.t.date))) - Math.abs(monthGap(payYm, ymOfDate(b.t.date))));
        const hit = pass === 'exact' ? cands.find(x => -x.t.amount === u.amount) : cands.find(x => ymOfDate(x.t.date) === payYm);
        if (hit) { used.add(hit.t.id); out.set(u.id, { status: -hit.t.amount === u.amount ? 'ok' : 'diff', tx: hit.t, diff: -hit.t.amount - u.amount }); }
      }
    }
    for (const u of list) {
      if (out.has(u.id)) continue;
      const payYm = ymShift(ymOfDate(u.month), UTILITY_RULES.find(r => r.kind === u.kind).lag);
      out.set(u.id, { status: payYm >= nowYm ? 'wait' : 'none', tx: null, diff: null });
    }
    // まだ入力していない月：その種類の最後の記録より後の支払い
    const lastByKind = new Map();
    for (const u of utilities) if (!lastByKind.has(u.kind) || u.month > lastByKind.get(u.kind)) lastByKind.set(u.kind, u.month);
    const missing = pool.filter(x => !used.has(x.t.id)).map(x => {
      const rule = UTILITY_RULES.find(r => r.kind === x.kind);
      return { kind: x.kind, month: ymShift(ymOfDate(x.t.date), -rule.lag), tx: x.t };
    }).filter(m => lastByKind.has(m.kind) && m.month > ymOfDate(lastByKind.get(m.kind)))
      .sort((a, b) => a.month < b.month ? -1 : 1);
    return { byId: out, missing };
  }

  return {
    DEFAULT_CATEGORIES, DEFAULT_RULES, EXCLUDE_REASONS,
    parseAmount, parseDate, parseMonthlySheets, parseSummarySheet,
    classify, matches, buildCatIndex, catKey, monthlyTotals, compareWithSummary, summaryStyleTotals, planFill, isFill, yymmOf,
    decodeCsvBytes, parseCsv, parseMfCsvFiles, planCsvImport, REVIEW_MISSING_IN_CSV, REVIEW_DUP_MANUAL,
    contentKey, buildMemoIndex, suggestMemo,
    AUPAY_ACCOUNT, parseAuPayMail, planAuPayInbox, buildCategoryHistory, suggestCategory,
    BANK_FORMATS, detectBankCsv, parseBankCsv, planBankImport, buildOutcomeHistory, suggestOutcome,
    tatekaeKind, tatekaeLists, suggestSettlements, settlementTotals,
    VIZ_GROUPS, vizGroupOf, monthRange, dashboardData,
    computeBalances, isoDateOf,
    PAYROLL_ACCOUNT, payslipNet, matchPayslips, UTILITY_RULES, utilityKindOf, matchUtilities,
  };
});
