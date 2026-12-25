/* AI（整理・記事化・質問）と複製 */
/* ── Claude integration ──
   All three features go through one Edge Function (claude-proxy) that holds
   the Anthropic API key server-side — the browser only ever sends the user's
   own Supabase session token, never the API key itself. */
async function callClaude(task, payload) {
  const { data, error } = await sb.functions.invoke('claude-proxy', { body: { task, ...payload } });
  if (error) throw error;
  if (data && data.error) throw new Error(data.error);
  return data;
}

/* Notes visible under the current tag/folder filter, ignoring the search box
   text — used as the corpus for synthesize/ask, where that text is the
   article topic or the question itself, not a keyword filter. */
function getFilteredForAI() {
  return notes.filter(n =>
    (!activeTheme || (n.theme || []).includes(activeTheme)) &&
    noteMatchesFolderFilter(n)
  );
}

/* ── ① Organize / clean up a note (whole note, or just the selected text) ── */
async function organizeNote() {
  if (!currentId || inTrash) return;
  const input = document.getElementById('e-input');
  const hasSelection = input.selectionStart !== input.selectionEnd;
  const text = hasSelection ? input.value.slice(input.selectionStart, input.selectionEnd) : input.value;
  if (!text.trim()) return;

  const defaultLen = localStorage.getItem('organizeTargetChars') || '';
  const lenInput = prompt('仕上がりの目安の文字数を指定できます(空欄でおまかせ)', defaultLen);
  if (lenInput === null) return; // キャンセル
  const targetChars = lenInput.trim() ? parseInt(lenInput, 10) : null;
  try { localStorage.setItem('organizeTargetChars', lenInput.trim()); } catch(e) {}

  const btn = document.getElementById('btn-organize');
  const original = btn.innerHTML; // preserve the emoji + <span class="ebtn-label"> structure
  btn.disabled = true; btn.innerHTML = '整理中…';
  try {
    const data = await callClaude('organize', { text, targetChars });
    openAIDialog(
      hasSelection ? '✨ 選択範囲の整理案' : '✨ 整理案',
      '内容を確認・編集してから採用してください。採用すると新しいメモが作成されます(元のメモはそのまま残ります)。',
      data.result || '',
      finalText => {
        const baseTitle = document.getElementById('e-title').value || '無題のメモ';
        createDraftNote(baseTitle, finalText);
      }
    );
  } catch(e) {
    alert('整理に失敗しました: ' + e.message);
  } finally {
    btn.disabled = false; btn.innerHTML = original;
  }
}

/* Generic "review Claude's suggestion, edit if needed, then apply" dialog,
   shared by any feature that shouldn't silently overwrite text. */
let aiDialogApplyFn = null;
function openAIDialog(title, hint, text, onApply) {
  document.getElementById('ai-dialog-title').textContent = title;
  document.getElementById('ai-dialog-hint').textContent = hint;
  document.getElementById('ai-dialog-text').value = text;
  aiDialogApplyFn = onApply;
  document.getElementById('ai-dialog-bg').classList.add('show');
}
function closeAIDialog() {
  document.getElementById('ai-dialog-bg').classList.remove('show');
  aiDialogApplyFn = null;
}
function applyAIDialog() {
  const text = document.getElementById('ai-dialog-text').value;
  if (aiDialogApplyFn) aiDialogApplyFn(text);
  closeAIDialog();
}

/* ── ③ Synthesize whatever's currently filtered into one note.com-style draft ── */
function updateSynthButtonState() {
  const active = !inTrash && !(activeFolder === FOLDER_ALL && !activeTheme);
  ['synth-btn', 'mob-synth-btn'].forEach(id => {
    const b = document.getElementById(id);
    if (b) b.disabled = !active;
  });
}

async function synthesizeArticle() {
  if (activeFolder === FOLDER_ALL && !activeTheme) {
    alert('先にタグかフォルダで絞り込んでください。');
    return;
  }
  const corpus = getFilteredForAI();
  if (!corpus.length) { alert('絞り込み範囲に対象のメモがありません。'); return; }

  const guideNote = notes.find(n => (n.theme || []).includes('スタイルガイド'));
  const styleGuide = guideNote ? guideNote.content : '';

  const btns = ['synth-btn', 'mob-synth-btn'].map(id => document.getElementById(id)).filter(Boolean);
  btns.forEach(b => { b.disabled = true; b.textContent = '生成中…'; });
  try {
    const payload = corpus.map(n => ({ title: n.title, content: n.content }));
    const data = await callClaude('synthesize', { notes: payload, styleGuide });
    await createDraftNote(data.title || '無題の記事', data.content || '');
  } catch(e) {
    alert('記事化に失敗しました: ' + e.message);
  } finally {
    btns.forEach(b => { b.disabled = false; b.textContent = '✨ この絞り込みで記事化'; });
    updateSynthButtonState();
  }
}

async function createDraftNote(title, content) {
  const id = crypto.randomUUID();
  const minOrder = notes.reduce((m, n) => Math.min(m, n.sort_order ?? 0), 0);
  const updatedAt = new Date().toISOString();
  try {
    const { data, error } = await sb.from('notes').insert({
      id, user_id: uid, title, content, theme: ['AI下書き'], pinned: false, folder_id: null,
      sort_order: minOrder - 1, updated_at: updatedAt
    }).select().single();
    if (error) throw error;
    notes.unshift(data);
    renderThemes();
    renderGrid();
    openNote(data.id);
  } catch(e) {
    alert('メモの作成に失敗しました: ' + e.message);
  }
}

/* ── Duplicate a note as-is (title/content/tags), unpinned ──
   Used from both the mobile swipe panel and the desktop editor toolbar. */
async function duplicateNote(id) {
  const note = notes.find(n => n.id === id);
  if (!note) return;
  const newId = crypto.randomUUID();
  const minOrder = notes.reduce((m, n) => Math.min(m, n.sort_order ?? 0), 0);
  const updatedAt = new Date().toISOString();
  try {
    const { data, error } = await sb.from('notes').insert({
      id: newId, user_id: uid,
      title: note.title || '', content: note.content || '',
      theme: [...(note.theme || [])],
      pinned: false, folder_id: note.folder_id || null,
      sort_order: minOrder - 1, updated_at: updatedAt, last_writer_session: sessionId
    }).select().single();
    if (error) throw error;
    notes.unshift(data);
    renderThemes();
    renderGrid();
    return data;
  } catch(e) {
    alert('複製に失敗しました: ' + e.message);
  }
}

async function duplicateCurrentNote() {
  if (!currentId || inTrash) return;
  flushPendingSave();
  await saveChain; // wait for any just-triggered/in-flight save to land before copying
  const data = await duplicateNote(currentId);
  if (data) openNote(data.id);
}

/* ── ⑤ Ask a question over the currently-filtered notes ── */
async function askAI() {
  const question = query.trim();
  if (!question) { alert('検索欄に質問を入力してください。'); return; }
  const corpus = getFilteredForAI();
  if (!corpus.length) { alert('検索対象のメモがありません。'); return; }

  const btns = ['ask-btn', 'mob-ask-btn'].map(id => document.getElementById(id)).filter(Boolean);
  btns.forEach(b => { b.disabled = true; });
  try {
    const payload = corpus.map(n => ({ title: n.title, content: n.content }));
    const data = await callClaude('ask', { question, notes: payload });
    const refs = (data.referenced || []).map(i => corpus[i - 1]).filter(Boolean);
    showAIAnswer(question, data.answer || '', refs);
  } catch(e) {
    showAIAnswer(question, '質問に失敗しました: ' + e.message, []);
  } finally {
    btns.forEach(b => { b.disabled = false; });
  }
}

let lastAIAnswer = null; // { question, answer } — for the "save as new note" button

function showAIAnswer(question, answer, refNotes) {
  lastAIAnswer = { question, answer };
  document.getElementById('ai-answer-q').textContent = '質問: ' + question;
  document.getElementById('ai-answer-body').textContent = answer;
  const refsEl = document.getElementById('ai-answer-refs');
  refsEl.innerHTML = '';
  refNotes.forEach(n => {
    const chip = document.createElement('span');
    chip.className = 'ref-chip';
    chip.textContent = n.title || '無題のメモ';
    chip.onclick = () => { closeAIAnswer(); openNote(n.id); };
    refsEl.appendChild(chip);
  });
  document.getElementById('ai-answer-bg').classList.add('show');
}
function closeAIAnswer() {
  document.getElementById('ai-answer-bg').classList.remove('show');
}
async function saveAIAnswerAsNote() {
  if (!lastAIAnswer) return;
  const { question, answer } = lastAIAnswer;
  closeAIAnswer();
  await createDraftNote(question, answer);
}

function enterApp() {
  document.getElementById('login-screen').classList.add('hide');
  document.getElementById('recovery-screen').classList.add('hide');
  document.getElementById('app').classList.add('show');
  boot();
}
document.getElementById('login-pass').addEventListener('keydown', e => { if (e.key === 'Enter') doLogin(); });
