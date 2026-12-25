/* ダッシュボード・主要資産・バックアップ */
/* ── ダッシュボード ──
   期間の月ごとに、収入・支出・内訳を見る。「注目する月」を選ぶと（グラフの月をクリックしても選べる）、
   その月の中項目別の支出と期間の月平均を並べる。中項目を選ぶと、その中項目の推移を出す。 */
const dash = { balOpen: '', range: '12', focus: '', tatekae: false, table: false, cat: '', stack: 'yen' };
const cssVar = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
/* 支出の内訳の色（グループごとに固定）。食費=オレンジ、交際費=青、教養・教育=緑、交通費=紫、
   住まい・通信=ピンク、その他固定費=濃い灰色、その他=薄い灰色、立替払い=黄 */
const GROUP_COLOR_VAR = {
  '食費': '--s2', '交際費': '--s1', '教養・教育': '--s6', '交通費': '--s7', '住まい・通信': '--s5',
  'その他固定費': '--g1', 'その他': '--g2', '立替払い': '--s4',
};
const SOURCE_LABEL = { mf_csv: 'MF の CSV', sheet_import: 'スプレッドシート', manual: '手入力', aupay_mail: 'au PAY のメール', bank_csv: '銀行の CSV' };
const IMPORT_KIND_LABEL = { mf_csv: 'MF の CSV', sheet_xlsx: 'スプレッドシート', aupay_mail: 'au PAY のメール', bank_csv: '銀行の CSV' };
const groupColor = g => cssVar(GROUP_COLOR_VAR[g] || '--g2');
/* 収入・支出・収支の色（内訳の色と重ならないように、緑がかった青と赤にする） */
const flowColors = () => ({ income: cssVar('--s3'), expense: cssVar('--s8'), pos: cssVar('--s3'), neg: cssVar('--s8') });

function setDash(k, v) {
  dash[k] = v;
  if (k === 'range') dash.focus = '';
  renderDash();
}
function dashMonths() {
  const ms = [...new Set(txs.filter(t => t.status === 'active').map(t => Budget.yymmOf(t.date)))].sort();
  if (!ms.length) return null;
  const last = ms[ms.length - 1];
  let from;
  if (dash.range === 'all') from = ms[0];
  else if (dash.range === 'year') from = last.slice(0, 2) + '01';
  else {
    const n = Number(dash.range);
    let y = Number(last.slice(0, 2)), m = Number(last.slice(2)) - (n - 1);
    while (m < 1) { m += 12; y--; }
    from = String(y).padStart(2, '0') + String(m).padStart(2, '0');
    if (from < ms[0]) from = ms[0];
  }
  return { from, to: last };
}
function renderDash() {
  const body = document.getElementById('dash-body');
  BudgetCharts.hideTip();
  // 描き直しても画面の位置が変わらないように、高さと位置を覚えておく
  const keepY = window.scrollY;
  body.style.minHeight = body.offsetHeight + 'px';
  try { drawDash(body); } finally {
    body.style.minHeight = '';
    window.scrollTo(0, keepY);
  }
}
/* ── 現在の主要資産（口座ごとの残高） ──
   設定（budget_settings.data.balance）に、基準の日時と口座ごとの金額を持つ。
   画面の金額は、基準の金額にそのあとの明細を足し引きしたもの（Budget.computeBalances）。 */
function balanceBase() { return settings.data && settings.data.balance; }
function fmtAt(at) {
  const d = new Date(at), p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${p(d.getHours())}:${p(d.getMinutes())}`;
}
function signedYen(n) { return (n > 0 ? '+' : '') + yen(n); }
function balanceHtml() {
  const base = balanceBase();
  const head = (note, btn) => `<div class="dash-sec"><h2>現在の主要資産</h2><span class="muted">${note}</span><span style="flex:1"></span><button class="ghost" onclick="openBalanceEditor()">${btn}</button></div>`;
  if (!base) return head('口座ごとの金額を一度入れておくと、そのあとの明細から今の金額を計算します。', '基準の金額を入れる');
  if (!fullLoaded && Budget.isoDateOf(base.at) < recentFrom) {
    ensureFullData().then(() => { if (view === 'dash') renderDash(); }).catch(() => {});
    return head('古い明細を読み込んでいます…', '金額を合わせ直す');
  }
  const b = Budget.computeBalances(txs, base);
  const n = new Set(b.rows.flatMap(r => r.txs.map(x => x.t.id))).size;
  const tile = r => `<button type="button" class="bal-tile" data-acc="${esc(r.account)}" aria-pressed="${dash.balOpen === r.account}" title="${esc(r.account)}">
      <span class="bal-name">${esc(r.label || shortAccount(r.account))}</span>
      <span class="bal-now${r.current < 0 ? ' neg' : ''}">${yen(r.current)}</span>
      <span class="bal-diff">${r.txs.length ? `${signedYen(r.change)}（${r.txs.length}件）` : '基準のまま'}</span></button>`;
  const open = b.rows.find(r => r.account === dash.balOpen);
  const detail = open ? `<div class="bal-detail">
      <div class="muted" style="margin-bottom:6px">${esc(open.label || open.account)}：基準 ${yen(Number(open.amount) || 0)}${open.txs.length ? '。そのあとの明細（押すと編集できます）' : '。そのあとの明細はまだありません。'}</div>
      ${open.txs.length ? `<table class="bal-table"><tbody>${open.txs.map(x => `<tr data-id="${esc(x.t.id)}"><td>${esc(x.t.date.slice(5).replace('-', '/'))}</td><td>${esc(x.t.content || '')}${x.amount !== x.t.amount ? `<span class="muted">（${esc(shortAccount(x.t.account))}から）</span>` : x.t.transfer_account ? `<span class="muted">（→ ${esc(shortAccount(x.t.transfer_account))}）</span>` : ''}</td><td class="num">${signedYen(x.amount)}</td></tr>`).join('')}</tbody></table>` : ''}
    </div>` : '';
  return head(`${fmtAt(b.at)} の金額に、そのあとの明細 ${n} 件を足し引きしています。口座を押すと中身が見られます。`, '金額を合わせ直す') +
    `<div class="card bal-card"><div class="bal-layout">
      <div class="bal-total"><span class="bal-name">合計</span><span class="bal-now${b.total < 0 ? ' neg' : ''}">${yen(b.total)}</span><span class="bal-diff">${b.rows.length} 口座${b.rows.some(r => r.txs.length) ? '・基準から ' + signedYen(b.rows.reduce((s, r) => s + r.change, 0)) : ''}</span></div>
      <div class="bal-grid">${b.rows.map(tile).join('')}</div></div>${detail}</div>`;
}
function bindBalance(body) {
  body.querySelectorAll('.bal-tile[data-acc]').forEach(el => el.addEventListener('click', () => { dash.balOpen = dash.balOpen === el.dataset.acc ? '' : el.dataset.acc; renderDash(); }));
  body.querySelectorAll('.bal-table tr[data-id]').forEach(tr => tr.addEventListener('click', () => openEditor(tr.dataset.id)));
}
function openBalanceEditor() {
  closeEditor();
  const base = balanceBase();
  const p = n => String(n).padStart(2, '0'), d = new Date();
  const nowLocal = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
  // 合わせ直すときは、いま画面に出ている金額を最初から入れておく（違う口座だけ直せばよい）
  const cur = base ? Budget.computeBalances(txs, base) : null;
  const rows = cur ? cur.rows.map(r => ({ account: r.account, label: r.label, amount: r.current })) : [{ account: '', label: '', amount: '' }];
  const accounts = [...new Set(txs.map(x => x.account).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ja'));
  const rowHtml = r => `<div class="bal-ed-row"><input class="be-label" placeholder="表示名（例：現金）" value="${esc(r.label || '')}"><input class="be-acc" list="be-accounts" placeholder="明細の口座名" value="${esc(r.account || '')}"><input class="be-amt" inputmode="numeric" placeholder="金額" value="${r.amount === '' ? '' : esc(r.amount)}"><button class="ghost" type="button" onclick="this.parentElement.remove()" aria-label="この行を消す">×</button></div>`;
  document.getElementById('editor').innerHTML = `
    <div class="ed-head"><h2>${base ? '主要資産の金額を合わせ直す' : '基準の金額を入れる'}</h2><button class="ghost" onclick="closeEditor()">閉じる</button></div>
    <p class="muted">MF や通帳・アプリで見た、ある時点の口座ごとの金額を入れてください。この時点より後の明細を足し引きして、いまの金額を出します。${base ? '<br>いま画面に出ている金額を入れてあります。実際と違う口座だけ直して保存してください。' : ''}</p>
    <div class="ed-form">
      <label>いつの金額か<input type="datetime-local" id="be-at" value="${nowLocal}"></label>
      <div class="bal-ed-head"><span>表示名</span><span>明細の口座名</span><span>金額（円）</span><span></span></div>
      <div id="be-rows">${rows.map(rowHtml).join('')}</div>
      <datalist id="be-accounts">${accounts.map(a => `<option value="${esc(a)}">`).join('')}</datalist>
      <div><button class="ghost" type="button" id="be-add">口座を足す</button></div>
    </div>
    <div class="ed-actions"><button class="primary" onclick="saveBalance()">保存</button></div>`;
  document.getElementById('be-add').addEventListener('click', () => document.getElementById('be-rows').insertAdjacentHTML('beforeend', rowHtml({ account: '', label: '', amount: '' })));
  document.getElementById('editor').classList.add('show');
  document.getElementById('editor-back').classList.add('show');
}
async function saveBalance() {
  const atLocal = document.getElementById('be-at').value;
  if (!atLocal) { toast('いつの金額かを入れてください'); return; }
  const accounts = [];
  for (const row of document.querySelectorAll('#be-rows .bal-ed-row')) {
    const account = row.querySelector('.be-acc').value.trim(), label = row.querySelector('.be-label').value.trim();
    const raw = row.querySelector('.be-amt').value.replace(/[,，¥円\s]/g, '');
    if (!account && !label && !raw) continue;
    const amount = Number(raw);
    if (!account) { toast('明細の口座名が空の行があります'); return; }
    if (raw === '' || !Number.isFinite(amount)) { toast(`${label || account} の金額が数字になっていません`); return; }
    accounts.push({ account, label: label || account, amount: Math.round(amount) });
  }
  if (!accounts.length) { toast('口座を1つ以上入れてください'); return; }
  const balance = { at: new Date(atLocal).toISOString(), accounts };
  const data = { ...(settings.data || {}), balance };
  const { error } = await sb.from('budget_settings').upsert({ user_id: uid, data });
  if (error) { toast('保存に失敗しました: ' + error.message); return; }
  settings.data = data;
  closeEditor();
  if (view === 'dash') renderDash();
  toast('主要資産の金額を保存しました');
}

function drawDash(body) {
  const bal = balanceHtml();
  // 直近1年より前も使う期間は、古い明細を読み終えてから描く
  if (!fullLoaded && (dash.range === 'all' || dash.range === '24')) {
    body.innerHTML = bal + '<div class="card empty-note">古い明細を読み込んでいます…</div>';
    bindBalance(body);
    ensureFullData().then(() => { if (view === 'dash') renderDash(); })
      .catch(e => { body.innerHTML = `<div class="card empty-note">古い明細を読み込めませんでした（${esc(e.message || String(e))}）。<button class="btn" onclick="setDash('range','12')">直近12か月に戻す</button></div>`; });
    return;
  }
  const range = dashMonths();
  if (!range) { body.innerHTML = bal + '<div class="card empty-note">まだ明細がありません。「取り込み」からデータを入れてください。</div>'; bindBalance(body); return; }
  const d = Budget.dashboardData(txs, catById, { ...range, includeTatekae: dash.tatekae });
  const M = d.months;
  if (!M.includes(dash.focus)) dash.focus = M[M.length - 1];
  const fi = M.indexOf(dash.focus);
  document.getElementById('d-tatekae').checked = dash.tatekae;
  document.getElementById('d-table-btn').textContent = dash.table ? 'グラフで見る' : '表で見る';

  // 中項目ごと（注目する月の額と期間の月平均）
  const groupOfKey = new Map(categories.map(c => [Budget.catKey(c.major, c.minor), Budget.vizGroupOf(c)]));
  const catItems = [...d.byCat.entries()].map(([key, vals]) => ({
    key, label: key === '未設定' ? '未設定' : key.split('／')[1],
    major: key === '未設定' ? '' : key.split('／')[0],
    group: groupOfKey.get(key) || 'その他',
    value: vals[fi], avg: vals.reduce((a, b) => a + b, 0) / M.length, values: vals,
  })).filter(it => it.value > 0 || it.avg > 0)
    .sort((a, b) => b.value - a.value || b.avg - a.avg);
  if (!catItems.some(it => it.key === dash.cat)) dash.cat = (catItems[0] || {}).key || '';
  const selCat = catItems.find(it => it.key === dash.cat);
  if (dash.stack === 'cat' && !selCat) dash.stack = 'yen';

  const tatekaeNote = dash.tatekae ? '立替払いを含めています。' : '立替払い（あとで戻ってくるお金）は除いています。';
  const hasSaving = d.saving.some(v => v > 0);
  const rangeOpts = [['12', '直近12か月'], ['24', '直近24か月'], ['year', '今年'], ['all', '全期間']]
    .map(([v, l]) => `<option value="${v}"${dash.range === v ? ' selected' : ''}>${l}</option>`).join('');
  const focusOpts = M.slice().reverse().map(m => `<option value="${m}"${m === dash.focus ? ' selected' : ''}>${monthLabel(m)}</option>`).join('');

  // 支出の内訳の左の一覧（全体の金額・割合と、カテゴリの並び順の中項目）。押すとその表示に切り替わる
  const catOrder = new Map(categories.map((c, i) => [Budget.catKey(c.major, c.minor), i]));
  const ordered = catItems.slice().sort((a, b) => (catOrder.get(a.key) ?? 1e9) - (catOrder.get(b.key) ?? 1e9));
  const majors = [];
  for (const it of ordered) {
    const last = majors[majors.length - 1];
    if (last && last.major === it.major) last.items.push(it); else majors.push({ major: it.major, items: [it] });
  }
  const chip = (attrs, pressed, inner) => `<button type="button" class="cat-chip" ${attrs} aria-pressed="${pressed}">${inner}</button>`;
  const sidePanel = `<div class="stack-side" role="group" aria-label="表示の切り替え">
      <div class="side-h">全体</div>
      <div class="cat-chip-group">${chip('data-mode="yen" id="d-stack-yen"', dash.stack === 'yen', '金額')}${chip('data-mode="pct" id="d-stack-pct"', dash.stack === 'pct', '割合')}</div>
      <div class="side-h">中項目</div>
      ${majors.map(g => `<div class="cat-chip-group">${g.major && !(g.items.length === 1 && g.items[0].label === g.major) ? `<span class="cat-chip-major">${esc(g.major)}</span>` : ''}` +
        g.items.map(it => chip(`data-key="${esc(it.key)}"`, dash.stack === 'cat' && it.key === dash.cat, `<i class="chart-key-box" style="background:${groupColor(it.group)}"></i>${esc(it.label)}`)).join('') + '</div>').join('')}
    </div>`;
  const stackNote = {
    yen: '左の一覧を押すと、表示が切り替わります。月の棒をクリックすると、その月を下の「1ヶ月の収支」に出します。',
    pct: 'その月の支出を100.0%としたときの割合です。凡例の%は、下の「1ヶ月の収支」で選んでいる月の値。',
    cat: `${selCat ? esc(selCat.label) : ''}の月ごとの額です。点線は期間の月平均。`,
  }[dash.stack];
  const savTotal = d.saving.reduce((a, b) => a + b, 0);
  const sumLine = `<div class="summary-line month-sum"><span>収入 <b>${yen(d.income[fi])}</b></span><span>支出 <b>${yen(d.expense[fi])}</b></span><span>収支 <b class="${d.net[fi] < 0 ? 'neg' : ''}">${yen(d.net[fi])}</b></span>${hasSaving ? `<span>貯蓄・投資 <b>${yen(d.saving[fi])}</b></span>` : ''}</div>`;
  body.innerHTML = bal + `
    <div class="dash-sec"><h2>過去の履歴</h2>
      <select id="d-range" aria-label="期間" onchange="setDash('range', this.value)">${rangeOpts}</select>
      <span class="muted">${monthLabel(M[0])}〜${monthLabel(M[M.length - 1])}。グラフの月をクリックすると、下の「1ヶ月の収支」をその月にします。</span></div>
    <div class="card">
      <div class="card-head"><h2>収入・支出と収支の推移</h2><span class="muted">収入は立替の戻りを除いた額です。${tatekaeNote}${hasSaving ? '貯蓄・投資（積立NISA）は支出に含めず、いちばん下に別に出しています。' : ''}</span></div>
      <div class="chart" id="ch-flow"></div>
    </div>
    <div class="card">
      <div class="card-head"><h2>支出の内訳</h2><span class="muted">${stackNote}</span></div>
      <div class="stack-wrap">${sidePanel}<div class="chart" id="ch-stack"></div></div>
    </div>
    <div class="dash-sec"><h2>1ヶ月の収支</h2>
      <select id="d-focus" aria-label="月" onchange="setDash('focus', this.value)">${focusOpts}</select>
      ${sumLine}</div>
    <div class="grid2">
      <div class="card">
        <div class="card-head"><h2>中項目別</h2><span class="muted">${dash.table ? '' : '縦線は期間の月平均。'}クリックすると、上の「支出の内訳」にその中項目の推移を出します。</span></div>
        <div class="chart" id="ch-cats"></div>
      </div>
      <div class="card">
        <div class="card-head"><h2>支出の割合</h2><span class="muted">この月の支出を100.0%としたときの内訳です。</span></div>
        <div class="chart" id="ch-donut"></div>
      </div>
    </div>
    ${hasSaving ? `<div class="dash-sec"><h2>貯蓄・投資の履歴</h2><span class="muted">積立NISA など、支出とは別に数えている分です。期間の合計 <b>${yen(savTotal)}</b>・月平均 <b>${yen(Math.round(savTotal / M.length))}</b></span></div>
    <div class="card"><div class="chart" id="ch-saving"></div></div>` : ''}`;
  body.querySelectorAll('.stack-side .cat-chip').forEach(b => b.addEventListener('click', () => {
    if (b.dataset.mode) dash.stack = b.dataset.mode; else { dash.stack = 'cat'; dash.cat = b.dataset.key; }
    renderDash();
  }));

  const groupItems = d.groups.map(g => ({ name: g.name, value: Math.max(0, g.values[fi]), color: groupColor(g.name) }));
  bindBalance(body);
  if (dash.table) { renderDashTables(d, catItems, fi, groupItems, hasSaving); return; }

  const focusTo = i => { dash.focus = M[i]; renderDash(); };
  BudgetCharts.flowChart(document.getElementById('ch-flow'), {
    months: M, focus: fi, onClick: focusTo,
    income: d.income, expense: d.expense, net: d.net, colors: flowColors(),
    extraRows: i => hasSaving ? [{ value: yen(d.saving[i]), label: '貯蓄・投資（支出とは別）' }] : [],
  });
  const stackEl = document.getElementById('ch-stack');
  if (dash.stack === 'cat') {
    BudgetCharts.columns(stackEl, {
      months: M, values: selCat.values, color: groupColor(selCat.group), focus: fi,
      avg: selCat.avg, name: selCat.label, onClick: focusTo,
    });
  } else {
    BudgetCharts.stackedColumns(stackEl, {
      months: M, focus: fi, onClick: focusTo, percent: dash.stack === 'pct',
      groups: d.groups.map(g => ({ name: g.name, values: g.values, color: groupColor(g.name) })),
    });
  }
  if (catItems.length) {
    BudgetCharts.hBars(document.getElementById('ch-cats'), {
      items: catItems.map(it => ({ key: it.key, label: it.label, group: it.major, value: it.value, avg: it.avg, color: groupColor(it.group) })),
      selected: dash.stack === 'cat' && selCat && selCat.key,
      onClick: it => { dash.cat = it.key; dash.stack = 'cat'; renderDash(); },
    });
  } else document.getElementById('ch-cats').innerHTML = '<div class="empty-note">この月の支出はありません。</div>';
  if (groupItems.some(g => g.value > 0)) {
    BudgetCharts.donut(document.getElementById('ch-donut'), { items: groupItems, title: monthLabel(dash.focus) });
  } else document.getElementById('ch-donut').innerHTML = '<div class="empty-note">この月の支出はありません。</div>';
  if (hasSaving) {
    let acc = 0; const cum = d.saving.map(v => (acc += v));
    BudgetCharts.columns(document.getElementById('ch-saving'), {
      months: M, values: d.saving, color: cssVar('--s3'), focus: fi, height: 220,
      avg: savTotal / M.length, name: '貯蓄・投資', onClick: focusTo,
      extraRows: i => [{ value: yen(cum[i]), label: 'この月までの累計' }],
    });
  }
}
function renderDashTables(d, catItems, fi, groupItems, hasSaving) {
  const M = d.months;
  const pctFn = total => v => total > 0 && v > 0 ? BudgetCharts.pctStr(v / total * 100) : '—';
  const table = (head, rows) => `<div class="scroll"><table class="dash-table"><thead><tr>${head.map((h, i) => `<th class="${i ? 'num' : ''}">${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>`;
  const focusCls = i => i === fi ? 'focus' : '';
  // 過去の履歴：収支の表と、内訳の表（左の一覧で金額・割合・中項目を切り替え）
  document.getElementById('ch-flow').innerHTML = table(['月', '収入', '支出', '収支'],
    M.map((m, i) => `<tr class="${focusCls(i)}"><td>${monthLabel(m)}</td>` + [d.income[i], d.expense[i], d.net[i]].map(v => `<td class="num">${yen(v)}</td>`).join('') + '</tr>').reverse().join(''));
  const stackEl = document.getElementById('ch-stack');
  if (dash.stack === 'cat') {
    const sel = catItems.find(it => it.key === dash.cat);
    stackEl.innerHTML = sel ? table(['月', sel.label],
      M.map((m, i) => `<tr class="${focusCls(i)}"><td>${monthLabel(m)}</td><td class="num">${yen(sel.values[i])}</td></tr>`).reverse().join('')) : '';
  } else {
    const pct = dash.stack === 'pct';
    stackEl.innerHTML = table(['月', ...d.groups.map(g => g.name), '合計'], M.map((m, i) => {
      const tot = d.groups.reduce((a, g) => a + Math.max(0, g.values[i]), 0), f = pctFn(tot);
      return `<tr class="${focusCls(i)}"><td>${monthLabel(m)}</td>` + d.groups.map(g => `<td class="num">${pct ? f(g.values[i]) : yen(g.values[i])}</td>`).join('') +
        `<td class="num">${pct ? (tot > 0 ? '100.0%' : '—') : yen(tot)}</td></tr>`;
    }).reverse().join(''));
  }
  // 1ヶ月の収支：中項目別（割合つき）とグループ別
  const pctOf = pctFn(catItems.reduce((a, it) => a + Math.max(0, it.value), 0));
  document.getElementById('ch-cats').innerHTML = `<table class="dash-table"><thead><tr><th>大項目</th><th>中項目</th><th class="num">この月</th><th class="num">割合</th><th class="num">月平均</th></tr></thead><tbody>` +
    catItems.map(it => `<tr data-key="${esc(it.key)}" style="cursor:pointer"${dash.stack === 'cat' && it.key === dash.cat ? ' class="focus"' : ''}><td>${esc(it.major)}</td><td>${esc(it.label)}</td><td class="num">${yen(it.value)}</td><td class="num">${pctOf(it.value)}</td><td class="num">${yen(Math.round(it.avg))}</td></tr>`).join('') + '</tbody></table>';
  document.querySelectorAll('#ch-cats tr[data-key]').forEach(tr => tr.addEventListener('click', () => { dash.cat = tr.dataset.key; dash.stack = 'cat'; renderDash(); }));
  const gTotal = groupItems.reduce((a, g) => a + g.value, 0), gPct = pctFn(gTotal);
  document.getElementById('ch-donut').innerHTML = table(['内訳', '金額', '割合'],
    groupItems.filter(g => g.value > 0).map(g => `<tr><td>${esc(g.name)}</td><td class="num">${yen(g.value)}</td><td class="num">${gPct(g.value)}</td></tr>`).join('') +
    `<tr class="focus"><td>合計</td><td class="num">${yen(gTotal)}</td><td class="num">100.0%</td></tr>`);
  if (hasSaving) {
    let acc = 0; const cum = d.saving.map(v => (acc += v));
    document.getElementById('ch-saving').innerHTML = table(['月', '貯蓄・投資', '累計'],
      M.map((m, i) => `<tr class="${focusCls(i)}"><td>${monthLabel(m)}</td><td class="num">${yen(d.saving[i])}</td><td class="num">${yen(cum[i])}</td></tr>`).reverse().join(''));
  }
}
function syncHeaderHeight() {
  const h = document.querySelector('header');
  if (h) document.documentElement.style.setProperty('--hdr-h', h.offsetHeight + 'px');
}
window.addEventListener('resize', syncHeaderHeight);
let resizeTimer = null;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { if (view === 'dash') renderDash(); if (view === 'infra' && utilities && fullLoaded) renderUtilCharts(utilMatches()); if (view === 'salary' && payslips && fullLoaded) renderPayChart(payMatches()); }, 150);
});
// 端末の明るさ設定（ライト／ダーク）が変わったら色を取り直す
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (view === 'dash') renderDash(); });

/* ── バックアップ（ダウンロード） ── */
function toggleBackupMenu(evt) {
  evt.stopPropagation();
  document.getElementById('backup-menu').classList.toggle('show');
}
document.addEventListener('click', () => { const m = document.getElementById('backup-menu'); if (m) m.classList.remove('show'); });
function backupStamp() {
  const d = new Date(), p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}
const EXCLUDE_LABEL = { transfer: '振替', not_target: '計算対象外', charge: 'チャージ', settled: '精算済み', manual: '手で除外', duplicate: '自動取得と重複' };
function txRowsForExport() {
  return txs.slice().sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0).map(t => {
    const c = t.category_id ? catById.get(t.category_id) : null;
    const raw = t.raw || {};
    return {
      '日付': t.date, '内容': t.content, '金額（円）': Number(t.amount), '口座': t.account,
      '大項目': c ? c.major : '', '中項目': c ? c.minor : '', 'メモ': t.memo,
      '集計': t.status === 'active' ? '対象' : '対象外',
      '対象外の理由': t.status === 'active' ? '' : (EXCLUDE_LABEL[t.exclude_reason] || t.exclude_reason || ''),
      'お金の移し先': t.transfer_account || '',
      '要確認': t.needs_review ? '要確認' : '', '要確認の理由': t.review_reason || '',
      '手で直した項目': (t.edited_fields || []).join(','),
      '取り込み元': { mf_csv: 'MF の CSV', sheet_import: 'スプレッドシート', manual: Budget.isFill(t) ? '補完' : '手入力' }[t.source] || t.source,
      '精算': t.settlement_id ? ((settlements.find(x => x.id === t.settlement_id) || {}).title || '精算済み') : '',
      '元の大項目': raw['大項目'] || '', '元の中項目': raw['中項目'] || '', 'ID': t.mf_id,
    };
  });
}
/* Excel を読み書きするライブラリ（約1MB）は、使うときにはじめて読み込む（起動を速くするため） */
const XLSX_URL = 'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js';
let xlsxLoading = null;
function ensureXlsx() {
  if (window.XLSX) return Promise.resolve();
  if (!xlsxLoading) xlsxLoading = new Promise((resolve, reject) => {
    const sc = document.createElement('script');
    sc.src = XLSX_URL;
    sc.onload = () => resolve();
    sc.onerror = () => { xlsxLoading = null; reject(new Error('Excel の読み書きの部品を読み込めませんでした。通信を確かめて、もう一度お試しください')); };
    document.head.appendChild(sc);
  });
  return xlsxLoading;
}
async function downloadBackupXlsx() {
  document.getElementById('backup-menu').classList.remove('show');
  try { await Promise.all([ensureXlsx(), ensureFullData()]); } catch (e) { toast(e.message); return; }
  const wb = XLSX.utils.book_new();
  const add = (name, rows, widths) => {
    const ws = XLSX.utils.json_to_sheet(rows.length ? rows : [{ '（データなし）': '' }]);
    if (widths) ws['!cols'] = widths.map(w => ({ wch: w }));
    XLSX.utils.book_append_sheet(wb, ws, name);
  };
  add('明細', txRowsForExport(), [11, 34, 11, 18, 12, 14, 24, 7, 10, 7, 22, 14, 12, 12, 14, 24]);
  // 月別集計（ダッシュボードと同じ数え方。立替払いは含めない）
  const active = txs.filter(t => t.status === 'active').map(t => Budget.yymmOf(t.date)).sort();
  if (active.length) {
    const d = Budget.dashboardData(txs, catById, { from: active[0], to: active[active.length - 1] });
    add('月別集計', d.months.map((m, i) => {
      const r = { '月': monthLabel(m), '収入': d.income[i], '支出': d.expense[i], '収支': d.net[i], '貯蓄・投資': d.saving[i] };
      d.groups.forEach(g => { r[g.name] = g.values[i]; });
      r['立替の戻り'] = d.tatekaeBack[i];
      return r;
    }), [10, 11, 11, 11, 11, 11, 11, 11, 11, 13, 13, 11, 11]);
  }
  add('カテゴリ', categories.map(c => ({
    '種類': kindLabel(c.kind), '大項目': c.major, '中項目': c.minor, '説明': c.description,
    'まとめ表のグループ': c.summary_group, '並び順': c.sort_order, '使用中': c.active ? '○' : '',
  })), [6, 14, 16, 40, 16, 8, 6]);
  add('ルール', rules.map(r => ({
    '優先度': r.priority, '名前': r.name, '有効': r.enabled ? '○' : '', '用途': r.purpose,
    '条件': JSON.stringify(r.conditions), '動作': JSON.stringify(r.action),
  })), [8, 30, 6, 10, 50, 50]);
  add('取り込み履歴', imports.map(im => ({
    '日時': new Date(im.created_at).toLocaleString('ja-JP'), '種類': IMPORT_KIND_LABEL[im.kind] || im.kind,
    'ファイル名': im.filename || '', '内容': JSON.stringify(im.stats || {}),
  })), [20, 16, 36, 60]);
  const summary = settings.data && settings.data.summary;
  if (summary) {
    const rows = [];
    for (const m of Object.keys(summary).sort()) {
      for (const [part, items] of Object.entries(summary[m] || {})) {
        for (const [label, v] of Object.entries(items || {})) rows.push({ '月': monthLabel(m), '区分': part, '項目': label, '金額': v });
      }
    }
    add('まとめ表', rows, [10, 8, 16, 11]);
  }
  XLSX.writeFile(wb, `budget-backup-${backupStamp()}.xlsx`);
  toast('Excel のバックアップをダウンロードしました');
}
async function downloadBackupCsv() {
  document.getElementById('backup-menu').classList.remove('show');
  try { await Promise.all([ensureXlsx(), ensureFullData()]); } catch (e) { toast(e.message); return; }
  const ws = XLSX.utils.json_to_sheet(txRowsForExport());
  const csv = '﻿' + XLSX.utils.sheet_to_csv(ws);  // 先頭の印（BOM）で、Excel でも文字化けしない
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = `budget-transactions-${backupStamp()}.csv`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  toast('明細の CSV をダウンロードしました');
}
