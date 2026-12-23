// Notion API を呼ぶ部分。トークンは Supabase の Edge Function の Secrets「NOTION_TOKEN」にだけ置く。
import { DATA_SOURCE_ID, normId } from './map.ts'

const API = 'https://api.notion.com/v1'
const VERSION = '2025-09-03'

export class NotionError extends Error {
  status: number
  code: string
  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

export function notionToken(): string | null {
  const t = Deno.env.get('NOTION_TOKEN')
  return t && t.trim() ? t.trim() : null
}

export function hasToken(): boolean { return !!notionToken() }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export async function notion(path: string, opts: { method?: string; body?: unknown } = {}): Promise<any> {
  const token = notionToken()
  if (!token) throw new NotionError(0, 'notion_token_missing', 'NOTION_TOKEN が設定されていません')
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch(API + path, {
      method: opts.method || 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        'Notion-Version': VERSION,
        ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: AbortSignal.timeout(30000),
    })
    if (res.status === 429 || res.status >= 500) {
      // 呼び出しの上限（平均で1秒に3回）に当たったら、言われた秒数だけ待ってやり直す
      const wait = Number(res.headers.get('retry-after')) || (attempt + 1)
      await sleep(Math.min(wait, 10) * 1000)
      continue
    }
    const text = await res.text()
    const data = text ? JSON.parse(text) : {}
    if (!res.ok) throw new NotionError(res.status, data.code || 'notion_error', data.message || text)
    return data
  }
  throw new NotionError(429, 'rate_limited', 'Notion が混み合っています。少しおいてもう一度お試しください')
}

export const getDataSource = () => notion(`/data_sources/${DATA_SOURCE_ID}`)
export const getPage = (id: string) => notion(`/pages/${normId(id)}`)
export const updatePage = (id: string, properties: Record<string, unknown>) =>
  notion(`/pages/${normId(id)}`, { method: 'PATCH', body: { properties } })
export const createPage = (body: Record<string, unknown>) => notion('/pages', { method: 'POST', body })
export const deleteBlock = (id: string) => notion(`/blocks/${id}`, { method: 'DELETE' })

// インプットリストの全ページ（filter があれば絞り込み）
export async function queryAll(filter?: unknown, dataSourceId: string = DATA_SOURCE_ID): Promise<any[]> {
  const out: any[] = []
  let cursor: string | undefined
  do {
    const body: any = { page_size: 100 }
    if (filter) body.filter = filter
    if (cursor) body.start_cursor = cursor
    const r = await notion(`/data_sources/${dataSourceId}/query`, { method: 'POST', body })
    out.push(...(r.results || []).filter((p: any) => p.object === 'page'))
    cursor = r.has_more ? r.next_cursor : undefined
  } while (cursor)
  return out
}

// ページがインプットリストのものか
export function inOurList(page: any): boolean {
  const p = page?.parent || {}
  const ds = p.data_source_id || (p.type === 'data_source_id' ? p.data_source_id : null)
  return !!ds && normId(ds) === DATA_SOURCE_ID
}

// ブロックの子をすべて。depth > 0 なら子の子も（_children に入れる）
export async function listChildren(id: string, depth = 0): Promise<any[]> {
  const out: any[] = []
  let cursor: string | undefined
  do {
    const q = cursor ? `?page_size=100&start_cursor=${cursor}` : '?page_size=100'
    const r = await notion(`/blocks/${id}/children${q}`)
    out.push(...(r.results || []))
    cursor = r.has_more ? r.next_cursor : undefined
  } while (cursor)
  if (depth > 0) {
    for (const b of out) if (b.has_children && b.type !== 'child_page' && b.type !== 'child_database') {
      b._children = await listChildren(b.id, depth - 1)
    }
  }
  return out
}

// ブロックを足す（100個ずつ）。after を渡すとそのブロックの直後に入れる。
export async function appendChildren(parentId: string, children: any[], after?: string): Promise<any[]> {
  const created: any[] = []
  let prev = after
  for (let i = 0; i < children.length; i += 100) {
    const body: any = { children: children.slice(i, i + 100) }
    if (prev) body.after = prev
    const r = await notion(`/blocks/${parentId}/children`, { method: 'PATCH', body })
    const res = r.results || []
    created.push(...res)
    if (prev && res.length) prev = res[res.length - 1].id
  }
  return created
}

// 画像を Notion に上げて、file_upload の id を返す（1回の添付に1つ使う）
export async function uploadFile(bytes: Uint8Array, filename: string, contentType: string): Promise<string> {
  const token = notionToken()
  if (!token) throw new NotionError(0, 'notion_token_missing', 'NOTION_TOKEN が設定されていません')
  const fu = await notion('/file_uploads', { method: 'POST', body: { mode: 'single_part', filename, content_type: contentType } })
  const form = new FormData()
  form.append('file', new Blob([bytes as Uint8Array<ArrayBuffer>], { type: contentType }), filename)
  const res = await fetch(`${API}/file_uploads/${fu.id}/send`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Notion-Version': VERSION },
    body: form,
  })
  if (!res.ok) throw new NotionError(res.status, 'file_upload_failed', await res.text())
  return fu.id
}

export function errorBody(e: unknown) {
  if (e instanceof NotionError) {
    if (e.code === 'notion_token_missing') return { error: 'notion_token_missing', message: 'Notionとの接続がまだ設定されていません' }
    if (e.status === 401) return { error: 'notion_unauthorized', message: 'Notionのトークンが正しくないか、無効になっています' }
    if (e.status === 404) return { error: 'notion_not_found', message: 'Notionで見つかりません（連携がインプットリストに追加されているか確認してください）' }
    return { error: e.code, message: e.message }
  }
  return { error: 'internal', message: String((e as Error)?.message || e) }
}
