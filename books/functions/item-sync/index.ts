// Supabase Edge Function: item-sync
// 持ち物の写し（belonging_items）を Notion の「現在の所有物一覧」にそろえる。1ファイルで完結（ほかの関数と共有しない）。
//   呼ぶ人：サイト（ログイン中の本人）、pg_cron の毎晩の取り直しと毎朝の取り込み（このチャンネルの定期処理）（x-book-cron の合言葉）
//   受け取るもの（JSON）：
//     { mode: 'status' }               所有物一覧が読めるか（Notion の連携につないであるか）と、タグ・保管場所の選択肢
//     { mode: 'create', item, force }  所有物一覧にページを作る（欲しい・持っている）。同じURLのページがあれば duplicate を返す
//     { mode: 'full', photos }         全ページを取り直す（photos: true なら続けて写真も）
//     { mode: 'delta', photos }        前回から Notion で変わったページだけ取り直す（毎晩）
//     { mode: 'page', id }             1ページだけ取り直し、写真も確かめる（毎朝の取り込みがページを埋めた直後など）
//     { mode: 'set', id, action }      状態を変える：bought（買った＝持っている、入手時期が空なら今日）／let_go（手放した）
//     { mode: 'photos', ids }          本文の最初の画像を縮小して Storage に置く（時間と枚数の上限まで。残りは次回）
// 写真は book-covers バケット（非公開）の <ユーザーid>/items/<ページid>.jpg に置く。
// verify_jwt は false で配置し、中で本人か定時実行かを確かめる。
import { createClient } from 'npm:@supabase/supabase-js@2'
import { decode, Image } from 'jsr:@matmen/imagescript@1.3.1'

const ITEMS = '01799e86-5ae9-4c50-98e1-6dde05ea953c'   // 現在の所有物一覧のデータソースid
const BUCKET = 'book-covers'
const THUMB_WIDTH = 320
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (obj: unknown, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { ...cors, 'content-type': 'application/json' } })

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!
const admin = () => createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } })
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function config(db: any, key: string): Promise<string | null> {
  // 起動直後に1回だけ読めないことがあるので、一度だけやり直す
  for (let i = 0; i < 2; i++) {
    const { data, error } = await db.from('book_config').select('value').eq('key', key).maybeSingle()
    if (!error && data?.value) return data.value
    if (i === 0) await sleep(300)
  }
  return null
}
function same(a: string, b: string) {
  if (a.length !== b.length) return false
  let r = 0
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return r === 0
}
// 本人か定時実行なら持ち主の id、違えば Response
async function who(req: Request, db: any): Promise<string | Response> {
  const owner = await config(db, 'owner_id')
  if (!owner) return json({ error: 'owner_not_configured' }, 500)
  const cron = req.headers.get('x-book-cron')
  if (cron) {
    const want = await config(db, 'cron_secret')
    return want && same(cron, want) ? owner : json({ error: 'unauthorized' }, 401)
  }
  const auth = req.headers.get('Authorization')
  if (!auth) return json({ error: 'unauthorized' }, 401)
  const uc = createClient(SUPABASE_URL, ANON_KEY, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } })
  const { data: { user } } = await uc.auth.getUser()
  if (!user) return json({ error: 'unauthorized' }, 401)
  return user.id === owner ? owner : json({ error: 'forbidden' }, 403)
}

/* ── Notion ── */
class NotionError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message) }
}
const token = () => (Deno.env.get('NOTION_TOKEN') || '').trim()
async function notion(path: string, opts: { method?: string; body?: unknown } = {}): Promise<any> {
  if (!token()) throw new NotionError(0, 'notion_token_missing', 'Notionとの接続がまだ設定されていません')
  for (let i = 0; i < 4; i++) {
    const res = await fetch('https://api.notion.com/v1' + path, {
      method: opts.method || 'GET',
      headers: {
        Authorization: `Bearer ${token()}`, 'Notion-Version': '2025-09-03',
        ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: AbortSignal.timeout(30000),
    })
    if (res.status === 429 || res.status >= 500) { await sleep(Math.min(Number(res.headers.get('retry-after')) || i + 1, 10) * 1000); continue }
    const text = await res.text()
    const data = text ? JSON.parse(text) : {}
    if (!res.ok) throw new NotionError(res.status, data.code || 'notion_error', data.message || text)
    return data
  }
  throw new NotionError(429, 'rate_limited', 'Notion が混み合っています。少しおいてもう一度お試しください')
}
async function query(filter?: unknown): Promise<any[]> {
  const out: any[] = []
  let cursor: string | undefined
  do {
    const body: any = { page_size: 100 }
    if (filter) body.filter = filter
    if (cursor) body.start_cursor = cursor
    const r = await notion(`/data_sources/${ITEMS}/query`, { method: 'POST', body })
    out.push(...(r.results || []).filter((p: any) => p.object === 'page'))
    cursor = r.has_more ? r.next_cursor : undefined
  } while (cursor)
  return out
}

const normId = (id: unknown) => {
  const s = String(id || '').replace(/[^0-9a-f]/gi, '').toLowerCase()
  return s.length === 32 ? `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}` : String(id || '')
}
const plain = (rt: any[] | undefined) => (rt || []).map((t) => t.plain_text ?? '').join('')
const jstDay = (iso?: string | null) => {
  if (!iso) return null
  if (iso.length <= 10) return iso
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso.slice(0, 10) : new Date(d.getTime() + 9 * 3600e3).toISOString().slice(0, 10)
}
const today = () => jstDay(new Date().toISOString())!

function toRow(p: any, owner: string) {
  const o = p.properties || {}
  const price = o['価格']?.number
  return {
    id: normId(p.id), user_id: owner,
    name: plain(o['項目']?.title),
    status: o['状態']?.select?.name ?? null,
    tags: (o['タグ']?.multi_select || []).map((x: any) => x.name),
    place: o['保管場所']?.select?.name ?? null,
    price: typeof price === 'number' ? Math.round(price) : null,
    acquired_on: jstDay(o['入手時期']?.date?.start),
    deadline: jstDay(o['期限']?.date?.start),
    url: o['URL']?.url || null,
    note: plain(o['入手経路・経緯・特徴など']?.rich_text),
    notion_url: p.url || null,
    notion_created_at: p.created_time || null,
    notion_edited_at: p.last_edited_time || null,
    synced_at: new Date().toISOString(),
    removed: !!(p.in_trash || p.archived || p.is_archived),
  }
}
async function upsert(db: any, rows: any[]) {
  for (let i = 0; i < rows.length; i += 200) {
    const { error } = await db.from('belonging_items').upsert(rows.slice(i, i + 200), { onConflict: 'id' })
    if (error) throw error
  }
}

/* ── 写真：本文の最初の画像 ── */
// 段組み（column_list → column）の中の画像も探す（左の段の最初の画像を使う）
async function firstImage(blockId: string, depth = 0): Promise<{ key: string; url: string } | null> {
  const r = await notion(`/blocks/${blockId}/children?page_size=30`)
  for (const b of r.results || []) {
    if (b.type === 'image') {
      const im = b.image || {}
      const url = im.type === 'file' ? im.file?.url : im.type === 'external' ? im.external?.url : null
      if (url) return { key: `${b.id}:${b.last_edited_time}`, url }
    } else if ((b.type === 'column_list' || b.type === 'column') && b.has_children && depth < 2) {
      const found = await firstImage(b.id, depth + 1)
      if (found) return found
    }
  }
  return null
}
async function fetchImage(url: string): Promise<Uint8Array | null> {
  if (!/^https:\/\//i.test(url)) return null
  const res = await fetch(url, { signal: AbortSignal.timeout(20000) })
  if (!res.ok) return null
  const bytes = new Uint8Array(await res.arrayBuffer())
  if (bytes.length < 200 || bytes.length > 8 * 1024 * 1024) return null
  return bytes
}
async function makeThumb(bytes: Uint8Array): Promise<Uint8Array | null> {
  try {
    const img = await decode(bytes)
    if (!(img instanceof Image)) return null
    if (img.width > THUMB_WIDTH) img.resize(THUMB_WIDTH, Image.RESIZE_AUTO)
    return await img.encodeJPEG(78)
  } catch (_) {
    return null   // 読めない形式（HEIC・WebP など）は取れなかったものとして覚える
  }
}
// 本文を確かめていない（または Notion で変わった）ページの写真をそろえる。時間か縮小枚数の上限で止め、残りは次回
async function syncPhotos(db: any, owner: string, onlyIds?: string[], budgetMs = 100000, maxThumbs = 6) {
  const started = Date.now()
  let q = db.from('belonging_items').select('id,photo_src_key,photo_key,photo_path,photo_checked_at,notion_edited_at').eq('user_id', owner).eq('removed', false)
  if (onlyIds?.length) q = q.in('id', onlyIds.map(normId))
  const { data: rows, error } = await q
  if (error) throw error
  const todo = (rows || []).filter((r: any) => onlyIds?.length || !r.photo_checked_at || (r.notion_edited_at && r.photo_checked_at < r.notion_edited_at))
  let done = 0, none = 0, failed = 0, thumbs = 0
  const queue = [...todo]
  const worker = async () => {
    while (queue.length && Date.now() - started < budgetMs && thumbs < maxThumbs) {
      const r = queue.shift()!
      try {
        const img = await firstImage(r.id)
        const now = new Date().toISOString()
        if (!img) {
          if (r.photo_path) await db.storage.from(BUCKET).remove([r.photo_path])
          await db.from('belonging_items').update({ photo_src_key: null, photo_key: null, photo_path: null, photo_checked_at: now }).eq('id', r.id)
          none++
          continue
        }
        if (r.photo_key === img.key || r.photo_key === 'x:' + img.key) {
          await db.from('belonging_items').update({ photo_src_key: img.key, photo_checked_at: now }).eq('id', r.id)
          continue
        }
        thumbs++
        const bytes = await fetchImage(img.url)
        const small = bytes ? await makeThumb(bytes) : null
        if (!small) {
          await db.from('belonging_items').update({ photo_src_key: img.key, photo_key: 'x:' + img.key, photo_checked_at: now }).eq('id', r.id)
          failed++
          continue
        }
        const path = `${owner}/items/${r.id}.jpg`
        const up = await db.storage.from(BUCKET).upload(path, small, { contentType: 'image/jpeg', upsert: true, cacheControl: '2592000' })
        if (up.error) { failed++; continue }
        await db.from('belonging_items').update({ photo_src_key: img.key, photo_key: img.key, photo_path: path, photo_checked_at: now }).eq('id', r.id)
        done++
      } catch (_e) {
        failed++
      }
    }
  }
  await Promise.all([worker(), worker(), worker()])
  return { photos_done: done, photos_none: none, photos_failed: failed, photos_pending: queue.length }
}

async function syncFull(db: any, owner: string) {
  const rows = (await query()).map((p) => toRow(p, owner))
  await upsert(db, rows)
  const keep = new Set(rows.map((r) => r.id))
  const { data: cur } = await db.from('belonging_items').select('id').eq('user_id', owner).eq('removed', false)
  const gone = (cur || []).map((r: any) => r.id).filter((id: string) => !keep.has(id))
  if (gone.length) await db.from('belonging_items').update({ removed: true, synced_at: new Date().toISOString() }).in('id', gone)
  return { fetched: rows.length, hidden: gone.length, mode: 'full' }
}
async function syncDelta(db: any, owner: string) {
  const { data: last } = await db.from('belonging_items').select('notion_edited_at')
    .eq('user_id', owner).order('notion_edited_at', { ascending: false, nullsFirst: false }).limit(1).maybeSingle()
  if (!last?.notion_edited_at) return await syncFull(db, owner)
  // Notion の最終更新日時は分単位なので、少し前から取り直す
  const since = new Date(new Date(last.notion_edited_at).getTime() - 3 * 60000).toISOString()
  const rows = (await query({ timestamp: 'last_edited_time', last_edited_time: { on_or_after: since } })).map((p) => toRow(p, owner))
  await upsert(db, rows)
  return { fetched: rows.length, mode: 'delta' }
}
async function syncPage(db: any, owner: string, id: string) {
  let p: any
  try { p = await notion(`/pages/${id}`) } catch (e) {
    if (e instanceof NotionError && (e.status === 404 || e.status === 400)) {
      await db.from('belonging_items').update({ removed: true }).eq('id', id).eq('user_id', owner)
      return null
    }
    throw e
  }
  if (normId(p.parent?.data_source_id) !== ITEMS) throw new NotionError(400, 'not_items', '所有物一覧のページではありません')
  const row = toRow(p, owner)
  await upsert(db, [row])
  return row
}
async function readRow(db: any, id: string) {
  const { data } = await db.from('belonging_items').select('*').eq('id', id).maybeSingle()
  return data
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  const db = admin()
  try {
    const owner = await who(req, db)
    if (owner instanceof Response) return owner
    const body = await req.json().catch(() => ({}))
    const mode = String(body.mode || 'status')

    if (mode === 'status') {
      if (!token()) return json({ notion_connected: false, items: false })
      try {
        const ds = await notion(`/data_sources/${ITEMS}`)
        const names = (k: string) => (ds.properties?.[k]?.select?.options || ds.properties?.[k]?.multi_select?.options || []).map((x: any) => x.name)
        return json({ notion_connected: true, items: true, options: { tags: names('タグ'), place: names('保管場所'), status: names('状態') } })
      } catch (e) { return json({ notion_connected: true, items: false, message: (e as Error).message }) }
    }

    if (mode === 'full' || mode === 'delta') {
      const r = mode === 'full' ? await syncFull(db, owner) : await syncDelta(db, owner)
      const ph = body.photos ? await syncPhotos(db, owner) : {}
      return json({ ...r, ...ph })
    }

    if (mode === 'photos') {
      return json(await syncPhotos(db, owner, Array.isArray(body.ids) ? body.ids : undefined))
    }

    if (mode === 'page') {
      const id = normId(body.id)
      const row = await syncPage(db, owner, id)
      if (row && !row.removed) await syncPhotos(db, owner, [id], 30000, 1)
      return json({ item: row ? await readRow(db, id) : null })
    }

    if (mode === 'create') {
      const it = body.item || {}
      const status = it.status === '持っている' ? '持っている' : '欲しい'
      const url = it.url ? String(it.url).trim() : ''
      if (url && !/^https?:\/\//i.test(url)) return json({ error: 'bad_input', message: 'リンクの形がおかしいようです' }, 400)
      if (!url && !it.name) return json({ error: 'bad_input', message: 'リンクか名前を入れてください' }, 400)
      // 同じリンクのページがすでにあれば知らせる（それでも登録するなら force）
      if (url && !body.force) {
        const dup = (await query({ property: 'URL', url: { equals: url } })).map((p) => toRow(p, owner)).filter((r) => !r.removed)
        if (dup.length) return json({ duplicate: { id: dup[0].id, name: dup[0].name, status: dup[0].status || '持っている' } })
      }
      const txt = (v: unknown) => [{ type: 'text', text: { content: String(v).slice(0, 1900) } }]
      const props: any = {
        '項目': { title: it.name ? txt(it.name) : [] },
        '状態': { select: { name: status } },
      }
      if (url) props['URL'] = { url }
      const price = it.price === '' || it.price == null ? NaN : Number(it.price)
      if (!Number.isNaN(price)) props['価格'] = { number: price }
      const tags = (Array.isArray(it.tags) ? it.tags : []).map((t: unknown) => String(t).slice(0, 90)).filter(Boolean)
      if (tags.length) props['タグ'] = { multi_select: tags.map((name: string) => ({ name })) }
      if (it.place) props['保管場所'] = { select: { name: String(it.place).slice(0, 90) } }
      if (it.note) props['入手経路・経緯・特徴など'] = { rich_text: txt(it.note) }
      if (status === '持っている') props['入手時期'] = { date: { start: it.acquired_on ? String(it.acquired_on).slice(0, 10) : today() } }
      const page = await notion('/pages', { method: 'POST', body: { parent: { type: 'data_source_id', data_source_id: ITEMS }, properties: props } })
      const row = toRow(page, owner)
      await upsert(db, [row])
      // 毎朝の取り込みが空の項目名・価格と写真をリンク先から埋められるように、受け箱に記録を残す（リンクがあるときだけ）
      if (url) {
        await db.from('shelf_inbox').insert({
          user_id: owner, kind: 'item', input: String(body.input || url).slice(0, 2000), url,
          title_hint: it.name || null, preset: it, status: 'done', notion_page_id: row.id, processed_at: new Date().toISOString(),
        })
      }
      return json({ item: await readRow(db, row.id) })
    }

    if (mode === 'set') {
      const id = normId(body.id)
      const p = await notion(`/pages/${id}`)
      if (normId(p.parent?.data_source_id) !== ITEMS) return json({ error: 'not_items', message: '所有物一覧のページではありません' }, 400)
      const action = String(body.action || '')
      const props: any = {}
      if (action === 'bought') {
        props['状態'] = { select: { name: '持っている' } }
        if (!p.properties?.['入手時期']?.date?.start) props['入手時期'] = { date: { start: today() } }
      } else if (action === 'let_go') {
        props['状態'] = { select: { name: '手放した' } }
      } else return json({ error: 'bad_input', message: '変え方が分かりません' }, 400)
      const np = await notion(`/pages/${id}`, { method: 'PATCH', body: { properties: props } })
      await upsert(db, [toRow(np, owner)])
      return json({ item: await readRow(db, id) })
    }

    return json({ error: 'bad_mode' }, 400)
  } catch (e) {
    const status = e instanceof NotionError ? e.status : 0
    const code = e instanceof NotionError ? e.code : 'internal'
    const msg = code === 'object_not_found' || status === 404
      ? 'Notionの所有物一覧が読めません。Notionの連携に所有物一覧をつないでください'
      : String((e as Error)?.message || e)
    return json({ error: code, message: msg }, 500)
  }
})
