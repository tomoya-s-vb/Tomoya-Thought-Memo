// Supabase Edge Function: shop-lookup（使っていない。記録用）
// 2026-12-25 に試したところ、Supabase のサーバーからは食べログのページが 403 で断られて読めなかった。
// そのため、お店の情報は毎日の取り込み（メインチャンネルの定期処理）が食べログを開いて埋める。この関数はアプリから呼ばない。
// 食べログのお店のリンクから、店名・ジャンル・最寄り駅・住所・予算・評価・営業時間・定休日などを読み取り、
// 登録画面の下書きを返す。Notion にもデータベースにも書かない（読むだけ）。
//   受け取るもの：{ input: 'https://tabelog.com/…/12345678/' }（s.tabelog.com や末尾に dtlrvwlst/ などが付いたものも可）
//   返すもの：{ draft: {name, genre[], station, address, area, budget_dinner, budget_lunch, rating, rating_count,
//                       hours, holiday, tel, image, lat, lng, url}, missing: [], notes: [] }
// ログインした本人か、定時実行と同じ合言葉（x-book-cron）でだけ使える。開くのは tabelog.com だけ。
import { createClient } from 'npm:@supabase/supabase-js@2'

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
async function allowed(req: Request, db: any): Promise<Response | null> {
  const cron = req.headers.get('x-book-cron')
  if (cron) {
    const want = await config(db, 'cron_secret')
    return want && same(cron, want) ? null : json({ error: 'unauthorized' }, 401)
  }
  const auth = req.headers.get('Authorization')
  if (!auth) return json({ error: 'unauthorized' }, 401)
  const uc = createClient(SUPABASE_URL, ANON_KEY, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } })
  const { data: { user } } = await uc.auth.getUser()
  if (!user) return json({ error: 'unauthorized' }, 401)
  return user.id === (await config(db, 'owner_id')) ? null : json({ error: 'forbidden' }, 403)
}

// 食べログのお店ページの URL に整える（https://tabelog.com/<県>/<A..>/<A..>/<番号>/）。違えば null
export function canonicalTabelog(input: string): string | null {
  let u: URL
  try { u = new URL(input.trim()) } catch { return null }
  if (!/^(s\.)?tabelog\.com$/.test(u.hostname)) return null
  const m = u.pathname.match(/^\/(?:en\/|cn\/|tw\/|kr\/)?([a-z]+)\/(A\d{4})\/(A\d{6})\/(\d{6,9})(?:\/|$)/)
  return m ? `https://tabelog.com/${m[1]}/${m[2]}/${m[3]}/${m[4]}/` : null
}

const decode = (s: string) => s
  .replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n))
  .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim()

// 店舗情報の表（<th>見出し</th><td>中身</td>）から1項目
function row(html: string, label: string): string | null {
  const re = new RegExp(`<th[^>]*>\\s*${label}\\s*</th>\\s*<td[^>]*>([\\s\\S]*?)</td>`)
  const m = html.match(re)
  return m ? decode(m[1]) : null
}

export function parseTabelog(html: string) {
  const d: Record<string, any> = {}
  // 構造化データ（Restaurant）
  for (const m of html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/g)) {
    try {
      const j = JSON.parse(m[1])
      for (const o of Array.isArray(j) ? j : [j]) {
        if (o?.['@type'] !== 'Restaurant') continue
        d.name ??= o.name
        if (o.servesCuisine) d.genre ??= String(o.servesCuisine).split(/[、,]/).map((s: string) => s.trim()).filter(Boolean)
        const a = o.address || {}
        if (a.streetAddress || a.addressLocality) d.address ??= [a.addressRegion, a.addressLocality, a.streetAddress].filter(Boolean).join('')
        d.tel ??= o.telephone || undefined
        d.budget_text ??= o.priceRange || undefined
        if (o.geo?.latitude) { d.lat ??= +o.geo.latitude; d.lng ??= +o.geo.longitude }
        if (o.aggregateRating?.ratingValue) {
          d.rating ??= +o.aggregateRating.ratingValue
          d.rating_count ??= +(o.aggregateRating.ratingCount || o.aggregateRating.reviewCount || 0) || undefined
        }
        if (o.image) d.image ??= Array.isArray(o.image) ? o.image[0] : o.image
      }
    } catch { /* 次へ */ }
  }
  // 画面の見出しまわり
  if (!d.name) {
    const m = html.match(/<h2 class="display-name">\s*<span>([\s\S]*?)<\/span>/) || html.match(/<meta property="og:title" content="([^"]+)"/)
    if (m) d.name = decode(m[1]).replace(/\s*-\s*.*?食べログ.*$/, '')
  }
  const st = row(html, '最寄り駅') ?? null
  const sm = html.match(/最寄り駅：?\s*<\/dt>\s*<dd[^>]*>([\s\S]*?)<\/dd>/)
  const stationText = sm ? decode(sm[1]) : st
  if (stationText) d.station = stationText.split(/[\s,、]/).find((s) => /駅$/.test(s))?.replace(/駅$/, '') || stationText.split('\n')[0]
  for (const m of html.matchAll(/c-rating-v3__time--(dinner|lunch)[\s\S]{0,400}?rdheader-budget__price-target[^>]*>([^<]+)</g)) {
    d[`budget_${m[1]}`] ??= decode(m[2])
  }
  if (!d.genre) { const g = row(html, 'ジャンル'); if (g) d.genre = g.split(/[、,]/).map((s) => s.trim()).filter(Boolean) }
  d.address ??= row(html, '住所')?.split('\n')[0] || undefined
  d.access = row(html, '交通手段') || undefined
  d.hours = row(html, '営業時間') || undefined
  d.holiday = row(html, '定休日') || undefined
  if (!d.rating) { const r = html.match(/rdheader-rating__score-val-dtl[^>]*>([\d.]+)</); if (r) d.rating = +r[1] }
  if (!d.image) { const i = html.match(/<meta property="og:image" content="([^"]+)"/); if (i) d.image = i[1] }
  const area = html.match(/<meta name="description" content="[^"]*?】([^】]*?)\s*\//)
  if (area) d.area = decode(area[1])
  for (const k of Object.keys(d)) if (d[k] === undefined || d[k] === '' || d[k] === '-') delete d[k]
  return d
}

const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1'
const UA_PC = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  const db = admin()
  try {
    const deny = await allowed(req, db)
    if (deny) return deny
    const body = await req.json().catch(() => ({}))
    const url = canonicalTabelog(String(body.input || ''))
    if (!url) return json({ error: 'bad_input', message: '食べログのお店のページのリンクを貼ってください' }, 400)
    const notes: string[] = []
    const res = await fetch(url, {
      headers: { 'User-Agent': body.mobile ? UA : UA_PC, 'Accept-Language': 'ja-JP,ja;q=0.9', Accept: 'text/html,application/xhtml+xml' },
      redirect: 'follow', signal: AbortSignal.timeout(12000),
    })
    const html = await res.text()
    const diag = { status: res.status, length: html.length, final_url: res.url, has_ldjson: html.includes('application/ld+json') }
    if (!res.ok) return json({ error: 'fetch_failed', message: `食べログのページを開けませんでした（${res.status}）`, diag }, 502)
    const draft: Record<string, any> = { ...parseTabelog(html), url }
    const fields = ['name', 'genre', 'station', 'address', 'budget_dinner', 'budget_lunch', 'rating', 'hours', 'holiday']
    const missing = fields.filter((f) => draft[f] == null)
    if (!draft.name) notes.push('お店の名前を読み取れませんでした。ページの形が変わったかもしれません')
    const out: any = { draft, missing, notes }
    if (body.debug) {
      out.diag = diag
      out.snips = Object.fromEntries(['最寄り駅', 'rdheader-budget', 'ジャンル', '営業時間', '定休日', 'rdheader-rating__score'].map((k) => {
        const i = html.indexOf(k)
        return [k, i < 0 ? null : html.slice(Math.max(0, i - 150), i + 450)]
      }))
    }
    return json(out)
  } catch (e) {
    return json({ error: 'internal', message: String((e as Error)?.message || e) }, 500)
  }
})
