// 写しを Notion にそろえる部分（book-sync・book-write・book-webhook で共通）。
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { fetchImage } from './common.ts'
import { getDataSource, getPage, listChildren, NotionError, queryAll, updatePage } from './notion.ts'
import { makeThumb } from './thumb.ts'
import { blocksToText, DEFAULT_STATUS_GROUP, DOMAIN_DATA_SOURCE_ID, domainPagesToOptions, isTemplate, jstDate, normId, pageToItem, schemaToOptions, statusGroupMap } from './map.ts'

export const BUCKET = 'book-covers'

// スキーマを読み、選択肢の一覧を写し直す。ステータスのグループ分けを返す。
export async function refreshOptions(db: SupabaseClient, owner: string): Promise<Record<string, string>> {
  const ds = await getDataSource()
  const rows = schemaToOptions(ds, owner)
  // 大分類（Tag_Domain）は別のデータベースのページ。トークンがそのデータベースに接続されていなければ、今ある写しをそのまま使う。
  try {
    rows.push(...domainPagesToOptions(await queryAll(undefined, DOMAIN_DATA_SOURCE_ID), owner))
  } catch (e) {
    const { data: keep } = await db.from('book_options').select('*').eq('user_id', owner).eq('prop', 'domain')
    rows.push(...(keep || []))
    console.log('Tag_Domain を読めませんでした', String((e as Error)?.message || e))
  }
  if (rows.length) {
    // 変わった選択肢だけ書き、Notion で消えた選択肢は写しからも消す
    const { data: have } = await db.from('book_options').select('prop,name,color,grp,sort,ref_id').eq('user_id', owner)
    const key = (r: any) => r.prop + '\u0000' + r.name
    const sig = (r: any) => [r.color || '', r.grp || '', r.sort ?? '', r.ref_id || ''].join('\u0000')
    const cur = new Map((have || []).map((r: any) => [key(r), sig(r)]))
    const changed = rows.filter((r) => cur.get(key(r)) !== sig(r))
    if (changed.length) {
      const { error } = await db.from('book_options').upsert(changed, { onConflict: 'user_id,prop,name' })
      if (error) throw error
    }
    const keep = new Set(rows.map(key))
    for (const r of have || []) {
      if (!keep.has(key(r))) await db.from('book_options').delete().eq('user_id', owner).eq('prop', r.prop).eq('name', r.name)
    }
  }
  return statusGroupMap(ds)
}

export async function groupsFromCopy(db: SupabaseClient, owner: string): Promise<Record<string, string>> {
  const { data } = await db.from('book_options').select('name,grp').eq('user_id', owner).eq('prop', 'status')
  const out: Record<string, string> = { ...DEFAULT_STATUS_GROUP }
  for (const r of data || []) if (r.grp) out[r.name] = r.grp
  return out
}

// ステータスが読了のグループ（読了扱い・完全読破・視聴済）に移ったのに読了日が空なら、移った日を Notion の読了日に入れる。
// 「移った」は写しの前の状態と比べて判断する（写しにまだない本・前から読了の本には入れない）。
// 移った日は、ページの最終更新日（日本時間）を使う。
export async function autoFinish(db: SupabaseClient, items: any[]) {
  const cand = items.filter((it) => it.status_group === '読了' && !it.finished_on && !it.removed)
  if (!cand.length) return
  const prev = new Map<string, any>()
  for (let i = 0; i < cand.length; i += 200) {
    const { data } = await db.from('book_items').select('id,status_group').in('id', cand.slice(i, i + 200).map((c) => c.id))
    for (const r of data || []) prev.set(r.id, r)
  }
  for (const it of cand) {
    const p = prev.get(it.id)
    if (!p || p.status_group === '読了') continue
    const day = jstDate(it.notion_edited_at) || jstDate(new Date().toISOString())
    try {
      const upd = await updatePage(it.id, { '読了日': { date: { start: day } } })
      it.finished_on = day
      if (upd?.last_edited_time) it.notion_edited_at = upd.last_edited_time
    } catch (e) {
      console.log('読了日を入れられませんでした', it.id, String((e as Error)?.message || e))
    }
  }
}

// 写しの行と、Notion から作った行が同じか（synced_at などの記録用の列は比べない）
const SKIP_COMPARE = new Set(['synced_at', 'user_id', 'cover_src_url'])   // 画像URLは取るたびに変わる一時URLなので比べない
function sameValue(k: string, a: any, b: any): boolean {
  const na = a === '' || a === undefined ? null : a, nb = b === '' || b === undefined ? null : b
  if (na === null || nb === null) return na === nb
  if (Array.isArray(na) || Array.isArray(nb)) return JSON.stringify(na || []) === JSON.stringify(nb || [])
  if (k.endsWith('_at')) return new Date(na).getTime() === new Date(nb).getTime()
  return String(na) === String(nb)
}
// 変わった本だけを書き込む（毎晩の全件取り直しで、全冊の行を書き直さないため）
export async function upsertChanged(db: SupabaseClient, owner: string, items: any[]) {
  if (!items.length) return 0
  const cols = Object.keys(items[0]).filter((k) => !SKIP_COMPARE.has(k))
  const have = new Map<string, any>()
  const ids = items.map((i) => i.id)
  for (let i = 0; i < ids.length; i += 300) {
    const { data, error } = await db.from('book_items').select(cols.join(',')).eq('user_id', owner).in('id', ids.slice(i, i + 300))
    if (error) throw error
    for (const r of data || []) have.set((r as any).id, r)
  }
  const changed = items.filter((it) => {
    const cur = have.get(it.id)
    return !cur || cols.some((k) => !sameValue(k, cur[k], it[k]))
  })
  await upsertItems(db, changed)
  return changed.length
}

export async function upsertItems(db: SupabaseClient, items: any[]) {
  if (!items.length) return
  await autoFinish(db, items)
  for (let i = 0; i < items.length; i += 200) {
    const { error } = await db.from('book_items').upsert(items.slice(i, i + 200), { onConflict: 'id' })
    if (error) throw error
  }
}

// 1冊だけ Notion から取り直す。見つからない・インプットリストのものでないなら隠す。
export async function syncOnePage(db: SupabaseClient, owner: string, id: string, groups?: Record<string, string>) {
  const pid = normId(id)
  let page: any
  try {
    page = await getPage(pid)
  } catch (e) {
    if (e instanceof NotionError && (e.status === 404 || e.status === 400)) {
      await db.from('book_items').update({ removed: true, synced_at: new Date().toISOString() }).eq('id', pid).eq('user_id', owner)
      return null
    }
    throw e
  }
  const parent = page.parent || {}
  const ds = normId(parent.data_source_id || '')
  if ((ds && ds !== '1684caab-a5b1-4e7e-8f46-b875cd889d07') || isTemplate(page)) return null
  const item = pageToItem(page, owner, groups || await groupsFromCopy(db, owner))
  // 順番が前後して届いた古い知らせで、新しい写しを戻さない
  const { data: cur } = await db.from('book_items').select('notion_edited_at').eq('id', pid).maybeSingle()
  if (cur?.notion_edited_at && item.notion_edited_at && new Date(item.notion_edited_at) < new Date(cur.notion_edited_at)) return item
  await upsertItems(db, [item])
  return item
}

// 全件：Notion にあるものをすべて写し、Notion にないものは隠す
export async function syncFull(db: SupabaseClient, owner: string) {
  const groups = await refreshOptions(db, owner)
  const pages = (await queryAll()).filter((p) => !isTemplate(p))
  const items = pages.map((p) => pageToItem(p, owner, groups))
  const changed = await upsertChanged(db, owner, items)
  const seen = new Set(items.map((i) => i.id))
  const { data: rows } = await db.from('book_items').select('id,removed').eq('user_id', owner)
  const gone = (rows || []).filter((r) => !seen.has(r.id) && !r.removed).map((r) => r.id)
  for (let i = 0; i < gone.length; i += 100) {
    await db.from('book_items').update({ removed: true, synced_at: new Date().toISOString() }).in('id', gone.slice(i, i + 100))
  }
  return { fetched: items.length, changed, hidden: gone.length }
}

// 差分：最終更新日時が写しの最新より新しいページだけ
export async function syncDelta(db: SupabaseClient, owner: string) {
  const groups = await refreshOptions(db, owner)
  const { data: last } = await db.from('book_items').select('notion_edited_at')
    .eq('user_id', owner).order('notion_edited_at', { ascending: false, nullsFirst: false }).limit(1).maybeSingle()
  if (!last?.notion_edited_at) return { ...(await syncFull(db, owner)), mode: 'full' }
  // Notion の最終更新日時は分単位なので、少し前から取り直す
  const since = new Date(new Date(last.notion_edited_at).getTime() - 3 * 60000).toISOString()
  const pages = (await queryAll({ timestamp: 'last_edited_time', last_edited_time: { on_or_after: since } })).filter((p) => !isTemplate(p))
  const items = pages.map((p) => pageToItem(p, owner, groups))
  const changed = await upsertChanged(db, owner, items)
  return { fetched: items.length, changed, hidden: 0, mode: 'delta' }
}

// 表紙：Notion の表紙が変わった本だけ、画像を取ってきて縮小版を Storage に置く。時間の予算か、縮小する枚数の上限を超えたら残りは次回。
// 取れなかったものは cover_key に「x:」をつけて覚え、毎回やり直さない（retryFailed のときだけやり直す）。
const COVER_CACHE = '2592000'   // ブラウザに30日置いてよい（表紙が変わればパスの署名が変わるので古いものは出ない）

export async function syncCovers(db: SupabaseClient, owner: string, budgetMs = 90000, onlyIds?: string[], opts: { maxThumbs?: number; retryFailed?: boolean } = {}) {
  const started = Date.now()
  const maxThumbs = opts.maxThumbs ?? 8
  let q = db.from('book_items').select('id,cover_src_key,cover_src_url,cover_key,cover_path,synced_at').eq('user_id', owner).eq('removed', false)
  if (onlyIds?.length) q = q.in('id', onlyIds.map(normId))
  const { data: rows, error } = await q
  if (error) throw error
  const todo = (rows || []).filter((r) => {
    const want = r.cover_src_key || null, have = r.cover_key || null
    if (want === have) return false
    if (have && want && have === 'x:' + want) return !!opts.retryFailed || !!onlyIds?.length
    return true
  })
  let done = 0, failed = 0, thumbs = 0
  const queue = [...todo]
  const markFailed = (r: any) => db.from('book_items').update({ cover_key: 'x:' + r.cover_src_key }).eq('id', r.id)
  const worker = async () => {
    while (queue.length && Date.now() - started < budgetMs && thumbs < maxThumbs) {
      const r = queue.shift()!
      try {
        if (!r.cover_src_key) {
          // 表紙が外された
          if (r.cover_path) await db.storage.from(BUCKET).remove([r.cover_path])
          await db.from('book_items').update({ cover_path: null, cover_key: null }).eq('id', r.id)
          done++
          continue
        }
        let url = r.cover_src_url as string | null
        // Notion の画像URLは約1時間で切れるので、古ければページを読み直してURLを取り直す
        if (!url || Date.now() - new Date(r.synced_at).getTime() > 45 * 60000) {
          const item = await syncOnePage(db, owner, r.id)
          url = item?.cover_src_url || null
          if (!item || item.cover_src_key !== r.cover_src_key) r.cover_src_key = item?.cover_src_key || null
        }
        if (!url || !r.cover_src_key) { failed++; if (r.cover_src_key) await markFailed(r); continue }
        const img = await fetchImage(url)
        if (!img) { failed++; await markFailed(r); continue }
        thumbs++
        const path = await storeCover(db, owner, r.id, img)
        if (!path) { failed++; continue }
        if (r.cover_path && r.cover_path !== path) await db.storage.from(BUCKET).remove([r.cover_path])
        await db.from('book_items').update({ cover_path: path, cover_key: r.cover_src_key }).eq('id', r.id)
        done++
      } catch (_e) {
        failed++
      }
    }
  }
  await Promise.all([worker(), worker(), worker()])
  return { covers_done: done, covers_failed: failed, covers_pending: queue.length }
}

// 縮小版（縮められない形式なら元の画像）を Storage に置き、パスを返す
async function storeCover(db: SupabaseClient, owner: string, id: string, img: { bytes: Uint8Array; type: string; ext: string }) {
  const small = (await makeThumb(img.bytes)) || img
  const path = `${owner}/${normId(id)}.${small.ext}`
  const up = await db.storage.from(BUCKET).upload(path, small.bytes, { contentType: small.type, upsert: true, cacheControl: COVER_CACHE })
  return up.error ? null : path
}

// 表紙の画像そのものを（追加したときなど）すぐ Storage に置く
export async function putCover(db: SupabaseClient, owner: string, id: string, img: { bytes: Uint8Array; type: string; ext: string }, key: string | null) {
  const path = await storeCover(db, owner, id, img)
  if (!path) return null
  await db.from('book_items').update({ cover_path: path, cover_key: key }).eq('id', normId(id))
  return path
}

// 本文の文字（検索用）：Notion で更新されたページの本文を読み、book_items.body_text に入れる。時間の予算を超えたら残りは次回。
// 読書メモ（🌟内容メモ）や紹介文を含むページ全体の文字。画面の本文表示は詳細を開いたときに Notion から直接読む。
const BODY_MAX = 30000
export async function syncBodies(db: SupabaseClient, owner: string, budgetMs = 60000) {
  const started = Date.now()
  const { data: rows, error } = await db.from('book_items').select('id,notion_edited_at,body_synced_at').eq('user_id', owner).eq('removed', false)
  if (error) throw error
  const todo = (rows || []).filter((r) => r.notion_edited_at && (!r.body_synced_at || new Date(r.body_synced_at) < new Date(r.notion_edited_at)))
  const queue = [...todo]
  let done = 0, failed = 0
  const worker = async () => {
    while (queue.length && Date.now() - started < budgetMs) {
      const r = queue.shift()!
      try {
        const blocks = await listChildren(r.id, 2)
        const text = blocksToText(blocks).slice(0, BODY_MAX)
        await db.from('book_items').update({ body_text: text, body_synced_at: r.notion_edited_at }).eq('id', r.id)
        done++
      } catch (e) {
        // 読めなかったページも「この更新までは試した」と記録し、毎回やり直さない（次に Notion で更新されたら読み直す）
        const gone = e instanceof NotionError && e.status === 404
        await db.from('book_items').update({ ...(gone ? { body_text: null } : {}), body_synced_at: r.notion_edited_at }).eq('id', r.id)
        failed++
      }
    }
  }
  await Promise.all([worker(), worker()])   // Notion は1秒に3回ほどまでなので2本で
  return { bodies_done: done, bodies_failed: failed, bodies_pending: queue.length }
}

export async function saveState(db: SupabaseClient, owner: string, patch: Record<string, unknown>) {
  const { data: cur } = await db.from('book_sync_state').select('user_id').eq('user_id', owner).maybeSingle()
  const row = { ...patch, updated_at: new Date().toISOString() }
  if (cur) await db.from('book_sync_state').update(row).eq('user_id', owner)
  else await db.from('book_sync_state').insert({ user_id: owner, ...row })
}
