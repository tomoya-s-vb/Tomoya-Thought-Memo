// Supabase Edge Function: media-lookup
// YouTube・Spotify・Apple Podcast のリンクから、題名・作者・サムネイルを取る。
//   { input: 'リンク' }            → { draft: {title, authors, url, cover_url} }（Notion には書かない）
//   { mode: 'cover', id: 'ページid' } → そのページの URL のサムネイルを、Notion の「表紙」が空なら入れる
// 画像の場所は呼び出し側から受け取らず、登録されている URL からここで調べる。
// verify_jwt は入れたまま配置し、中でも持ち主本人かを確かめる。ほかの関数の部品は使わない（この1ファイルで配置できる）。
import { createClient } from 'npm:@supabase/supabase-js@2'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!
const NOTION_TOKEN = Deno.env.get('NOTION_TOKEN') || ''
const NOTION_API = 'https://api.notion.com/v1'
const NOTION_VERSION = '2025-09-03'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (obj: unknown, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { ...corsHeaders, 'content-type': 'application/json' } })

type Media = { title: string; authors: string; url: string; cover_url: string }

const IMAGE_HOSTS = [/^i\.ytimg\.com$/, /(^|\.)scdn\.co$/, /(^|\.)spotifycdn\.com$/, /(^|\.)mzstatic\.com$/]
const imageAllowed = (url: string) => {
  try {
    const u = new URL(url)
    return u.protocol === 'https:' && IMAGE_HOSTS.some((re) => re.test(u.hostname))
  } catch { return false }
}

// 問い合わせる先は YouTube・Spotify・Apple の決まったホストだけ
const get = (url: string) =>
  fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0', 'Accept-Language': 'ja,en;q=0.8' }, signal: AbortSignal.timeout(10000) })

const unescapeHtml = (s: string) =>
  s.replace(/&quot;/g, '"').replace(/&#39;|&#x27;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')

async function lookup(input: string): Promise<Media | null> {
  const m = input.match(/https?:\/\/[^\s<>"']+/)
  if (!m) return null
  let u: URL
  try { u = new URL(m[0]) } catch { return null }
  const host = u.hostname.replace(/^(www|m|music)\./, '')
  const url = u.toString()

  if (host === 'youtube.com' || host === 'youtu.be' || url.startsWith('https://open.spotify.com/')) {
    const api = host === 'open.spotify.com' ? 'https://open.spotify.com/oembed?url=' : 'https://www.youtube.com/oembed?format=json&url='
    const res = await get(api + encodeURIComponent(url))
    if (!res.ok) return null
    const d = await res.json()
    // YouTube の hqdefault は上下に黒い帯があるので、帯のない mqdefault を使う
    const cover = String(d.thumbnail_url || '').replace(/\/hqdefault\.jpg$/, '/mqdefault.jpg')
    return { title: String(d.title || ''), authors: String(d.author_name || ''), url, cover_url: imageAllowed(cover) ? cover : '' }
  }

  if (u.protocol === 'https:' && host === 'podcasts.apple.com') {
    const res = await get(url)
    if (!res.ok) return null
    const html = await res.text()
    const meta = (key: string) =>
      unescapeHtml(new RegExp(`<meta[^>]+property="${key}"[^>]+content="([^"]*)"`, 'i').exec(html)?.[1] || '')
    const cover = meta('og:image')
    return { title: meta('og:title'), authors: '', url, cover_url: imageAllowed(cover) ? cover : '' }
  }
  return null
}

async function notion(path: string, method = 'GET', body?: unknown): Promise<any> {
  const res = await fetch(NOTION_API + path, {
    method,
    headers: {
      Authorization: `Bearer ${NOTION_TOKEN}`,
      'Notion-Version': NOTION_VERSION,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30000),
  })
  const data = await res.json()
  if (!res.ok) throw new Error(`notion ${res.status}: ${data.message || ''}`)
  return data
}

async function addCover(pageId: string, coverUrl: string) {
  const page = await notion(`/pages/${pageId}`)
  if (page.properties?.['表紙']?.files?.length) return 'already'
  const img = await get(coverUrl)
  const type = (img.headers.get('content-type') || '').split(';')[0]
  const ext = ({ 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' } as Record<string, string>)[type]
  if (!img.ok || !ext) return 'no_image'
  const bytes = new Uint8Array(await img.arrayBuffer())
  if (bytes.length > 5 * 1024 * 1024) return 'no_image'

  const name = `thumbnail.${ext}`
  const fu = await notion('/file_uploads', 'POST', { mode: 'single_part', filename: name, content_type: type })
  const form = new FormData()
  form.append('file', new Blob([bytes], { type }), name)
  const sent = await fetch(`${NOTION_API}/file_uploads/${fu.id}/send`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${NOTION_TOKEN}`, 'Notion-Version': NOTION_VERSION },
    body: form,
  })
  if (!sent.ok) throw new Error(`notion upload ${sent.status}`)

  const props: Record<string, unknown> = { '表紙': { files: [{ type: 'file_upload', file_upload: { id: fu.id }, name }] } }
  // 登録のときに付く「要確認（表紙なし）」は、表紙が入ったので外す
  const reason = (page.properties?.['要確認の理由']?.rich_text || []).map((t: any) => t.plain_text).join('')
  if (reason === '表紙なし') {
    props['要確認'] = { checkbox: false }
    props['要確認の理由'] = { rich_text: [] }
  }
  await notion(`/pages/${pageId}`, 'PATCH', { properties: props })
  return 'added'
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  try {
    const db = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } })
    const userClient = createClient(SUPABASE_URL, ANON_KEY, {
      global: { headers: { Authorization: req.headers.get('Authorization') || '' } }, auth: { persistSession: false },
    })
    const { data: { user } } = await userClient.auth.getUser()
    if (!user) return json({ error: 'unauthorized' }, 401)
    const { data: cfg } = await db.from('book_config').select('value').eq('key', 'owner_id').maybeSingle()
    if (user.id !== cfg?.value) return json({ error: 'forbidden' }, 403)

    const body = await req.json().catch(() => ({}))
    if (body.mode === 'cover') {
      // 写し（インプットリスト）にあるページだけを対象にする
      const { data: row } = await db.from('book_items').select('id,url').eq('user_id', user.id).eq('id', String(body.id || '')).maybeSingle()
      if (!row) return json({ error: 'not_found', message: '対象が見つかりません' }, 404)
      const found = await lookup(row.url || '')
      if (!found?.cover_url) return json({ result: 'no_image' })
      return json({ result: await addCover(row.id, found.cover_url) })
    }

    const draft = await lookup(String(body.input || ''))
    if (!draft) return json({ error: 'not_found', message: 'リンクから情報を取れませんでした' })
    return json({ draft })
  } catch (e) {
    return json({ error: 'internal', message: String((e as Error)?.message || e) }, 500)
  }
})
