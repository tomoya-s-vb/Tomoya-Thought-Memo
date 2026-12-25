/* 本会計（明細）とは別に記録するもの：給与明細と、インフラ（電気・ガス・水道）の使用量・料金。
   budget-*.js の関数（sb, uid, esc, yen, toast, cssVar, view, txs, catById, ensureFullData など）を使う。
   データは小さいので、起動後に裏で（またはタブを初めて開いたときに）まとめて読む。
   本会計との突き合わせ（Budget.matchPayslips / matchUtilities）で、金額が合わないものを知らせる。 */

let payslips = null, utilities = null, recordsLoading = null;
function loadRecords() {
  if (!recordsLoading) {
    recordsLoading = Promise.all([
      sb.from('budget_payslips').select('*').order('pay_month', { ascending: false }),
      sb.from('budget_utilities').select('*').order('month', { ascending: false }),
      ensureFullData(), // 突き合わせには全期間の明細が要る
    ]).then(([p, u]) => {
      if (p.error) throw p.error;
      if (u.error) throw u.error;
      payslips = p.data; utilities = u.data;
      updateRecordBadges();
    }).catch(e => { recordsLoading = null; throw e; });
  }
  return recordsLoading;
}
function whenRecords(render, boxId) {
  if (payslips && utilities && fullLoaded) return true;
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
const mdOf = d => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
const signedDiff = n => (n > 0 ? '+' : n < 0 ? '-' : '±') + yen(Math.abs(n));
const isAlert = r => r && (r.status === 'diff' || r.status === 'none');
// 知らせの一覧：新しい順に5件まで出し、残りはたたむ
function alertList(items) {
  const head = items.slice(0, 5), rest = items.slice(5);
  return `<ul class="alert-list">${head.join('')}</ul>` +
    (rest.length ? `<details class="alert-more"><summary>ほか ${rest.length} 件を見る</summary><ul class="alert-list">${rest.join('')}</ul></details>` : '');
}

/* 突き合わせの結果（明細や記録が変わったら作り直す） */
function payMatches() { return Budget.matchPayslips(payslips, txs, catById); }
function utilMatches() { return Budget.matchUtilities(utilities, txs, catById); }
function updateRecordBadges() {
  if (!payslips || !utilities || !fullLoaded) return;
  const set = (v, n) => {
    const btn = document.querySelector(`nav button[data-view="${v}"]`);
    if (!btn) return;
    let b = btn.querySelector('.badge');
    if (!b) { b = document.createElement('span'); b.className = 'badge alert'; btn.appendChild(b); }
    b.textContent = n; b.hidden = !n;
    b.title = n ? `本会計と金額が合わないものが ${n} 件あります` : '';
  };
  set('salary', [...payMatches().values()].filter(isAlert).length);
  set('infra', [...utilMatches().byId.values()].filter(isAlert).length);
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
// 古い順（同じ月では給与を先）
const payAsc = (a, b) => a.pay_month < b.pay_month ? -1 : a.pay_month > b.pay_month ? 1 : (a.kind === 'bonus' ? 1 : -1);

const payState = { ym: '', kind: 'salary', mode: 'net', range: 'all' };

function renderSalary() {
  if (!whenRecords(renderSalary, 'pay-form')) return;
  if (!payState.ym) {
    const last = payslips.filter(p => p.kind === 'salary').sort(payAsc).pop();
    payState.ym = last ? ymAdd(ymOf(last.pay_month), 1) : thisYm();
  }
  const m = payMatches();
  renderPayAlert(m);
  renderPayForm(m);
  renderPayChart(m);
  updateRecordBadges();
}
function pickPayslip(ym, kind) {
  payState.ym = ym; payState.kind = kind;
  renderPayForm(payMatches());
  document.getElementById('pay-form').scrollIntoView({ behavior: 'smooth', block: 'start' });
}
// 振込との突き合わせを1行で
function payMatchText(r) {
  if (!r) return '';
  if (r.status === 'ok') return `<span class="chk ok">✓ 三菱UFJへの振込（${mdOf(r.tx.date)} ${yen(r.tx.amount)}）と一致</span>`;
  if (r.status === 'diff') return `<span class="chk bad">! 三菱UFJへの振込は ${yen(r.tx.amount)}（${mdOf(r.tx.date)}）。明細より ${signedDiff(r.diff)}。明細か本会計を直してください</span>`;
  if (r.status === 'wait') return '<span class="chk wait">三菱UFJへの振込はまだ見つかりません（本会計に入ると自動で確かめます）</span>';
  return '<span class="chk bad">! その月の三菱UFJへの振込（給与）が本会計に見つかりません</span>';
}
function renderPayAlert(m) {
  const box = document.getElementById('pay-alert');
  const bad = payslips.filter(p => isAlert(m.get(p.id))).sort(payAsc).reverse();
  box.hidden = !bad.length;
  box.innerHTML = bad.length ? `<div class="alert-head"><b>本会計と合わない給与明細が ${bad.length} 件あります</b><span class="muted">「直す」で入力欄に出します。本会計の側が違うときは、明細タブで直してください。</span></div>
    ${alertList(bad.map(p => `<li><b>${esc(payLabel(p))}</b> 差引支給額 ${yen(payNet(p))} — ${payMatchText(m.get(p.id))}
      <button type="button" class="ghost" data-ym="${ymOf(p.pay_month)}" data-kind="${p.kind}">直す</button></li>`))}` : '';
  box.querySelectorAll('button[data-ym]').forEach(b => b.addEventListener('click', () => pickPayslip(b.dataset.ym, b.dataset.kind)));
}

function renderPayForm(m) {
  const box = document.getElementById('pay-form');
  const cur = payslips.find(p => ymOf(p.pay_month) === payState.ym && p.kind === payState.kind);
  const prev = payslips.filter(p => p.kind === payState.kind && ymOf(p.pay_month) < payState.ym).sort(payAsc).pop();
  // 登録済みならその内容、なければ前回（同じ種類）の金額、それもなければ空の項目
  const src = cur || prev;
  const items = key => src ? src[key].map(x => ({ name: x.name, amount: x.amount })) : PAY_DEFAULT[key].map(name => ({ name, amount: '' }));
  const res = cur && m ? m.get(cur.id) : null;
  const note = cur ? `<span class="tag ${isAlert(res) ? 'red' : 'amber'}">${isAlert(res) ? '要編集' : '登録済み'}</span> ${esc(payLabel(cur))}の明細を直しています。`
    : prev ? `前回（${esc(payLabel(prev))}）の金額を入れてあります。明細と違う項目だけ直して保存してください。`
    : '明細を見ながら金額を入れてください。';
  const itemRows = list => list.map(x => `<div class="pay-item"><input class="pi-name" value="${esc(x.name)}" aria-label="項目名"><input class="pi-amt" inputmode="numeric" value="${x.amount === '' || x.amount == null ? '' : esc(Number(x.amount).toLocaleString('ja-JP'))}" placeholder="0" aria-label="${esc(x.name)}の金額"><button type="button" class="ghost pi-del" aria-label="この項目を消す">×</button></div>`).join('');
  box.classList.toggle('needs-fix', isAlert(res));
  box.innerHTML = `
    <div class="card-head"><h2>給与明細を入力</h2><span class="muted">${note}</span></div>
    <div class="pay-top">
      <label>支給月<input type="month" id="pay-ym" value="${esc(payState.ym)}"></label>
      <label>種類<select id="pay-kind">${Object.entries(PAY_KIND).map(([k, l]) => `<option value="${k}"${payState.kind === k ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
    </div>
    <div class="pay-cols">
      <div class="pay-col" data-key="earnings"><h3>支給</h3><div class="pay-items">${itemRows(items('earnings'))}</div>
        <button type="button" class="ghost pi-add">＋ 項目を足す</button>
        <div class="pay-sub">支給合計 <b id="pay-sum-earnings"></b></div></div>
      <div class="pay-col" data-key="deductions"><h3>控除</h3><div class="pay-items">${itemRows(items('deductions'))}</div>
        <button type="button" class="ghost pi-add">＋ 項目を足す</button>
        <div class="pay-sub">控除合計 <b id="pay-sum-deductions"></b></div></div>
    </div>
    <div class="pay-net"><span>差引支給額</span><b id="pay-net"></b></div>
    <div class="pay-check" id="pay-check">${res ? payMatchText(res) : ''}</div>
    <label class="pay-memo">メモ<input id="pay-memo" value="${esc(cur ? cur.memo : '')}" placeholder="（任意）"></label>
    <div class="ed-actions">
      <button class="primary" id="pay-save">${cur ? '直して保存' : '保存'}</button>
      ${cur ? '<span style="flex:1"></span><button class="ghost bad" id="pay-del">この明細を削除</button>' : ''}
    </div>`;
  const recalc = () => {
    const se = sumItems(readPayItems('earnings')), sd = sumItems(readPayItems('deductions'));
    document.getElementById('pay-sum-earnings').textContent = yen(se);
    document.getElementById('pay-sum-deductions').textContent = yen(sd);
    document.getElementById('pay-net').textContent = yen(se - sd);
  };
  box.oninput = e => { if (e.target.matches('.pi-amt')) recalc(); };
  box.onclick = e => { if (e.target.matches('.pi-del')) { e.target.parentElement.remove(); recalc(); } };
  box.onfocusout = e => { // 金額は桁区切りで見せる
    if (!e.target.matches('.pi-amt')) return;
    const n = parseYen(e.target.value);
    if (n != null && !Number.isNaN(n)) e.target.value = n.toLocaleString('ja-JP');
  };
  box.querySelectorAll('.pi-add').forEach(b => b.addEventListener('click', () => {
    b.previousElementSibling.insertAdjacentHTML('beforeend', '<div class="pay-item"><input class="pi-name" placeholder="項目名" aria-label="項目名"><input class="pi-amt" inputmode="numeric" placeholder="0" aria-label="金額"><button type="button" class="ghost pi-del" aria-label="この項目を消す">×</button></div>');
    b.previousElementSibling.lastElementChild.querySelector('.pi-name').focus();
  }));
  document.getElementById('pay-ym').addEventListener('change', e => { if (e.target.value) { payState.ym = e.target.value; renderPayForm(payMatches()); } });
  document.getElementById('pay-kind').addEventListener('change', e => { payState.kind = e.target.value; renderPayForm(payMatches()); });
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
    let saved = cur;
    if (cur) {
      const { error } = await sb.from('budget_payslips').update(row).eq('id', cur.id);
      if (error) throw error;
      Object.assign(cur, row);
    } else {
      const { data, error } = await sb.from('budget_payslips').insert({ ...row, user_id: uid }).select().single();
      if (error) throw error;
      payslips.push(data); saved = data;
    }
    const r = payMatches().get(saved.id);
    toast(`${payLabel(row)}の給与明細を保存しました（差引支給額 ${yen(payNet(row))}）` +
      (r && r.status === 'ok' ? '。三菱UFJへの振込と一致しています' : isAlert(r) ? '。三菱UFJへの振込と合いません' : ''));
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

/* 一覧：明細ごとの棒（古い順に左から）。「手取りと控除」か「支給の内訳」で積む */
function renderPayChart(m) {
  const box = document.getElementById('pay-chart');
  let list = payslips.slice().sort(payAsc);
  if (!list.length) { box.innerHTML = '<p class="muted">まだ給与明細がありません。上の欄から入れてください。</p>'; return; }
  if (payState.range !== 'all') { const from = ymAdd(thisYm(), -Number(payState.range) + 1); list = list.filter(p => ymOf(p.pay_month) >= from); }
  const val = (p, key, names) => p[key].filter(x => names ? names.includes(x.name) : true).reduce((s, x) => s + (Number(x.amount) || 0), 0);
  const SOCIAL = ['健康保険料', '子ども子育て支援金', '厚生年金保険料', '雇用保険料'];
  const allEarn = []; for (const p of list) for (const x of p.earnings) if (!allEarn.includes(x.name)) allEarn.push(x.name);
  const palette = ['--s1', '--s3', '--s4', '--s7', '--s5', '--s6', '--s2', '--s8'];
  const groups = payState.mode === 'net' ? [
    { name: '差引支給額（手取り）', color: cssVar('--s1'), values: list.map(payNet) },
    { name: '所得税', color: cssVar('--s2'), values: list.map(p => val(p, 'deductions', ['所得税'])) },
    { name: '社会保険料', color: cssVar('--s4'), values: list.map(p => val(p, 'deductions', SOCIAL)) },
    { name: 'その他の控除', color: cssVar('--deemph'), values: list.map(p => sumItems(p.deductions) - val(p, 'deductions', ['所得税', ...SOCIAL])) },
  ] : allEarn.map((n, i) => ({ name: n, color: cssVar(palette[i % palette.length]), values: list.map(p => val(p, 'earnings', [n])) }));
  // 見出し：月（年の変わり目と先頭は年も）。賞与は「賞与」
  const labels = list.map((p, i) => {
    const ym = ymOf(p.pay_month), mo = Number(ym.slice(5, 7));
    const base = (i === 0 || (mo === 1 && p.kind !== 'bonus')) ? ymLabel(ym) : `${mo}月`;
    return p.kind === 'bonus' ? (i === 0 ? base + '賞与' : '賞与') : base;
  });
  const chip = (attrs, pressed, label) => `<button type="button" class="cat-chip" ${attrs} aria-pressed="${pressed}">${label}</button>`;
  const rangeOpts = [['12', '直近12か月'], ['24', '直近24か月'], ['all', '全期間']].map(([v, l]) => `<option value="${v}"${payState.range === v ? ' selected' : ''}>${l}</option>`).join('');
  document.getElementById('pay-tools').innerHTML = `<select id="pay-range" aria-label="期間">${rangeOpts}</select>
    <div class="cat-chip-group">${chip('data-mode="net"', payState.mode === 'net', '手取りと控除')}${chip('data-mode="earn"', payState.mode === 'earn', '支給の内訳')}</div>`;
  document.getElementById('pay-range').addEventListener('change', e => { payState.range = e.target.value; renderPayChart(payMatches()); });
  document.querySelectorAll('#pay-tools .cat-chip').forEach(b => b.addEventListener('click', () => { payState.mode = b.dataset.mode; renderPayChart(payMatches()); }));
  if (!list.length) { box.innerHTML = '<p class="muted">この期間の給与明細はありません。</p>'; return; }
  const sumTotal = list.reduce((s, p) => s + sumItems(p.earnings), 0), sumNet = list.reduce((s, p) => s + payNet(p), 0);
  box.innerHTML = `<div class="summary-line month-sum"><span>支給合計 <b>${yen(sumTotal)}</b></span><span>控除合計 <b>${yen(sumTotal - sumNet)}</b></span><span>手取り合計 <b>${yen(sumNet)}</b></span><span>${list.length} 件（うち賞与 ${list.filter(p => p.kind === 'bonus').length} 件）</span></div><div class="chart" id="ch-pay"></div>`;
  BudgetCharts.stackedColumns(document.getElementById('ch-pay'), {
    months: list.map(p => yymmOfYm(ymOf(p.pay_month))), labels, titles: list.map(payLabel), height: 300,
    groups, totalLabel: '支給合計',
    extraRows: i => {
      const r = m.get(list[i].id);
      return [{ value: yen(payNet(list[i])), label: '差引支給額' },
        { value: r.status === 'ok' ? '一致' : r.status === 'diff' ? `振込 ${yen(r.tx.amount)}（${signedDiff(r.diff)}）` : r.status === 'wait' ? 'まだ' : '見つからない', label: '三菱UFJへの振込' }];
    },
    marks: i => isAlert(m.get(list[i].id)) ? { text: '!', color: cssVar('--red') } : null,
    onClick: i => pickPayslip(ymOf(list[i].pay_month), list[i].kind),
  });
}

/* ══ インフラ ══ */
const UTIL_KINDS = [
  { kind: 'electricity', name: '電力', unit: 'kWh', color: '--s4', hint: '' },
  { kind: 'gas', name: 'ガス', unit: 'm³', color: '--s2', hint: '料金は翌月に引き落とされます（本会計では翌月の支払いと比べます）。' },
  { kind: 'water', name: '水道', unit: 'm³', color: '--s1', hint: '2か月に1回の請求です。請求のない月は空のままにしてください。' },
];
const utilState = { ym: '', kind: 'electricity', range: '24', table: false };
const fmtUsage = (v, unit) => v == null ? '—' : `${Number(v).toLocaleString('ja-JP', { maximumFractionDigits: 1 })} ${unit}`;
const utilName = k => (UTIL_KINDS.find(x => x.kind === k) || {}).name || k;

function renderInfra() {
  if (!whenRecords(renderInfra, 'util-form')) return;
  if (!utilState.ym) {
    const last = utilities.map(u => ymOf(u.month)).sort().pop();
    utilState.ym = last ? ymAdd(last, 1) : thisYm();
  }
  const m = utilMatches();
  renderUtilAlert(m);
  renderUtilForm(m);
  renderUtilCharts(m);
  updateRecordBadges();
}
function pickUtil(ym, kind, amount) {
  utilState.ym = ym; if (kind) utilState.kind = kind;
  renderUtilForm(utilMatches());
  if (amount != null) { const f = document.querySelector(`#util-form .util-col[data-kind="${utilState.kind}"] .u-amount`); if (f && !f.value) f.value = amount; }
  document.getElementById('util-form').scrollIntoView({ behavior: 'smooth', block: 'start' });
}
function utilMatchText(r) {
  if (!r) return '';
  if (r.status === 'ok') return `<span class="chk ok">✓ 本会計の支払い（${mdOf(r.tx.date)} ${yen(-r.tx.amount)}）と一致</span>`;
  if (r.status === 'diff') return `<span class="chk bad">! 本会計の支払いは ${yen(-r.tx.amount)}（${mdOf(r.tx.date)}）。入力より ${signedDiff(r.diff)}</span>`;
  if (r.status === 'wait') return '<span class="chk wait">本会計の支払いはまだ見つかりません（引き落とし前）</span>';
  return '<span class="chk bad">! 本会計にこの月の支払いが見つかりません</span>';
}
function renderUtilAlert(m) {
  const box = document.getElementById('util-alert');
  const bad = utilities.filter(u => isAlert(m.byId.get(u.id))).sort((a, b) => a.month < b.month ? 1 : -1);
  const miss = m.missing;
  box.hidden = !bad.length && !miss.length;
  box.classList.toggle('info', !bad.length);
  box.innerHTML = (bad.length ? `<div class="alert-head"><b>本会計と合わない記録が ${bad.length} 件あります</b><span class="muted">「直す」で入力欄に出します。本会計の側が違うときは、明細タブで直してください。</span></div>
    ${alertList(bad.map(u => `<li><b>${esc(ymLabel(ymOf(u.month)))} ${utilName(u.kind)}</b> 入力 ${yen(u.amount)} — ${utilMatchText(m.byId.get(u.id))}
      <button type="button" class="ghost" data-ym="${ymOf(u.month)}" data-kind="${u.kind}">直す</button></li>`))}` : '') +
    (miss.length ? `<div class="alert-head"><b>本会計に支払いがあり、まだ入力していない月</b><span class="muted">検針票を見て使用量も入れてください。料金は本会計の金額を入れておきます。</span></div>
    ${alertList(miss.map(x => `<li><b>${esc(ymLabel(x.month))} ${utilName(x.kind)}</b> 本会計の支払い ${yen(-x.tx.amount)}（${mdOf(x.tx.date)}）
      <button type="button" class="ghost" data-ym="${x.month}" data-kind="${x.kind}" data-amount="${-x.tx.amount}">入力する</button></li>`))}` : '');
  box.querySelectorAll('button[data-ym]').forEach(b => b.addEventListener('click', () => pickUtil(b.dataset.ym, b.dataset.kind, b.dataset.amount ? Number(b.dataset.amount) : null)));
}

function renderUtilForm(m) {
  const box = document.getElementById('util-form');
  const rowOf = k => utilities.find(u => u.kind === k && ymOf(u.month) === utilState.ym);
  const any = UTIL_KINDS.some(k => rowOf(k.kind));
  const num = v => v == null ? '' : esc(v);
  const statusOf = k => { const r = rowOf(k); return r ? (isAlert(m.byId.get(r.id)) ? 'bad' : 'done') : ''; };
  // 入力していない種類で、本会計にこの月の支払いがあれば、その金額を示す
  const ledgerHint = k => {
    const x = m.missing.find(x => x.kind === k && x.month === utilState.ym);
    return x ? `<p class="u-ledger">本会計の支払い：${yen(-x.tx.amount)}（${mdOf(x.tx.date)}）<button type="button" class="ghost u-fill" data-amount="${-x.tx.amount}">この金額を入れる</button></p>` : '';
  };
  const anyBad = UTIL_KINDS.some(k => statusOf(k.kind) === 'bad');
  box.classList.toggle('needs-fix', anyBad);
  box.innerHTML = `
    <div class="card-head"><h2>インフラの明細を入力</h2><span class="muted">${any ? `<span class="tag ${anyBad ? 'red' : 'amber'}">${anyBad ? '要編集' : '登録済み'}</span> ${esc(ymLabel(utilState.ym))}の分を直しています。` : '検針票や請求のお知らせを見ながら入れてください。家計簿の本会計とは別に記録します。'}</span></div>
    <div class="pay-top">
      <label>対象の月<input type="month" id="util-ym" value="${esc(utilState.ym)}"></label>
      <div class="util-tabs" role="tablist" aria-label="種類">${UTIL_KINDS.map(k => `<button type="button" role="tab" class="util-tab" data-kind="${k.kind}" aria-selected="${utilState.kind === k.kind}"><i class="chart-key-box" style="background:var(${k.color})"></i>${k.name}${statusOf(k.kind) ? `<span class="dot ${statusOf(k.kind)}" title="${statusOf(k.kind) === 'bad' ? '本会計と合いません' : '入力済み'}"></span>` : ''}</button>`).join('')}</div>
    </div>
    ${UTIL_KINDS.map(k => { const r = rowOf(k.kind); return `
      <div class="util-col" data-kind="${k.kind}" role="tabpanel"${utilState.kind === k.kind ? '' : ' hidden'}>
        <div class="util-fields">
          <label>使用量（${k.unit}）<input class="u-usage" inputmode="decimal" value="${num(r && r.usage)}" placeholder="—"></label>
          <label>料金（円）<input class="u-amount" inputmode="numeric" value="${num(r && r.amount)}" placeholder="—"></label>
          <label class="u-note-wrap">備考<input class="u-note" value="${esc(r ? r.note : '')}" placeholder="（任意）割引・プラン変更など"></label>
        </div>
        ${r ? `<div class="pay-check">${utilMatchText(m.byId.get(r.id))}</div>` : ledgerHint(k.kind)}
        ${k.hint ? `<p class="muted u-hint">${k.hint}</p>` : ''}
      </div>`; }).join('')}
    <div class="ed-actions"><button class="primary" id="util-save">${any ? '直して保存' : '保存'}</button><span class="muted">3つの種類をまとめて保存します。</span></div>`;
  document.getElementById('util-ym').addEventListener('change', e => { if (e.target.value) { utilState.ym = e.target.value; renderUtilForm(utilMatches()); } });
  box.querySelectorAll('.util-tab').forEach(b => b.addEventListener('click', () => {
    utilState.kind = b.dataset.kind;
    box.querySelectorAll('.util-tab').forEach(x => x.setAttribute('aria-selected', x === b));
    box.querySelectorAll('.util-col').forEach(c => { c.hidden = c.dataset.kind !== utilState.kind; });
  }));
  box.querySelectorAll('.u-fill').forEach(b => b.addEventListener('click', () => { b.closest('.util-col').querySelector('.u-amount').value = b.dataset.amount; }));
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
    const m = utilMatches();
    const bad = utilities.filter(u => u.month === month && isAlert(m.byId.get(u.id)));
    toast(`${ymLabel(utilState.ym)}のインフラの明細を保存しました` + (bad.length ? `。${bad.map(u => utilName(u.kind)).join('・')}が本会計と合いません` : ''));
    renderInfra();
  } catch (e) { toast('保存に失敗しました: ' + (e.message || e)); }
}

function renderUtilCharts(m) {
  const box = document.getElementById('util-charts');
  const all = utilities.map(u => ymOf(u.month)).sort();
  if (!all.length) { box.innerHTML = '<p class="muted">まだ記録がありません。</p>'; return; }
  // 月の並び（記録のある最初の月から最後の月まで、抜けなく）
  let months = [];
  for (let ym = all[0]; ym <= all[all.length - 1]; ym = ymAdd(ym, 1)) months.push(ym);
  if (utilState.range !== 'all') months = months.slice(-Number(utilState.range));
  const by = new Map(utilities.map(u => [u.kind + ':' + ymOf(u.month), u]));
  const get = (kind, ym) => by.get(kind + ':' + ym);
  const rangeOpts = [['12', '直近12か月'], ['24', '直近24か月'], ['all', '全期間']]
    .map(([v, l]) => `<option value="${v}"${utilState.range === v ? ' selected' : ''}>${l}</option>`).join('');
  box.innerHTML = `
    <div class="dash-sec"><h2>推移</h2><select id="util-range" aria-label="期間">${rangeOpts}</select>
      <span class="muted">${esc(ymLabel(months[0]))}〜${esc(ymLabel(months[months.length - 1]))}。グラフや表の月を押すと、上の入力欄でその月を直せます。「!」は本会計と合わない月です。</span>
      <span style="flex:1"></span><button class="ghost" id="util-table-btn">${utilState.table ? 'グラフで見る' : '表で見る'}</button></div>
    ${utilState.table ? '<div class="card" id="util-table"></div>' : UTIL_KINDS.map(k => `<div class="card"><div class="card-head"><h2><i class="chart-key-box" style="background:var(${k.color})"></i>${k.name}</h2><span class="muted" id="util-note-${k.kind}"></span></div>
      <div class="chart" id="ch-util-${k.kind}"></div></div>`).join('')}`;
  document.getElementById('util-range').addEventListener('change', e => { utilState.range = e.target.value; renderUtilCharts(utilMatches()); });
  document.getElementById('util-table-btn').addEventListener('click', () => { utilState.table = !utilState.table; renderUtilCharts(utilMatches()); });
  if (utilState.table) { renderUtilTable(months, get, m); return; }
  for (const k of UTIL_KINDS) {
    // その種類の記録がある月だけで描く（水道は2か月に1回）
    const ms = months.filter(ym => get(k.kind, ym));
    const noteEl = document.getElementById(`util-note-${k.kind}`);
    if (!ms.length) { noteEl.textContent = 'この期間の記録はありません。'; continue; }
    const rows = ms.map(ym => get(k.kind, ym));
    const amounts = rows.filter(r => r.amount != null).map(r => r.amount);
    const avg = amounts.length ? Math.round(amounts.reduce((a, b) => a + b, 0) / amounts.length) : 0;
    const latest = rows[rows.length - 1], ly = get(k.kind, ymAdd(ms[ms.length - 1], -12));
    noteEl.textContent = `最新 ${ymLabel(ms[ms.length - 1])}：${latest.amount != null ? yen(latest.amount) : '—'}・${fmtUsage(latest.usage, k.unit)}` +
      (ly && ly.amount != null && latest.amount != null ? `。前年同月 ${yen(ly.amount)}（${signedDiff(latest.amount - ly.amount)}）` : '') + `。期間の平均 ${yen(avg)}`;
    BudgetCharts.comboChart(document.getElementById(`ch-util-${k.kind}`), {
      months: ms.map(yymmOfYm), height: 260,
      bars: { name: '料金', color: cssVar(k.color), values: rows.map(r => r.amount) },
      line: { name: `使用量（${k.unit}）`, color: cssVar('--text'), values: rows.map(r => r.usage == null ? null : Number(r.usage)),
        fmt: v => fmtUsage(v, k.unit), axisFmt: v => Number(v).toLocaleString('ja-JP', { maximumFractionDigits: 1 }) },
      marks: i => isAlert(m.byId.get(rows[i].id)) ? { text: '!', color: cssVar('--red') } : null,
      extraRows: i => {
        const r = m.byId.get(rows[i].id), l = get(k.kind, ymAdd(ms[i], -12));
        return [
          ...(l && l.amount != null && rows[i].amount != null ? [{ value: `${yen(l.amount)}（${signedDiff(rows[i].amount - l.amount)}）`, label: '前年同月の料金' }] : []),
          ...(r ? [{ value: r.status === 'ok' ? '一致' : r.status === 'diff' ? `${yen(-r.tx.amount)}（${signedDiff(r.diff)}）` : r.status === 'wait' ? 'まだ' : '見つからない', label: '本会計の支払い' }] : []),
          ...(rows[i].note ? [{ value: rows[i].note, label: '備考' }] : []),
        ];
      },
      onClick: i => pickUtil(ms[i], k.kind),
    });
  }
}
function renderUtilTable(months, get, m) {
  const n = v => Number(v).toLocaleString('ja-JP', { maximumFractionDigits: 1 });
  const cell = (v, f, bad) => `<td class="num${bad ? ' bad-cell' : ''}">${v == null ? '<span class="muted">—</span>' : f(v)}${bad ? ' <b class="chk bad">!</b>' : ''}</td>`;
  const rows = months.slice().reverse().map(ym => {
    const rs = UTIL_KINDS.map(k => get(k.kind, ym));
    const notes = UTIL_KINDS.map((k, i) => rs[i] && rs[i].note ? `${k.name}：${rs[i].note}` : '').filter(Boolean).join('、');
    return `<tr data-ym="${ym}"><td>${esc(ymLabel(ym))}</td>${rs.map(r => cell(r && r.usage, n) + cell(r && r.amount, v => yen(v), r && isAlert(m.byId.get(r.id)))).join('')}<td class="muted">${esc(notes)}</td></tr>`;
  }).join('');
  const box = document.getElementById('util-table');
  box.innerHTML = `<div class="pay-scroll"><table class="dash-table util-table"><thead>
    <tr><th rowspan="2">月</th>${UTIL_KINDS.map(k => `<th colspan="2" class="num">${k.name}</th>`).join('')}<th rowspan="2">備考</th></tr>
    <tr>${UTIL_KINDS.map(k => `<th class="num">${k.unit}</th><th class="num">円</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>`;
  box.querySelectorAll('tr[data-ym]').forEach(tr => tr.addEventListener('click', () => pickUtil(tr.dataset.ym)));
}
