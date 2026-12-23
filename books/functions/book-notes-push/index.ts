// Supabase Edge Function: book-notes-push
// 読書メモ（book_notes）を Notion の本のページの「🌟内容メモ」の下に反映する。🌟Webページ記載には触らない。
//   受け取るもの：
//     { mode: 'pull', id, adopt? }  Notion の🌟内容メモを読む。読書メモがまだなければ、それを最初の中身にする。
//                                   adopt: true なら、サイトの読書メモを Notion の内容で置き換える（ぶつかったとき）
//     { mode: 'push', id, force? }  読書メモを反映する。前回の反映のあと Notion 側が直されていたら止める（force で上書き）
//     { mode: 'pending' }           反映していない読書メモをまとめて反映する（毎晩の定時実行）
//   返すもの：{ note, pushed_at, conflict, notion_text? }
// 1行を1段落にして書く。前回と同じところまでは残し、変わったところから後ろだけ消して書き直す。
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { admin, corsHeaders, isCron, json, ownerId, requireOwner, sha256Hex } from '../_shared/common.ts'
import { appendChildren, deleteBlock, errorBody, hasToken, listChildren } from '../_shared/notion.ts'
import { blocksToText, normId, planPush, richText, sectionAfterHeading, sectionSignature, unsupportedBlocks } from '../_shared/map.ts'
import { syncOnePage } from '../_shared/sync.ts'

const LABEL = '内容メモ'

async function readSection(pageId: string) {
  const blocks = await listChildren(pageId, 2)
  const sec = sectionAfterHeading(blocks, LABEL)
  const items = sec ? sec.items : []
  return {
    blocks, sec, items,
    text: blocksToText(items),
    hash: await sha256Hex(sectionSignature(items)),
    unsupported: unsupportedBlocks(items),
  }
}

async function getNote(db: SupabaseClient, owner: string, id: string) {
  const { data } = await db.from('book_notes').select('*').eq('page_id', id).eq('user_id', owner).maybeSingle()
  return data
}

async function pull(db: SupabaseClient, owner: string, id: string, adopt: boolean) {
  const s = await readSection(id)
  let note = await getNote(db, owner, id)
  const now = new Date().toISOString()
  if (!note) {
    const { data, error } = await db.from('book_notes').insert({
      page_id: id, user_id: owner, body: s.text, pushed_body: s.text, notion_hash: s.hash, pushed_at: s.text ? now : null,
    }).select('*').single()
    if (error) throw error
    note = data
  } else if (adopt) {
    const { data, error } = await db.from('book_notes').update({
      body: s.text, pushed_body: s.text, notion_hash: s.hash, pushed_at: now, conflict: false, conflict_at: null,
    }).eq('page_id', id).select('*').single()
    if (error) throw error
    note = data
  }
  return { note, notion_text: s.text, unsupported: s.unsupported, has_section: !!s.sec }
}

async function push(db: SupabaseClient, owner: string, id: string, force: boolean) {
  const note = await getNote(db, owner, id)
  if (!note) return { error: 'no_note', message: '読書メモがまだありません' }
  const s = await readSection(id)
  if (s.unsupported.length) {
    return { blocked: true, message: `🌟内容メモに画像などの文字以外のもの（${s.unsupported.join('、')}）があるので、上書きしませんでした。Notionで整理してからもう一度お試しください`, note }
  }
  // 前回反映したあとに Notion で直されていたら、上書きせずに知らせる
  // Notion とつながる前にサイトで書き始めた本で、🌟内容メモにすでに中身があるときも、上書きせずに選んでもらう
  if (!force && ((note.notion_hash && s.hash !== note.notion_hash) || (!note.notion_hash && s.text.trim() && s.text !== note.body))) {
    const { data } = await db.from('book_notes').update({ conflict: true, conflict_at: new Date().toISOString() }).eq('page_id', id).select('*').single()
    return { conflict: true, notion_text: s.text, note: data, message: 'Notionで変更されています' }
  }

  let parentAfter: string
  let existing: any[]
  if (!s.sec) {
    // 見出しがなければ、ページの最後に🌟内容メモの見出しを足す
    const made = await appendChildren(id, [{ object: 'block', type: 'heading_3', heading_3: { rich_text: richText('🌟' + LABEL) } }])
    parentAfter = made[made.length - 1].id
    existing = []
  } else {
    parentAfter = s.sec.heading.id
    existing = s.items
  }
  // 同じところまでは残し（段落で、子がなく、文字が同じ）、そこから後ろを消して書き直す
  const plan = planPush(existing, note.body)
  for (const b of plan.remove) await deleteBlock(b.id)
  const after = plan.keep > 0 ? existing[plan.keep - 1].id : parentAfter
  // 残した最後の段落（なければ見出し）の直後に、変わったところから後ろを書く
  if (plan.add.length) await appendChildren(id, plan.add, after)
  const after2 = await readSection(id)
  const now = new Date().toISOString()
  const { data } = await db.from('book_notes').update({
    pushed_at: now, pushed_body: note.body, notion_hash: after2.hash, conflict: false, conflict_at: null,
  }).eq('page_id', id).select('*').single()
  try { await syncOnePage(db, owner, id) } catch { /* 写しの更新は次の同期でもよい */ }
  return { note: data, pushed_at: now, conflict: false }
}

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
    if (!hasToken()) return json({ error: 'notion_token_missing', message: 'Notionとの接続がまだ設定されていません' })
    const body = await req.json().catch(() => ({}))
    const mode = String(body.mode || 'push')

    if (mode === 'pull') return json(await pull(db, owner, normId(body.id), !!body.adopt))
    if (mode === 'push') return json(await push(db, owner, normId(body.id), !!body.force))
    if (mode === 'pending') {
      const { data: rows } = await db.from('book_notes').select('page_id,updated_at,pushed_at,conflict,body,pushed_body').eq('user_id', owner).eq('conflict', false)
      const todo = (rows || []).filter((r) => r.body !== (r.pushed_body ?? '') && (!r.pushed_at || new Date(r.updated_at) > new Date(r.pushed_at)))
      const results: any[] = []
      for (const r of todo) {
        if (Date.now() - started > 100000) break
        try {
          const x: any = await push(db, owner, r.page_id, false)
          results.push({ id: r.page_id, conflict: !!x.conflict, blocked: !!x.blocked })
        } catch (e) { results.push({ id: r.page_id, error: errorBody(e).error }) }
      }
      return json({ pending: todo.length, results, ms: Date.now() - started })
    }
    return json({ error: 'unknown_mode' }, 400)
  } catch (e) {
    return json(errorBody(e), 500)
  }
})
