/* カテゴリと読み替えルールの画面 */
/* ── カテゴリ・ルール（いまは見るだけ） ── */
/* ── 読み替えルールの編集 ──
   自分で足したルール（purpose='import'）は編集・削除できる。最初からのルールは有効／無効だけ切り替える
   （消しても起動時に足し直されるため）。自分のルールは既定で優先度 5 にして、最初からのルール（10〜）より先に調べる。 */
let ruleEditing = null;
const splitWords = v => String(v || '').split(/[,、，\n]/).map(w => w.trim()).filter(Boolean);
function openRuleEditor(id, prefill) {
  const r = id ? rules.find(x => x.id === id) : null;
  const base = r || { name: '', priority: 5, enabled: true, purpose: 'import', conditions: {}, action: { type: 'category' }, ...(prefill || {}) };
  ruleEditing = { r };
  editing = null;
  const c = base.conditions || {}, a = base.action || {};
  const isDefault = r && r.purpose !== 'import';
  document.getElementById('editor').innerHTML = `
    <div class="ed-head"><h2>${r ? 'ルールの編集' : 'ルールを追加'}</h2><button class="ghost" onclick="closeEditor()">閉じる</button></div>
    ${isDefault ? '<p class="muted">最初から入っているルールです。条件や処理は変えられませんが、無効にはできます。</p>' : ''}
    <div class="ed-form" id="rule-form">
      <label>名前<input id="ru-name" value="${esc(base.name)}" placeholder="例：ユニクロは衣服" ${isDefault ? 'disabled' : ''}></label>
      <h3 style="margin:4px 0 0">条件（入れたものすべてに当てはまる明細）</h3>
      <label>内容に含む言葉（どれか1つ。カンマか読点で区切る）<input id="ru-content" value="${esc((c.content_any || []).join('、'))}" ${isDefault ? 'disabled' : ''}></label>
      <label>メモに含む言葉（どれか1つ）<input id="ru-memo" value="${esc((c.memo_any || []).join('、'))}" ${isDefault ? 'disabled' : ''}></label>
      <label>MF の大項目（どれか1つと一致）<input id="ru-major" value="${esc((c.major || []).join('、'))}" ${isDefault ? 'disabled' : ''}></label>
      <label>MF の中項目（どれか1つと一致）<input id="ru-minor" value="${esc((c.minor || []).join('、'))}" ${isDefault ? 'disabled' : ''}></label>
      <label>入金・出金
        <select id="ru-sign" ${isDefault ? 'disabled' : ''}><option value="">どちらでも</option><option value="expense" ${c.sign === 'expense' ? 'selected' : ''}>出金だけ</option><option value="income" ${c.sign === 'income' ? 'selected' : ''}>入金だけ</option></select>
      </label>
      ${c.minor_any || c.date_before ? `<p class="muted">ほかの条件：${esc(describeRule(base).cond)}</p>` : ''}
      <h3 style="margin:4px 0 0">処理</h3>
      <label>当てはまったら
        <select id="ru-type" ${isDefault ? 'disabled' : ''}>
          <option value="category" ${a.type === 'category' ? 'selected' : ''}>カテゴリを決める</option>
          <option value="exclude" ${a.type === 'exclude' ? 'selected' : ''}>集計対象外にする</option>
          <option value="review" ${a.type === 'review' ? 'selected' : ''}>要確認にする</option>
          ${a.type === 'identity' ? '<option value="identity" selected>元のカテゴリをそのまま使う</option>' : ''}
        </select>
      </label>
      <label id="ru-cat-wrap">カテゴリ${catPicker('ru-cat', (categories.find(x => a.type === 'category' && x.major === a.major && x.minor === a.minor) || {}).id, false, isDefault)}</label>
      <label>優先度（小さいほど先に調べます。最初からのルールは 10 以上）<input id="ru-priority" type="number" value="${base.priority}" ${isDefault ? 'disabled' : ''}></label>
      <label class="check"><input type="checkbox" id="ru-enabled" ${base.enabled !== false ? 'checked' : ''}> 有効</label>
    </div>
    <div class="ed-actions">
      <button class="primary" onclick="saveRule(true)">保存して当てはまる明細に当てる</button>
      <button class="ghost" onclick="saveRule(false)">保存だけ</button>
      <span style="flex:1"></span>
      ${r && !isDefault ? '<button class="ghost bad" onclick="deleteRule()">削除</button>' : ''}
    </div>
    <h3>当てはまる明細</h3>
    <div id="ru-preview" class="muted"></div>`;
  document.getElementById('editor').classList.add('show');
  document.getElementById('editor-back').classList.add('show');
  document.getElementById('rule-form').addEventListener('input', previewRule);
  document.getElementById('rule-form').addEventListener('change', previewRule);
  previewRule();
  if (!isDefault && !isTouch()) document.getElementById(prefill ? 'ru-name' : 'ru-content').focus();
}
function readRuleForm() {
  const r = ruleEditing && ruleEditing.r;
  if (r && r.purpose !== 'import') return { ...r, enabled: document.getElementById('ru-enabled').checked };
  const cond = {};
  const put = (k, v) => { if (v.length) cond[k] = v; };
  put('content_any', splitWords(document.getElementById('ru-content').value));
  put('memo_any', splitWords(document.getElementById('ru-memo').value));
  put('major', splitWords(document.getElementById('ru-major').value));
  put('minor', splitWords(document.getElementById('ru-minor').value));
  const sign = document.getElementById('ru-sign').value; if (sign) cond.sign = sign;
  const type = document.getElementById('ru-type').value;
  let action = { type };
  if (type === 'category') { const c = catById.get(catPickerValue('ru-cat')); action = { type, major: c.major, minor: c.minor }; }
  if (type === 'exclude') action.reason = 'manual';
  document.getElementById('ru-cat-wrap').style.display = type === 'category' ? '' : 'none';
  return {
    name: document.getElementById('ru-name').value.trim(), purpose: 'import',
    priority: Number(document.getElementById('ru-priority').value) || 5,
    enabled: document.getElementById('ru-enabled').checked, conditions: cond, action,
  };
}
/* このルールを入れたときに、明細の結果がどう変わるか（手で直した明細は変えない） */
function ruleEffect(rule) {
  const others = rules.filter(x => !ruleEditing.r || x.id !== ruleEditing.r.id);
  const withRule = [...others, { ...rule, id: '__new' }];
  const hits = [], changes = [];
  for (const t of txs) {
    if (t.source === 'manual') continue;
    if (!Budget.matches(rule, t)) continue;
    hits.push(t);
    const ef = t.edited_fields || [];
    if (ef.includes('category') || ef.includes('status')) continue;
    const c = Budget.classify(t, withRule, catIndex);
    if (c.category_id !== t.category_id || c.status !== t.status) changes.push({ t, c });
  }
  return { hits, changes };
}
function previewRule() {
  const rule = readRuleForm();
  const box = document.getElementById('ru-preview');
  if (!Object.keys(rule.conditions || {}).length) { box.textContent = '条件を1つ以上入れてください。'; return; }
  const { hits, changes } = ruleEffect(rule);
  const shown = (changes.length ? changes.map(x => x.t) : hits).slice(0, 40);
  const chg = new Map(changes.map(x => [x.t.id, x.c]));
  box.innerHTML = `<p>${fmt(hits.length)} 件が当てはまり、そのうち <b>${fmt(changes.length)}</b> 件の結果が変わります（手で直した明細は変えません）。</p>
    ${shown.length ? `<table class="ed-raw"><tbody>${shown.map(t => {
      const c = chg.get(t.id);
      const now = t.status === 'excluded' ? '対象外' : catLabel(catById.get(t.category_id));
      const next = c ? (c.status === 'excluded' ? '対象外' : catLabel(catById.get(c.category_id))) : '';
      return `<tr><td style="white-space:nowrap">${esc(t.date)}</td><td>${esc(t.content)}<div class="orig">${esc(now)}${c ? ' → <b>' + esc(next) + '</b>' : ''}</div></td><td class="num">${yen(t.amount)}</td></tr>`;
    }).join('')}</tbody></table>${(changes.length || hits.length) > shown.length ? '<p>（先頭 40 件だけ表示）</p>' : ''}` : ''}`;
}
async function saveRule(apply) {
  const r = ruleEditing && ruleEditing.r;
  const rule = readRuleForm();
  if (!r || r.purpose === 'import') {
    if (!Object.keys(rule.conditions).length) { toast('条件を1つ以上入れてください'); return; }
    if (!rule.name) rule.name = describeRule(rule).cond.slice(0, 40);
  }
  try {
    let saved;
    if (r) {
      const patch = r.purpose === 'import' ? rule : { enabled: rule.enabled };
      const { error } = await sb.from('budget_rules').update(patch).eq('id', r.id);
      if (error) throw error;
      Object.assign(r, patch); saved = r;
    } else {
      const { data, error } = await sb.from('budget_rules').insert({ ...rule, user_id: uid }).select().single();
      if (error) throw error;
      rules.push(data); saved = data;
    }
    rules.sort((a, b) => a.priority - b.priority);
    let n = 0;
    if (apply) n = await applyRule(saved);
    closeEditor(); renderAll();
    toast(apply ? `ルールを保存し、${fmt(n)} 件の明細に当てました` : 'ルールを保存しました');
  } catch (e) { toast('保存に失敗しました: ' + (e.message || e)); }
}
/* ルールに当てはまる明細だけ、カテゴリと集計対象を付け直す（要確認の印はルールが要確認にするときだけ足す） */
async function applyRule(rule) {
  const groups = new Map();
  for (const t of txs) {
    if (t.source === 'manual' || !Budget.matches(rule, t)) continue;
    const ef = t.edited_fields || [];
    if (ef.includes('category') || ef.includes('status')) continue;
    const c = Budget.classify(t, rules, catIndex);
    const patch = { category_id: c.category_id, status: c.status, exclude_reason: c.exclude_reason };
    if (c.needs_review && !t.needs_review && !ef.includes('review')) Object.assign(patch, { needs_review: true, review_reason: c.review_reason });
    if (Object.keys(patch).every(k => (t[k] ?? null) === (patch[k] ?? null))) continue;
    const key = JSON.stringify(patch);
    if (!groups.has(key)) groups.set(key, { patch, ids: [] });
    groups.get(key).ids.push(t.id);
  }
  let n = 0;
  for (const { patch, ids } of groups.values()) {
    for (const part of chunk(ids, 200)) {
      const { error } = await sb.from('budget_transactions').update(patch).in('id', part);
      if (error) throw error;
      part.forEach(id => Object.assign(txs.find(x => x.id === id), patch));
      n += part.length;
    }
  }
  return n;
}
async function deleteRule() {
  const r = ruleEditing && ruleEditing.r;
  if (!r || r.purpose !== 'import') return;
  if (!confirm(`ルール「${r.name}」を削除します。明細のカテゴリはそのまま残ります。`)) return;
  const { error } = await sb.from('budget_rules').delete().eq('id', r.id);
  if (error) { toast('削除に失敗しました: ' + error.message); return; }
  rules = rules.filter(x => x.id !== r.id);
  closeEditor(); renderAll(); toast('ルールを削除しました');
}
async function toggleRule(id, on) {
  const r = rules.find(x => x.id === id);
  const { error } = await sb.from('budget_rules').update({ enabled: on }).eq('id', id);
  if (error) { toast('保存に失敗しました: ' + error.message); return; }
  r.enabled = on;
  toast(on ? 'ルールを有効にしました' : 'ルールを無効にしました（明細に当て直すには「取り込み」の「読み替えをやり直す」）');
}
function ruleFromTx() {
  const t = editing && editing.t;
  if (!t) return;
  const c = catById.get(t.category_id);
  const words = Budget.contentKey(t.content).split(' ').filter(w => w.length >= 2 && !/^(支払い|デビット|入|出|振込|カード)$/.test(w));
  const word = words[0] || Budget.contentKey(t.content); // 決まり文句を除いた最初の言葉（多くはお店の名前）
  closeEditor();
  openRuleEditor(null, {
    name: '', conditions: { content_any: [word], ...(t.amount < 0 ? { sign: 'expense' } : { sign: 'income' }) },
    action: c ? { type: 'category', major: c.major, minor: c.minor } : { type: 'category' },
  });
}

function describeRule(r) {
  const c = r.conditions || {}, a = r.action || {};
  const cond = [];
  if (c.major) cond.push(`MF の大項目が ${c.major.join('・')}`);
  if (c.minor) cond.push(`MF の中項目が ${c.minor.join('・')}`);
  if (c.minor_any) cond.push(`MF の中項目に ${c.minor_any.join('・')} を含む`);
  if (c.memo_any) cond.push(`メモに ${c.memo_any.join('・')} のどれか`);
  if (c.content_any) cond.push(`内容に ${c.content_any.join('・')} のどれか`);
  if (c.date_before) cond.push(`${c.date_before} より前`);
  if (c.sign) cond.push(c.sign === 'income' ? '入金' : '出金');
  const act = a.type === 'category' ? `→ ${a.major}／${a.minor}${a.review ? '（要確認）' : ''}`
    : a.type === 'exclude' ? `→ 集計対象外（${Budget.EXCLUDE_REASONS[a.reason] || a.reason}）`
    : a.type === 'identity' ? '→ 元のカテゴリが新体系にあればそのまま'
    : '→ 要確認';
  return { cond: cond.join('、') || 'すべて', act };
}
function renderMaster() {
  const used = new Map();
  for (const t of txs) if (t.category_id) used.set(t.category_id, (used.get(t.category_id) || 0) + 1);
  document.getElementById('cat-table').innerHTML = `<table>
    <thead><tr><th>種類</th><th>大項目</th><th>中項目</th><th>説明</th><th>まとめ表の区分</th><th class="num">件数</th></tr></thead>
    <tbody>${categories.map(c => `<tr><td>${kindLabel(c.kind)}</td><td>${esc(c.major)}</td><td>${esc(c.minor)}</td>
      <td class="muted">${esc(c.description)}</td><td class="muted">${esc(c.summary_group)}</td><td class="num">${fmt(used.get(c.id) || 0)}</td></tr>`).join('')}</tbody></table>`;
  const mine = rules.filter(r => r.purpose === 'import'), builtin = rules.filter(r => r.purpose !== 'import');
  const row = (r, i) => { const d = describeRule(r); return `<tr class="clickable ${r.enabled === false ? 'excluded' : ''}" onclick="openRuleEditor('${r.id}')">
      <td class="num">${i + 1}</td><td onclick="event.stopPropagation()"><input type="checkbox" title="有効" ${r.enabled !== false ? 'checked' : ''} onchange="toggleRule('${r.id}', this.checked)"></td>
      <td>${esc(r.name)}</td><td class="muted">${esc(d.cond)}</td><td>${esc(d.act)}</td></tr>`; };
  document.getElementById('rule-table').innerHTML = `
    <h3 style="margin-top:4px">自分のルール（${fmt(mine.length)}）</h3>
    ${mine.length ? `<table><thead><tr><th class="num">順</th><th>有効</th><th>名前</th><th>条件</th><th>処理</th></tr></thead><tbody>${mine.map(row).join('')}</tbody></table>`
      : '<p class="muted">まだありません。「＋ ルールを追加」か、明細の編集パネルの「この内容でルールを作る」から作れます。</p>'}
    <details style="margin-top:12px"><summary><b style="font-weight:500">最初からのルール（${fmt(builtin.length)}）</b><span class="muted">旧カテゴリの読み替えなど。有効／無効だけ切り替えられます</span></summary>
      <table><thead><tr><th class="num">順</th><th>有効</th><th>名前</th><th>条件</th><th>処理</th></tr></thead><tbody>${builtin.map((r, i) => row(r, mine.length + i)).join('')}</tbody></table>
    </details>`;
}
