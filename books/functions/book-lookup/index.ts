// Supabase Edge Function: book-lookup
// Amazon のリンクか ISBN から書誌と表紙を取ってきて、追加画面の下書きを返す。Notion には書かない。
//   受け取るもの：{ input: 'https://amzn.asia/d/... または ISBN' }
//   返すもの：{ draft: {title, authors, publisher, published_year, isbn, url, description, cover_url},
//              sources: {項目: 取れた場所}, missing: [取れなかった項目], kindle, notes: [...] }
//   取る順番：Amazon → 断られたら openBD → 国立国会図書館 → Google Books。足りない項目だけ後ろで埋める。
// ログインした本人だけが使える（verify_jwt は false で配置し、中で持ち主か確かめる）。
import { admin, corsHeaders, isCron, json, requireOwner } from '../_shared/common.ts'
import {
  asinFromUrl, isbn13to10, isbn10to13, looksBlocked, merge, parseAmazon, parseGoogleBooks,
  parseInput, parseNdl, parseOpenBD,
} from '../_shared/lookup.ts'

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'

async function get(url: string, ms = 10000, extra: Record<string, string> = {}) {
  return await fetch(url, {
    headers: { 'User-Agent': UA, 'Accept-Language': 'ja-JP,ja;q=0.9', Accept: 'text/html,application/xhtml+xml,application/json,*/*', ...extra },
    redirect: 'follow',
    signal: AbortSignal.timeout(ms),
  })
}

// amzn.asia などの短縮リンクを、行き先の URL に展開する
async function expand(url: string): Promise<string> {
  let cur = url
  for (let i = 0; i < 4; i++) {
    const res = await fetch(cur, { redirect: 'manual', headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(8000) })
    const loc = res.headers.get('location')
    if (!loc) return cur
    cur = new URL(loc, cur).toString()
    if (asinFromUrl(cur)) return cur
  }
  return cur
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  const db = admin()
  try {
    // 本人のログイン、または動作確認用の合言葉（定時実行と同じ x-book-cron）
    if (!(await isCron(req, db))) {
      const who = await requireOwner(req, db)
      if (who instanceof Response) return who
    }
    const body = await req.json().catch(() => ({}))
    const input = String(body.input || '').trim()
    if (!input) return json({ error: 'empty', message: 'Amazonのリンクか ISBN を入れてください' }, 400)

    const notes: string[] = []
    let p = parseInput(input)
    if (p.kind === 'short') {
      try {
        const to = await expand(p.url!)
        const asin = asinFromUrl(to)
        p = asin ? { kind: 'amazon', asin, url: `https://www.amazon.co.jp/dp/${asin}` } : { kind: 'url', url: to }
      } catch { notes.push('短縮リンクを開けませんでした') }
    }
    if (p.kind === 'unknown') return json({ error: 'bad_input', message: 'Amazonのリンクか ISBN として読めませんでした' }, 400)

    let isbn13 = p.isbn13 || null
    let asin = p.asin || null
    if (asin && /^\d{9}[\dX]$/.test(asin)) isbn13 = isbn10to13(asin)
    if (!asin && isbn13) asin = isbn13to10(isbn13)
    const amazonUrl = asin ? `https://www.amazon.co.jp/dp/${asin}` : null
    const draft: any = { url: amazonUrl || p.url || null, sources: {} as Record<string, string> }
    if (isbn13) { draft.isbn = isbn13; draft.sources.isbn = 'リンク' }

    // 1. Amazon
    if (amazonUrl) {
      try {
        const res = await get(amazonUrl, 12000)
        const html = await res.text()
        if (res.ok && !looksBlocked(html)) merge(draft, parseAmazon(html), 'Amazon')
        else notes.push('Amazonから読み取れなかったので、予備の書誌データを使いました')
      } catch { notes.push('Amazonにつながらなかったので、予備の書誌データを使いました') }
    }
    if (!isbn13 && draft.isbn) isbn13 = draft.isbn

    if (isbn13) {
      // 2. openBD
      try {
        const res = await get(`https://api.openbd.jp/v1/get?isbn=${isbn13}`, 8000)
        if (res.ok) { const arr = await res.json(); merge(draft, parseOpenBD(arr?.[0]), 'openBD') }
      } catch { /* 次へ */ }
      // 3. 国立国会図書館サーチ
      if (!draft.title || !draft.publisher || !draft.published_year || !draft.authors) {
        try {
          const res = await get(`https://ndlsearch.ndl.go.jp/api/opensearch?isbn=${isbn13}&cnt=1`, 8000)
          if (res.ok) merge(draft, parseNdl(await res.text()), '国立国会図書館')
        } catch { /* 次へ */ }
      }
      // 4. Google Books
      if (!draft.title || !draft.cover_url || !draft.description) {
        try {
          const res = await get(`https://www.googleapis.com/books/v1/volumes?q=isbn:${isbn13}`, 8000)
          if (res.ok) merge(draft, parseGoogleBooks(await res.json()), 'Google Books')
        } catch { /* 次へ */ }
      }
      // Amazon のページが読めなくても、ISBN-10 から Amazon の表紙画像は取れることが多い（ない本は小さな透明画像が返る）
      if (!draft.cover_url && asin && /^\d{9}[\dX]$/.test(asin)) {
        try {
          const u = `https://m.media-amazon.com/images/P/${asin}.09.LZZZZZZZ.jpg`
          const res = await fetch(u, { signal: AbortSignal.timeout(6000) })
          const buf = res.ok ? await res.arrayBuffer() : new ArrayBuffer(0)
          if (buf.byteLength > 2000) { draft.cover_url = u; draft.sources.cover_url = 'Amazon' }
        } catch { /* 次へ */ }
      }
      // 表紙の最後の手：国立国会図書館の書影
      if (!draft.cover_url) {
        try {
          const u = `https://ndlsearch.ndl.go.jp/thumbnail/${isbn13}.jpg`
          const res = await fetch(u, { method: 'GET', signal: AbortSignal.timeout(6000) })
          if (res.ok && (res.headers.get('content-type') || '').startsWith('image/')) { draft.cover_url = u; draft.sources.cover_url = '国立国会図書館' }
        } catch { /* なし */ }
      }
    } else if (asin && /^B0/.test(asin)) {
      draft.kindle = true
      notes.push('Kindle版などISBNのない商品なので、足りない項目は手で入れてください')
    }

    const fields = ['title', 'authors', 'publisher', 'published_year', 'isbn', 'description', 'cover_url']
    const missing = fields.filter((f) => draft[f] == null || draft[f] === '')
    const { sources, kindle, ...rest } = draft
    return json({ draft: rest, sources, missing, kindle: !!kindle, asin, notes })
  } catch (e) {
    return json({ error: 'internal', message: String((e as Error)?.message || e) }, 500)
  }
})
