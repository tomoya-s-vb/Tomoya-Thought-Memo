/* 本会計（明細）とは別に記録するもの：給与明細と、インフラ（電気・ガス・水道）の使用量・料金。
   index.html の関数（sb, uid, esc, yen, toast, cssVar, view など）を使う。
   データは小さいので、タブを初めて開いたときにまとめて読む（起動を遅くしない）。 */

let payslips = null, utilities = null, recordsLoading = null;
function loadRecords() {
  if (!recordsLoading) {
    recordsLoading = Promise.all([
      sb.from('budget_payslips').select('*').order('pay_month', { ascending: false }),
      sb.from('budget_utilities').select('*').order('month', { ascending: false }),
    ]).then(([p, u]) => {
      if (p.error) throw p.error;
      if (u.error) throw u.error;
      payslips = p.data; utilities = u.data;
    }).catch(e => { recordsLoading = null; throw e; });
  }
  return recordsLoading;
}
function whenRecords(render, boxId) {
  if (payslips && utilities) return true;
  const box = document.getElementById(boxId);
  if (box) box.innerHTML = '<p class="muted">読み込み中…</p>';
  loadRecords().then(render).catch(e => { if (box) box.innerHTML = `<p class="muted">読み込めませんでした: ${esc(e.message || e)}</p>`; });
  return false;
}
const ymOf = d => d.slice(0, 7);                          // '2026-11-01' → '2026-11'
const yymmOfYm = ym => ym.slice(2, 4) + ym.slice(5, 7);   // '2026-11' → '2611'
function ymLabel(ym) { return `${Number(ym.slice(2, 4))}年${Number(ym.slice(5, 7))}月`; }
function ymAdd(ym, n) {
  let y = Number(ym.slice(0, 4)), m = Number(ym.slice(5, 7)) + n;
  while (m > 12) { m -= 12; y++; }
  while (m < 1) { m += 12; y--; }
  return `${y}-${String(m).padStart(2, '0')}`;
}
function thisYm() { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; }
function parseYen(v) {
  const s = String(v == null ? '' : v).replace(/[,，¥円\s]/g, '');
  if (s === '') return null;
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(n) : NaN;
}

/* ══ 給与明細 ══ */
const PAY_KIND = { salary: '給与', bonus: '賞与' };
const PAY_DEFAULT = {
  earnings: ['俸給', '食事補助', '定期券代', '時間外手当', 'その他'],
  deductions: ['所得税', '健康保険料', '子ども子育て支援金', '厚生年金保険料', '雇用保険料', '親睦会費', 'その他'],
};
const sumItems = items => (items || []).reduce((s, x) => s + (Number(x.amount) || 0), 0);
const payNet = p => sumItems(p.earnings) - sumItems(p.deductions);
const payLabel = p => `${ymLabel(ymOf(p.pay_month))}${p.kind === 'bonus' ? ' 賞与' : ''}`;
// 並び：新しい月が先。同じ月では賞与を先（シートと同じ並び）
const payOrder = (a, b) => a.pay_month < b.pay_month ? 1 : a.pay_month > b.pay_month ? -1 : (a.kind === 'bonus' ? -1 : 1);

const payState = { ym: '', kind: 'salary', year: '' };

function renderSalary() {
  if (!whenRecords(renderSalary, 'pay-form')) return;
  if (!payState.ym) {
    const last = payslips.filter(p => p.kind === 'salary').sort(payOrder)[0];
    payState.ym = last ? ymAdd(ymOf(last.pay_month), 1) : thisYm();
  }
  renderPayForm();
  renderPayTable();
}

function renderPayForm() {
  const box = document.getElementById('pay-form');
  const cur = payslips.find(p => ymOf(p.pay_month) === payState.ym && p.kind === payState.kind);
  const prev = payslips.filter(p => p.kind === payState.kind && ymOf(p.pay_month) < payState.ym).sort(payOrder)[0];
  // 登録済みならその内容、なければ前回（同じ種類）の金額、それもなければ空の項目
  const src = cur || prev;
  const items = key => src ? src[key].map(x => ({ name: x.name, amount: x.amount })) : PAY_DEFAULT[key].map(name => ({ name, amount: '' }));
  const note = cur ? `<span class="tag amber">登録済み</span> ${esc(payLabel(cur))}の明細を直しています。`
    : prev ? `前回（${esc(payLabel(prev))}）の金額を入れてあります。明細と違う項目だけ直して保存してください。`
    : '明細を見ながら金額を入れてください。';
  const itemRows = (key, list) => list.map(x => `<div class="pay-item"><input class="pi-name" value="${esc(x.name)}" aria-label="項目名"><input class="pi-amt" inputmode="numeric" value="${x.amount === '' || x.amount == null ? '' : esc(Number(x.amount).toLocaleString('ja-JP'))}" placeholder="0" aria-label="${esc(x.name)}の金額"><button type="button" class="ghost pi-del" aria-label="この項目を消す">×</button></div>`).join('');
  box.innerHTML = `
    <div class="card-head"><h2>給与明細を入力</h2><span class="muted">${note}</span></div>
    <div class="pay-top">
      <label>支給月<input type="month" id="pay-ym" value="${esc(payState.ym)}"></label>
      <label>種類<select id="pay-kind">${Object.entries(PAY_KIND).map(([k, l]) => `<option value="${k}"${payState.kind === k ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
    </div>
    <div class="pay-cols">
      <div class="pay-col" data-key="earnings"><h3>支給</h3><div class="pay-items">${itemRows('earnings', items('earnings'))}</div>
        <button type="button" class="ghost pi-add">＋ 項目を足す</button>
        <div class="pay-sub">支給合計 <b id="pay-sum-earnings"></b></div></div>
      <div class="pay-col" data-key="deductions"><h3>控除</h3><div class="pay-items">${itemRows('deductions', items('deductions'))}</div>
        <button type="button" class="ghost pi-add">＋ 項目を足す</button>
        <div class="pay-sub">控除合計 <b id="pay-sum-deductions"></b></div></div>
    </div>
    <div class="pay-net"><span>差引支給額</span><b id="pay-net"></b></div>
    <label class="pay-memo">メモ<input id="pay-memo" value="${esc(cur ? cur.memo : '')}" placeholder="（任意）"></label>
    <div class="ed-actions">
      <button class="primary" id="pay-save">${cur ? '直して保存' : '保存'}</button>
      ${cur ? '<span style="flex:1"></span><button class="ghost bad" id="pay-del">この明細を削除</button>' : ''}
    </div>`;
  const recalc = () => {
    const e = readPayItems('earnings'), d = readPayItems('deductions');
    const se = sumItems(e), sd = sumItems(d);
    document.getElementById('pay-sum-earnings').textContent = yen(se);
    document.getElementById('pay-sum-deductions').textContent = yen(sd);
    document.getElementById('pay-net').textContent = yen(se - sd);
  };
  box.addEventListener('input', e => { if (e.target.matches('.pi-amt')) recalc(); });
  box.querySelectorAll('.pi-add').forEach(b => b.addEventListener('click', () => {
    b.previousElementSibling.insertAdjacentHTML('beforeend', '<div class="pay-item"><input class="pi-name" placeholder="項目名" aria-label="項目名"><input class="pi-amt" inputmode="numeric" placeholder="0" aria-label="金額"><button type="button" class="ghost pi-del" aria-label="この項目を消す">×</button></div>');
    b.previousElementSibling.lastElementChild.querySelector('.pi-name').focus();
  }));
  box.addEventListener('click', e => { if (e.target.matches('.pi-del')) { e.target.parentElement.remove(); recalc(); } });
  box.addEventListener('focusout', e => { // 金額は桁区切りで見せる
    if (!e.target.matches('.pi-amt')) return;
    const n = parseYen(e.target.value);
    if (n != null && !Number.isNaN(n)) e.target.value = n.toLocaleString('ja-JP');
  });
  document.getElementById('pay-ym').addEventListener('change', e => { if (e.target.value) { payState.ym = e.target.value; renderPayForm(); } });
  document.getElementById('pay-kind').addEventListener('change', e => { payState.kind = e.target.value; renderPayForm(); });
  document.getElementById('pay-save').addEventListener('click', () => savePayslip(cur));
  if (cur) document.getElementById('pay-del').addEventListener('click', () => deletePayslip(cur));
  recalc();
}
function readPayItems(key) {
  return [...document.querySelectorAll(`#pay-form .pay-col[data-key="${key}"] .pay-item`)].map(r => ({
    name: r.querySelector('.pi-name').value.trim(), amount: parseYen(r.querySelector('.pi-amt').value),
  })).filter(x => x.name || x.amount != null);
}
async function savePayslip(cur) {
  const earnings = readPayItems('earnings'), deductions = readPayItems('deductions');
  for (const x of earnings.concat(deductions)) {
    if (!x.name) { toast('項目名が空の行があります'); return; }
    if (Number.isNaN(x.amount)) { toast(`${x.name} の金額が数字になっていません`); return; }
    x.amount = x.amount || 0;
  }
  if (!/^\d{4}-\d{2}$/.test(payState.ym)) { toast('支給月を入れてください'); return; }
  const row = { pay_month: payState.ym + '-01', kind: payState.kind, earnings, deductions, memo: document.getElementById('pay-memo').value.trim(), updated_at: new Date().toISOString() };
  try {
    if (cur) {
      const { error } = await sb.from('budget_payslips').update(row).eq('id', cur.id);
      if (error) throw error;
      Object.assign(cur, row);
    } else {
      const { data, error } = await sb.from('budget_payslips').insert({ ...row, user_id: uid }).select().single();
      if (error) throw error;
      payslips.push(data);
    }
    toast(`${payLabel(row)}の給与明細を保存しました（差引支給額 ${yen(payNet(row))}）`);
    payState.year = payState.ym.slice(0, 4);
    renderSalary();
  } catch (e) { toast('保存に失敗しました: ' + (e.message || e)); }
}
async function deletePayslip(p) {
  if (!confirm(`${payLabel(p)}の給与明細を削除します。よろしいですか？`)) return;
  const { error } = await sb.from('budget_payslips').delete().eq('id', p.id);
  if (error) { toast('削除に失敗しました: ' + error.message); return; }
  payslips = payslips.filter(x => x !== p);
  toast('削除しました');
  renderSalary();
}

function renderPayTable() {
  const box = document.getElementById('pay-table');
  const years = [...new Set(payslips.map(p => p.pay_month.slice(0, 4)))].sort().reverse();
  if (!years.length) { box.innerHTML = '<p class="muted">まだ給与明細がありません。上の欄から入れてください。</p>'; return; }
  if (!years.includes(payState.year)) payState.year = years[0];
  const list = payslips.filter(p => p.pay_month.startsWith(payState.year)).sort(payOrder);
  // 行の項目：新しい明細の並びを基本に、古い明細にだけある項目を後ろに足す
  const names = key => { const out = []; for (const p of list) for (const x of p[key]) if (!out.includes(x.name)) out.push(x.name); return out; };
  const val = (p, key, name) => { const x = p[key].find(i => i.name === name); return x ? Number(x.amount) || 0 : null; };
  const cell = v => v == null ? '<td class="num muted">—</td>' : `<td class="num${v === 0 ? ' muted' : ''}">${v.toLocaleString('ja-JP')}</td>`;
  const total = f => list.reduce((s, p) => s + f(p), 0);
  const itemRowsHtml = key => names(key).map(n => `<tr><th scope="row">${esc(n)}</th>${cell(total(p => val(p, key, n) || 0))}${list.map(p => cell(val(p, key, n))).join('')}</tr>`).join('');
  const sumRow = (label, f, cls) => `<tr class="${cls}"><th scope="row">${label}</th>${cell(total(f))}${list.map(p => cell(f(p))).join('')}</tr>`;
  const head = `<tr><th></th><th class="num">${esc(payState.year)}年の合計</th>${list.map(p => `<th class="num"><button type="button" class="link pay-pick" data-ym="${ymOf(p.pay_month)}" data-kind="${p.kind}" title="押すと上の欄で直せます">${Number(p.pay_month.slice(5, 7))}月${p.kind === 'bonus' ? '<span class="tag">賞与</span>' : ''}</button></th>`).join('')}</tr>`;
  const sec = label => `<tr class="pay-sec"><th colspan="${list.length + 2}">${label}</th></tr>`;
  document.getElementById('pay-year-wrap').innerHTML = `<select id="pay-year" aria-label="年">${years.map(y => `<option value="${y}"${y === payState.year ? ' selected' : ''}>${y}年</option>`).join('')}</select>`;
  document.getElementById('pay-year').addEventListener('change', e => { payState.year = e.target.value; renderPayTable(); });
  box.innerHTML = `<div class="pay-scroll"><table class="pay-table"><thead>${head}</thead><tbody>
    ${sec('支給')}${itemRowsHtml('earnings')}${sumRow('支給合計', p => sumItems(p.earnings), 'pay-total')}
    ${sec('控除')}${itemRowsHtml('deductions')}${sumRow('控除合計', p => sumItems(p.deductions), 'pay-total')}
    ${sumRow('差引支給額', payNet, 'pay-grand')}
    ${list.some(p => p.memo) ? `<tr><th scope="row">メモ</th><td></td>${list.map(p => `<td class="pay-memo-cell">${esc(p.memo || '')}</td>`).join('')}</tr>` : ''}
  </tbody></table></div>`;
  box.querySelectorAll('.pay-pick').forEach(b => b.addEventListener('click', () => {
    payState.ym = b.dataset.ym; payState.kind = b.dataset.kind;
    renderPayForm();
    document.getElementById('pay-form').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }));
}

/* ══ インフラ ══ */
const UTIL_KINDS = [
  { kind: 'electricity', name: '電力', unit: 'kWh', color: '--s4', hint: '' },
  { kind: 'gas', name: 'ガス', unit: 'm³', color: '--s2', hint: '' },
  { kind: 'water', name: '水道', unit: 'm³', color: '--s1', hint: '2か月に1回の請求です。請求のない月は空のままにしてください。' },
];
const utilState = { ym: '', range: '24', table: false };
const fmtUsage = (v, unit) => v == null ? '—' : `${Number(v).toLocaleString('ja-JP', { maximumFractionDigits: 1 })} ${unit}`;

function renderInfra() {
  if (!whenRecords(renderInfra, 'util-form')) return;
  if (!utilState.ym) {
    const last = utilities.map(u => ymOf(u.month)).sort().pop();
    utilState.ym = last ? ymAdd(last, 1) : thisYm();
  }
  renderUtilForm();
  renderUtilCharts();
}

function renderUtilForm() {
  const box = document.getElementById('util-form');
  const rowOf = k => utilities.find(u => u.kind === k && ymOf(u.month) === utilState.ym);
  const any = UTIL_KINDS.some(k => rowOf(k.kind));
  const num = v => v == null ? '' : esc(v);
  box.innerHTML = `
    <div class="card-head"><h2>インフラの明細を入力</h2><span class="muted">${any ? `<span class="tag amber">登録済み</span> ${esc(ymLabel(utilState.ym))}の分を直しています。` : '検針票や請求のお知らせを見ながら入れてください。家計簿の本会計とは別に記録します。'}</span></div>
    <div class="pay-top"><label>対象の月<input type="month" id="util-ym" value="${esc(utilState.ym)}"></label></div>
    <div class="util-cols">${UTIL_KINDS.map(k => { const r = rowOf(k.kind); return `
      <div class="util-col" data-kind="${k.kind}"><h3><i class="chart-key-box" style="background:var(${k.color})"></i>${k.name}</h3>
        <label>使用量（${k.unit}）<input class="u-usage" inputmode="decimal" value="${num(r && r.usage)}" placeholder="—"></label>
        <label>料金（円）<input class="u-amount" inputmode="numeric" value="${num(r && r.amount)}" placeholder="—"></label>
        <label>備考<input class="u-note" value="${esc(r ? r.note : '')}" placeholder="（任意）割引・プラン変更など"></label>
        ${k.hint ? `<p class="muted u-hint">${k.hint}</p>` : ''}
      </div>`; }).join('')}</div>
    <div class="ed-actions"><button class="primary" id="util-save">${any ? '直して保存' : '保存'}</button></div>`;
  document.getElementById('util-ym').addEventListener('change', e => { if (e.target.value) { utilState.ym = e.target.value; renderUtilForm(); } });
  document.getElementById('util-save').addEventListener('click', saveUtilities);
}
async function saveUtilities() {
  const month = utilState.ym + '-01';
  const ups = [], dels = [];
  for (const col of document.querySelectorAll('#util-form .util-col')) {
    const kind = col.dataset.kind, k = UTIL_KINDS.find(x => x.kind === kind);
    const us = col.querySelector('.u-usage').value.replace(/[,，\s]/g, ''), am = parseYen(col.querySelector('.u-amount').value);
    const note = col.querySelector('.u-note').value.trim();
    const usage = us === '' ? null : Number(us);
    if (Number.isNaN(usage) || Number.isNaN(am)) { toast(`${k.name}の数字を確かめてください`); return; }
    const old = utilities.find(u => u.kind === kind && u.month === month);
    if (usage == null && am == null && !note) { if (old) dels.push(old); continue; }
    ups.push({ user_id: uid, month, kind, usage, amount: am, note, updated_at: new Date().toISOString() });
  }
  if (!ups.length && !dels.length) { toast('入れた数字がありません'); return; }
  try {
    if (ups.length) {
      const { data, error } = await sb.from('budget_utilities').upsert(ups, { onConflict: 'user_id,kind,month' }).select();
      if (error) throw error;
      for (const r of data || ups) {
        const i = utilities.findIndex(u => u.kind === r.kind && u.month === r.month);
        if (i >= 0) utilities[i] = { ...utilities[i], ...r }; else utilities.push(r);
      }
    }
    for (const d of dels) {
      const { error } = await sb.from('budget_utilities').delete().eq('id', d.id);
      if (error) throw error;
      utilities = utilities.filter(u => u !== d);
    }
    toast(`${ymLabel(utilState.ym)}のインフラの明細を保存しました`);
    renderInfra();
  } catch (e) { toast('保存に失敗しました: ' + (e.message || e)); }
}

function renderUtilCharts() {
  const box = document.getElementById('util-charts');
  const all = utilities.map(u => ymOf(u.month)).sort();
  if (!all.length) { box.innerHTML = '<p class="muted">まだ記録がありません。</p>'; return; }
  // 月の並び（記録のある最初の月から最後の月まで、抜けなく）
  let months = [];
  for (let ym = all[0]; ym <= all[all.length - 1]; ym = ymAdd(ym, 1)) months.push(ym);
  if (utilState.range !== 'all') months = months.slice(-Number(utilState.range));
  const by = new Map(utilities.map(u => [u.kind + ':' + ymOf(u.month), u]));
  const get = (kind, ym) => by.get(kind + ':' + ym);
  const yy = months.map(yymmOfYm);
  const lastYear = (kind, ym) => get(kind, ymAdd(ym, -12));
  const diffText = (now, before) => before == null || now == null ? '' : `（${now - before >= 0 ? '+' : '-'}${yen(Math.abs(now - before)).replace('-', '')}）`;
  const rangeOpts = [['12', '直近12か月'], ['24', '直近24か月'], ['all', '全期間']]
    .map(([v, l]) => `<option value="${v}"${utilState.range === v ? ' selected' : ''}>${l}</option>`).join('');
  const totals = months.map(ym => UTIL_KINDS.reduce((s, k) => s + ((get(k.kind, ym) || {}).amount || 0), 0));
  const filled = totals.filter(v => v > 0);
  const avgTotal = filled.length ? Math.round(filled.reduce((a, b) => a + b, 0) / filled.length) : 0;
  box.innerHTML = `
    <div class="dash-sec"><h2>推移</h2><select id="util-range" aria-label="期間">${rangeOpts}</select>
      <span class="muted">${esc(ymLabel(months[0]))}〜${esc(ymLabel(months[months.length - 1]))}。グラフや表の月を押すと、上の入力欄でその月を直せます。</span>
      <span style="flex:1"></span><button class="ghost" id="util-table-btn">${utilState.table ? 'グラフで見る' : '表で見る'}</button></div>
    ${utilState.table ? '<div class="card" id="util-table"></div>' : `
    <div class="card"><div class="card-head"><h2>料金の合計</h2><span class="muted">3つの料金を積み上げています。記録のある月の平均 ${yen(avgTotal)}。</span></div>
      <div class="chart" id="ch-util-total"></div></div>
    ${UTIL_KINDS.map(k => `<div class="card"><div class="card-head"><h2><i class="chart-key-box" style="background:var(${k.color})"></i>${k.name}</h2><span class="muted" id="util-note-${k.kind}"></span></div>
      <div class="grid2 util-pair"><div><div class="util-sub">料金（点線は期間の平均）</div><div class="chart" id="ch-util-${k.kind}-amount"></div></div>
      <div><div class="util-sub">使用量（${k.unit}）</div><div class="chart" id="ch-util-${k.kind}-usage"></div></div></div></div>`).join('')}`}`;
  document.getElementById('util-range').addEventListener('change', e => { utilState.range = e.target.value; renderUtilCharts(); });
  document.getElementById('util-table-btn').addEventListener('click', () => { utilState.table = !utilState.table; renderUtilCharts(); });
  const pick = ym => { utilState.ym = ym; renderUtilForm(); document.getElementById('util-form').scrollIntoView({ behavior: 'smooth', block: 'start' }); };
  if (utilState.table) { renderUtilTable(months, get, pick); return; }

  BudgetCharts.stackedColumns(document.getElementById('ch-util-total'), {
    months: yy, height: 240, totalLabel: 'この月の合計',
    groups: UTIL_KINDS.map(k => ({ name: k.name, color: cssVar(k.color), values: months.map(ym => (get(k.kind, ym) || {}).amount || 0) })),
    onClick: i => pick(months[i]),
  });
  for (const k of UTIL_KINDS) {
    // その種類の記録がある月だけで描く（水道は2か月に1回）
    const ms = months.filter(ym => get(k.kind, ym) && get(k.kind, ym).amount != null);
    const noteEl = document.getElementById(`util-note-${k.kind}`);
    if (!ms.length) { noteEl.textContent = 'この期間の記録はありません。'; continue; }
    const amounts = ms.map(ym => get(k.kind, ym).amount);
    const usages = ms.map(ym => Number(get(k.kind, ym).usage) || 0);
    const avg = Math.round(amounts.reduce((a, b) => a + b, 0) / amounts.length);
    const latest = get(k.kind, ms[ms.length - 1]), ly = lastYear(k.kind, ms[ms.length - 1]);
    noteEl.textContent = `最新 ${ymLabel(ms[ms.length - 1])}：${yen(latest.amount)}・${fmtUsage(latest.usage, k.unit)}` +
      (ly && ly.amount != null ? `。前年同月 ${yen(ly.amount)}${diffText(latest.amount, ly.amount)}` : '');
    const extra = i => {
      const r = get(k.kind, ms[i]), l = lastYear(k.kind, ms[i]);
      return [
        { value: fmtUsage(r.usage, k.unit), label: '使用量' },
        ...(l && l.amount != null ? [{ value: yen(l.amount) + diffText(r.amount, l.amount), label: '前年同月の料金' }] : []),
        ...(r.note ? [{ value: r.note, label: '備考' }] : []),
      ];
    };
    BudgetCharts.columns(document.getElementById(`ch-util-${k.kind}-amount`), {
      months: ms.map(yymmOfYm), values: amounts, avg, color: cssVar(k.color), name: '料金', height: 220,
      extraRows: extra, onClick: i => pick(ms[i]),
    });
    BudgetCharts.lineChart(document.getElementById(`ch-util-${k.kind}-usage`), {
      months: ms.map(yymmOfYm), height: 220,
      series: [{ name: k.name, color: cssVar(k.color), values: usages }],
      fmt: v => fmtUsage(v, k.unit), axisFmt: v => Number(v).toLocaleString('ja-JP', { maximumFractionDigits: 1 }),
      extraRows: i => [{ value: yen(amounts[i]), label: '料金' }],
      onClick: i => pick(ms[i]),
    });
  }
}
function renderUtilTable(months, get, pick) {
  const cell = (v, f) => `<td class="num">${v == null ? '<span class="muted">—</span>' : f(v)}</td>`;
  const n = v => Number(v).toLocaleString('ja-JP', { maximumFractionDigits: 1 });
  const rows = months.slice().reverse().map(ym => {
    const rs = UTIL_KINDS.map(k => get(k.kind, ym));
    const total = rs.reduce((s, r) => s + ((r && r.amount) || 0), 0);
    const notes = UTIL_KINDS.map((k, i) => rs[i] && rs[i].note ? `${k.name}：${rs[i].note}` : '').filter(Boolean).join('、');
    return `<tr data-ym="${ym}"><td>${esc(ymLabel(ym))}</td>${rs.map(r => cell(r && r.usage, n) + cell(r && r.amount, v => yen(v))).join('')}${cell(total || null, v => yen(v))}<td class="muted">${esc(notes)}</td></tr>`;
  }).join('');
  const box = document.getElementById('util-table');
  box.innerHTML = `<div class="pay-scroll"><table class="dash-table util-table"><thead>
    <tr><th rowspan="2">月</th>${UTIL_KINDS.map(k => `<th colspan="2" class="num">${k.name}</th>`).join('')}<th rowspan="2" class="num">合計</th><th rowspan="2">備考</th></tr>
    <tr>${UTIL_KINDS.map(k => `<th class="num">${k.unit}</th><th class="num">円</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>`;
  box.querySelectorAll('tr[data-ym]').forEach(tr => tr.addEventListener('click', () => pick(tr.dataset.ym)));
}
