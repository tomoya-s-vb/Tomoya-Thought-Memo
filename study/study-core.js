/* Tomoya Study の計算部分（画面に依存しない）。ブラウザでは window.Study、node では require で使う。
   日付はすべて端末の暦の日付を 'YYYY-MM-DD' の文字列で扱う。週は月曜はじまり。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Study = factory();
})(typeof self !== 'undefined' ? self : this, function () {

  const DEFAULT_SETTINGS = { morningCutoff: '07:30', weeklyGoal: 5 };

  /* 最初に入れておく学習項目 */
  const DEFAULT_ITEMS = [
    { name: '書き取り英作文', unit: '文', minimum: 1, target: 10, color: 's7', note_hint: '書いた英文（あとでフレーズ集になります）' },
    { name: '瞬間英作文', unit: '文', minimum: 10, target: 50, color: 's5', note_hint: '詰まった文・言えなかった表現' },
    { name: 'AIの勉強', unit: '分', minimum: 10, target: 30, color: 's3', note_hint: '今日わかったこと（3行くらい）' },
  ];

  const MILESTONES = [10, 30, 50, 100, 200, 300, 500, 1000, 1500, 2000, 3000, 5000, 7500, 10000, 20000, 50000];

  function pad(n) { return String(n).padStart(2, '0'); }
  function isoDay(d) { d = d || new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
  function parseDay(s) { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); }
  function addDays(s, n) { const d = parseDay(s); d.setDate(d.getDate() + n); return isoDay(d); }
  function dayDiff(a, b) { return Math.round((parseDay(b) - parseDay(a)) / 86400000); }
  /* その日が入っている週の月曜 */
  function weekStart(s) { const d = parseDay(s); const w = (d.getDay() + 6) % 7; d.setDate(d.getDate() - w); return isoDay(d); }
  function hhmm(d) { d = d || new Date(); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; }
  /* 'HH:MM' や 'HH:MM:SS' を分に */
  function toMin(t) { if (!t) return null; const [h, m] = String(t).split(':').map(Number); return h * 60 + (m || 0); }
  function isMorning(startTime, cutoff) {
    const t = toMin(startTime), c = toMin(cutoff || DEFAULT_SETTINGS.morningCutoff);
    return t != null && t < c;
  }
  function num(v) { return v == null || v === '' ? null : Number(v); }

  /* 項目ごと・日ごとの集計。
     その項目の「やった日」＝その日の量の合計が最低ライン以上（量を書かずに報告したときも、やったものとみなす）。
     学習した日＝どれか1つの項目で「やった日」になった日。朝の部の日＝そのうち朝の締め時刻より前に始めた報告がある日。 */
  function buildDays(logs, items, settings) {
    const cutoff = (settings && settings.morningCutoff) || DEFAULT_SETTINGS.morningCutoff;
    const itemById = new Map(items.map(i => [i.id, i]));
    const days = new Map();
    for (const l of logs) {
      let d = days.get(l.day);
      if (!d) { d = { day: l.day, items: new Map(), done: false, morning: false, firstStart: null }; days.set(l.day, d); }
      let e = d.items.get(l.item_id);
      if (!e) { e = { amount: 0, hasAmount: false, blank: false, count: 0, morning: false, done: false }; d.items.set(l.item_id, e); }
      const a = num(l.amount);
      if (a == null) e.blank = true; else { e.amount += a; e.hasAmount = true; }
      e.count++;
      if (isMorning(l.start_time, cutoff)) e.morning = true;
      const m = toMin(l.start_time);
      if (m != null && (d.firstStart == null || m < d.firstStart)) d.firstStart = m;
    }
    for (const d of days.values()) {
      for (const [id, e] of d.items) {
        const it = itemById.get(id);
        const min = it ? num(it.minimum) : null;
        e.done = e.blank || min == null || e.amount >= min;
        if (e.done) { d.done = true; if (e.morning) d.morning = true; }
      }
    }
    return days;
  }

  /* その週（月曜 ws から7日）の様子 */
  function weekSummary(days, ws, goal, today) {
    goal = goal || DEFAULT_SETTINGS.weeklyGoal;
    const out = { start: ws, days: [], done: 0, morning: 0, goal, achieved: false };
    for (let i = 0; i < 7; i++) {
      const day = addDays(ws, i), d = days.get(day);
      const done = !!(d && d.done), morning = !!(d && d.morning);
      out.days.push({ day, done, morning, future: today ? day > today : false, today: day === today });
      if (done) out.done++;
      if (morning) out.morning++;
    }
    out.achieved = out.done >= goal;
    if (today) {
      const left = out.days.filter(x => x.day >= today && !(x.day === today && x.done)).length;
      out.need = Math.max(0, goal - out.done);
      out.left = left;                       // 今日を含めて、まだやれる日数
      out.possible = out.need <= left;       // 今週まだ達成できるか
    }
    return out;
  }

  /* 週の目標を何週続けて達成しているか。今週はもう達成していれば数に入れ、
     まだなら（途中なので）数に入れずに先週からさかのぼる。 */
  function weekStreak(days, today, goal) {
    let ws = weekStart(today);
    let n = 0;
    const cur = weekSummary(days, ws, goal, today);
    if (cur.achieved) n++;
    for (;;) {
      ws = addDays(ws, -7);
      if (weekSummary(days, ws, goal).achieved) n++; else break;
      if (n > 1000) break;
    }
    // いちばん長かった連続
    let best = 0, run = 0;
    const all = [...days.keys()].sort();
    if (all.length) {
      for (let w = weekStart(all[0]); w <= weekStart(today); w = addDays(w, 7)) {
        if (weekSummary(days, w, goal).achieved) { run++; best = Math.max(best, run); } else run = 0;
      }
    }
    return { current: n, best: Math.max(best, n), thisWeek: cur.achieved };
  }

  /* 項目ごとの累計 */
  function itemTotals(logs, items, days) {
    const out = new Map(items.map(i => [i.id, { total: 0, count: 0, days: 0, lastDay: null, notes: 0 }]));
    for (const l of logs) {
      const t = out.get(l.item_id); if (!t) continue;
      const a = num(l.amount); if (a != null) t.total += a;
      t.count++;
      if (l.note && l.note.trim()) t.notes++;
      if (!t.lastDay || l.day > t.lastDay) t.lastDay = l.day;
    }
    if (days) for (const d of days.values()) for (const [id, e] of d.items) if (e.done && out.has(id)) out.get(id).days++;
    return out;
  }

  /* 次の節目 */
  function milestone(total) {
    let reached = 0, next = null;
    for (const m of MILESTONES) { if (total >= m) reached = m; else { next = m; break; } }
    if (next == null) next = Math.ceil((total + 1) / 10000) * 10000;
    return { reached, next, ratio: next ? Math.min(1, (total - reached) / (next - reached)) : 1 };
  }

  /* 草（ヒートマップ）用：endDay を含む週まで、weeks 週ぶんの列。各列は月〜日の7マス。 */
  function heatmap(days, endDay, weeks, filterItem) {
    const last = weekStart(endDay);
    const cols = [];
    for (let w = weeks - 1; w >= 0; w--) {
      const ws = addDays(last, -7 * w), col = [];
      for (let i = 0; i < 7; i++) {
        const day = addDays(ws, i), d = days.get(day);
        let level = 'none';
        if (day > endDay) level = 'future';
        else if (d) {
          if (filterItem) {
            const e = d.items.get(filterItem);
            if (e && e.done) level = e.morning ? 'morning' : 'done';
            else if (e) level = 'some';
          } else if (d.done) level = d.morning ? 'morning' : 'done';
          else if (d.items.size) level = 'some';
        }
        col.push({ day, level });
      }
      cols.push({ start: ws, cells: col });
    }
    return cols;
  }

  /* 週ごとの日数（朝の部とそれ以外）。グラフ用 */
  function weeklyCounts(days, endDay, weeks) {
    const last = weekStart(endDay), out = [];
    for (let w = weeks - 1; w >= 0; w--) {
      const ws = addDays(last, -7 * w), s = weekSummary(days, ws);
      out.push({ start: ws, done: s.done, morning: s.morning, other: s.done - s.morning });
    }
    return out;
  }

  function fmtNum(n) {
    if (n == null) return '';
    return Number.isInteger(n) ? n.toLocaleString('ja-JP') : Number(n.toFixed(1)).toLocaleString('ja-JP');
  }

  return {
    DEFAULT_SETTINGS, DEFAULT_ITEMS, MILESTONES,
    isoDay, parseDay, addDays, dayDiff, weekStart, hhmm, toMin, isMorning,
    buildDays, weekSummary, weekStreak, itemTotals, milestone, heatmap, weeklyCounts, fmtNum,
  };
});
