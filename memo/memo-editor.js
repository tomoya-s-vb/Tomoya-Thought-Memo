/* メモを開く・編集画面・競合・リンク表示 */
/* ── Open note / editor ── */
let currentTags = [];
let editBaseUpdatedAt = null;

function openNote(id) {
  flushPendingSave();
  const list = inTrash ? trashList : notes;
  const note = list.find(n => n.id === id);
  if (!note) return;

  const pending = !inTrash ? loadPendingDraft(id) : null;

  currentId = id;
  editBaseUpdatedAt = pending ? pending.baseUpdatedAt : note.updated_at;
  document.getElementById('editor').classList.add('open');
  document.getElementById('editor-card').classList.remove('empty');
  document.getElementById('e-title').value = pending ? pending.title : (note.title || '');
  document.getElementById('e-input').value = pending ? pending.content : (note.content || '');
  document.getElementById('e-title').disabled = inTrash;
  document.getElementById('e-input').disabled = inTrash;
  document.getElementById('btn-del').style.display = inTrash ? 'none' : '';
  document.getElementById('btn-res').style.display = inTrash ? '' : 'none';
  document.getElementById('btn-links').style.display = inTrash ? 'none' : '';
  document.getElementById('btn-duplicate').style.display = inTrash ? 'none' : '';

  currentTags = pending ? [...(pending.theme || [])] : [...(note.theme || [])];
  document.getElementById('e-tag-input').value = '';
  document.getElementById('e-tag-input').disabled = inTrash;
  document.getElementById('e-tag-input-wrap').style.display = inTrash ? 'none' : 'flex';
  document.getElementById('e-tag-suggest').style.display = 'none';
  renderTagChips();

  document.getElementById('e-folder-row').style.display = inTrash ? 'none' : 'flex';
  renderFolderSelect(note.folder_id || null);

  setUrlView(false);
  updateUrlModeUI();
  if (!inTrash && isUrlsFolderId(note.folder_id) && document.getElementById('e-input').value.trim()) setUrlView(true);

  updateCharCount();
  setStatus(pending ? '未送信の変更があります' : '');
  updateCurrentEditingHighlight();
  updateConflictView();
  restoreScrollFor(id);
}

/* ── Per-note scroll position ──
   The editor is one shared textarea, so without this a note opens at whatever
   scroll offset the previous note happened to have. Positions are remembered
   per note id in localStorage (most-recent 300 kept). `restoringScroll` stops
   the scroll events fired by swapping the text from overwriting the saved
   value with 0 before it has been re-applied. */
const SCROLL_KEY = 'noteScrollPositions';
let scrollMap = null, scrollPersistTimer = null, restoringScroll = false;
function loadScrollMap() {
  if (!scrollMap) { try { scrollMap = JSON.parse(localStorage.getItem(SCROLL_KEY) || '{}') || {}; } catch(e) { scrollMap = {}; } }
  return scrollMap;
}
function persistScroll() {
  clearTimeout(scrollPersistTimer); scrollPersistTimer = null;
  const m = loadScrollMap();
  const keys = Object.keys(m);
  if (keys.length > 300) keys.slice(0, keys.length - 300).forEach(k => delete m[k]);
  try { localStorage.setItem(SCROLL_KEY, JSON.stringify(m)); } catch(e) {}
}
function rememberScroll() {
  if (restoringScroll || !currentId || inTrash) return;
  const m = loadScrollMap();
  const top = Math.round(document.getElementById('e-input').scrollTop);
  delete m[currentId]; // re-insert below so key order = recency
  if (top > 0) m[currentId] = top;
  clearTimeout(scrollPersistTimer);
  scrollPersistTimer = setTimeout(persistScroll, 500);
}
function restoreScrollFor(id) {
  const ta = document.getElementById('e-input');
  let top = loadScrollMap()[id] || 0;
  restoringScroll = true;
  // With a search active, open at the first match instead of the remembered spot.
  const first = (query || '').trim() ? document.querySelector('#e-hl mark.s') : null;
  if (first && first.offsetParent) top = Math.max(0, first.offsetTop - 60);
  const apply = () => { ta.scrollTop = top; document.getElementById('e-hl').scrollTop = ta.scrollTop; };
  apply();
  requestAnimationFrame(() => { apply(); requestAnimationFrame(() => { restoringScroll = false; }); });
}
document.getElementById('e-input').addEventListener('scroll', () => {
  document.getElementById('e-hl').scrollTop = document.getElementById('e-input').scrollTop;
  rememberScroll();
});
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') persistScroll(); });
window.addEventListener('pagehide', persistScroll);

/* ── Conflict copy ⇄ original comparison ──
   When a save collides with a change from another device, the local text is
   saved as "<title>(競合コピー)". While either of the two is open, the spans
   that differ from the other one get a background colour (via the #e-hl layer
   behind the textarea), so what was added/changed is visible at a glance. The
   pairing is remembered per device (copy id -> original id); on a device that
   doesn't know it, the "(競合コピー)" title suffix is used to find the partner.
   Highlights follow the text live, so merging a passage into the other note
   makes its highlight disappear. */
const CONFLICT_SUFFIX = '(競合コピー)';
const CONFLICT_PAIRS_KEY = 'conflictPairs';
function loadConflictPairs() {
  try { return JSON.parse(localStorage.getItem(CONFLICT_PAIRS_KEY) || '{}') || {}; } catch(e) { return {}; }
}
function recordConflictPair(copyId, originalId) {
  const pairs = loadConflictPairs();
  delete pairs[copyId];
  pairs[copyId] = originalId;
  const keys = Object.keys(pairs);
  if (keys.length > 200) keys.slice(0, keys.length - 200).forEach(k => delete pairs[k]);
  try { localStorage.setItem(CONFLICT_PAIRS_KEY, JSON.stringify(pairs)); } catch(e) {}
}
function normTitle(t) { return t || '無題のメモ'; }
/* -> { other, role } where role is what THIS note is: 'copy' or 'original'. */
function findConflictCounterpart(note) {
  const pairs = loadConflictPairs();
  const byUpdated = (a, b) => new Date(b.updated_at) - new Date(a.updated_at);
  if (pairs[note.id]) {
    const o = notes.find(n => n.id === pairs[note.id]);
    if (o) return { other: o, role: 'copy' };
  }
  const copyIds = Object.keys(pairs).filter(cid => pairs[cid] === note.id).reverse();
  for (const cid of copyIds) {
    const c = notes.find(n => n.id === cid);
    if (c) return { other: c, role: 'original' };
  }
  const t = note.title || '';
  if (t.endsWith(CONFLICT_SUFFIX)) {
    const base = t.slice(0, -CONFLICT_SUFFIX.length);
    const o = notes.filter(n => n.id !== note.id && !(n.title || '').endsWith(CONFLICT_SUFFIX) && normTitle(n.title) === base).sort(byUpdated)[0];
    if (o) return { other: o, role: 'copy' };
  } else {
    const want = normTitle(t) + CONFLICT_SUFFIX;
    const c = notes.filter(n => n.id !== note.id && n.title === want).sort(byUpdated)[0];
    if (c) return { other: c, role: 'original' };
  }
  return null;
}

/* Which character ranges of `a` differ from `b`? Line-level LCS first, then —
   for replaced lines that pair up one-to-one — only the middle of each line
   that actually changed. Pure insertions on the other side leave nothing to
   mark in `a` (there is no text of ours there). */
function diffRanges(a, b) {
  const aLines = a.split('\n');
  const bLines = b.split('\n').map(l => l.replace(/\r$/, ''));
  const aOff = [];
  let o = 0;
  for (const l of aLines) { aOff.push(o); o += l.length + 1; }

  let head = 0;
  while (head < aLines.length && head < bLines.length && aLines[head] === bLines[head]) head++;
  let tail = 0;
  while (tail < aLines.length - head && tail < bLines.length - head &&
         aLines[aLines.length - 1 - tail] === bLines[bLines.length - 1 - tail]) tail++;
  const aMid = aLines.slice(head, aLines.length - tail);
  const bMid = bLines.slice(head, bLines.length - tail);
  const n = aMid.length, m = bMid.length;
  const ranges = [];
  let hunks = 0;
  if (!n && !m) return { ranges, hunks };

  const matches = [];
  if (n && m && n * m <= 3000000) {
    const w = m + 1;
    const dp = new Uint16Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i * w + j] = aMid[i] === bMid[j] ? dp[(i + 1) * w + j + 1] + 1
                                            : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
      }
    }
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (aMid[i] === bMid[j]) { matches.push([i, j]); i++; j++; }
      else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) i++;
      else j++;
    }
  } // (otherwise: too big to align — the whole middle is treated as one changed block)

  const markWhole = k => { const len = aMid[k].length; if (len) ranges.push([aOff[head + k], aOff[head + k] + len]); };
  const markInner = (k, other) => {
    const al = aMid[k], base = aOff[head + k];
    const max = Math.min(al.length, other.length);
    let p = 0; while (p < max && al[p] === other[p]) p++;
    let s = 0; while (s < max - p && al[al.length - 1 - s] === other[other.length - 1 - s]) s++;
    if (al.length - s > p) ranges.push([base + p, base + al.length - s]);
    else if (al.length) ranges.push([base, base + al.length]); // other side only has extra text in this line: mark the line itself
  };
  let pi = 0, pj = 0;
  for (const [mi, mj] of matches.concat([[n, m]])) {
    if (mi > pi || mj > pj) {
      hunks++;
      const ac = mi - pi, bc = mj - pj;
      for (let k = 0; k < ac; k++) {
        if (ac === bc) markInner(pi + k, bMid[pj + k]);
        else markWhole(pi + k);
      }
    }
    pi = mi + 1; pj = mj + 1;
  }
  return { ranges, hunks };
}

/* Draws the highlight layer from two independent range lists: `diff` (conflict
   comparison, class "d") and `search` (the sidebar search words, class "s").
   Text is cut at every range boundary so overlaps render correctly. */
function renderHighlight(text, diff, search) {
  const hl = document.getElementById('e-hl');
  const cuts = new Set([0, text.length]);
  [diff, search].forEach(rs => rs.forEach(([a, b]) => { cuts.add(a); cuts.add(b); }));
  const pts = [...cuts].filter(x => x >= 0 && x <= text.length).sort((x, y) => x - y);
  const inAny = (rs, a, b) => rs.some(([s0, e0]) => s0 <= a && b <= e0);
  let html = '';
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1], seg = esc(text.slice(a, b));
    const d = inAny(diff, a, b), q = inAny(search, a, b);
    html += (d || q) ? '<mark class="' + (q ? 's' : 'd') + '">' + seg + '</mark>' : seg;
  }
  hl.innerHTML = html + '​'; // trailing char keeps a final empty line the same height as in the textarea
  hl.classList.add('on');
  syncHighlightMetrics();
}
/* Case-insensitive occurrences of each whitespace-separated search word. */
function searchRangesFor(text) {
  const words = (query || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const low = text.toLowerCase(), out = [];
  if (low.length !== text.length) return out; // exotic case-folding would shift offsets
  words.forEach(w => {
    let i = 0;
    while (out.length < 3000 && (i = low.indexOf(w, i)) !== -1) { out.push([i, i + w.length]); i += w.length; }
  });
  out.sort((x, y) => x[0] - y[0]);
  // merge overlaps
  const merged = [];
  out.forEach(r => { const l = merged[merged.length - 1]; if (l && r[0] <= l[1]) l[1] = Math.max(l[1], r[1]); else merged.push(r.slice()); });
  return merged;
}
let diffRangesNow = [];
function applyHighlights() {
  const hl = document.getElementById('e-hl');
  const text = document.getElementById('e-input').value;
  const sr = (currentId && !inTrash) ? searchRangesFor(text) : [];
  if (!diffRangesNow.length && !sr.length) { hl.classList.remove('on'); hl.innerHTML = ''; return; }
  renderHighlight(text, diffRangesNow, sr);
}
/* Same search highlighting inside the clickable-links view. */
function highlightSearchIn(el) {
  const words = (query || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return;
  const re = new RegExp(words.map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'gi');
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const nodes = []; let n;
  while ((n = walker.nextNode())) nodes.push(n);
  nodes.forEach(node => {
    const t = node.nodeValue; re.lastIndex = 0;
    if (!re.test(t)) return;
    re.lastIndex = 0;
    const frag = document.createDocumentFragment(); let last = 0, m;
    while ((m = re.exec(t))) {
      if (!m[0]) { re.lastIndex++; continue; }
      frag.appendChild(document.createTextNode(t.slice(last, m.index)));
      const mk = document.createElement('mark'); mk.textContent = m[0]; frag.appendChild(mk);
      last = m.index + m[0].length;
    }
    frag.appendChild(document.createTextNode(t.slice(last)));
    node.parentNode.replaceChild(frag, node);
  });
}
function syncHighlightMetrics() {
  const ta = document.getElementById('e-input'), hl = document.getElementById('e-hl');
  hl.style.paddingRight = (24 + (ta.offsetWidth - ta.clientWidth)) + 'px'; // textarea's scrollbar eats width; the layer must wrap identically
  hl.scrollTop = ta.scrollTop;
}
window.addEventListener('resize', () => { if (document.getElementById('e-hl').classList.contains('on')) syncHighlightMetrics(); });

let conflictTimer = null, conflictCtx = null;
function scheduleConflictUpdate() {
  if (!diffRangesNow.length) applyHighlights(); // keep search marks aligned while typing
  clearTimeout(conflictTimer);
  conflictTimer = setTimeout(updateConflictView, 350);
}
function updateConflictView() {
  clearTimeout(conflictTimer);
  const row = document.getElementById('e-conflict-row');
  const note = (!inTrash && currentId) ? notes.find(n => n.id === currentId) : null;
  const found = note ? findConflictCounterpart(note) : null;
  if (!found) {
    conflictCtx = null;
    row.classList.remove('show');
    diffRangesNow = []; applyHighlights();
    return;
  }
  conflictCtx = found;
  const mine = document.getElementById('e-input').value;
  const { ranges, hunks } = diffRanges(mine, found.other.content || '');
  const isCopy = found.role === 'copy';
  const msg = document.getElementById('e-conflict-msg');
  if (!hunks) {
    msg.textContent = isCopy
      ? '⚠ 競合コピーです。元のメモと内容は同じです(このコピーは削除して大丈夫です)'
      : '⚠ 競合コピーがありますが、内容はこのメモと同じです(コピーは削除して大丈夫です)';
    diffRangesNow = [];
  } else {
    msg.textContent = (isCopy
      ? '⚠ 競合コピーです。元のメモと違う箇所をハイライトしています'
      : '⚠ このメモの競合コピーがあります。コピーと違う箇所をハイライトしています') + '(相違 ' + hunks + ' 箇所)' +
      (ranges.length ? '' : ' ※相手のメモにだけある文章のため、このメモ側には色が付きません');
    diffRangesNow = ranges;
  }
  applyHighlights();
  document.getElementById('e-conflict-open').textContent = isCopy ? '元のメモを開く' : '競合コピーを開く';
  row.classList.add('show');
}
function openConflictCounterpart() {
  if (conflictCtx) openNote(conflictCtx.other.id);
}

function closeEditor() {
  flushPendingSave();
  persistScroll();
  document.getElementById('editor').classList.remove('open');
  currentId = null;
  if (!isMobileLayout()) document.getElementById('editor-card').classList.add('empty');
  updateCurrentEditingHighlight();
  updateConflictView();
}

/* Desktop: the editor pane is always visible, so switching folder/tag filters
   should immediately show something useful there — the top pinned note (or
   just the top note) of the new filter — rather than leaving stale content
   or an empty pane the user has to click into themselves. Mobile keeps its
   own flow (tap a card to open it) since the editor is a full-screen overlay
   there, not a permanent pane. */
function autoOpenFirstForFilter() {
  if (isMobileLayout() || inTrash) return;
  const filtered = getFiltered();
  const pinned = sortGroup(filtered.filter(n => n.pinned));
  const unpinned = sortGroup(filtered.filter(n => !n.pinned));
  const target = pinned[0] || unpinned[0];
  if (target) openNote(target.id);
  else closeEditor();
}


/* ── Links popup — replaces the old side-by-side preview mode ──
   Preview mode was rarely used for anything but clicking a URL, so instead
   of rendering the whole note as markdown, this just scans the raw text for
   URLs and lists each one with the line directly above it as context (most
   notes just paste a link under a one-line description). */
function extractLinks(text) {
  const lines = text.split('\n');
  const urlRe = /https?:\/\/[^\s<>"'　]+/g;
  const trailingPunct = /[)\]}>,.;:!?、。」』】]+$/;
  const results = [];
  lines.forEach((line, i) => {
    const urls = line.match(urlRe);
    if (!urls) return;
    let desc = '';
    for (let j = i - 1; j >= 0; j--) {
      const t = lines[j].trim();
      if (t) { desc = t; break; }
    }
    urls.forEach(raw => results.push({ desc, url: raw.replace(trailingPunct, '') }));
  });
  return results;
}

function showLinksPopup() {
  const text = document.getElementById('e-input').value || '';
  const links = extractLinks(text);
  const body = document.getElementById('links-body');
  body.innerHTML = links.length
    ? links.map(l =>
        '<div class="link-item">' +
          (l.desc ? '<div class="link-item-desc">' + esc(l.desc) + '</div>' : '') +
          '<a class="link-item-url" href="' + esc(l.url) + '" target="_blank" rel="noopener noreferrer">' + esc(l.url) + '</a>' +
        '</div>'
      ).join('')
    : '<div class="links-empty">このメモにリンクは見つかりませんでした</div>';
  document.getElementById('links-bg').classList.add('show');
  placePopupNear(document.getElementById('links-panel'), document.getElementById('btn-links'), true);
}
function closeLinksPopup() {
  document.getElementById('links-bg').classList.remove('show');
}

/* ── 🔗URLs notes: clickable-links view ⇄ normal edit view (🖊編集 button) ── */
let urlViewMode = false;
/* View-mode rendering: show titles, hide raw URLs. Recognised (all other text
   stays as typed; the edit view always shows the raw text):
     [タイトル](https://…)            → タイトル is the link
     タイトル⏎https://…               → the title line is the link, the URL line is hidden
     タイトル： https://…  (same line) → タイトル is the link
     bare https://… elsewhere          → shown as a plain link */
function linkifyHtml(text) {
  const urlRe = /https?:\/\/[^\s<>"'　]+/g;
  const trailing = /[)\]}>,.;:!?、。」』】]+$/;
  const anchor = (label, url) =>
    '<a href="' + esc(url) + '" title="' + esc(url) + '" target="_blank" rel="noopener noreferrer">' + esc(label) + '</a>';
  const bareLinks = t => {
    let out = '', last = 0, m;
    urlRe.lastIndex = 0;
    while ((m = urlRe.exec(t))) {
      const raw = m[0], url = raw.replace(trailing, '');
      out += esc(t.slice(last, m.index)) + anchor(url, url) + esc(raw.slice(url.length));
      last = m.index + raw.length;
    }
    return out + esc(t.slice(last));
  };
  const bareLine = l => /^\s*https?:\/\/[^\s<>"'　]+\s*$/.test(l);
  const hasUrl = l => /https?:\/\//.test(l);
  const renderLine = line => {
    const md = /\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g;
    if (md.test(line)) {
      md.lastIndex = 0;
      let out = '', last = 0, m;
      while ((m = md.exec(line))) {
        out += bareLinks(line.slice(last, m.index)) + anchor(m[1], m[2]);
        last = m.index + m[0].length;
      }
      return out + bareLinks(line.slice(last));
    }
    const urls = line.match(urlRe) || [];
    if (urls.length === 1) {
      const idx = line.indexOf(urls[0]);
      const url = urls[0].replace(trailing, '');
      const prefix = line.slice(0, idx), after = line.slice(idx + url.length);
      const label = prefix.trim().replace(/[:：\-–—|｜\s]+$/, '');
      if (label && !after.replace(trailing, '').trim()) return esc(prefix.match(/^\s*/)[0]) + anchor(label, url);
    }
    return bareLinks(line);
  };
  const lines = text.split('\n'), out = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() && !hasUrl(line) && i + 1 < lines.length && bareLine(lines[i + 1])) {
      const url = lines[i + 1].trim().replace(trailing, '');
      out.push(esc(line.match(/^\s*/)[0]) + anchor(line.trim(), url));
      i++;
      continue;
    }
    out.push(renderLine(line));
  }
  return out.join('\n');
}
function renderUrlView() {
  const v = document.getElementById('e-view');
  v.innerHTML = linkifyHtml(document.getElementById('e-input').value || '');
  highlightSearchIn(v);
}
function currentNoteInUrls() {
  if (!currentId || inTrash) return false;
  const n = notes.find(x => x.id === currentId);
  return !!n && isUrlsFolderId(n.folder_id);
}
function setUrlView(on) {
  urlViewMode = !!on;
  document.getElementById('editor-card').classList.toggle('url-view', urlViewMode);
  document.getElementById('e-title').readOnly = urlViewMode;
  document.getElementById('btn-edit').className = urlViewMode ? 'ebtn' : 'ebtn active';
  if (urlViewMode) { renderUrlView(); document.getElementById('e-view').scrollTop = 0; }
}
function updateUrlModeUI() {
  const u = currentNoteInUrls();
  const btn = document.getElementById('btn-edit');
  btn.style.display = u ? '' : 'none';
  if (!u && urlViewMode) setUrlView(false);
  if (u && !urlViewMode) btn.className = 'ebtn active';
}
function toggleUrlEdit() {
  if (!currentNoteInUrls()) return;
  setUrlView(!urlViewMode);
  if (!urlViewMode) {
    const ta = document.getElementById('e-input');
    ta.focus();
    ta.setSelectionRange(ta.value.length, ta.value.length);
  }
}
