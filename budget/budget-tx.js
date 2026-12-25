/* 明細の一覧・編集・立替精算・一括操作 */
/* ── 明細一覧 ── */
function refreshFilterOptions() {
  const months = [...new Set(txs.map(t => Budget.yymmOf(t.date)))].sort().reverse();
  if (!filters.month || (filters.month !== 'all' && !months.includes(filters.month))) filters.month = months[0] || 'all';
  document.getElementById('f-month').innerHTML =
    `<option value="all">全期間</option>` + months.map(m => `<option value="${m}">${monthLabel(m)}</option>`).join('');
  document.getElementById('f-month').value = filters.month;
  const catOpts = categories.map(c => `<option value="${c.id}">${esc(catLabel(c))}</option>`).join('');
  document.getElementById('f-cat').innerHTML = `<option value="">カテゴリ：すべて</option><option value="none">カテゴリ：未設定</option>` + catOpts;
  document.getElementById('f-cat').value = filters.cat;
  document.getElementById('bulk-cat-wrap').innerHTML = catPicker('bulk-cat', (categories.find(c => c.kind === 'expense') || {}).id);
}
function setFilter(k, v) {
  filters[k] = v;
  if (k === 'status' && view === 'review' && v !== 'review') { view = 'list'; document.querySelectorAll('nav button').forEach(b => b.classList.toggle('active', b.dataset.view === 'list')); }
  shownLimit = 500;
  clearSelection(false);
  renderList();
}
function filteredTxs() {
  const q = filters.q.trim().toLowerCase();
  return txs.filter(t => {
    if (filters.month && filters.month !== 'all' && Budget.yymmOf(t.date) !== filters.month) return false;
    if (filters.cat === 'none' && t.category_id) return false;
    if (filters.cat && filters.cat !== 'none' && t.category_id !== filters.cat) return false;
    if (filters.status === 'active' && t.status !== 'active') return false;
    if (filters.status === 'excluded' && t.status !== 'excluded') return false;
    if (filters.status === 'review' && !needsCheck(t) && !reviewKeep.has(t.id)) return false;
    if (q && !(`${t.content} ${t.memo} ${t.account}`.toLowerCase().includes(q))) return false;
    return true;
  });
}
/* 要確認＝内容の確認が必要な明細（needs_review）と、メモが未確認の明細（memo_checked=false） */
function needsCheck(t) { return t.needs_review || t.memo_checked === false; }
/* 要確認で一度表示した明細は、確認済みになってもページを読み込み直すまで「✓ 確認済み」として残す
   （間違えて保存しても、すぐ見つけて直せるように）。「確認済みを隠す」で先に消すこともできる */
const reviewKeep = new Set();
function hideReviewed() { reviewKeep.clear(); renderList(); }
function renderList() {
  const list = filteredTxs();
  const reviewMode = filters.status === 'review';
  document.getElementById('review-help').hidden = !reviewMode;
  if (reviewMode) for (const t of list) reviewKeep.add(t.id);
  const nDone = reviewMode ? list.filter(t => !needsCheck(t)).length : 0;
  document.getElementById('hide-reviewed').hidden = !nDone;
  document.getElementById('hide-reviewed').textContent = `確認済みを隠す（${fmt(nDone)} 件）`;
  const act = list.filter(t => t.status === 'active');
  const inc = act.filter(t => t.amount > 0).reduce((s, t) => s + t.amount, 0);
  const exp = act.filter(t => t.amount < 0).reduce((s, t) => s - t.amount, 0);
  const nMemo = list.filter(t => t.memo_checked === false).length, nRev = list.filter(t => t.needs_review).length;
  document.getElementById('list-summary').innerHTML =
    `<span>${fmt(list.length)} 件</span><span>集計対象の入金 <b>${yen(inc)}</b></span><span>集計対象の出金 <b>${yen(exp)}</b></span>` +
    `<span>内容の要確認 <b>${fmt(nRev)}</b> 件</span><span>メモ未確認 <b>${fmt(nMemo)}</b> 件</span>`;
  // メモの一括保存（要確認の画面だけ）
  const sugg = new Map();
  if (reviewMode) for (const t of list) if (t.memo_checked === false) sugg.set(t.id, memoSuggestion(t));
  const nHigh = [...sugg.values()].filter(x => x.level === 'high' && x.memo).length;
  const nAny = [...sugg.values()].filter(x => x.memo).length;
  document.getElementById('memo-bulk').style.display = reviewMode && sugg.size ? 'flex' : 'none';
  document.getElementById('memo-approve-high').textContent = `確度 高 の提案をすべて保存（${fmt(nHigh)} 件）`;
  document.getElementById('memo-approve-high').disabled = !nHigh;
  document.getElementById('memo-approve-all').textContent = `提案をすべて保存（${fmt(nAny)} 件）`;
  document.getElementById('memo-approve-all').disabled = !nAny;
  const rows = list.slice(0, shownLimit).map(t => {
    const c = catById.get(t.category_id);
    const raw = t.raw || {};
    const orig = `${raw.大項目 || ''}／${raw.中項目 || ''}`;
    const changed = c && orig !== catLabel(c) && !Budget.isFill(t);
    const state = [];
    if (t.status === 'excluded') state.push(`<span class="tag">${esc(Budget.EXCLUDE_REASONS[t.exclude_reason] || '対象外')}</span>`);
    if (t.needs_review) state.push(`<span class="tag amber" title="${esc(t.review_reason || '')}">要確認</span>`);
    const reviewed = reviewMode && !needsCheck(t);
    if (reviewed) state.push(`<span class="tag green">✓ 確認済み</span>`);
    if (t.memo_checked === false && !reviewMode) state.push(`<span class="tag">メモ未確認</span>`);
    if (t.settlement_id) state.push(`<span class="tag green">精算済</span>`);
    if (Budget.isFill(t)) state.push(`<span class="tag amber">補完</span>`);
    else if (t.source === 'manual') state.push(`<span class="tag">手入力</span>`);
    if ((t.edited_fields || []).length) state.push(`<span class="tag" title="手で直した項目：${esc(t.edited_fields.join(', '))}">修正済</span>`);
    let memoCell;
    if (sugg.has(t.id)) {
      const sg = sugg.get(t.id);
      const tag = sg.level ? `<span class="${LEVEL_TAG[sg.level][1]}">${LEVEL_TAG[sg.level][0]}</span>` : '<span class="tag">提案なし</span>';
      const chips = sg.candidates.filter(x => x !== sg.memo).map(x => `<button class="chip" data-memo="${esc(x)}">${esc(x)}</button>`).join('');
      memoCell = `<td class="memo-cell" onclick="event.stopPropagation()">
        <div class="memo-line"><input class="memo-in" value="${esc(sg.memo)}" data-sugg="${esc(sg.memo)}" placeholder="メモを入力"><button class="ghost memo-save">保存</button>${tag}</div>
        ${chips ? `<div class="chips">${chips}</div>` : ''}</td>`;
    } else if (t.memo_checked === false) {
      memoCell = `<td><span class="orig">提案：${esc(memoSuggestion(t).memo || 'なし')}</span></td>`;
    } else memoCell = `<td>${esc(t.memo)}</td>`;
    return `<tr class="${t.status === 'excluded' ? 'excluded' : ''} ${t.needs_review ? 'review' : ''} ${reviewed ? 'done' : ''} clickable" data-id="${t.id}">
      <td onclick="event.stopPropagation()"><input type="checkbox" data-id="${t.id}" ${selected.has(t.id) ? 'checked' : ''} onchange="toggleOne('${t.id}', this.checked)"></td>
      <td class="num" style="text-align:left">${esc((reviewMode ? t.date.slice(2) : t.date.slice(5)).replace(/-/g, '/'))}</td>
      <td class="content">${esc(t.content)}</td>
      ${memoCell}
      <td>${c ? esc(catLabel(c)) : (t.status === 'excluded' ? '<span class="muted">—</span>' : '<span class="tag red">未設定</span>')}${changed || (!c && t.status !== 'excluded') ? `<div class="orig">元：${esc(orig)}</div>` : ''}</td>
      <td title="${esc(t.account)}${t.transfer_account ? ' → ' + esc(t.transfer_account) : ''}">${esc(shortAccount(t.account))}${t.transfer_account ? `<span class="muted"> → ${esc(shortAccount(t.transfer_account))}</span>` : ''}</td>
      <td class="num ${t.amount > 0 ? 'pos' : 'neg'}">${yen(t.amount)}</td>
      <td>${state.join(' ')}${t.needs_review && t.review_reason ? `<div class="orig">${esc(t.review_reason)}</div>` : ''}</td>
    </tr>`;
  });
  const body = document.getElementById('tx-body');
  body.innerHTML = rows.join('') ||
    `<tr><td colspan="8" class="muted" style="padding:24px;text-align:center">${txs.length ? (reviewMode ? '確認が必要な明細はありません' : '条件に合う明細はありません') : 'まだ明細がありません。「取り込み」から過去分を取り込んでください。'}</td></tr>`;
  body.querySelectorAll('tr[data-id]').forEach(tr => tr.addEventListener('click', () => openEditor(tr.dataset.id)));
  body.querySelectorAll('tr[data-id] .memo-in').forEach(input => {
    const tr = input.closest('tr'), btn = tr.querySelector('.memo-save');
    input.addEventListener('input', () => btn.classList.toggle('edit', input.value.trim() !== input.dataset.sugg));
    input.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); saveMemoRow(tr, input.value); } });
    btn.addEventListener('click', () => saveMemoRow(tr, input.value));
    tr.querySelectorAll('.chip').forEach(c => c.addEventListener('click', () => { input.value = c.dataset.memo; saveMemoRow(tr, c.dataset.memo); }));
  });
  document.getElementById('tx-more').innerHTML = list.length > shownLimit
    ? `<button class="ghost" onclick="shownLimit += 500; renderList()">さらに表示（残り ${fmt(list.length - shownLimit)} 件）</button>` : '';
  updateBulkbar();
}

/* ── カテゴリの選び方：大項目 → 中項目 の2段 ──
   catPicker(prefix, 選んでおくカテゴリID, 未設定を選べるか, 無効にするか) で2つのプルダウンを作り、
   catPickerValue(prefix) で選ばれたカテゴリIDを返す。 */
function catMajors() { return [...new Set(categories.map(c => c.major))]; }
function catPicker(prefix, selectedId, allowNone = false, disabled = false) {
  const cur = categories.find(c => c.id === selectedId);
  const major = cur ? cur.major : (allowNone ? '' : (categories[0] || {}).major);
  return `<span class="cat-pick">
    <select id="${prefix}-major" onchange="syncCatMinor('${prefix}')" ${disabled ? 'disabled' : ''}>
      ${allowNone ? `<option value="" ${major === '' ? 'selected' : ''}>（未設定）</option>` : ''}
      ${catMajors().map(m => `<option value="${esc(m)}" ${m === major ? 'selected' : ''}>${esc(m)}</option>`).join('')}
    </select>
    <select id="${prefix}" ${disabled ? 'disabled' : ''}>${catMinorOptions(major, cur && cur.id)}</select>
  </span>`;
}
function catMinorOptions(major, selectedId) {
  if (!major) return '<option value="">—</option>';
  return categories.filter(c => c.major === major).map(c => `<option value="${c.id}" ${c.id === selectedId ? 'selected' : ''}>${esc(c.minor)}</option>`).join('');
}
function syncCatMinor(prefix) {
  const major = document.getElementById(prefix + '-major').value;
  const minor = document.getElementById(prefix);
  minor.innerHTML = catMinorOptions(major);
  minor.disabled = !major;
  minor.dispatchEvent(new Event('change', { bubbles: true }));
}
function catPickerValue(prefix) { return document.getElementById(prefix).value || null; }

/* ── 明細の編集・追加 ──
   一覧の行をクリックすると右に編集パネルを開く。直した項目は edited_fields に記録し、
   CSV を取り込み直しても上書きしない。「明細を追加」は現金払いなどを手で足す（source=manual）。 */
let editing = null; // { t: 明細（新規なら null） }
function openEditor(id) {
  ruleEditing = null;
  const t = id ? txs.find(x => x.id === id) : null;
  if (id && !t) return;
  editing = { t };
  const v = t || { date: defaultNewDate(), content: '', amount: -0, account: '', memo: '', category_id: '', status: 'active', needs_review: false, edited_fields: [], raw: {}, source: 'manual' };
  const raw = v.raw || {};
  const fromImport = t && t.source !== 'manual';
  const accounts = [...new Set(txs.map(x => x.account).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ja'));
  const ef = v.edited_fields || [];
  const mark = f => ef.includes(f) ? ' <span class="tag">修正済</span>' : '';
  document.getElementById('editor').innerHTML = `
    <div class="ed-head"><h2>${t ? '明細の編集' : '明細を追加'}</h2><button class="ghost" onclick="closeEditor()">閉じる</button></div>
    ${t && t.needs_review ? `<p class="ed-note"><span class="tag amber">要確認</span> ${esc(t.review_reason || '')}<br><span class="muted">内容を確かめて「保存」すると、要確認から外れます（何も直さなくても外れます）。</span></p>` : ''}
    ${t && Budget.isFill(t) ? '<p class="muted">「照合」で作った補完行です。照合で作り直すと、ここで直した内容は消えます。</p>' : ''}
    <div class="ed-form">
      <label>内容${mark('content')}<input id="ed-content" value="${esc(v.content)}"></label>
      <div class="row2">
      <label>日付${mark('date')}<input type="date" id="ed-date" value="${esc(v.date)}"></label>
      <label>集計${mark('status')}
        <select id="ed-status" onchange="document.getElementById('ed-transfer-wrap').hidden = this.value !== 'excluded' && !document.getElementById('ed-transfer').value"><option value="active" ${v.status === 'active' ? 'selected' : ''}>集計対象</option><option value="excluded" ${v.status === 'excluded' ? 'selected' : ''}>集計対象外</option></select>
      </label>
      </div>
      <div class="row2">
      <label>金額${mark('amount')}
        <div class="ed-amount">
          <select id="ed-sign"><option value="-1" ${v.amount <= 0 ? 'selected' : ''}>出金</option><option value="1" ${v.amount > 0 ? 'selected' : ''}>入金</option></select>
          <input id="ed-amount" inputmode="numeric" value="${v.amount ? Math.abs(v.amount) : ''}" placeholder="0">
          <span class="muted">円</span>
        </div>
      </label>
      <label>口座${mark('account')}<input id="ed-account" list="ed-accounts" value="${esc(v.account)}"><datalist id="ed-accounts">${accounts.map(a => `<option value="${esc(a)}">`).join('')}</datalist></label>
      </div>
      <label id="ed-transfer-wrap"${v.status === 'excluded' || v.transfer_account ? '' : ' hidden'}>お金の移し先${mark('transfer')}<input id="ed-transfer" list="ed-accounts" value="${esc(v.transfer_account || '')}" placeholder="なし">
        <span class="orig">チャージ・ATM での引き出し・自分の口座どうしの振替のとき、お金が入った口座。主要資産の計算で、移し先の口座に足します。</span></label>
      <label>カテゴリ${mark('category')}${catPicker('ed-cat', v.category_id, true)}</label>
      <label>メモ${mark('memo')}<input id="ed-memo" value="${esc(t && t.memo_checked === false && !v.memo ? (memoSuggestion(t).memo || '') : v.memo)}" ${t && t.memo_checked === false ? `placeholder="メモを入力"` : ''}>${t && t.memo_checked === false && memoSuggestion(t).memo && !v.memo ? '<span class="orig">これまでの傾向からの提案を入れてあります</span>' : ''}</label>
      ${t && t.needs_review ? `<label class="check"><input type="checkbox" id="ed-review"> 要確認のまま残す（あとでもう一度見たいとき）</label>`
        : t && reviewKeep.has(t.id) ? `<label class="check"><input type="checkbox" id="ed-review"> 要確認に戻す（さっきの確認を取り消して、もう一度見たいとき）</label>` : ''}
    </div>
    ${t && t.amount < 0 && !(catById.get(t.category_id) || {}).minor?.includes('立替') ? `
    <details class="ed-split"><summary>立替分を切り出す（みんなの分をまとめて払ったとき）</summary>
      <div class="ed-amount" style="margin-top:8px">
        <input id="ed-split" inputmode="numeric" placeholder="立替分の金額"><span class="muted">円</span>
        <button class="ghost" onclick="splitTatekae()">切り出す</button>
      </div>
      <p class="muted" style="margin-top:6px">この明細は自分の分の金額になり、立替分は「その他／立替払い」の明細として別に入ります。</p>
    </details>` : ''}
    ${t && t.settlement_id ? `<p class="muted" style="margin-top:12px"><span class="tag green">精算済</span> 「${esc((settlements.find(s => s.id === t.settlement_id) || {}).title || '')}」にまとめてあります。</p>` : ''}
    <div class="ed-actions">
      <button class="primary" onclick="saveEditor()">${t && t.needs_review ? '確認済みにして保存' : '保存'}</button>
      <span class="muted">Ctrl+Enter でも保存</span>
      <span style="flex:1"></span>
      ${t && t.source !== 'manual' ? `<button class="ghost" onclick="ruleFromTx()">この内容でルールを作る</button>` : ''}
      ${t && t.source === 'manual' ? `<button class="ghost bad" onclick="deleteEditing()">この明細を削除</button>` : ''}
    </div>
    ${fromImport ? `
      <details class="ed-box"${ef.length ? ' open' : ''}><summary>取り込んだときの値${ef.length ? '（手で直した項目あり）' : ''}</summary>
      <table class="ed-raw" style="margin-top:6px"><tbody>
        <tr><th>日付</th><td>${esc(raw.日付)}</td></tr><tr><th>内容</th><td>${esc(raw.内容)}</td></tr>
        <tr><th>金額</th><td>${raw.金額 != null ? yen(raw.金額) : ''}</td></tr><tr><th>口座</th><td>${esc(raw.保有金融機関)}</td></tr>
        <tr><th>カテゴリ</th><td>${esc(raw.大項目)}／${esc(raw.中項目)}</td></tr><tr><th>メモ</th><td>${esc(raw.メモ)}</td></tr>
        <tr><th>出どころ</th><td>${esc(SOURCE_LABEL[t.source] || t.source)}${raw.銀行 ? '（' + esc(raw.銀行) + '）' : ''}${raw.シート ? '（シート ' + esc(raw.シート) + '）' : ''}</td></tr>
      </tbody></table>
      ${ef.length ? `<button class="ghost" style="margin-top:8px" onclick="revertEditing()">取り込んだときの値に戻す（カテゴリも自動に戻す）</button>` : ''}</details>` : ''}
  `;
  document.getElementById('editor').classList.add('show');
  document.getElementById('editor-back').classList.add('show');
  if (!isTouch()) { const f = document.getElementById(t ? 'ed-amount' : 'ed-content'); f.focus(); if (t) f.select(); }
}
function newId() {
  if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
  return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12);
}
function defaultNewDate() {
  const today = new Date(), p = n => String(n).padStart(2, '0');
  const iso = `${today.getFullYear()}-${p(today.getMonth() + 1)}-${p(today.getDate())}`;
  // 一覧で月を絞っているなら、その月の中の日付にする
  if (filters.month && filters.month !== 'all' && Budget.yymmOf(iso) !== filters.month) return `20${filters.month.slice(0, 2)}-${filters.month.slice(2)}-01`;
  return iso;
}
function closeEditor() {
  editing = null; ruleEditing = null;
  document.getElementById('editor').classList.remove('show');
  document.getElementById('editor-back').classList.remove('show');
}
function readEditor() {
  const n = Number(String(document.getElementById('ed-amount').value).replace(/[,，¥円\s]/g, ''));
  return {
    date: document.getElementById('ed-date').value,
    content: document.getElementById('ed-content').value.trim(),
    amount: Number.isFinite(n) ? Math.round(Math.abs(n)) * Number(document.getElementById('ed-sign').value) : NaN,
    account: document.getElementById('ed-account').value.trim(),
    category_id: catPickerValue('ed-cat'),
    memo: document.getElementById('ed-memo').value.trim(),
    status: document.getElementById('ed-status').value,
    transfer_account: document.getElementById('ed-transfer').value.trim() || null,
    review: document.getElementById('ed-review') ? document.getElementById('ed-review').checked : null,
  };
}
async function saveEditor() {
  if (!editing) return;
  const v = readEditor();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v.date)) { toast('日付を入れてください'); return; }
  if (!Number.isFinite(v.amount) || v.amount === 0) { toast('金額を入れてください'); return; }
  const t = editing.t;
  try {
    if (!t) {
      const row = {
        user_id: uid, mf_id: 'manual:' + newId(), source: 'manual', raw: { 手入力: true },
        date: v.date, content: v.content, amount: v.amount, account: v.account, memo: v.memo,
        category_id: v.category_id, status: v.status, exclude_reason: v.status === 'excluded' ? 'manual' : null,
        transfer_account: v.transfer_account, needs_review: false, review_reason: null, memo_checked: true, edited_fields: [],
      };
      const { data, error } = await sb.from('budget_transactions').insert(row).select().single();
      if (error) throw error;
      txs.push(data);
      txs.sort((a, b) => a.date < b.date ? 1 : a.date > b.date ? -1 : 0);
      toast('明細を追加しました');
    } else {
      const patch = {}, touched = [];
      for (const f of ['date', 'content', 'amount', 'account', 'memo']) if (v[f] !== t[f]) { patch[f] = v[f]; touched.push(f); }
      if (v.category_id !== (t.category_id || null)) { patch.category_id = v.category_id; touched.push('category'); }
      if (v.transfer_account !== (t.transfer_account || null)) { patch.transfer_account = v.transfer_account; touched.push('transfer'); }
      if (v.status !== t.status) { patch.status = v.status; patch.exclude_reason = v.status === 'excluded' ? 'manual' : null; touched.push('status'); }
      // 要確認の明細は、保存したら確認済みにする（「要確認のまま残す」に印を付けたときだけ残す）
      if (t.needs_review && v.review !== true) { patch.needs_review = false; patch.review_reason = null; touched.push('review'); }
      if (!t.needs_review && v.review === true) { patch.needs_review = true; patch.review_reason = '手で要確認に戻した'; touched.push('review'); }
      if (patch.memo !== undefined || (t.memo_checked === false && v.memo)) patch.memo_checked = true;
      const ef = [...new Set([...(t.edited_fields || []), ...touched])].sort();
      // 内容やメモを変えたら、カテゴリを手で決めていない明細はルールで付け直す（メモで決まるルールがあるため）
      if (t.source !== 'manual' && (patch.content !== undefined || patch.memo !== undefined) && !ef.includes('category') && !ef.includes('status')) {
        const c = Budget.classify({ ...t, ...patch, raw: t.raw }, rules, catIndex);
        if (c.category_id !== t.category_id) patch.category_id = c.category_id;
      }
      if (!Object.keys(patch).length) { closeEditor(); return; }
      patch.edited_fields = ef;
      const { error } = await sb.from('budget_transactions').update(patch).eq('id', t.id);
      if (error) throw error;
      Object.assign(t, patch);
      toast('保存しました');
    }
    memoIndex = null;
    closeEditor();
    refreshFilterOptions();
    renderAll();
  } catch (e) {
    toast('保存に失敗しました: ' + (e.message || e));
  }
}
async function deleteEditing() {
  const t = editing && editing.t;
  if (!t || t.source !== 'manual') return;
  if (!confirm(`「${t.content || '（内容なし）'} ${yen(t.amount)}」を削除します。よろしいですか？`)) return;
  const { error } = await sb.from('budget_transactions').delete().eq('id', t.id);
  if (error) { toast('削除に失敗しました: ' + error.message); return; }
  txs = txs.filter(x => x.id !== t.id);
  closeEditor(); renderAll();
  toast('削除しました');
}
async function revertEditing() {
  const t = editing && editing.t;
  if (!t || t.source === 'manual') return;
  const raw = t.raw || {};
  const base = { date: Budget.parseDate(raw.日付) || t.date, content: raw.内容 ?? t.content, amount: raw.金額 ?? t.amount, account: raw.保有金融機関 ?? t.account, memo: raw.メモ ?? '' };
  const c = Budget.classify({ ...t, ...base }, rules, catIndex);
  const patch = { ...base, category_id: c.category_id, status: c.status, exclude_reason: c.exclude_reason,
    needs_review: c.needs_review, review_reason: c.review_reason, edited_fields: [], memo_checked: !!base.memo || t.memo_checked !== false };
  const { error } = await sb.from('budget_transactions').update(patch).eq('id', t.id);
  if (error) { toast('保存に失敗しました: ' + error.message); return; }
  Object.assign(t, patch);
  memoIndex = null;
  closeEditor(); renderAll();
  toast('取り込んだときの値に戻しました');
}
document.addEventListener('keydown', e => {
  if (ruleEditing && e.key === 'Escape') { closeEditor(); return; }
  if (!editing) return;
  if (e.key === 'Escape') closeEditor();
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); saveEditor(); }
});

/* ── 立替精算 ──
   立替払いと戻ってきたお金を「精算」にまとめる。まとめていないものが未精算で、
   その差が「まだ戻ってきていないお金（未回収）」。 */
let settlements = [];
const settleSel = new Set();
function settleRowHtml(t, opts = {}) {
  return `<tr data-id="${t.id}" class="${opts.cls || ''}">
    ${opts.check ? `<td><input type="checkbox" ${settleSel.has(t.id) ? 'checked' : ''} onchange="toggleSettleSel('${t.id}', this.checked)"></td>` : ''}
    <td class="num" style="text-align:left">${esc(t.date)}</td>
    <td class="content">${esc(t.content)}${t.memo ? `<div class="orig">${esc(t.memo)}</div>` : ''}</td>
    <td class="num ${t.amount > 0 ? 'pos' : ''}">${yen(t.amount)}</td>
  </tr>`;
}
function renderSettle() {
  const { outs, backs } = Budget.tatekaeLists(txs, catById);
  const sumOut = outs.reduce((s, t) => s - t.amount, 0), sumBack = backs.reduce((s, t) => s + t.amount, 0);
  const diff = sumOut - sumBack;
  document.getElementById('settle-summary').innerHTML = `
    <div class="kpi"><div class="lbl">未精算の立替払い</div><div class="val">${yen(sumOut)}</div><div class="sub">${fmt(outs.length)} 件</div></div>
    <div class="kpi"><div class="lbl">未精算の戻り</div><div class="val">${yen(sumBack)}</div><div class="sub">${fmt(backs.length)} 件</div></div>
    <div class="kpi"><div class="lbl">${diff >= 0 ? 'まだ戻っていないお金（差）' : '戻りのほうが多い（差）'}</div><div class="val">${yen(Math.abs(diff))}</div>
      <div class="sub">立替払い − 戻り</div></div>`;

  // 自動の組み合わせ候補
  const sugg = Budget.suggestSettlements(outs, backs);
  document.getElementById('settle-suggest').innerHTML = sugg.length ? `
    <div class="card-head"><h2>組み合わせの候補（${fmt(sugg.length)} 件）</h2>
      <span class="muted">戻り1件と、合計がちょうど同じになる立替払いの組み合わせです。</span>
      <button class="ghost" onclick="settleAllSuggestions()">候補をすべて精算する</button></div>
    ${sugg.map((g, i) => `<div class="settle-pair">
      <table><tbody>${settleRowHtml(g.back)}${g.outs.map(o => settleRowHtml(o)).join('')}</tbody></table>
      <div><button class="ghost" onclick="settleSuggestion(${i})">この組み合わせで精算</button></div>
    </div>`).join('')}` : `<div class="card-head"><h2>組み合わせの候補</h2><span class="muted">合計がちょうど合う組み合わせは見つかりませんでした。下で手で選んでまとめられます。</span></div>`;
  renderSettle.sugg = sugg;

  // 手で選ぶ
  for (const id of [...settleSel]) if (!outs.some(t => t.id === id) && !backs.some(t => t.id === id)) settleSel.delete(id);
  const table = (rows, empty) => rows.length ? `<div class="scroll"><table><tbody>${rows.slice().reverse().map(t => settleRowHtml(t, { check: true })).join('')}</tbody></table></div>` : `<p class="muted">${empty}</p>`;
  document.getElementById('settle-outs').innerHTML = table(outs, '未精算の立替払いはありません。');
  document.getElementById('settle-backs').innerHTML = table(backs, '未精算の戻りはありません。');
  updateSettleBar();

  // 精算の履歴
  const rowsBy = new Map();
  for (const t of txs) if (t.settlement_id) { if (!rowsBy.has(t.settlement_id)) rowsBy.set(t.settlement_id, []); rowsBy.get(t.settlement_id).push(t); }
  const hist = settlements.slice().sort((a, b) => a.created_at < b.created_at ? 1 : -1);
  document.getElementById('settle-history').innerHTML = hist.length ? hist.map(s => {
    const rows = (rowsBy.get(s.id) || []).sort((a, b) => a.date < b.date ? -1 : 1);
    const tot = Budget.settlementTotals(rows, catById);
    const span = rows.length ? `${rows[0].date.slice(0, 7)}${rows[rows.length - 1].date.slice(0, 7) !== rows[0].date.slice(0, 7) ? '〜' + rows[rows.length - 1].date.slice(0, 7) : ''}` : '';
    return `<details><summary><span class="m" style="width:auto">${esc(span)}</span><b style="font-weight:500">${esc(s.title)}</b>
        <span class="muted">${fmt(rows.length)} 件　立替 ${yen(tot.out)}　戻り ${yen(tot.back)}　差 <span class="${tot.diff ? 'warn' : 'ok'}">${diffText(tot.diff)}</span></span></summary>
      ${s.note ? `<p class="muted">${esc(s.note)}</p>` : ''}
      <table><tbody>${rows.map(t => settleRowHtml(t)).join('')}</tbody></table>
      <div style="margin:6px 0 12px"><button class="ghost" onclick="undoSettlement('${s.id}')">この精算を解除する</button></div>
    </details>`;
  }).join('') : '<p class="muted">まだ精算はありません。</p>';
}
function diffText(d) { return d === 0 ? 'なし' : d > 0 ? `戻りが ${yen(d)} 多い` : `戻りが ${yen(-d)} 足りない`; }
function toggleSettleSel(id, on) { on ? settleSel.add(id) : settleSel.delete(id); updateSettleBar(); }
function updateSettleBar() {
  const rows = txs.filter(t => settleSel.has(t.id));
  const tot = Budget.settlementTotals(rows, catById);
  const bar = document.getElementById('settle-bar');
  bar.classList.toggle('show', rows.length > 0);
  document.getElementById('settle-bar-text').innerHTML = `${fmt(rows.length)} 件を選択　立替 <b>${yen(tot.out)}</b>　戻り <b>${yen(tot.back)}</b>　差 <b class="${tot.diff ? 'warn' : 'ok'}">${diffText(tot.diff)}</b>`;
}
async function createSettlement(rows, title, note = '') {
  const { data, error } = await sb.from('budget_settlements').insert({ user_id: uid, title, note, closed: true }).select().single();
  if (error) throw error;
  for (const part of chunk(rows.map(t => t.id), 200)) {
    const { error: e2 } = await sb.from('budget_transactions').update({ settlement_id: data.id }).in('id', part);
    if (e2) throw e2;
  }
  settlements.push(data);
  rows.forEach(t => { t.settlement_id = data.id; });
  return data;
}
function defaultSettleTitle(rows) {
  const back = rows.find(t => t.amount > 0) || rows[0];
  return (back.memo || back.content || '精算').slice(0, 40);
}
async function settleSuggestion(i) {
  const g = renderSettle.sugg[i];
  try {
    await createSettlement([g.back, ...g.outs], defaultSettleTitle([g.back]));
    toast('精算しました'); renderSettle();
  } catch (e) { toast('保存に失敗しました: ' + (e.message || e)); }
}
async function settleAllSuggestions() {
  const sugg = renderSettle.sugg || [];
  try {
    for (const g of sugg) await createSettlement([g.back, ...g.outs], defaultSettleTitle([g.back]));
    toast(`${fmt(sugg.length)} 件の組み合わせを精算しました`); renderSettle();
  } catch (e) { toast('保存に失敗しました: ' + (e.message || e)); renderSettle(); }
}
async function settleSelected() {
  const rows = txs.filter(t => settleSel.has(t.id));
  if (!rows.length) return;
  const tot = Budget.settlementTotals(rows, catById);
  const title = document.getElementById('settle-title').value.trim() || defaultSettleTitle(rows);
  const note = tot.diff ? `${diffText(tot.diff)}まま精算` : '';
  try {
    await createSettlement(rows, title, note);
    settleSel.clear(); document.getElementById('settle-title').value = '';
    toast('精算しました'); renderSettle();
  } catch (e) { toast('保存に失敗しました: ' + (e.message || e)); }
}
async function settleBefore() {
  const d = document.getElementById('settle-before').value;
  if (!d) { toast('日付を選んでください'); return; }
  const { outs, backs } = Budget.tatekaeLists(txs, catById);
  const rows = [...outs, ...backs].filter(t => t.date <= d);
  if (!rows.length) { toast('その日までの未精算はありません'); return; }
  const tot = Budget.settlementTotals(rows, catById);
  if (!confirm(`${d} までの未精算 ${rows.length} 件（立替 ${yen(tot.out)}・戻り ${yen(tot.back)}）を、まとめて精算済みにします。`)) return;
  try {
    await createSettlement(rows, `過去分（〜${d}）`, `過去分をまとめて精算済みにしたもの（${diffText(tot.diff)}）`);
    toast('精算済みにしました'); renderSettle();
  } catch (e) { toast('保存に失敗しました: ' + (e.message || e)); }
}
async function undoSettlement(id) {
  if (!confirm('この精算を解除して、明細を未精算に戻します。')) return;
  const { error } = await sb.from('budget_transactions').update({ settlement_id: null }).eq('settlement_id', id);
  if (error) { toast('解除に失敗しました: ' + error.message); return; }
  const { error: e2 } = await sb.from('budget_settlements').delete().eq('id', id);
  if (e2) { toast('解除に失敗しました: ' + e2.message); return; }
  txs.forEach(t => { if (t.settlement_id === id) t.settlement_id = null; });
  settlements = settlements.filter(s => s.id !== id);
  toast('精算を解除しました'); renderSettle();
}

/* 立替を含む支払い（みんなの分をまとめて払ったなど）から、立替分を別の明細として切り出す。
   元の明細は自分の分の金額になり（手で直した金額として残る）、立替分は「その他／立替払い」の手入力明細になる。 */
async function splitTatekae() {
  const t = editing && editing.t;
  if (!t || t.amount >= 0) return;
  const v = Math.round(Math.abs(Number(String(document.getElementById('ed-split').value).replace(/[,，¥円\s]/g, ''))));
  if (!v || v >= -t.amount) { toast(`立替分は 1〜${fmt(-t.amount - 1)} 円で入れてください`); return; }
  const cat = categories.find(c => c.minor === '立替払い');
  if (!cat) { toast('カテゴリ「立替払い」が見つかりません'); return; }
  try {
    const row = {
      user_id: uid, mf_id: 'manual:' + newId(), source: 'manual', raw: { 手入力: true, 切り出し元: t.mf_id },
      date: t.date, content: t.content, amount: -v, account: t.account, memo: t.memo ? `${t.memo}（立替分）` : '立替分',
      category_id: cat.id, status: 'active', exclude_reason: null, needs_review: false, review_reason: null, memo_checked: true, edited_fields: [],
    };
    const { data, error } = await sb.from('budget_transactions').insert(row).select().single();
    if (error) throw error;
    const ef = [...new Set([...(t.edited_fields || []), 'amount'])].sort();
    const patch = { amount: t.amount + v, edited_fields: ef };
    const { error: e2 } = await sb.from('budget_transactions').update(patch).eq('id', t.id);
    if (e2) throw e2;
    Object.assign(t, patch);
    txs.push(data);
    toast(`立替分 ${yen(v)} を切り出しました（自分の分 ${yen(-t.amount)}）`);
    closeEditor(); renderAll();
  } catch (e) { toast('保存に失敗しました: ' + (e.message || e)); }
}

/* ── 選択と一括操作 ── */
function toggleOne(id, on) { on ? selected.add(id) : selected.delete(id); updateBulkbar(); }
function toggleAll(on) {
  const ids = filteredTxs().slice(0, shownLimit).map(t => t.id);
  ids.forEach(id => on ? selected.add(id) : selected.delete(id));
  renderList();
}
function clearSelection(render = true) {
  selected.clear();
  const ca = document.getElementById('check-all'); if (ca) ca.checked = false;
  if (render) renderList();
}
function updateBulkbar() {
  document.getElementById('bulkbar').classList.toggle('show', selected.size > 0);
  document.getElementById('bulk-count').textContent = `${selected.size} 件を選択中`;
}

/* 同じ変更を複数の明細に当てる。edited_fields（手で直した項目）は行ごとに違いうるので、
   変更後の edited_fields が同じ行どうしをまとめて更新する。 */
async function applyPatch(ids, patch, fieldsTouched) {
  const groups = new Map();
  for (const id of ids) {
    const t = txs.find(x => x.id === id);
    if (!t) continue;
    const ef = [...new Set([...(t.edited_fields || []), ...fieldsTouched])].sort();
    const key = JSON.stringify(ef);
    if (!groups.has(key)) groups.set(key, { ef, ids: [] });
    groups.get(key).ids.push(id);
  }
  for (const { ef, ids: gids } of groups.values()) {
    for (const part of chunk(gids, 200)) {
      const { error } = await sb.from('budget_transactions').update({ ...patch, edited_fields: ef }).in('id', part);
      if (error) { toast('保存に失敗しました: ' + error.message); throw error; }
      for (const id of part) Object.assign(txs.find(x => x.id === id), patch, { edited_fields: ef });
    }
  }
}
async function bulkSetCategory() {
  const catId = catPickerValue('bulk-cat');
  if (!catId) return;
  const ids = [...selected];
  await applyPatch(ids, { category_id: catId, needs_review: false, review_reason: null }, ['category', 'review']);
  toast(`${ids.length} 件のカテゴリを「${catLabel(catById.get(catId))}」にしました`);
  clearSelection(false); renderAll();
}
async function bulkResolve() {
  const ids = [...selected];
  await applyPatch(ids, { needs_review: false, review_reason: null }, ['review']);
  toast(`${ids.length} 件を確認済みにしました`);
  clearSelection(false); renderAll();
}
async function bulkStatus(status) {
  const ids = [...selected];
  const patch = status === 'excluded' ? { status, exclude_reason: 'manual' } : { status, exclude_reason: null };
  // 手で集計の扱いを決めた＝確認したので、要確認も外す
  const anyReview = ids.some(id => (txs.find(x => x.id === id) || {}).needs_review);
  if (anyReview) Object.assign(patch, { needs_review: false, review_reason: null });
  await applyPatch(ids, patch, anyReview ? ['status', 'review'] : ['status']);
  toast(`${ids.length} 件を${status === 'excluded' ? '集計から外しました' : '集計に戻しました'}`);
  clearSelection(false); renderAll();
}
