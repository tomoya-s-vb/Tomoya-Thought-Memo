// Supabase Edge Function: movie-lookup
// 映画・舞台の追加画面の下書きを返す。Notion には書かない。
//   受け取るもの：
//     { input: '作品ページのリンク' } → { draft: {title, authors(監督), published_year(公開年), url, description, cover_url}, sources, missing, notes }
//        映画.com は作品ページの JSON-LD（Movie）を読む。ほかのページは og:title と og:image だけ。
//        ただし映画.com と Filmarks は Supabase のサーバーには確認画面を返すので、ここでは読めないことが多い。
//        そのときは空の下書きを返し、ページだけ作っておいて、毎朝の取り込み（このチャンネルの定期処理）が映画.comを読んで埋める。
//     { mode: 'fill', id, title?, authors?, published_year?, cover_url?, dry? } → 毎朝の取り込みが読んだ値を、
//        Input List の映画・舞台のページの「空いている項目だけ」に書く（題名・著者・作者＝監督・出版年＝公開年・表紙＝ポスター）。
//        要確認の理由が「映画.comから取り込み待ち」なら要確認を外す。dry: true なら書かずに、何を書くかとポスターが取れるかだけ返す。
//        YouTube/Podcast のページは、表紙が空のときに動画のサムネイル（i.ytimg.com）を入れるだけ。
// ログインした本人だけが使える（verify_jwt は false で配置し、中で持ち主か確かめる）。
import { admin, corsHeaders, fetchImage, isCron, json, requireOwner } from '../_shared/common.ts'
import { errorBody, getPage, inOurList, updatePage, uploadFile } from '../_shared/notion.ts'
import { changesToProps, coverOf, normId, pageToItem } from '../_shared/map.ts'
import { groupsFromCopy, putCover, upsertItems } from '../_shared/sync.ts'

const WAIT_REASON = '映画.comから取り込み待ち'   // book-write が映画.comのリンクで作ったページに付ける要確認の理由
const WATCH_KINDS = ['映画', '舞台']

// ブラウザのふりはしない（映画.comはブラウザを名乗る自動アクセスに確認画面を返す）
const UA = 'TomoyaShelf/1.0 (personal bookshelf)'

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
  s = s.replace(/を(観|見)る\s*$/u, '').replace(/^Watch\s+/i, '')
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

// 毎朝の取り込みが映画.comで読んだ値を、空いている項目だけに書く
async function fill(db: any, ownerIn: string | null, body: any) {
  const id = normId(body.id)
  if (!id) return json({ error: 'no_id', message: 'id がありません' }, 400)
  const page = await getPage(id)
  if (!inOurList(page)) return json({ error: 'not_in_list', message: 'インプットリストのページではありません' }, 400)
  const owner = ownerIn || (await db.from('book_config').select('value').eq('key', 'owner_id').maybeSingle()).data?.value
  const groups = await groupsFromCopy(db, owner)
  const cur = pageToItem(page, owner, groups)
  // YouTube/Podcast は表紙（動画のサムネイル）だけ埋める。ほかの項目には書かない
  const videoOnly = String(cur.kind) === 'YouTube/Podcast'
  if (!WATCH_KINDS.includes(String(cur.kind)) && !videoOnly) return json({ error: 'not_movie', message: '映画・舞台・YouTubeのページではありません' }, 400)
  if (videoOnly) { body = { id: body.id, cover_url: /^https:\/\/i\.ytimg\.com\/vi\/[\w-]{6,20}\/(hq|mq|sd|maxres)?default\.jpg$/.test(String(body.cover_url || '')) ? body.cover_url : null, dry: body.dry } }
  const changes: Record<string, unknown> = {}
  const t = (v: unknown) => (v == null ? '' : String(v).trim())
  if (!t(cur.title) && t(body.title)) changes.title = t(body.title).slice(0, 300)
  if (!t(cur.authors) && t(body.authors)) changes.authors = t(body.authors).slice(0, 300)
  const y = Number(body.published_year)
  if (!cur.published_year && Number.isInteger(y) && y > 1880 && y < 2100) changes.published_year = y
  if (cur.needs_check && cur.needs_check_reason === WAIT_REASON) { changes.needs_check = false; changes.needs_check_reason = '' }
  // ポスター：表紙が空のときだけ
  let img: Awaited<ReturnType<typeof fetchImage>> = null
  const hasCover = !!coverOf(page)
  if (!hasCover && body.cover_url) { try { img = await fetchImage(String(body.cover_url)) } catch { img = null } }
  if (body.dry) return json({ dry: true, changes, cover: hasCover ? 'already' : img ? `ok ${img.type} ${img.bytes.length}` : body.cover_url ? 'failed' : 'none' })
  const props = changesToProps(changes)
  if (img) {
    const fid = await uploadFile(img.bytes, `poster.${img.ext}`, img.type)
    props['表紙'] = { files: [{ type: 'file_upload', file_upload: { id: fid }, name: `poster.${img.ext}` }] }
  }
  if (!Object.keys(props).length) return json({ item: cur, filled: [] })
  const updated = await updatePage(id, props)
  const item = pageToItem(updated, owner, groups)
  await upsertItems(db, [item])
  if (img) {
    const c = coverOf(updated)
    const path = await putCover(db, owner, item.id, img, c ? c.key : null)
    if (path) { item.cover_path = path; item.cover_key = c ? c.key : null }
  }
  return json({ item, filled: [...Object.keys(changes), ...(img ? ['cover'] : [])] })
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  const db = admin()
  try {
    let owner: string | null = null
    if (!(await isCron(req, db))) {
      const who = await requireOwner(req, db)
      if (who instanceof Response) return who
      owner = who
    }
    const body = await req.json().catch(() => ({}))
    if (body.mode === 'fill') return await fill(db, owner, body)
    const input = String(body.input || '').trim()
    if (!input) return json({ error: 'empty', message: '作品ページのリンクを入れてください' }, 400)
    if (!/^https?:\/\//i.test(input)) return json({ error: 'need_link', message: 'リンクではありません' }, 400)

    let u: URL
    try { u = new URL(input) } catch { return json({ error: 'bad_input', message: 'リンクとして読めませんでした' }, 400) }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return json({ error: 'bad_input', message: 'リンクとして読めませんでした' }, 400)
    const h = hostOf(u)
    if (!isPublicHost(h)) return json({ error: 'bad_input', message: 'このリンクは開けません' }, 400)
    if (h === 'filmarks.com' || h.endsWith('.filmarks.com')) {
      return json({ draft: { url: u.toString() }, sources: {}, missing: ['title', 'authors', 'published_year', 'cover_url'], notes: ['Filmarksのページはここからは読めないので、題名などを入れてください（映画.comのリンクなら、毎朝の取り込みが監督・公開年・ポスターを埋めます）'] })
    }

    const notes: string[] = []
    const r = await getText(u.toString())
    if (r.status !== 200 || !r.html) {
      const later = h === 'eiga.com' ? '登録すると、監督・公開年・ポスターは毎朝の取り込みが映画.comから埋めます。' : '題名などを入れてください。'
      return json({ draft: { url: u.toString() }, sources: {}, missing: ['title', 'authors', 'published_year', 'cover_url'], notes: [`ここではページを読めませんでした（${r.status}）。${later}`] })
    }
    const site = siteName(h)
    const { draft, sources } = h === 'eiga.com' && /\/movie\/\d+/.test(u.pathname) ? parseEiga(r.html, `https://eiga.com/movie/${u.pathname.match(/\/movie\/(\d+)/)![1]}/`) : parseGeneric(r.html, u.toString(), site)
    if (h !== 'eiga.com') notes.push(`${site}からは題名と画像だけを読み取りました`)
    const missing = ['title', 'authors', 'published_year', 'cover_url'].filter((k) => !draft[k])
    return json({ draft, sources, missing, notes })
  } catch (e) {
    return json(errorBody(e), 500)
  }
})
