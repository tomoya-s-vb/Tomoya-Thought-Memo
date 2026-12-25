/* 取り込み（Excel・MF の CSV・au PAY）・メモ確認・照合 */
/* ── 過去分（Excel）の取り込み ── */
const sheetToRows = s => XLSX.utils.sheet_to_json(s, { header: 1, raw: true, defval: '' });

/* ── メモ確認 ──
   CSV から取り込んだメモ空欄の明細に、これまでの傾向からメモを提案する。
   入力欄には提案が入っている。そのまま Enter（または「承認」）で承認、書き換えて Enter で修正。
   候補のボタンを押すと、そのメモで保存する。保存すると次の行へ移る。 */
let memoIndex = null;
const LEVEL_TAG = { high: ['確度 高', 'tag green'], mid: ['確度 中', 'tag'], low: ['確度 低', 'tag'] };
function memoSuggestion(t) {
  if (!memoIndex) memoIndex = Budget.buildMemoIndex(txs);
  return Budget.suggestMemo(memoIndex, t);
}
function uncheckedMemoTxs() {
  return txs.filter(t => t.memo_checked === false).sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : (a.id < b.id ? -1 : 1));
}
function updateMemoBadge() {
  // 要確認のバッジ（内容の確認＋メモ未確認）
  const n = txs.filter(needsCheck).length;
  const b = document.getElementById('review-badge');
  b.hidden = !n; b.textContent = n;
}
async function saveMemoRow(tr, value) {
  if (tr.classList.contains('memo-done') || tr.classList.contains('saving')) return;
  const t = txs.find(x => x.id === tr.dataset.id);
  const memo = value.trim();
  tr.classList.add('saving');
  try {
    await saveMemos([{ t, memo }]);
  } catch (e) { tr.classList.remove('saving'); return; }
  tr.classList.remove('saving'); tr.classList.add('memo-done');
  if (!needsCheck(t)) {
    tr.classList.add('done');
    tr.lastElementChild.insertAdjacentHTML('afterbegin', '<span class="tag green">✓ 確認済み</span> ');
  }
  tr.querySelector('.memo-cell').innerHTML = `${esc(memo)} <span class="ok">✓ 保存</span>`;
  const inputs = [...document.querySelectorAll('#tx-body tr[data-id]:not(.memo-done) .memo-in')];
  const next = inputs.find(i => tr.compareDocumentPosition(i) & Node.DOCUMENT_POSITION_FOLLOWING) || inputs[0];
  if (next) { if (isTouch()) next.closest('tr').scrollIntoView({ block: 'center', behavior: 'smooth' }); else { next.focus(); next.select(); } }
  updateMemoBadge();
}
/* items: [{ t, memo }]。メモを入れて確認済みにする。メモで決まるルール（「メモが立替」など）があるので、
   手で直していない明細はカテゴリも付け直す。 */
async function saveMemos(items) {
  const groups = new Map();
  for (const { t, memo } of items) {
    const ef = [...new Set([...(t.edited_fields || []), 'memo'])].sort();
    const patch = { memo, memo_checked: true, edited_fields: ef };
    const locked = ef.includes('category') || ef.includes('status') || ef.includes('review');
    if (!locked) {
      const c = Budget.classify({ ...t, memo }, rules, catIndex);
      Object.assign(patch, { category_id: c.category_id, status: c.status, exclude_reason: c.exclude_reason });
      if (c.needs_review && !t.needs_review) Object.assign(patch, { needs_review: true, review_reason: c.review_reason });
    }
    const key = JSON.stringify(patch);
    if (!groups.has(key)) groups.set(key, { patch, ts: [] });
    groups.get(key).ts.push(t);
  }
  for (const { patch, ts } of groups.values()) {
    for (const part of chunk(ts, 200)) {
      const { error } = await sb.from('budget_transactions').update(patch).in('id', part.map(t => t.id));
      if (error) { toast('保存に失敗しました: ' + error.message); throw error; }
      for (const t of part) Object.assign(t, patch);
    }
  }
  memoIndex = null; // 新しいメモも次の提案に使う
}
async function approveMemoSuggestions(onlyHigh) {
  const items = [];
  for (const t of uncheckedMemoTxs()) {
    const tr = document.querySelector(`#tx-body tr[data-id="${t.id}"]`);
    if (!tr || !tr.querySelector('.memo-in')) continue; // 画面に出ていない行は触らない
    const input = tr && tr.querySelector('.memo-in');
    const s = memoSuggestion(t);
    if (!s.memo || (onlyHigh && s.level !== 'high')) continue;
    if (input && input.value.trim() !== s.memo) continue; // 書きかけの行は触らない
    items.push({ t, memo: s.memo });
  }
  if (!items.length) return;
  await saveMemos(items);
  toast(`${fmt(items.length)} 件の提案を保存しました`);
  renderAll();
}

/* ── 自動取得の受け口（au PAY の利用通知メール） ──
   Gmail のスクリプトが budget_inbox にメール本文を送ってくる。アプリを開いたときにまだの分を読み、
   過去の同じお店の記録からカテゴリを付けて明細にする（決めきれないものもメモの確認も「要確認」へ）。 */
let inboxBusy = false, inboxCheckedAt = 0;
async function processInbox() {
  if (inboxBusy) return;
  inboxBusy = true; inboxCheckedAt = Date.now();
  try {
    const { data: items, error } = await sb.from('budget_inbox').select('id,ext_id,body,received_at').is('processed_at', null).order('received_at').limit(500);
    if (error) throw error;
    if (!items.length) return;
    await ensureFullData(); // 同じお店の過去の記録でカテゴリを決めるので、全部の明細を待つ
    const plan = Budget.planAuPayInbox(items, txs, rules, catIndex, categories);
    const review = plan.inserts.filter(r => r.needs_review).length;
    if (plan.inserts.length) {
      const dates = plan.inserts.map(r => r.date).sort();
      const { data: imp, error: e1 } = await sb.from('budget_imports').insert({ user_id: uid, kind: 'aupay_mail', filename: 'au PAY の利用通知メール',
        stats: { from: dates[0], to: dates[dates.length - 1], inserted: plan.inserts.length, written: plan.inserts.length, review, skipped_edited: 0 } }).select().single();
      if (e1) throw e1;
      const rows = plan.inserts.map(r => ({
        user_id: uid, mf_id: r.mf_id, source: 'aupay_mail', import_id: imp.id, raw: r.raw,
        date: r.date, content: r.content, amount: r.amount, account: r.account, memo: '',
        category_id: r.category_id, status: r.status, exclude_reason: r.exclude_reason,
        needs_review: r.needs_review, review_reason: r.review_reason, memo_checked: r.memo_checked,
      }));
      // 2台で同時に開いても二重にならないよう、同じ明細はそのまま（上書きしない）
      for (const part of chunk(rows, 500)) {
        const { error: e2 } = await sb.from('budget_transactions').upsert(part, { onConflict: 'user_id,mf_id', ignoreDuplicates: true });
        if (e2) throw e2;
      }
    }
    const now = new Date().toISOString();
    const byResult = new Map();
    for (const d of plan.done) { if (!byResult.has(d.result)) byResult.set(d.result, []); byResult.get(d.result).push(d.id); }
    for (const [result, ids] of byResult) for (const part of chunk(ids, 200)) {
      const { error: e3 } = await sb.from('budget_inbox').update({ processed_at: now, result }).in('id', part);
      if (e3) throw e3;
    }
    if (plan.inserts.length) {
      await loadAll();
      toast(`au PAY のメールから ${fmt(plan.inserts.length)} 件を明細にしました${review ? `（要確認 ${fmt(review)} 件）` : ''}`);
    }
  } catch (e) {
    console.error('inbox', e);
    toast('au PAY のメールを取り込めませんでした: ' + (e.message || e));
  } finally { inboxBusy = false; }
}
// 開いたままのアプリに戻ってきたときも、新しく届いた分を取り込む（1分に1回まで）
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && uid && Date.now() - inboxCheckedAt > 60000) processInbox().then(() => { if (view === 'import') renderAuPayBox(); });
});

// クイック入力の「← ホーム」で戻ってきたとき、前の画面がそのまま出る（ブラウザが覚えている）ことがある。
// その間にクイック入力で保存・取り消しをしていたら、明細を読み直す
window.addEventListener('pageshow', e => {
  if (!e.persisted || !uid) return;
  let t = 0;
  try { t = Number(localStorage.getItem('budgetQuickSavedAt') || 0); } catch (_) {}
  if (t > loadedAt) loadAll().catch(err => toast('読み込みに失敗しました: ' + (err.message || err)));
});

/* 連携の状態と、Gmail に置くスクリプト（鍵入り）を出す */
let newIngestToken = null; // 作った直後だけ持つ（保存はハッシュだけ）
async function renderAuPayBox() {
  const box = document.getElementById('aupay-box');
  try {
    const [{ data: toks, error: e1 }, { data: recent, error: e2 }, { count: pending, error: e3 }] = await Promise.all([
      sb.from('budget_ingest_tokens').select('id,label,created_at,last_used_at').order('created_at', { ascending: false }),
      sb.from('budget_inbox').select('id,received_at,subject,result,processed_at').order('received_at', { ascending: false }).limit(8),
      sb.from('budget_inbox').select('id', { count: 'exact', head: true }).is('processed_at', null),
    ]);
    if (e1 || e2 || e3) throw (e1 || e2 || e3);
    const when = v => v ? new Date(v).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';
    let script = '';
    if (newIngestToken) {
      const res = await fetch('gas/aupay-mail.gs', { cache: 'no-store' });
      script = (await res.text()).replace('__TOKEN__', newIngestToken);
    }
    box.innerHTML = `
      <p>au PAY を使うたびに届く利用通知メール（Gmail）を、自動で明細にします。Gmail に小さなスクリプトを置くと週に 1 回（月曜の朝）メールをまとめて送ってきて、そのあとこのアプリを開いたときに明細になります。すぐ取り込みたいときは、スクリプトの画面で「sendAuPayMails」を実行してください。
        カテゴリは同じお店の過去の記録から付け、決めきれないものとメモの確認は「要確認」に並びます。</p>
      ${toks.length ? `<table style="max-width:640px;margin-top:10px"><thead><tr><th>連携用の鍵</th><th>作った日</th><th>最後に届いた</th><th></th></tr></thead><tbody>
        ${toks.map(t => `<tr><td>${esc(t.label || '鍵')}</td><td>${esc(when(t.created_at))}</td><td>${t.last_used_at ? esc(when(t.last_used_at)) : '<span class="warn">まだ届いていません</span>'}</td>
          <td><button class="ghost" onclick="deleteIngestToken('${t.id}')">消す</button></td></tr>`).join('')}</tbody></table>` : ''}
      ${newIngestToken ? `
        <div class="aupay-steps">
          <p class="ok" style="margin-top:12px">鍵を作りました。下のスクリプトには鍵が入っています。この画面を閉じると、もう表示できません（そのときは鍵を作り直してください）。</p>
          <ol>
            <li><a href="https://script.google.com/home/projects/create" target="_blank" rel="noopener">Google Apps Script で新しいプロジェクトを作る</a>（au PAY のメールを受け取っている Google アカウントで）</li>
            <li>最初からある中身を消して、下のスクリプトを全部貼り付け、保存する</li>
            <li>上の関数の選択で <b>setup</b> を選んで「実行」する。Gmail を読む許可を求められたら許可する
              （「このアプリは Google で確認されていません」と出たら「詳細」→「（安全ではないページ）に移動」。自分で作ったスクリプトなので大丈夫です）</li>
            <li>このアプリを開き直すと、直近 60 日分の au PAY のメールが明細になります（MF から取り込み済みのものは読み飛ばします）</li>
          </ol>
          <div style="display:flex;gap:8px;margin:8px 0"><button class="primary" onclick="copyGasScript()">スクリプトをコピー</button><span class="muted" id="gas-copied"></span></div>
          <textarea id="gas-script" readonly spellcheck="false" style="width:100%;height:220px;font-family:var(--mono);font-size:11px">${esc(script)}</textarea>
        </div>` : `<div style="margin-top:12px"><button class="${toks.length ? 'ghost' : 'primary'}" onclick="createIngestToken()">${toks.length ? '鍵を作り直す（スクリプトをもう一度出す）' : '連携を始める（鍵とスクリプトを作る）'}</button></div>`}
      <h3 style="margin-top:16px">最近届いたメール${pending ? `（未処理 ${fmt(pending)} 件）` : ''}</h3>
      ${recent.length ? `<table style="max-width:640px"><tbody>${recent.map(r => `<tr><td style="white-space:nowrap">${esc(when(r.received_at))}</td><td>${esc(r.result || '未処理')}</td></tr>`).join('')}</tbody></table>`
        : '<p>まだ届いていません。</p>'}
      ${pending ? `<button class="ghost" style="margin-top:8px" onclick="processInbox().then(renderAll)">いま取り込む</button>` : ''}`;
  } catch (e) {
    box.innerHTML = `<span class="bad">連携の状態を読めませんでした: ${esc(e.message || e)}</span>`;
  }
}
async function sha256Hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}
async function createIngestToken() {
  const { data: old } = await sb.from('budget_ingest_tokens').select('id');
  if (old && old.length && !confirm('新しい鍵を作ると、今の鍵は使えなくなります。Gmail のスクリプトの TOKEN も新しいものに貼り替えてください。よろしいですか？')) return;
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const token = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const { error } = await sb.from('budget_ingest_tokens').insert({ user_id: uid, label: 'Gmail（au PAY）', token_hash: await sha256Hex(token) });
  if (error) { toast('鍵を作れませんでした: ' + error.message); return; }
  if (old && old.length) await sb.from('budget_ingest_tokens').delete().in('id', old.map(t => t.id));
  newIngestToken = token;
  renderAuPayBox();
}
async function deleteIngestToken(id) {
  if (!confirm('この鍵を消すと、Gmail のスクリプトからは送れなくなります。よろしいですか？')) return;
  const { error } = await sb.from('budget_ingest_tokens').delete().eq('id', id);
  if (error) { toast('消せませんでした: ' + error.message); return; }
  newIngestToken = null;
  renderAuPayBox();
}
async function copyGasScript() {
  const ta = document.getElementById('gas-script');
  try { await navigator.clipboard.writeText(ta.value); } catch (e) { ta.select(); document.execCommand('copy'); }
  document.getElementById('gas-copied').textContent = 'コピーしました';
}

/* ── MF の CSV 取り込み（毎月） ──
   ファイルを選ぶと、既にある明細と ID で突き合わせた結果を見せる。「取り込む」を押すまで保存しない。 */
let pendingCsv = null;
async function onCsvChosen(fileList) {
  const box = document.getElementById('csv-preview');
  pendingCsv = null;
  const files = [...(fileList || [])];
  if (!files.length) { box.innerHTML = ''; return; }
  box.innerHTML = '<p class="muted" style="margin-top:12px">読み込み中…</p>';
  try {
    await ensureFullData(); // 過去の記録と突き合わせるので、全部の明細を待つ
    const texts = [];
    for (const f of files) texts.push({ name: f.name, text: Budget.decodeCsvBytes(await f.arrayBuffer()) });
    // 銀行の CSV（三菱UFJ）なら、銀行用の取り込みへ
    const banks = texts.map(t => Budget.detectBankCsv(t.text));
    if (banks.some(Boolean)) {
      if (!banks.every(Boolean) || new Set(banks.map(b => b.id)).size > 1) throw new Error('MF の CSV と銀行の CSV（または別の銀行の CSV）は、別々に選んでください。');
      const byId = new Map(), warnings = [];
      for (const t of texts) {
        const p = Budget.parseBankCsv(t.text, t.name);
        for (const r of p.rows) if (!byId.has(r.mf_id)) byId.set(r.mf_id, r); // 期間が重なったファイルの同じ明細は1つに
        warnings.push(...p.warnings);
      }
      const rows = [...byId.values()].sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
      if (!rows.length) throw new Error('明細が1件も読めませんでした。' + (warnings[0] ? '（' + warnings[0] + '）' : ''));
      const plan = Budget.planBankImport(rows, txs, rules, catIndex, categories);
      pendingCsv = { bank: banks[0], files: files.map(f => f.name), parsed: { rows, warnings }, plan };
      renderBankPreview();
      return;
    }
    const parsed = Budget.parseMfCsvFiles(texts);
    if (!parsed.rows.length) throw new Error('明細が1件も読めませんでした。MF からダウンロードした CSV か確かめてください。' + (parsed.warnings[0] ? '（' + parsed.warnings[0] + '）' : ''));
    const plan = Budget.planCsvImport(parsed.rows, txs, rules, catIndex);
    pendingCsv = { files: files.map(f => f.name), parsed, plan };
    renderCsvPreview();
  } catch (e) {
    box.innerHTML = `<p class="bad" style="margin-top:12px">読み込めませんでした: ${esc(e.message || e)}</p>`;
  }
}
function csvTxTable(rows, extra) {
  return `<div class="scroll"><table>
    <thead><tr><th>日付</th><th>内容</th><th class="num">金額</th><th>口座</th><th>${extra.head}</th></tr></thead>
    <tbody>${rows.map(r => `<tr><td style="font-family:var(--mono);white-space:nowrap">${esc(r.date)}</td><td class="content">${esc(r.content)}</td><td class="num">${yen(r.amount)}</td>
      <td>${esc(shortAccount(r.account))}</td><td>${extra.cell(r)}</td></tr>`).join('')}</tbody></table></div>`;
}
const DIFF_LABEL = { 計算対象: '計算対象', 日付: '日付', 内容: '内容', 金額: '金額', 保有金融機関: '口座', 大項目: '大項目', 中項目: '中項目', メモ: 'メモ', 振替: '振替' };
function renderCsvPreview() {
  const { parsed, plan, files } = pendingCsv;
  const ins = plan.inserts;
  const insActive = ins.filter(r => r.status === 'active');
  const insReview = ins.filter(r => r.needs_review);
  const insExcluded = ins.filter(r => r.status === 'excluded');
  const catCell = r => r.status === 'excluded'
    ? `<span class="tag">対象外：${esc(Budget.EXCLUDE_REASONS[r.exclude_reason] || r.exclude_reason || '')}</span>`
    : `${r.category_id ? esc(catLabel(catById.get(r.category_id))) : '<span class="bad">未設定</span>'}${r.needs_review ? ` <span class="tag amber" title="${esc(r.review_reason || '')}">要確認</span>` : ''}`;
  const sorted = ins.slice().sort((a, b) => (b.needs_review - a.needs_review) || (a.status === 'excluded') - (b.status === 'excluded') || (a.date < b.date ? -1 : 1));
  const sumOut = insActive.filter(r => r.amount < 0).reduce((s, r) => s - r.amount, 0);
  const sumIn = insActive.filter(r => r.amount > 0).reduce((s, r) => s + r.amount, 0);
  const nothing = !ins.length && !plan.updates.length && !plan.missing.length;
  document.getElementById('csv-preview').innerHTML = `
    <h3>読み込み結果（まだ保存していません）</h3>
    <div class="summary-line">
      <span>ファイル <b>${files.length}</b> 個</span>
      <span>期間 <b>${esc(plan.from)}〜${esc(plan.to)}</b></span>
      <span>CSV の明細 <b>${fmt(parsed.rows.length)}</b> 件</span>
    </div>
    <table style="max-width:720px;margin-top:6px"><tbody>
      <tr><td>新しく足す明細</td><td class="num"><b>${fmt(ins.length)}</b> 件</td>
        <td class="muted">うち集計対象 ${fmt(insActive.length)} 件（出金 ${yen(sumOut)}・入金 ${yen(sumIn)}）、対象外 ${fmt(insExcluded.length)} 件、要確認 <span class="${insReview.length ? 'warn' : ''}">${fmt(insReview.length)}</span> 件${plan.dupManual ? `（うち手入力と同じかもしれない明細 <span class="warn">${fmt(plan.dupManual)}</span> 件）` : ''}${plan.dupAuto ? `。au PAY のメールから取り込み済みの ${fmt(plan.dupAuto)} 件は、二重にならないよう対象外にします` : ''}</td></tr>
      <tr><td>内容が変わったので更新する明細</td><td class="num"><b>${fmt(plan.updates.length)}</b> 件</td>
        <td class="muted">${plan.keptEdited ? `うち ${fmt(plan.keptEdited)} 件は手で直したカテゴリなどをそのまま残します` : ''}</td></tr>
      <tr><td>取り込み済みで変わらない明細</td><td class="num">${fmt(plan.unchanged)} 件</td><td class="muted">何もしません</td></tr>
      <tr><td>スプレッドシートで手直し済みの明細</td><td class="num">${fmt(plan.keptSheet.length)} 件</td><td class="muted">CSV と違いますが、シートの値を残します</td></tr>
      <tr><td>CSV にない明細</td><td class="num"><span class="${plan.missing.length ? 'warn' : ''}">${fmt(plan.missing.length)}</span> 件</td><td class="muted">消さずに要確認にします</td></tr>
    </tbody></table>
    ${parsed.warnings.length ? `<details><summary class="warn">注意 ${parsed.warnings.length} 件</summary><ul class="warnings">${parsed.warnings.slice(0, 200).map(w => `<li>${esc(w)}</li>`).join('')}</ul></details>` : ''}
    ${ins.length ? `<h3>新しく足す明細</h3>${csvTxTable(sorted, { head: 'カテゴリ・状態', cell: catCell })}` : ''}
    ${plan.updates.length ? `<h3>更新する明細</h3>${csvTxTable(plan.updates.map(u => ({ ...u.tx, ...u.patch, _d: u.diff })), { head: '変わった項目', cell: r => esc(r._d.map(k => DIFF_LABEL[k] || k).join('・')) })}` : ''}
    ${plan.keptSheet.length ? `<h3>スプレッドシートの値を残す明細</h3>${csvTxTable(plan.keptSheet.map(k => ({ ...k.tx, _k: k })), { head: 'CSV との違い', cell: r => esc(r._k.diff.map(k => `${DIFF_LABEL[k] || k}：CSV では ${k === '金額' ? yen(r._k.row.amount) : (r._k.row.raw[k] || '（空）')}`).join('、')) })}` : ''}
    ${plan.missing.length ? `<h3>CSV にない明細（要確認にします）</h3>${csvTxTable(plan.missing, { head: 'カテゴリ', cell: r => esc(catLabel(catById.get(r.category_id))) })}` : ''}
    <div class="progress" id="csv-progress" style="display:none"><div></div></div>
    <div style="margin-top:14px;display:flex;gap:10px;align-items:center">
      <button class="primary" id="csv-go" onclick="commitCsv()" ${nothing ? 'disabled' : ''}>${nothing ? '取り込むものはありません' : 'この内容で取り込む'}</button>
      <span class="muted" id="csv-status"></span>
    </div>`;
}
/* 銀行の CSV の読み込み結果 */
function renderBankPreview() {
  const { parsed, plan, files, bank } = pendingCsv;
  const ins = plan.inserts;
  const insActive = ins.filter(r => r.status === 'active'), insExcluded = ins.filter(r => r.status === 'excluded'), insReview = ins.filter(r => r.needs_review);
  const sumOut = insActive.filter(r => r.amount < 0).reduce((s, r) => s - r.amount, 0);
  const sumIn = insActive.filter(r => r.amount > 0).reduce((s, r) => s + r.amount, 0);
  const diff = plan.already.filter(a => a.amountDiff);
  const catCell = r => (r.status === 'excluded'
    ? `<span class="tag">対象外：${esc(Budget.EXCLUDE_REASONS[r.exclude_reason] || r.exclude_reason || '')}</span>`
    : (r.category_id ? esc(catLabel(catById.get(r.category_id))) : '<span class="bad">未設定</span>'))
    + (r.needs_review ? ` <span class="tag amber" title="${esc(r.review_reason || '')}">要確認</span>` : '')
    + `<div class="orig">${r.builtin ? esc(r.builtin) : r.suggest ? `過去の同じ内容 ${fmt(r.suggest.total)} 件中 ${fmt(r.suggest.n)} 件がこの扱い${r.suggest.sameAmount ? '（同じ金額）' : ''}` : '過去の記録なし'}</div>`;
  const sorted = ins.slice().sort((a, b) => (b.needs_review - a.needs_review) || (a.status === 'excluded') - (b.status === 'excluded') || (a.date < b.date ? -1 : 1));
  const nothing = !ins.length;
  document.getElementById('csv-preview').innerHTML = `
    <h3>読み込み結果：${esc(bank.bank)}（まだ保存していません）</h3>
    <div class="summary-line">
      <span>ファイル <b>${files.length}</b> 個</span>
      <span>期間 <b>${esc(plan.from)}〜${esc(plan.to)}</b></span>
      <span>CSV の明細 <b>${fmt(parsed.rows.length)}</b> 件</span>
    </div>
    <table style="max-width:760px;margin-top:6px"><tbody>
      <tr><td>新しく足す明細</td><td class="num"><b>${fmt(ins.length)}</b> 件</td>
        <td class="muted">うち集計対象 ${fmt(insActive.length)} 件（出金 ${yen(sumOut)}・入金 ${yen(sumIn)}）、対象外 ${fmt(insExcluded.length)} 件（チャージ・口座間の移動など）、要確認 <span class="${insReview.length ? 'warn' : ''}">${fmt(insReview.length)}</span> 件</td></tr>
      <tr><td>記録済みとみなした明細</td><td class="num">${fmt(plan.already.length)} 件</td>
        <td class="muted">MF やスプレッドシートから入っている同じ明細なので、足しません${diff.length ? `（うち金額が違うもの <span class="warn">${fmt(diff.length)}</span> 件。手で直した金額を残します）` : ''}</td></tr>
      <tr><td>この CSV から取り込み済み</td><td class="num">${fmt(plan.imported)} 件</td><td class="muted">何もしません</td></tr>
    </tbody></table>
    ${parsed.warnings.length ? `<details><summary class="warn">注意 ${parsed.warnings.length} 件</summary><ul class="warnings">${parsed.warnings.slice(0, 200).map(w => `<li>${esc(w)}</li>`).join('')}</ul></details>` : ''}
    ${ins.length ? `<h3>新しく足す明細</h3><p class="muted" style="margin:0 0 6px">カテゴリは同じ内容の過去の記録からの提案です。メモは取り込んだあと「要確認」で提案を見ながら入れられます。</p>${csvTxTable(sorted, { head: 'カテゴリ・状態（提案の根拠）', cell: catCell })}` : ''}
    ${diff.length ? `<h3>記録済みで金額が違う明細</h3>${csvTxTable(diff.map(a => ({ ...a.row, _tx: a.tx })), { head: '記録している明細', cell: r => `${yen(r._tx.amount)} ${esc(r._tx.memo || '')}` })}` : ''}
    ${plan.already.length ? `<details><summary class="muted">記録済みとみなした明細（${fmt(plan.already.length)} 件）</summary>${csvTxTable(plan.already.map(a => ({ ...a.row, _tx: a.tx })), { head: '記録している明細', cell: r => `${esc(r._tx.date.slice(5).replace('-', '/'))} ${yen(r._tx.amount)} ${esc(r._tx.memo || '')}` })}</details>` : ''}
    <div class="progress" id="csv-progress" style="display:none"><div></div></div>
    <div style="margin-top:14px;display:flex;gap:10px;align-items:center">
      <button class="primary" id="csv-go" onclick="commitBank()" ${nothing ? 'disabled' : ''}>${nothing ? '足す明細はありません' : 'この内容で取り込む'}</button>
      <span class="muted" id="csv-status"></span>
    </div>`;
}
async function commitBank() {
  if (!pendingCsv || !pendingCsv.bank) return;
  const btn = document.getElementById('csv-go'); btn.disabled = true;
  const status = document.getElementById('csv-status');
  const { plan, files, bank } = pendingCsv;
  try {
    const review = plan.inserts.filter(r => r.needs_review).length;
    const memo = plan.inserts.filter(r => r.memo_checked === false).length;
    const stats = { bank: bank.bank, from: plan.from, to: plan.to, inserted: plan.inserts.length, already: plan.already.length,
      amount_diff: plan.already.filter(a => a.amountDiff).length, imported_before: plan.imported, written: plan.inserts.length, review };
    const { data: imp, error: e1 } = await sb.from('budget_imports').insert({ user_id: uid, kind: 'bank_csv', filename: files.join(', '), stats }).select().single();
    if (e1) throw e1;
    const ins = plan.inserts.map(r => ({
      user_id: uid, mf_id: r.mf_id, source: 'bank_csv', import_id: imp.id, raw: r.raw,
      date: r.date, content: r.content, amount: r.amount, account: r.account, memo: r.memo || '',
      category_id: r.category_id, status: r.status, exclude_reason: r.exclude_reason,
      needs_review: r.needs_review, review_reason: r.review_reason, memo_checked: r.memo_checked !== false,
      transfer_account: r.transfer_account || null,
    }));
    for (const part of chunk(ins, 500)) {
      const { error } = await sb.from('budget_transactions').upsert(part, { onConflict: 'user_id,mf_id', ignoreDuplicates: true });
      if (error) throw error;
    }
    pendingCsv = null;
    document.getElementById('csv-file').value = '';
    document.getElementById('csv-preview').innerHTML =
      `<p class="ok" style="margin-top:12px">取り込みました：新しい明細 ${fmt(stats.inserted)} 件（記録済みで飛ばした明細 ${fmt(stats.already)} 件）。${review + memo ? `「要確認」タブで、カテゴリの確認 ${fmt(review)} 件とメモの入力 ${fmt(memo)} 件をお願いします。` : ''}</p>`;
    toast(`${bank.bank}の CSV を取り込みました（新しい明細 ${fmt(stats.inserted)} 件）`);
    await loadAll();
  } catch (e) {
    status.innerHTML = `<span class="bad">失敗しました: ${esc(e.message || e)}</span>`;
    btn.disabled = false;
  }
}
async function commitCsv() {
  if (!pendingCsv) return;
  const btn = document.getElementById('csv-go'); btn.disabled = true;
  const status = document.getElementById('csv-status');
  const bar = document.getElementById('csv-progress'); bar.style.display = 'block';
  const { plan, files } = pendingCsv;
  try {
    const review = plan.inserts.filter(r => r.needs_review).length + plan.updates.filter(u => u.patch.needs_review).length + plan.missing.length;
    const stats = { from: plan.from, to: plan.to, inserted: plan.inserts.length, updated: plan.updates.length, unchanged: plan.unchanged,
      kept_sheet: plan.keptSheet.length, missing: plan.missing.length,
      written: plan.inserts.length + plan.updates.length, review, skipped_edited: plan.keptSheet.length + plan.keptEdited };
    const { data: imp, error: e1 } = await sb.from('budget_imports').insert({ user_id: uid, kind: 'mf_csv', filename: files.join(', '), stats }).select().single();
    if (e1) throw e1;
    const ins = plan.inserts.map(r => ({
      user_id: uid, mf_id: r.mf_id, source: 'mf_csv', import_id: imp.id, raw: r.raw,
      date: r.date, content: r.content, amount: r.amount, account: r.account, memo: r.memo,
      category_id: r.category_id, status: r.status, exclude_reason: r.exclude_reason,
      needs_review: r.needs_review, review_reason: r.review_reason, memo_checked: r.memo_checked !== false,
    }));
    const steps = Math.max(1, Math.ceil(ins.length / 500) + plan.updates.length + (plan.missing.length ? 1 : 0));
    let done = 0;
    const tick = msg => { done++; status.textContent = msg; bar.firstElementChild.style.width = `${Math.round(done / steps * 100)}%`; };
    for (const part of chunk(ins, 500)) {
      const { error } = await sb.from('budget_transactions').insert(part);
      if (error) throw error;
      tick(`新しい明細を保存中…`);
    }
    for (const u of plan.updates) {
      const { error } = await sb.from('budget_transactions').update({ ...u.patch, import_id: imp.id }).eq('id', u.tx.id);
      if (error) throw error;
      tick(`更新中…`);
    }
    for (const ids of chunk(plan.missing.map(t => t.id), 200)) {
      const { error } = await sb.from('budget_transactions').update({ needs_review: true, review_reason: Budget.REVIEW_MISSING_IN_CSV }).in('id', ids);
      if (error) throw error;
    }
    if (plan.missing.length) tick('');
    status.textContent = '';
    pendingCsv = null;
    document.getElementById('csv-file').value = '';
    document.getElementById('csv-preview').innerHTML =
      `<p class="ok" style="margin-top:12px">取り込みました：新しい明細 ${fmt(stats.inserted)} 件、更新 ${fmt(stats.updated)} 件。${review ? `要確認が ${fmt(review)} 件あります。「要確認」タブで確かめてください。` : ''}</p>`;
    toast(`CSV を取り込みました（新しい明細 ${fmt(stats.inserted)} 件）`);
    await loadAll();
  } catch (e) {
    status.innerHTML = `<span class="bad">失敗しました: ${esc(e.message || e)}</span>`;
    btn.disabled = false;
  }
}

async function onXlsxChosen(file) {
  const box = document.getElementById('xlsx-preview');
  pendingXlsx = null;
  if (!file) { box.innerHTML = ''; return; }
  box.innerHTML = '<p class="muted" style="margin-top:12px">読み込み中…</p>';
  try {
    await Promise.all([ensureXlsx(), ensureFullData()]);
    const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' });
    const parsed = Budget.parseMonthlySheets(wb, sheetToRows);
    const summary = Budget.parseSummarySheet(wb, sheetToRows);
    for (const r of parsed.rows) Object.assign(r, Budget.classify(r, rules, catIndex));
    pendingXlsx = { file: file.name, parsed, summary };
    renderXlsxPreview();
  } catch (e) {
    box.innerHTML = `<p class="bad" style="margin-top:12px">読み込めませんでした: ${esc(e.message || e)}</p>`;
  }
}
function renderXlsxPreview() {
  const { parsed, summary } = pendingXlsx;
  const rows = parsed.rows;
  const existing = new Map(txs.map(t => [t.mf_id, t]));
  const protectedCount = rows.filter(r => { const t = existing.get(r.mf_id); return t && (t.edited_fields || []).length; }).length;
  const bySheet = new Map();
  for (const r of rows) {
    const s = r.raw.シート;
    const o = bySheet.get(s) || bySheet.set(s, { n: 0, ex: 0, rv: 0, nocat: 0 }).get(s);
    o.n++; if (r.status === 'excluded') o.ex++; if (r.needs_review) o.rv++; if (!r.category_id && r.status === 'active') o.nocat++;
  }
  // 元のカテゴリ → 新しいカテゴリの対応（件数順）
  const pairs = new Map();
  for (const r of rows) {
    const from = `${r.raw.大項目 || '（空）'}／${r.raw.中項目 || '（空）'}`;
    const to = r.status === 'excluded' && !r.category_id ? '（集計対象外）' : (r.category_id ? catLabel(catById.get(r.category_id)) : '（未設定）');
    const k = from + '→' + to;
    const o = pairs.get(k) || pairs.set(k, { from, to, n: 0, rv: 0, ex: 0 }).get(k);
    o.n++; if (r.needs_review) o.rv++; if (r.status === 'excluded') o.ex++;
  }
  const pairRows = [...pairs.values()].sort((a, b) => a.from.localeCompare(b.from, 'ja') || b.n - a.n);
  const tot = { n: rows.length, ex: rows.filter(r => r.status === 'excluded').length, rv: rows.filter(r => r.needs_review).length };
  document.getElementById('xlsx-preview').innerHTML = `
    <h3>読み込み結果（まだ保存していません）</h3>
    <div class="summary-line">
      <span>月別シート <b>${parsed.sheets.length}</b> 枚（${esc(parsed.sheets[0] || '')}〜${esc(parsed.sheets[parsed.sheets.length - 1] || '')}）</span>
      <span>明細 <b>${fmt(tot.n)}</b> 件</span><span>集計対象外 <b>${fmt(tot.ex)}</b> 件</span><span>要確認 <b>${fmt(tot.rv)}</b> 件</span>
      <span>まとめ表 <b>${summary ? Object.keys(summary).length + 'か月分' : '見つからず'}</b></span>
    </div>
    ${protectedCount ? `<p class="muted">すでに取り込み済みで手で直した明細 ${fmt(protectedCount)} 件は上書きしません。</p>` : ''}
    ${parsed.warnings.length ? `<details><summary class="warn">注意 ${parsed.warnings.length} 件</summary><ul class="warnings">${parsed.warnings.slice(0, 200).map(w => `<li>${esc(w)}</li>`).join('')}</ul></details>` : ''}
    <div class="grid2" style="margin-top:12px">
      <div>
        <h3>シートごと</h3>
        <div class="scroll"><table>
          <thead><tr><th>シート</th><th class="num">件数</th><th class="num">対象外</th><th class="num">要確認</th></tr></thead>
          <tbody>${[...bySheet.entries()].reverse().map(([s, o]) => `<tr><td>${esc(s)}</td><td class="num">${o.n}</td><td class="num">${o.ex}</td><td class="num ${o.rv ? 'warn' : ''}">${o.rv}</td></tr>`).join('')}</tbody>
        </table></div>
      </div>
      <div>
        <h3>カテゴリの読み替え（元 → 新）</h3>
        <div class="scroll"><table>
          <thead><tr><th>元</th><th>新</th><th class="num">件数</th><th class="num">要確認</th></tr></thead>
          <tbody>${pairRows.map(p => `<tr><td>${esc(p.from)}</td><td>${esc(p.to)}</td><td class="num">${p.n}</td><td class="num ${p.rv ? 'warn' : ''}">${p.rv || ''}</td></tr>`).join('')}</tbody>
        </table></div>
      </div>
    </div>
    <div class="progress" id="xlsx-progress" style="display:none"><div></div></div>
    <div style="margin-top:14px;display:flex;gap:10px;align-items:center">
      <button class="primary" id="xlsx-go" onclick="commitXlsx()">この内容で取り込む</button>
      <span class="muted" id="xlsx-status"></span>
    </div>`;
}
async function commitXlsx() {
  if (!pendingXlsx) return;
  const btn = document.getElementById('xlsx-go'); btn.disabled = true;
  const status = document.getElementById('xlsx-status');
  const bar = document.getElementById('xlsx-progress'); bar.style.display = 'block';
  const { parsed, summary, file } = pendingXlsx;
  try {
    const existing = new Map(txs.map(t => [t.mf_id, t]));
    const toWrite = [], skipped = [];
    for (const r of parsed.rows) {
      const t = existing.get(r.mf_id);
      if (t && (t.edited_fields || []).length) { skipped.push(r); continue; }
      toWrite.push(r);
    }
    const stats = { sheets: parsed.sheets.length, rows: parsed.rows.length, written: toWrite.length, skipped_edited: skipped.length,
      excluded: toWrite.filter(r => r.status === 'excluded').length, review: toWrite.filter(r => r.needs_review).length, warnings: parsed.warnings.length };
    const { data: imp, error: e1 } = await sb.from('budget_imports').insert({ user_id: uid, kind: 'sheet_xlsx', filename: file, stats }).select().single();
    if (e1) throw e1;
    const payload = toWrite.map(r => ({
      user_id: uid, mf_id: r.mf_id, source: 'sheet_import', import_id: imp.id, raw: r.raw,
      date: r.date, content: r.content, amount: r.amount, account: r.account, memo: r.memo,
      category_id: r.category_id, status: r.status, exclude_reason: r.exclude_reason,
      needs_review: r.needs_review, review_reason: r.review_reason,
    }));
    const parts = chunk(payload, 500);
    for (let i = 0; i < parts.length; i++) {
      status.textContent = `保存中… ${fmt(Math.min((i + 1) * 500, payload.length))} / ${fmt(payload.length)} 件`;
      const { error } = await sb.from('budget_transactions').upsert(parts[i], { onConflict: 'user_id,mf_id' });
      if (error) throw error;
      bar.firstElementChild.style.width = `${Math.round((i + 1) / parts.length * 100)}%`;
    }
    if (summary) {
      const data = { ...(settings.data || {}), summary, summary_file: file, summary_at: new Date().toISOString() };
      const { error } = await sb.from('budget_settings').upsert({ user_id: uid, data });
      if (error) throw error;
    }
    status.textContent = '';
    toast(`${fmt(payload.length)} 件を取り込みました`);
    pendingXlsx = null;
    document.getElementById('xlsx-preview').innerHTML =
      `<p class="ok" style="margin-top:12px">${fmt(payload.length)} 件を取り込みました（要確認 ${fmt(stats.review)} 件、手で直したため上書きしなかった明細 ${fmt(skipped.length)} 件）。「照合」で、まとめ表と数字が合うか確かめられます。</p>`;
    document.getElementById('xlsx-file').value = '';
    await loadAll();
  } catch (e) {
    status.innerHTML = `<span class="bad">失敗しました: ${esc(e.message || e)}</span>`;
    btn.disabled = false;
  }
}
function renderImportHistory() {
  document.getElementById('import-history').innerHTML = imports.length ? `<table>
    <thead><tr><th>日時</th><th>種類</th><th>ファイル</th><th class="num">保存</th><th class="num">要確認</th><th class="num">上書きせず</th></tr></thead>
    <tbody>${imports.map(i => `<tr><td>${esc(new Date(i.created_at).toLocaleString('ja-JP'))}</td><td>${i.kind === 'aupay_mail' ? 'au PAY メール' : i.kind === 'sheet_xlsx' ? '過去分 Excel' : (i.kind === 'bank_csv' ? esc((i.stats.bank || '銀行') + ' CSV') : 'MF CSV') + (i.stats.from ? `（${esc(i.stats.from.slice(0, 7))}${i.stats.to && i.stats.to.slice(0, 7) !== i.stats.from.slice(0, 7) ? '〜' + esc(i.stats.to.slice(0, 7)) : ''}）` : '')}</td>
      <td>${esc(i.filename || '')}</td><td class="num">${fmt(i.stats.written)}</td><td class="num">${fmt(i.stats.review)}</td><td class="num">${fmt(i.stats.skipped_edited)}</td></tr>`).join('')}</tbody></table>` : 'まだ取り込みはありません。';
}

/* ── 読み替えのやり直し ──
   手で直した項目（category / status / review）がある明細は対象外。 */
async function rerunRules(quiet = false) {
  await ensureFullData();
  const out = quiet ? { set textContent(v) {}, set innerHTML(v) {} } : document.getElementById('rerun-result');
  const groups = new Map();
  let considered = 0;
  for (const t of txs) {
    if (t.source === 'manual') continue;
    const ef = t.edited_fields || [];
    if (ef.includes('category') || ef.includes('status') || ef.includes('review')) continue;
    considered++;
    const r = Budget.classify(t, rules, catIndex);
    const patch = { category_id: r.category_id, status: r.status, exclude_reason: r.exclude_reason, needs_review: r.needs_review, review_reason: r.review_reason };
    if (Object.keys(patch).every(k => (t[k] ?? null) === (patch[k] ?? null))) continue;
    const key = JSON.stringify(patch);
    if (!groups.has(key)) groups.set(key, { patch, ids: [] });
    groups.get(key).ids.push(t.id);
  }
  let changed = 0;
  out.textContent = '更新中…';
  try {
    for (const { patch, ids } of groups.values()) {
      for (const part of chunk(ids, 200)) {
        const { error } = await sb.from('budget_transactions').update(patch).in('id', part);
        if (error) throw error;
        changed += part.length;
      }
    }
    out.textContent = `${fmt(considered)} 件を調べ、${fmt(changed)} 件を更新しました。`;
    await loadAll();
    return changed;
  } catch (e) {
    out.innerHTML = `<span class="bad">失敗しました: ${esc(e.message || e)}</span>`;
    if (quiet) toast('読み替えのやり直しに失敗しました: ' + (e.message || e));
    return 0;
  }
}

/* ── 照合 ──
   「まとめ表の数え方」（元のカテゴリ名で足す）で数えた額とまとめ表を比べ、取り込みが正しいかを見る。
   アプリ自身の集計（読み替え・口座間移動の除外のあと）は別の数字なので、参考として並べる。 */
function renderCheck() {
  const body = document.getElementById('check-body');
  const summary = settings.data && settings.data.summary;
  if (!summary) { body.innerHTML = '<p class="muted">まだまとめ表がありません。「取り込み」で Excel を取り込むと、ここで照合できます。</p>'; return; }
  const rows = Budget.compareWithSummary(txs, catById, summary).filter(r => r.items.length);
  const nBad = rows.filter(r => !r.ok).length;
  const plan = Budget.planFill(txs, summary, catIndex, categories);
  const fills = txs.filter(Budget.isFill);
  const planKey = p => `${p.mf_id}|${p.amount}`;
  const current = new Set(fills.map(t => `${t.mf_id}|${t.amount}`));
  const upToDate = plan.length === fills.length && plan.every(p => current.has(planKey(p)));
  const fillBox = (plan.length || fills.length) ? `
    <div class="card" style="background:var(--amberbg)">
      <h3 style="margin-top:0">まとめ表との差の補完</h3>
      <p class="muted">月別シートに行がないのにまとめ表には入っている支出（奨学金・生命保険など）を、差額の行として足します。
        補完した行は明細に「補完」と表示され、いつでも作り直せます。</p>
      <p class="muted">補完済み ${fills.length} 件 ／ 必要な補完 ${plan.length} 件（合計 ${yen(plan.reduce((x, p) => x + p.amount, 0))}）
        ${upToDate ? '<span class="ok">　最新です</span>' : ''}</p>
      ${upToDate ? '' : `<details><summary class="warn">補完する内容を見る（${plan.length} 件）</summary>
        <table><thead><tr><th>月</th><th>まとめ表の行</th><th>カテゴリ</th><th class="num">金額</th></tr></thead>
        <tbody>${plan.map(p => `<tr><td>${esc(p.month)}</td><td>${esc(p.label)}</td><td>${esc(catLabel(catById.get(p.category_id)))}</td><td class="num">${yen(p.amount)}</td></tr>`).join('')}</tbody></table></details>
        <div style="margin-top:10px"><button class="primary" id="fill-go" onclick="commitFill()">この内容で補完する</button> <span class="muted" id="fill-status"></span></div>`}
    </div>` : '';
  body.innerHTML = fillBox + `<div class="summary-line"><span>照合した月 <b>${rows.length}</b></span><span>一致 <b class="${nBad ? '' : 'ok'}">${rows.length - nBad}</b></span><span>差あり <b class="${nBad ? 'bad' : ''}">${nBad}</b></span>
      <span>まとめ表の取り込み元：${esc(settings.data.summary_file || '')}</span></div>` +
    rows.map(r => {
      const appDiff = r.appExpense - (r.sheetExpense || 0);
      return `<details>
        <summary><span class="m">${esc(r.month)}</span><span class="${r.ok ? 'ok' : 'bad'}">${r.ok ? '一致' : '差あり'}</span>
          <span class="muted">支出合計 ${yen(r.sheetExpense || 0)}　／　アプリの集計 ${yen(r.appExpense)}${appDiff ? `（${appDiff > 0 ? '+' : ''}${fmt(appDiff)}：読み替え・除外による）` : ''}</span></summary>
        <p class="muted" style="margin:0 0 6px">まとめ表と同じ数え方（${r.month >= '2601' ? '元の中項目' : '元の大項目'}で足す）で数えた額との比較です。${r.month >= '2601' ? '' : '2025年以前は行ごとの値が合計と食い違うことがあるので、給与と合計だけで判定します。'}</p>
        <table><thead><tr><th>項目</th><th class="num">まとめ表</th><th class="num">同じ数え方</th><th class="num">差</th></tr></thead>
        <tbody>${r.items.map(i => `<tr><td>${esc(i.label)}</td><td class="num">${fmt(i.sheet)}</td><td class="num">${fmt(i.app)}</td>
          <td class="num ${i.diff ? (r.month >= '2601' || i.label === '給与' || i.label.startsWith('支出') ? 'bad' : 'muted') : 'muted'}">${i.diff ? (i.diff > 0 ? '+' : '') + fmt(i.diff) : '0'}</td></tr>`).join('')}</tbody></table>
        ${explainMonth(r.month)}
        <div style="margin:0 0 12px"><button class="ghost" onclick="filters.month='${r.month}'; filters.status='all'; showView('list')">この月の明細を開く</button></div>
      </details>`;
    }).join('');
}

/* 補完行を作り直す：いまの計画どおりに upsert し、計画にない古い補完行は消す。 */
async function commitFill() {
  const summary = settings.data && settings.data.summary;
  const plan = Budget.planFill(txs, summary, catIndex, categories);
  const btn = document.getElementById('fill-go'); if (btn) btn.disabled = true;
  const st = document.getElementById('fill-status');
  try {
    st.textContent = '保存中…';
    const payload = plan.map(p => ({
      user_id: uid, mf_id: p.mf_id, source: 'manual', raw: p.raw, date: p.date, content: p.content, amount: p.amount,
      account: p.account, memo: p.memo, category_id: p.category_id, status: 'active', exclude_reason: null,
      needs_review: false, review_reason: null,
    }));
    for (const part of chunk(payload, 500)) {
      const { error } = await sb.from('budget_transactions').upsert(part, { onConflict: 'user_id,mf_id' });
      if (error) throw error;
    }
    const keep = new Set(plan.map(p => p.mf_id));
    const stale = txs.filter(t => Budget.isFill(t) && !keep.has(t.mf_id)).map(t => t.id);
    for (const part of chunk(stale, 200)) {
      const { error } = await sb.from('budget_transactions').delete().in('id', part);
      if (error) throw error;
    }
    toast(`${plan.length} 件を補完しました${stale.length ? `（古い補完 ${stale.length} 件を削除）` : ''}`);
    await loadAll();
  } catch (e) {
    st.innerHTML = `<span class="bad">失敗しました: ${esc(e.message || e)}</span>`;
    if (btn) btn.disabled = false;
  }
}

/* 差の手がかり：その月で、元のカテゴリから読み替えた行と、集計から外した行をまとめて出す。
   まとめ表は元の中項目で数えているので、読み替えた行や外した行がそのまま差になりやすい。 */
function explainMonth(m) {
  const groups = new Map();
  for (const t of txs) {
    if (Budget.yymmOf(t.date) !== m || Budget.isFill(t)) continue;
    const raw = t.raw || {};
    const from = `${raw.大項目 || ''}／${raw.中項目 || ''}`;
    const c = catById.get(t.category_id);
    const to = t.status === 'excluded' ? `集計対象外（${Budget.EXCLUDE_REASONS[t.exclude_reason] || ''}）` : (c ? catLabel(c) : '未設定');
    if (t.status === 'active' && c && from === catLabel(c)) continue;
    const k = from + '→' + to;
    const g = groups.get(k) || groups.set(k, { from, to, n: 0, sum: 0, memos: new Set() }).get(k);
    g.n++; g.sum += t.amount; if (t.memo) g.memos.add(t.memo);
  }
  if (!groups.size) return '';
  return `<div class="muted" style="margin:4px 0 4px">差の手がかり：元のカテゴリから読み替えた行・集計から外した行</div>
    <table style="margin-bottom:10px"><thead><tr><th>元</th><th>アプリ</th><th class="num">件数</th><th class="num">金額</th><th>メモ（例）</th></tr></thead>
    <tbody>${[...groups.values()].map(g => `<tr><td>${esc(g.from)}</td><td>${esc(g.to)}</td><td class="num">${g.n}</td><td class="num">${yen(g.sum)}</td>
      <td class="muted">${esc([...g.memos].slice(0, 3).join('、'))}</td></tr>`).join('')}</tbody></table>`;
}
