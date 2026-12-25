// Edge Function に共通の部分：CORS、JSON の返し方、ログインと持ち主の確認、定時実行の確認。
import { createClient, SupabaseClient } from 'npm:@supabase/supabase-js@2'

export const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

export function json(obj: unknown, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { ...corsHeaders, 'content-type': 'application/json' },
  })
}

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!

// service_role で動く（RLS を通らない）。写しテーブルを書くのはこれだけ。
export function admin(): SupabaseClient {
  return createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } })
}

export async function config(db: SupabaseClient, key: string): Promise<string | null> {
  const { data } = await db.from('book_config').select('value').eq('key', key).maybeSingle()
  return data?.value ?? null
}

export async function ownerId(db: SupabaseClient): Promise<string> {
  const id = await config(db, 'owner_id')
  if (!id) throw new Error('owner_not_configured')
  return id
}

// 呼び出した人が持ち主本人か。違えば Response（401/403）を返す。
export async function requireOwner(req: Request, db: SupabaseClient): Promise<string | Response> {
  const auth = req.headers.get('Authorization')
  if (!auth) return json({ error: 'unauthorized' }, 401)
  const userClient = createClient(SUPABASE_URL, ANON_KEY, {
    global: { headers: { Authorization: auth } }, auth: { persistSession: false },
  })
  const { data: { user }, error } = await userClient.auth.getUser()
  if (error || !user) return json({ error: 'unauthorized' }, 401)
  const owner = await ownerId(db)
  if (user.id !== owner) return json({ error: 'forbidden' }, 403)
  return owner
}

// pg_cron からの呼び出しか（x-book-cron ヘッダーの合言葉で確かめる）
export async function isCron(req: Request, db: SupabaseClient): Promise<boolean> {
  const got = req.headers.get('x-book-cron')
  if (!got) return false
  const want = await config(db, 'cron_secret')
  return !!want && timingSafeEqual(got, want)
}

export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let r = 0
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return r === 0
}

export async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

// 表紙の画像を取ってくるのを許すホスト（他のサーバーを叩く踏み台にならないように）
const IMAGE_HOSTS = [
  /(^|\.)media-amazon\.com$/, /(^|\.)ssl-images-amazon\.com$/, /(^|\.)images-amazon\.com$/,
  /^cover\.openbd\.jp$/, /^ndlsearch\.ndl\.go\.jp$/, /^books\.google\.com$/, /^books\.googleusercontent\.com$/,
  /^media\.eiga\.com$/, /(^|\.)nflxso\.net$/,   // 映画のポスター（映画.com・Netflix）
  /^i\.ytimg\.com$/,   // YouTube の動画のサムネイル
  /\.amazonaws\.com$/, /(^|\.)notion\.so$/, /(^|\.)notion-static\.com$/, /(^|\.)notionusercontent\.com$/,
]
export function imageHostAllowed(url: string): boolean {
  try {
    const u = new URL(url)
    return u.protocol === 'https:' && IMAGE_HOSTS.some((re) => re.test(u.hostname))
  } catch { return false }
}

export async function fetchImage(url: string): Promise<{ bytes: Uint8Array; type: string; ext: string } | null> {
  if (!imageHostAllowed(url)) return null
  const res = await fetch(url, { signal: AbortSignal.timeout(20000) })
  if (!res.ok) return null
  let type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase()
  const bytes = new Uint8Array(await res.arrayBuffer())
  if (bytes.length < 200 || bytes.length > 5 * 1024 * 1024) return null
  if (!type.startsWith('image/')) {
    // 中身から判定
    if (bytes[0] === 0xff && bytes[1] === 0xd8) type = 'image/jpeg'
    else if (bytes[0] === 0x89 && bytes[1] === 0x50) type = 'image/png'
    else if (bytes[0] === 0x47 && bytes[1] === 0x49) type = 'image/gif'
    else if (bytes[8] === 0x57 && bytes[9] === 0x45) type = 'image/webp'
    else return null
  }
  const ext = ({ 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp' } as Record<string, string>)[type]
  if (!ext) return null
  return { bytes, type, ext }
}
