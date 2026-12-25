// Supabase Edge Function: shop-sync
// 行きたい店の写し（shop_items）を Notion の「Eat Out & Space Log」にそろえる。1ファイルで完結（ほかの関数と共有しない）。
//   呼ぶ人：サイト（ログイン中の本人）、pg_cron の毎晩の取り直しと毎朝の取り込み（このチャンネルの定期処理）（x-book-cron の合言葉）
//   受け取るもの（JSON）：
//     { mode: 'status' }          Eat Out が読めるか（Notion の連携に Eat Out をつないであるか）と、最寄り駅・イベント種の選択肢
//     { mode: 'create', item, force }  食べログのリンクから Eat Out にページを作る（行きたい・行ったのどちらも）。
//                                 item.wish_id があって「行った」なら、その行きたい店のページを訪問記録に書き換える。
//                                 店名・ジャンル・最寄り駅などが空のものは、毎朝の取り込みがリンクを読んで埋める
//     { mode: 'wish' }            「状態：行きたい」のページを全部取り直す（毎晩・再読み込み）
//     { mode: 'page', id }        1ページだけ取り直す（毎朝の取り込みがページを作った・埋めた直後）
//     { mode: 'visits', url }     同じ食べログのお店で、行ったことのある回数と最後に行った日
//     { mode: 'visited', id }     「行った」にする（状態を行った、日付が空なら今日）
// verify_jwt は false で配置し、中で本人か定時実行かを確かめる。
import { createClient } from 'npm:@supabase/supabase-js@2'

const EATOUT = '16faf2a6-da27-81e4-9b91-000b2a26852b'   // Eat Out & Space Log のデータソースid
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

async function config(db: any, key: string): Promise<string | null> {
  const { data } = await db.from('book_config').select('value').eq('key', key).maybeSingle()
  return data?.value ?? null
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
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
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
async function query(filter: unknown): Promise<any[]> {
  const out: any[] = []
  let cursor: string | undefined
  do {
    const body: any = { page_size: 100, filter }
    if (cursor) body.start_cursor = cursor
    const r = await notion(`/data_sources/${EATOUT}/query`, { method: 'POST', body })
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

function toRow(p: any, owner: string) {
  const o = p.properties || {}
  const status = o['状態']?.select?.name ?? null
  return {
    id: normId(p.id), user_id: owner,
    name: plain(o['店名']?.title),
    url: o['URL']?.url || null,
    status,
    genres: (o['ジャンル']?.multi_select || []).map((x: any) => x.name),
    station: o['最寄り駅']?.select?.name ?? null,
    place: plain(o['場所']?.rich_text),
    reason: plain(o['きっかけ']?.rich_text),
    visited_on: jstDay(o['日付']?.date?.start),
    notion_url: p.url || null,
    notion_created_at: p.created_time || null,
    notion_edited_at: p.last_edited_time || null,
    synced_at: new Date().toISOString(),
    // 写しに並べるのは「行きたい」だけ。行った・削除したページは隠す
    removed: !!(p.in_trash || p.archived || p.is_archived) || status !== '行きたい',
  }
}

// 食べログのお店の番号（URL の最後の数字）
const tabelogId = (url: string) => (String(url || '').match(/tabelog\.com\/(?:[a-z]{2}\/)?[a-z]+\/A\d{4}\/A\d{6}\/(\d{6,9})/) || [])[1] || null

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  const db = admin()
  try {
    const owner = await who(req, db)
    if (owner instanceof Response) return owner
    const body = await req.json().catch(() => ({}))
    const mode = String(body.mode || 'status')

    if (mode === 'status') {
      if (!token()) return json({ notion_connected: false, eatout: false })
      try {
        const ds = await notion(`/data_sources/${EATOUT}`)
        const names = (k: string) => (ds.properties?.[k]?.select?.options || ds.properties?.[k]?.multi_select?.options || []).map((x: any) => x.name)
        return json({ notion_connected: true, eatout: true, options: { station: names('最寄り駅'), event: names('イベント種'), genre: names('ジャンル') } })
      } catch (e) { return json({ notion_connected: true, eatout: false, message: (e as Error).message }) }
    }

    if (mode === 'create') {
      const it = body.item || {}
      const url = String(it.url || '')
      const tid = tabelogId(url)
      if (!tid) return json({ error: 'bad_input', message: '食べログのお店のリンクではありません' }, 400)
      const status = it.status === '行った' ? '行った' : '行きたい'
      // 行きたい店が二重にならないように（行った記録は1回ごとに1ページなので重なってよい）
      if (status === '行きたい' && !body.force) {
        const same = (await query({ property: 'URL', url: { contains: `/${tid}` } }))
          .map((p) => toRow(p, owner)).filter((r) => tabelogId(r.url || '') === tid && r.status === '行きたい')
        if (same.length) return json({ duplicate: { id: same[0].id, name: same[0].name } })
      }
      const txt = (v: unknown) => [{ type: 'text', text: { content: String(v).slice(0, 1900) } }]
      const props: any = {
        '店名': { title: it.name ? txt(it.name) : [] },
        'URL': { url },
        '状態': { select: { name: status } },
      }
      if (it.station) props['最寄り駅'] = { select: { name: String(it.station).slice(0, 90) } }
      if (it.reason) props['きっかけ'] = { rich_text: txt(it.reason) }
      if (status === '行った') {
        if (it.date) props['日付'] = { date: { start: String(it.date) } }
        if (it.event) props['イベント種'] = { select: { name: String(it.event).slice(0, 90) } }
        if (it.people) props['参加者'] = { rich_text: txt(it.people) }
        if (it.price !== undefined && it.price !== null && it.price !== '' && !Number.isNaN(Number(it.price))) props['価格'] = { number: Number(it.price) }
        if (it.food) props['食事内容'] = { rich_text: txt(it.food) }
        if (it.review) props['店の評価'] = { rich_text: txt(it.review) }
        if (it.place) props['場所'] = { rich_text: txt(it.place) }
      }
      // 行きたい店に入っていたお店に行ったときは、そのページを訪問記録にする（新しいページは作らない）
      let page: any
      if (status === '行った' && it.wish_id) {
        const wp = await notion(`/pages/${normId(it.wish_id)}`)
        if (normId(wp.parent?.data_source_id) !== EATOUT || tabelogId(wp.properties?.URL?.url || '') !== tid) return json({ error: 'bad_input', message: '行きたい店のページが見つかりません' }, 400)
        if (!it.name) delete props['店名']
        page = await notion(`/pages/${normId(it.wish_id)}`, { method: 'PATCH', body: { properties: props } })
      } else {
        page = await notion('/pages', { method: 'POST', body: { parent: { type: 'data_source_id', data_source_id: EATOUT }, properties: props } })
      }
      const row = toRow(page, owner)
      await db.from('shop_items').upsert(row, { onConflict: 'id' })
      // 毎朝の取り込みが空の項目（店名・ジャンル・最寄り駅）を食べログから埋められるように、受け箱に記録を残す
      const now = new Date().toISOString()
      await db.from('shelf_inbox').insert({
        user_id: owner, kind: 'shop', input: String(body.input || url).slice(0, 2000), url,
        title_hint: it.name || null, preset: it, status: 'done', notion_page_id: row.id, processed_at: now,
      })
      return json({ item: row })
    }

    if (mode === 'wish') {
      const pages = await query({ property: '状態', select: { equals: '行きたい' } })
      const rows = pages.map((p) => toRow(p, owner))
      for (let i = 0; i < rows.length; i += 200) {
        const { error } = await db.from('shop_items').upsert(rows.slice(i, i + 200), { onConflict: 'id' })
        if (error) throw error
      }
      // 「行きたい」から外れたものを隠す
      const keep = new Set(rows.map((r) => r.id))
      const { data: cur } = await db.from('shop_items').select('id').eq('user_id', owner).eq('removed', false)
      const gone = (cur || []).map((r: any) => r.id).filter((id: string) => !keep.has(id))
      if (gone.length) await db.from('shop_items').update({ removed: true, synced_at: new Date().toISOString() }).in('id', gone)
      return json({ wish: rows.length, hidden: gone.length })
    }

    if (mode === 'page') {
      const id = normId(body.id)
      let p: any
      try { p = await notion(`/pages/${id}`) } catch (e) {
        if (e instanceof NotionError && (e.status === 404 || e.status === 400)) {
          await db.from('shop_items').update({ removed: true }).eq('id', id).eq('user_id', owner)
          return json({ item: null })
        }
        throw e
      }
      if (normId(p.parent?.data_source_id) !== EATOUT) return json({ error: 'not_eatout', message: 'Eat Out のページではありません' }, 400)
      const row = toRow(p, owner)
      const { error } = await db.from('shop_items').upsert(row, { onConflict: 'id' })
      if (error) throw error
      return json({ item: row })
    }

    if (mode === 'visits') {
      const tid = tabelogId(body.url)
      if (!tid) return json({ error: 'bad_input', message: '食べログのお店のリンクではありません' }, 400)
      const pages = await query({ property: 'URL', url: { contains: `/${tid}` } })
      const rows = pages.map((p) => toRow(p, owner)).filter((r) => tabelogId(r.url || '') === tid)
      const went = rows.filter((r) => r.status !== '行きたい')
      const last = went.map((r) => r.visited_on).filter(Boolean).sort().pop() || null
      const wish = rows.find((r) => r.status === '行きたい') || null
      return json({ visits: went.length, last_visit: last, wish: wish ? { id: wish.id, name: wish.name } : null })
    }

    if (mode === 'visited') {
      const id = normId(body.id)
      const p = await notion(`/pages/${id}`)
      if (normId(p.parent?.data_source_id) !== EATOUT) return json({ error: 'not_eatout', message: 'Eat Out のページではありません' }, 400)
      const props: any = { '状態': { select: { name: '行った' } } }
      if (!p.properties?.['日付']?.date?.start) props['日付'] = { date: { start: jstDay(new Date().toISOString()) } }
      const np = await notion(`/pages/${id}`, { method: 'PATCH', body: { properties: props } })
      const row = toRow(np, owner)
      await db.from('shop_items').upsert(row, { onConflict: 'id' })
      return json({ item: row })
    }

    return json({ error: 'bad_mode' }, 400)
  } catch (e) {
    const status = e instanceof NotionError ? e.status : 0
    const code = e instanceof NotionError ? e.code : 'internal'
    const msg = code === 'object_not_found' || status === 404
      ? 'NotionのEat Outが読めません。Notionの連携にEat Outをつないでください'
      : String((e as Error)?.message || e)
    return json({ error: code, message: msg }, 500)
  }
})
