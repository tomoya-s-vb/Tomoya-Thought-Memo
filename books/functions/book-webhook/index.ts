// Supabase Edge Function: book-webhook
// Notion の通知（Webhook）を受けて、変わったページだけ写しを取り直す。Notion には書かない。
//   最初の1回：Notion が { verification_token } を送ってくるので保存し、サイトの設定画面に出す。
//             それを Notion の Webhooks の画面に貼ると、通知が届き始める。
//   それ以降：X-Notion-Signature（検証用の値で作った HMAC-SHA256）を確かめ、本物の通知だけ受ける。
// Notion から呼ばれるので verify_jwt は false で配置する。
import { admin, json, ownerId, timingSafeEqual } from '../_shared/common.ts'
import { hasToken } from '../_shared/notion.ts'
import { DATA_SOURCE_ID, normId } from '../_shared/map.ts'
import { refreshOptions, saveState, syncCovers, syncOnePage } from '../_shared/sync.ts'

async function hmacHex(key: string, msg: string) {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sig = await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(msg))
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('ok')
  const db = admin()
  const raw = await req.text()
  let data: any
  try { data = JSON.parse(raw) } catch { return json({ error: 'bad_json' }, 400) }
  const owner = await ownerId(db)

  // 登録したときの確認の通知：検証用の値を保存するだけ
  if (data && typeof data.verification_token === 'string' && !data.type) {
    // 通知がまだ一度も本物と確かめられていないうちだけ受け付ける（あとから偽の値で上書きされないように）
    const { data: cur } = await db.from('book_sync_state').select('webhook_last_event_at').eq('user_id', owner).maybeSingle()
    if (cur?.webhook_last_event_at) return json({ error: 'already_verified' }, 409)
    await saveState(db, owner, { webhook_verification_token: data.verification_token, webhook_token_at: new Date().toISOString() })
    return json({ ok: true })
  }

  const { data: st } = await db.from('book_sync_state').select('webhook_verification_token').eq('user_id', owner).maybeSingle()
  const secret = Deno.env.get('NOTION_WEBHOOK_SECRET') || st?.webhook_verification_token
  const got = req.headers.get('x-notion-signature') || ''
  if (!secret || !got) return json({ error: 'unverified' }, 401)
  const want = 'sha256=' + await hmacHex(secret, raw)
  if (!timingSafeEqual(got, want)) return json({ error: 'bad_signature' }, 401)

  try {
    await saveState(db, owner, { webhook_last_event_at: new Date().toISOString() })
    if (!hasToken()) return json({ ok: true, skipped: 'notion_token_missing' })
    const type = String(data.type || '')
    const entity = data.entity || {}
    if (type.startsWith('data_source.') || type.startsWith('database.')) {
      // スキーマ（選択肢）が変わった
      const dsId = normId(entity.id || data.data?.parent?.id || '')
      if (!dsId || dsId === DATA_SOURCE_ID) await refreshOptions(db, owner)
      return json({ ok: true })
    }
    if (entity.type === 'page' && entity.id) {
      const item = await syncOnePage(db, owner, entity.id)
      if (item) await syncCovers(db, owner, 20000, [item.id])
    }
    return json({ ok: true })
  } catch (e) {
    // Notion にやり直しをさせないよう 200 を返し、毎晩の全件取り直しで拾う
    return json({ ok: false, error: String((e as Error)?.message || e) })
  }
})
