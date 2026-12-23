// Supabase Edge Function: book-sync
// 写し（book_items）を Notion のインプットリストにそろえる。本文（🌟Webページ記載・🌟内容メモ）を読むのもここ。
//   呼ぶ人：サイト（ログイン中の本人）、pg_cron の毎日の全件取り直し（x-book-cron の合言葉）
//   受け取るもの（JSON）：
//     { mode: 'status' }            Notion とつながっているか、最後に取り直した時刻
//     { mode: 'delta' }             最終更新日時が新しいページだけ取り直す（再読み込みボタン）
//     { mode: 'full' }              全件を照らし合わせる（全件取り直しボタン・毎晩）
//     { mode: 'page', id }          1冊だけ取り直す
//     { mode: 'covers' }            表紙の取り込みの続き（全件取り直しで残った分）
//     { mode: 'backlog' }           表紙と検索用の本文の取り込みの続き（15分ごとの定時実行・全件取り直しの続き）
//     { mode: 'body', id }          ページの本文を読む（詳細画面）
//   返すもの：取り直した冊数、書き換えた冊数、隠した冊数、表紙と本文の残り、かかった時間
//   表紙は縮小するので CPU を使う。1回で縮める枚数は syncCovers の上限（8枚）まで。
// verify_jwt は false で配置し、中で本人か定時実行かを確かめる。
import { admin, isCron, json, corsHeaders, requireOwner, ownerId } from '../_shared/common.ts'
import { errorBody, hasToken, listChildren } from '../_shared/notion.ts'
import { normId, simplifyBlocks } from '../_shared/map.ts'
import { saveState, syncBodies, syncCovers, syncDelta, syncFull, syncOnePage } from '../_shared/sync.ts'

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  const started = Date.now()
  const db = admin()
  try {
    let owner: string
    const cron = await isCron(req, db)
    if (cron) owner = await ownerId(db)
    else {
      const r = await requireOwner(req, db)
      if (r instanceof Response) return r
      owner = r
    }
    const body = await req.json().catch(() => ({}))
    const mode = String(body.mode || 'delta')

    if (mode === 'status') {
      const { data: st } = await db.from('book_sync_state').select('*').eq('user_id', owner).maybeSingle()
      return json({ notion_connected: hasToken(), state: st || null })
    }
    if (!hasToken()) return json({ error: 'notion_token_missing', message: 'Notionとの接続がまだ設定されていません' }, 200)

    const left = () => Math.max(5000, 120000 - (Date.now() - started))

    if (mode === 'body') {
      const blocks = await listChildren(normId(body.id), 2)
      return json({ blocks: simplifyBlocks(blocks) })
    }

    if (mode === 'page') {
      const item = await syncOnePage(db, owner, body.id)
      const covers = item ? await syncCovers(db, owner, 20000, [item.id]) : {}
      return json({ item, ...covers, ms: Date.now() - started })
    }

    if (mode === 'covers' || mode === 'backlog') {
      const covers = await syncCovers(db, owner, Math.min(60000, left() - 40000), undefined, { retryFailed: mode === 'covers' })
      const bodies = await syncBodies(db, owner, left() - 10000)
      return json({ ...covers, ...bodies, ms: Date.now() - started })
    }

    if (mode === 'full') {
      const r = await syncFull(db, owner)
      const covers = await syncCovers(db, owner, Math.min(40000, left() - 45000), undefined, { retryFailed: true })
      const bodies = await syncBodies(db, owner, left() - 15000)
      const result = { mode: 'full', ...r, ...covers, ...bodies, ms: Date.now() - started, by: cron ? 'cron' : 'site', at: new Date().toISOString() }
      await saveState(db, owner, { last_full_at: new Date().toISOString(), last_delta_at: new Date().toISOString(), last_result: result })
      return json(result)
    }

    // delta
    const r = await syncDelta(db, owner)
    const covers = await syncCovers(db, owner, 20000)
    const bodies = await syncBodies(db, owner, 15000)
    const result = { ...r, ...covers, ...bodies, ms: Date.now() - started, by: cron ? 'cron' : 'site', at: new Date().toISOString() }
    await saveState(db, owner, { last_delta_at: new Date().toISOString(), last_result: result, ...(r.mode === 'full' ? { last_full_at: new Date().toISOString() } : {}) })
    return json(result)
  } catch (e) {
    const b = errorBody(e)
    try {
      const owner = await ownerId(db)
      await saveState(db, owner, { last_result: { error: b.error, message: b.message, at: new Date().toISOString() } })
    } catch (_) { /* 記録できなくても続ける */ }
    return json(b, 500)
  }
})
