// Notion のページ・スキーマと、写しテーブル（book_items / book_options）の行を行き来する部分。
// Deno の機能は使わない（node でも試せるように）。

export const DATA_SOURCE_ID = '1684caab-a5b1-4e7e-8f46-b875cd889d07'
// テンプレートのページ（本棚には出さない）
export const TEMPLATE_IDS = ['31faf2a6-da27-808d-b1d1-f9b0cb30def1']
export const isTemplate = (page: any) => TEMPLATE_IDS.includes(normId(page?.id))
// 「Tag_Domain」（1冊に1つの大分類）は別のデータベースのページを指すリレーション。その一覧の data source
export const DOMAIN_DATA_SOURCE_ID = 'cb27f872-d5b2-4841-ba1d-bb9857012c32'

// 写しの列 → Notion のプロパティ名と型
export const FIELDS: Record<string, { prop: string; type: string }> = {
  title: { prop: 'Title', type: 'title' },
  authors: { prop: '著者・作者', type: 'rich_text' },
  isbn: { prop: 'ISBN', type: 'rich_text' },
  publisher: { prop: '出版社', type: 'select' },
  published_year: { prop: '出版年', type: 'number' },
  url: { prop: 'URL', type: 'url' },
  status: { prop: 'ステータス', type: 'status' },
  kind: { prop: '種別', type: 'select' },
  source_ids: { prop: '元ネタ', type: 'relation' },
  tags: { prop: 'Tag', type: 'multi_select' },
  budget_source: { prop: '予算源', type: 'select' },
  storage_place: { prop: '保管場所', type: 'select' },
  acquired_on: { prop: '取得日付', type: 'date' },
  comment: { prop: '購入・保存の理由・一言感想', type: 'rich_text' },
  needs_check: { prop: '要確認', type: 'checkbox' },
  needs_check_reason: { prop: '要確認の理由', type: 'rich_text' },
  domain_ids: { prop: 'Tag_Domain', type: 'relation' },
  referrer: { prop: '紹介元', type: 'select' },
  nature: { prop: '本の性質', type: 'select' },
  finished_on: { prop: '読了日', type: 'date' },
}
export const COVER_PROP = '表紙'

// 選択肢を写すプロパティ（写しの prop 名 → Notion のプロパティ名）
export const OPTION_PROPS: Record<string, string> = {
  kind: '種別', status: 'ステータス', publisher: '出版社',
  budget_source: '予算源', storage_place: '保管場所', tags: 'Tag', referrer: '紹介元', nature: '本の性質',
}

export const STATUS_GROUPS = ['未着手', '読書中', '読了']
const GROUP_BY_NAME: Record<string, string> = {
  'to-do': '未着手', 'to_do': '未着手', 'todo': '未着手', '未着手': '未着手', 'not started': '未着手',
  'in progress': '読書中', 'in_progress': '読書中', '進行中': '読書中',
  'complete': '読了', 'completed': '読了', 'done': '読了', '完了': '読了',
}
// スキーマが読めないときのための既定（2026-12-23 時点のグループ分け）
export const DEFAULT_STATUS_GROUP: Record<string, string> = {
  '未購入': '未着手', '積読': '未着手', '見たい': '未着手', '読書中': '読書中',
  '読了扱い': '読了', '完全読破': '読了', '視聴済': '読了',
}

export function normId(id: string | null | undefined): string {
  const h = String(id || '').replace(/[^0-9a-f]/gi, '').toLowerCase()
  if (h.length !== 32) return String(id || '')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

export function plain(rt: any[] | undefined | null): string {
  return (rt || []).map((t: any) => t.plain_text ?? t.text?.content ?? '').join('')
}

// 2000字ごとに分けた rich_text（Notion の1要素の上限が2000字のため）
export function richText(s: string | null | undefined): any[] {
  const str = String(s ?? '')
  if (!str) return []
  const out: any[] = []
  for (let i = 0; i < str.length; i += 2000) out.push({ type: 'text', text: { content: str.slice(i, i + 2000) } })
  return out
}

// 表紙ファイルの目印：一時URLの ? より前（同じファイルなら同じ）。外部URLならそのURL。
export function coverOf(page: any): { url: string; key: string; name: string } | null {
  const files = page?.properties?.[COVER_PROP]?.files || []
  for (const f of files) {
    const url = f.type === 'external' ? f.external?.url : f.file?.url
    if (!url) continue
    return { url, key: String(url).split('?')[0], name: f.name || '' }
  }
  return null
}

// スキーマのステータスのグループ → { 選択肢名: 未着手/読書中/読了 }
export function statusGroupMap(ds: any): Record<string, string> {
  const st = ds?.properties?.['ステータス']?.status
  if (!st) return { ...DEFAULT_STATUS_GROUP }
  const idToName: Record<string, string> = {}
  for (const o of st.options || []) idToName[o.id] = o.name
  const out: Record<string, string> = {}
  ;(st.groups || []).forEach((g: any, i: number) => {
    const label = GROUP_BY_NAME[String(g.name || '').toLowerCase()] || STATUS_GROUPS[Math.min(i, 2)]
    for (const oid of g.option_ids || []) if (idToName[oid]) out[idToName[oid]] = label
  })
  return Object.keys(out).length ? out : { ...DEFAULT_STATUS_GROUP }
}

// Tag_Domain のページ（タイトルが分類名）→ 選択肢の行（prop 'domain'、ref_id にページid）
export function domainPagesToOptions(pages: any[], userId: string): any[] {
  return pages
    .filter((pg: any) => !(pg.in_trash || pg.archived || pg.is_archived))
    .map((pg: any) => {
      const t = Object.values(pg.properties || {}).find((v: any) => v?.type === 'title') as any
      return { name: plain(t?.title), ref_id: normId(pg.id), created: pg.created_time || '' }
    })
    .filter((o) => o.name)
    .sort((a, b) => a.created.localeCompare(b.created))
    .map((o, i) => ({ user_id: userId, prop: 'domain', name: o.name, color: null, grp: null, sort: i, ref_id: o.ref_id }))
}

export function schemaToOptions(ds: any, userId: string): any[] {
  const rows: any[] = []
  const groups = statusGroupMap(ds)
  for (const [key, propName] of Object.entries(OPTION_PROPS)) {
    const p = ds?.properties?.[propName]
    if (!p) continue
    const opts = p[p.type]?.options || []
    opts.forEach((o: any, i: number) => rows.push({
      user_id: userId, prop: key, name: o.name, color: o.color || null,
      grp: key === 'status' ? (groups[o.name] || null) : null, sort: i, ref_id: null,
    }))
  }
  return rows
}

// 日付（時刻つきなら日本時間の日付にする）
export function jstDate(v: string | null | undefined): string | null {
  if (!v) return null
  const s = String(v)
  if (s.length <= 10) return s
  const d = new Date(s)
  if (Number.isNaN(d.getTime())) return s.slice(0, 10)
  return new Date(d.getTime() + 9 * 3600000).toISOString().slice(0, 10)
}

export function pageToItem(page: any, userId: string, groups: Record<string, string>): any {
  const p = page.properties || {}
  const sel = (name: string) => p[name]?.select?.name ?? null
  const status = p['ステータス']?.status?.name ?? null
  const year = p['出版年']?.number
  const cover = coverOf(page)
  return {
    id: normId(page.id),
    user_id: userId,
    kind: sel('種別'),
    title: plain(p['Title']?.title),
    authors: plain(p['著者・作者']?.rich_text),
    isbn: plain(p['ISBN']?.rich_text).replace(/[^0-9Xx]/g, '') || null,
    publisher: sel('出版社'),
    published_year: typeof year === 'number' ? Math.round(year) : null,
    url: p['URL']?.url || null,
    status,
    status_group: status ? (groups[status] || DEFAULT_STATUS_GROUP[status] || null) : null,
    source_ids: (p['元ネタ']?.relation || []).map((r: any) => normId(r.id)),
    tags: (p['Tag']?.multi_select || []).map((o: any) => o.name),
    budget_source: sel('予算源'),
    storage_place: sel('保管場所'),
    acquired_on: jstDate(p['取得日付']?.date?.start),
    comment: plain(p['購入・保存の理由・一言感想']?.rich_text),
    needs_check: !!p['要確認']?.checkbox,
    needs_check_reason: plain(p['要確認の理由']?.rich_text),
    domain_ids: (p['Tag_Domain']?.relation || []).map((r: any) => normId(r.id)),
    referrer: sel('紹介元'),
    nature: sel('本の性質'),
    finished_on: jstDate(p['読了日']?.date?.start),
    cover_src_key: cover ? cover.key : null,
    cover_src_url: cover ? cover.url : null,
    notion_url: page.url || null,
    notion_created_at: page.created_time || null,
    notion_edited_at: page.last_edited_time || null,
    synced_at: new Date().toISOString(),
    removed: !!(page.in_trash || page.archived || page.is_archived),
  }
}

// 写しの列の値 → Notion のプロパティの値（変えた項目だけを送るのに使う）
export function fieldToProp(field: string, value: any): [string, any] | null {
  const f = FIELDS[field]
  if (!f) return null
  const v = value === '' ? null : value
  switch (f.type) {
    case 'title': return [f.prop, { title: richText(v) }]
    case 'rich_text': return [f.prop, { rich_text: richText(v) }]
    case 'select': return [f.prop, { select: v ? { name: String(v) } : null }]
    case 'status': return [f.prop, { status: v ? { name: String(v) } : null }]
    case 'multi_select': return [f.prop, { multi_select: (Array.isArray(v) ? v : []).filter(Boolean).map((n: string) => ({ name: n })) }]
    case 'relation': return [f.prop, { relation: (Array.isArray(v) ? v : []).filter(Boolean).map((id: string) => ({ id: normId(id) })) }]
    case 'number': {
      const n = v == null ? null : Number(v)
      return [f.prop, { number: n == null || Number.isNaN(n) ? null : n }]
    }
    case 'url': return [f.prop, { url: v ? String(v) : null }]
    case 'date': return [f.prop, { date: v ? { start: String(v).slice(0, 10) } : null }]
    case 'checkbox': return [f.prop, { checkbox: !!v }]
  }
  return null
}

export function changesToProps(changes: Record<string, any>): Record<string, any> {
  const props: Record<string, any> = {}
  for (const [k, v] of Object.entries(changes || {})) {
    const e = fieldToProp(k, v)
    if (e) props[e[0]] = e[1]
  }
  return props
}

// ── 本文（ブロック） ──

const TEXT_TYPES = ['paragraph', 'heading_1', 'heading_2', 'heading_3', 'bulleted_list_item',
  'numbered_list_item', 'to_do', 'toggle', 'quote', 'callout', 'code']

export function blockText(b: any): string {
  const v = b?.[b.type]
  if (!v) return ''
  if (v.rich_text) return plain(v.rich_text)
  return ''
}

// 画面に出すための簡単な形（type, text, url, children）
export function simplifyBlocks(blocks: any[]): any[] {
  return (blocks || []).map((b: any) => {
    const v = b[b.type] || {}
    const o: any = { type: b.type, text: blockText(b) }
    if (b.type === 'to_do') o.checked = !!v.checked
    if (b.type === 'image') o.url = v.type === 'external' ? v.external?.url : v.file?.url
    if (b.type === 'bookmark' || b.type === 'embed' || b.type === 'video' || b.type === 'link_preview') o.url = v.url || v.external?.url || v.file?.url
    if (b.type === 'child_page') o.text = v.title || ''
    if (b._children) o.children = simplifyBlocks(b._children)
    return o
  })
}

function isHeading(b: any) { return /^heading_[123]$/.test(b?.type) }

// 見出し（🌟内容メモ など）の下にあるブロックの範囲。見つからなければ null。
export function sectionAfterHeading(blocks: any[], label: string): { heading: any; items: any[]; next: any | null } | null {
  const idx = blocks.findIndex((b) => isHeading(b) && blockText(b).replace(/\s/g, '').includes(label))
  if (idx < 0) return null
  const items: any[] = []
  let next = null
  for (let i = idx + 1; i < blocks.length; i++) {
    const b = blocks[i]
    // 同じか上の階層の見出しが来たら、そこで区切る
    if (isHeading(b) && Number(b.type.slice(-1)) <= Number(blocks[idx].type.slice(-1))) { next = b; break }
    items.push(b)
  }
  return { heading: blocks[idx], items, next }
}

// 読書メモとして文字にできないブロック（画像・表・子ページなど）
export function unsupportedBlocks(items: any[]): string[] {
  const bad = new Set<string>()
  const walk = (list: any[]) => {
    for (const b of list || []) {
      if (!TEXT_TYPES.includes(b.type) && b.type !== 'divider') bad.add(b.type)
      if (b._children) walk(b._children)
    }
  }
  walk(items)
  return [...bad]
}

// ブロック → 読書メモの文字。入れ子は2文字ずつ字下げ。
export function blocksToText(items: any[], depth = 0): string {
  const lines: string[] = []
  const pad = '  '.repeat(depth)
  for (const b of items || []) {
    let t = blockText(b)
    if (b.type === 'bulleted_list_item') t = '・' + t
    else if (b.type === 'numbered_list_item') t = '1. ' + t
    else if (b.type === 'to_do') t = (b.to_do?.checked ? '☑ ' : '☐ ') + t
    else if (b.type === 'divider') t = '---'
    lines.push(...t.split('\n').map((l) => pad + l))
    if (b._children) { const c = blocksToText(b._children, depth + 1); if (c) lines.push(c) }
  }
  return lines.join('\n')
}

// 照合用の値に使う、Notion 側の中身の文字（型も入れる）
export function sectionSignature(items: any[]): string {
  const walk = (list: any[], d: number): string =>
    (list || []).map((b) => `${d}|${b.type}|${blockText(b)}` + (b._children ? '\n' + walk(b._children, d + 1) : '')).join('\n')
  return walk(items, 0)
}

// 読書メモの文字 → 段落ブロック（1行＝1段落。空行は空の段落）
export function textToParagraphs(text: string): any[] {
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n')
  while (lines.length && lines[lines.length - 1] === '') lines.pop()
  return lines.map((l) => ({ object: 'block', type: 'paragraph', paragraph: { rich_text: richText(l) } }))
}

// 読書メモを反映するときの段取り：残すブロックの数、消すブロック、足す段落
export function planPush(existing: any[], body: string): { keep: number; remove: any[]; add: any[] } {
  const want = textToParagraphs(body)
  const lines = String(body ?? '').replace(/\r\n?/g, '\n').split('\n')
  let keep = 0
  while (keep < existing.length && keep < want.length) {
    const b = existing[keep]
    if (b.type !== 'paragraph' || b.has_children || blockText(b) !== lines[keep]) break
    keep++
  }
  return { keep, remove: existing.slice(keep), add: want.slice(keep) }
}
