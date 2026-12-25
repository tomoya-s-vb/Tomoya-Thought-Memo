// Supabase Edge Function: movie-lookup
// 映画・舞台の追加画面の下書きを返す。Notion には書かない。
//   受け取るもの：{ input: '映画.com のリンク・ほかの作品ページのリンク・題名' }
//   返すもの：
//     リンク → { draft: {title, authors(監督), published_year(公開年), url, description, cover_url}, sources, missing, notes }
//     題名   → { candidates: [{ title, url, year, cover_url }] }（映画.com の作品検索。選んだら、そのリンクでもう一度呼ぶ）
//   映画.com は作品ページの JSON-LD（Movie）を読む。ほかのページは og:title と og:image だけ。
//   Filmarks は Supabase からは読めない（断られる）ので、題名を手で入れてもらう。
// ログインした本人だけが使える（verify_jwt は false で配置し、中で持ち主か確かめる）。
import { admin, corsHeaders, isCron, json, requireOwner } from '../_shared/common.ts'

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'

async function getText(url: string, ms = 10000): Promise<{ status: number; html: string; url: string }> {
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, 'Accept-Language': 'ja-JP,ja;q=0.9', Accept: 'text/html,application/xhtml+xml,*/*' },
    redirect: 'follow',
    signal: AbortSignal.timeout(ms),
  })
  const html = res.ok ? (await res.text()).slice(0, 1_500_000) : ''
  return { status: res.status, html, url: res.url || url }
}

function decode(s: string): string {
  return String(s || '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ').trim()
}

function meta(html: string, prop: string): string {
  const re1 = new RegExp(`<meta[^>]+(?:property|name)=["']${prop}["'][^>]*content=["']([^"']*)["']`, 'i')
  const re2 = new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']${prop}["']`, 'i')
  const m = html.match(re1) || html.match(re2)
  return m ? decode(m[1]) : ''
}

// 「国宝 : 作品情報・キャスト…- 映画.com」「映画『国宝』公式サイト」などから題名だけにする
function cleanTitle(t: string): string {
  let s = decode(String(t || '').replace(/[\uFEFF\u200B-\u200D]/g, ''))
  const q = s.match(/『([^』]+)』/)
  if (q) return q[1].trim()
  s = s.replace(/\s*[:：|｜]\s*作品情報.*$/, '').replace(/\s*[-–|｜]\s*(映画\.com|Netflix).*$/i, '')
  s = s.replace(/\s*[|｜]\s*[^|｜]*(公式|Official)[^|｜]*$/i, '')
  s = s.replace(/を(観|見)る\s*$/u, '')
  s = s.replace(/^映画\s*/, '').replace(/\s*(公式サイト|オフィシャルサイト|Official Site)\s*$/i, '')
  return s.trim()
}

function yearOf(s: string | null | undefined): number | null {
  const m = String(s || '').match(/(19|20)\d{2}/)
  return m ? Number(m[0]) : null
}

function names(v: any): string {
  const list = Array.isArray(v) ? v : v ? [v] : []
  return list.map((p: any) => (typeof p === 'string' ? p : p?.name)).filter(Boolean).map(decode).join(', ')
}

// 映画.com の作品ページ：JSON-LD の Movie
function parseEiga(html: string, url: string) {
  const blocks = [...html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1])
  let mv: any = null
  for (const b of blocks) {
    try {
      const j = JSON.parse(b)
      const arr = Array.isArray(j) ? j : [j]
      mv = arr.find((x: any) => x && (x['@type'] === 'Movie' || x['@type'] === 'TVSeries')) || mv
    } catch { /* 読めないブロックは飛ばす */ }
    if (mv) break
  }
  const draft: Record<string, unknown> = { url }
  const sources: Record<string, string> = {}
  if (mv) {
    if (mv.name) { draft.title = decode(mv.name); sources.title = '映画.com' }
    const dir = names(mv.director)
    if (dir) { draft.authors = dir; sources.authors = '映画.com（監督）' }
    const y = yearOf(mv.datePublished)
    if (y) { draft.published_year = y; sources.published_year = '映画.com（公開日）' }
    if (mv.description) draft.description = decode(mv.description).slice(0, 2000)
    const img = typeof mv.image === 'string' ? mv.image : mv.image?.url
    if (img) { draft.cover_url = img; sources.cover_url = '映画.com' }
  }
  if (!draft.title) { const t = cleanTitle(meta(html, 'og:title')); if (t) { draft.title = t; sources.title = '映画.com' } }
  if (!draft.cover_url) { const i = meta(html, 'og:image'); if (i) { draft.cover_url = i; sources.cover_url = '映画.com' } }
  return { draft, sources }
}

// ほかのページ（公式サイト・Netflix など）：og:title と og:image だけ
function parseGeneric(html: string, url: string, site: string) {
  const draft: Record<string, unknown> = { url }
  const sources: Record<string, string> = {}
  const t = cleanTitle(meta(html, 'og:title') || (html.match(/<title[^>]*>([^<]*)/i) || [])[1] || '')
  if (t) { draft.title = t; sources.title = site }
  const img = meta(html, 'og:image')
  if (img) { try { draft.cover_url = new URL(img, url).toString(); sources.cover_url = site } catch { /* 相対パスが壊れていたら使わない */ } }
  const d = meta(html, 'og:description')
  if (d) draft.description = d.slice(0, 2000)
  return { draft, sources }
}

// 映画.com の作品検索（作品だけの一覧）
function parseSearch(html: string) {
  const out: { title: string; url: string; year: number | null; cover_url: string | null }[] = []
  const seen = new Set<string>()
  for (const m of html.matchAll(/<li[^>]*>\s*<a href="\/movie\/(\d+)\/">([\s\S]*?)<\/li>/g)) {
    const id = m[1]
    if (seen.has(id)) continue
    seen.add(id)
    const inner = m[2]
    const title = decode((inner.match(/<p class="title">([\s\S]*?)<\/p>/) || [])[1] || '')
    if (!title) continue
    const img = (inner.match(/<img[^>]+src="([^"]+)"/) || [])[1] || null
    const date = (inner.match(/<small class="time">([^<]*)<\/small>/) || [])[1] || ''
    out.push({ title, url: `https://eiga.com/movie/${id}/`, year: yearOf(date), cover_url: img && !/noimg/.test(img) ? img : null })
    if (out.length >= 12) break
  }
  return out
}

function hostOf(u: URL) { return u.hostname.toLowerCase().replace(/^www\./, '') }
function siteName(h: string) {
  if (h === 'eiga.com') return '映画.com'
  if (h.endsWith('netflix.com')) return 'Netflix'
  return 'ページ'
}
// 社内やローカルのアドレスは開かない
function isPublicHost(h: string) {
  return !(/^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h) || h.endsWith('.local') || h.endsWith('.internal') || /^\[/.test(h))
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  const db = admin()
  try {
    if (!(await isCron(req, db))) {
      const who = await requireOwner(req, db)
      if (who instanceof Response) return who
    }
    const body = await req.json().catch(() => ({}))
    const input = String(body.input || '').trim()
    if (!input) return json({ error: 'empty', message: '映画.comのリンクか題名を入れてください' }, 400)

    // リンクでなければ題名とみなして、映画.com を探す
    if (!/^https?:\/\//i.test(input)) {
      const q = encodeURIComponent(input.slice(0, 80))
      const r = await getText(`https://eiga.com/search/${q}/movie/`)
      if (r.status !== 200) return json({ error: 'search_failed', message: `映画.comを探せませんでした（${r.status}）` })
      return json({ candidates: parseSearch(r.html) })
    }

    let u: URL
    try { u = new URL(input) } catch { return json({ error: 'bad_input', message: 'リンクとして読めませんでした' }, 400) }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return json({ error: 'bad_input', message: 'リンクとして読めませんでした' }, 400)
    const h = hostOf(u)
    if (!isPublicHost(h)) return json({ error: 'bad_input', message: 'このリンクは開けません' }, 400)
    if (h === 'filmarks.com' || h.endsWith('.filmarks.com')) {
      return json({ draft: { url: u.toString() }, sources: {}, missing: ['title', 'authors', 'published_year', 'cover_url'], notes: ['Filmarksのページはここからは読めないので、題名などを入れてください（映画.comのリンクなら自動で埋まります）'] })
    }

    const notes: string[] = []
    const r = await getText(u.toString())
    if (r.status !== 200 || !r.html) {
      return json({ draft: { url: u.toString() }, sources: {}, missing: ['title', 'authors', 'published_year', 'cover_url'], notes: [`ページを読めませんでした（${r.status}）。題名などを入れてください`] })
    }
    const site = siteName(h)
    const { draft, sources } = h === 'eiga.com' && /\/movie\/\d+/.test(u.pathname) ? parseEiga(r.html, `https://eiga.com/movie/${u.pathname.match(/\/movie\/(\d+)/)![1]}/`) : parseGeneric(r.html, u.toString(), site)
    if (h !== 'eiga.com') notes.push(`${site}からは題名と画像だけを読み取りました`)
    const missing = ['title', 'authors', 'published_year', 'cover_url'].filter((k) => !draft[k])
    return json({ draft, sources, missing, notes })
  } catch (e) {
    return json({ error: 'lookup_failed', message: String((e as Error)?.message || e) }, 500)
  }
})
