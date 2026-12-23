// Supabase Edge Function: book-write
// サイトでの追加・編集を Notion に書き込み、書けたことを確かめてから写しを直す。
//   受け取るもの：
//     編集 { op: 'update', id, base_edited_at, changes: { 列名: 値, ... } }   変えた項目だけ
//     追加 { op: 'create', item: { 列名: 値, ... }, description?, cover_url?, force? }
//   返すもの：{ item }（書き込み後の1冊分）
//     Notion 側が開いた時点より新しければ { conflict: true, item: 最新 }（保存しない）
//     追加で同じ ISBN か URL の本があれば { duplicate: 既存の1冊 }（force: true なら作る）
// ログインした本人だけが使える。
import { admin, corsHeaders, fetchImage, json, requireOwner } from '../_shared/common.ts'
import { createPage, errorBody, getPage, inOurList, updatePage, uploadFile } from '../_shared/notion.ts'
import { changesToProps, coverOf, DATA_SOURCE_ID, FIELDS, jstDate, normId, pageToItem, richText } from '../_shared/map.ts'
import { groupsFromCopy, putCover, upsertItems } from '../_shared/sync.ts'
import { canonAmazonUrl } from '../_shared/lookup.ts'

const EDITABLE = Object.keys(FIELDS)

function pick(obj: Record<string, unknown>) {
  const out: Record<string, unknown> = {}
  for (const k of EDITABLE) if (k in (obj || {})) out[k] = obj[k]
  if ('url' in out) out.url = canonAmazonUrl(out.url as string)   // Amazon のリンクは /dp/<商品番号> の形にそろえる
  return out
}

function amazonKey(url: string | null | undefined): string | null {
  const m = String(url || '').match(/\/dp\/([A-Z0-9]{10})/i)
  return m ? m[1].toUpperCase() : (url ? String(url).replace(/[?#].*$/, '').replace(/\/$/, '') : null)
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  const db = admin()
  try {
    const who = await requireOwner(req, db)
    if (who instanceof Response) return who
    const owner = who
    const body = await req.json().catch(() => ({}))
    const groups = await groupsFromCopy(db, owner)

    if (body.op === 'update') {
      const id = normId(body.id)
      const changes = pick(body.changes || {})
      if (!Object.keys(changes).length) return json({ error: 'no_changes', message: '変えた項目がありません' }, 400)
      const page = await getPage(id)
      if (!inOurList(page)) return json({ error: 'not_in_list', message: 'インプットリストのページではありません' }, 400)
      // Notion を正とする：開いた時点より Notion 側が新しければ止めて、最新を返す
      if (body.base_edited_at && page.last_edited_time && new Date(page.last_edited_time) > new Date(body.base_edited_at)) {
        const latest = pageToItem(page, owner, groups)
        await upsertItems(db, [latest])
        return json({ conflict: true, item: latest, message: 'Notionで更新されています' })
      }
      // 読了のグループに移したのに読了日が空なら、今日（日本時間）を入れる
      if (changes.status && groups[String(changes.status)] === '読了' && !('finished_on' in changes)) {
        const cur = pageToItem(page, owner, groups)
        if (cur.status_group !== '読了' && !cur.finished_on) changes.finished_on = jstDate(new Date().toISOString())
      }
      const updated = await updatePage(id, changesToProps(changes))
      const item = pageToItem(updated, owner, groups)
      await upsertItems(db, [item])
      return json({ item })
    }

    if (body.op === 'create') {
      const it = pick(body.item || {})
      if (!it.title) return json({ error: 'no_title', message: '書名を入れてください' }, 400)
      if (!it.kind) it.kind = 'Book'
      if (it.isbn) it.isbn = String(it.isbn).replace(/[^0-9Xx]/g, '')

      // 二重登録の確認（写しの中で、同じ ISBN か同じ Amazon の商品）
      if (!body.force) {
        const { data: rows } = await db.from('book_items').select('*').eq('user_id', owner).eq('removed', false)
        const key = amazonKey(it.url as string)
        const dup = (rows || []).find((r) => (it.isbn && r.isbn === it.isbn) || (key && amazonKey(r.url) === key))
        if (dup) return json({ duplicate: dup, message: 'すでに本棚にあります' })
      }

      // 表紙：表紙プロパティと本文の2か所に入れる（Notion のファイルアップロードは1回の添付に1つ使う）
      let img: Awaited<ReturnType<typeof fetchImage>> = null
      let coverForProp: string | null = null, coverForBody: string | null = null
      const notes: string[] = []
      if (body.cover_url) {
        try { img = await fetchImage(String(body.cover_url)) } catch { img = null }
        if (img) {
          const name = `${it.isbn || 'cover'}.${img.ext}`
          try {
            coverForProp = await uploadFile(img.bytes, name, img.type)
            coverForBody = await uploadFile(img.bytes, name, img.type)
          } catch { notes.push('表紙をNotionに保存できませんでした') }
        } else notes.push('表紙の画像を取れませんでした')
      }

      const props = changesToProps(it)
      if (coverForProp) props['表紙'] = { files: [{ type: 'file_upload', file_upload: { id: coverForProp }, name: `${it.isbn || 'cover'}.${img!.ext}` }] }

      // 本文は Book テンプレートと同じ形：🌟Webページ記載（左に紹介文、右に表紙）と🌟内容メモ
      const desc = String(body.description || '').trim()
      const descBlocks = (desc ? desc.split(/\n{2,}/) : ['']).slice(0, 40)
        .map((para) => ({ object: 'block', type: 'paragraph', paragraph: { rich_text: richText(para) } }))
      const children: any[] = [{ object: 'block', type: 'heading_3', heading_3: { rich_text: richText('🌟Webページ記載') } }]
      if (coverForBody) {
        children.push({
          object: 'block', type: 'column_list', column_list: {
            children: [
              { object: 'block', type: 'column', column: { children: descBlocks } },
              { object: 'block', type: 'column', column: { children: [{ object: 'block', type: 'image', image: { type: 'file_upload', file_upload: { id: coverForBody } } }] } },
            ],
          },
        })
      } else children.push(...descBlocks)
      children.push({ object: 'block', type: 'heading_3', heading_3: { rich_text: richText('🌟内容メモ') } })
      children.push({ object: 'block', type: 'paragraph', paragraph: { rich_text: [] } })

      const page = await createPage({ parent: { type: 'data_source_id', data_source_id: DATA_SOURCE_ID }, properties: props, children })
      const item = pageToItem(page, owner, groups)
      await upsertItems(db, [item])
      // 表紙はすぐ見えるよう、取ってきた画像をそのまま Storage にも置く
      if (img) {
        const c = coverOf(page)
        const path = await putCover(db, owner, item.id, img, c ? c.key : null)
        if (path) { item.cover_path = path; item.cover_key = c ? c.key : null }
      }
      return json({ item, notes })
    }

    return json({ error: 'unknown_op' }, 400)
  } catch (e) {
    return json(errorBody(e), 500)
  }
})
