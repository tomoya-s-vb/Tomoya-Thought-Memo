// Amazon のページ・openBD・国立国会図書館・Google Books から書誌を読み取る部分（取ってくる処理は book-lookup 側）。
// Deno の機能は使わない（node でも試せるように）。

export function isbn10to13(isbn10: string): string | null {
  const d = String(isbn10).replace(/[^0-9Xx]/g, '')
  if (!/^\d{9}[\dXx]$/.test(d)) return null
  const core = '978' + d.slice(0, 9)
  let sum = 0
  for (let i = 0; i < 12; i++) sum += Number(core[i]) * (i % 2 ? 3 : 1)
  return core + ((10 - (sum % 10)) % 10)
}

export function isbn13to10(isbn13: string): string | null {
  const d = String(isbn13).replace(/\D/g, '')
  if (!/^978\d{10}$/.test(d)) return null
  const core = d.slice(3, 12)
  let sum = 0
  for (let i = 0; i < 9; i++) sum += Number(core[i]) * (10 - i)
  const c = (11 - (sum % 11)) % 11
  return core + (c === 10 ? 'X' : String(c))
}

export function validIsbn13(s: string): boolean {
  const d = String(s).replace(/\D/g, '')
  if (!/^97[89]\d{10}$/.test(d)) return false
  let sum = 0
  for (let i = 0; i < 12; i++) sum += Number(d[i]) * (i % 2 ? 3 : 1)
  return (10 - (sum % 10)) % 10 === Number(d[12])
}

// 入力（Amazon のリンク・ISBN・その他のURL）を読む
export function parseInput(input: string): { kind: 'isbn' | 'amazon' | 'short' | 'url' | 'unknown'; isbn13?: string; asin?: string; url?: string } {
  const s = String(input || '').trim()
  const digits = s.replace(/[-\s]/g, '')
  if (/^97[89]\d{10}$/.test(digits) && validIsbn13(digits)) return { kind: 'isbn', isbn13: digits }
  if (/^\d{9}[\dXx]$/.test(digits)) return { kind: 'isbn', isbn13: isbn10to13(digits)! }
  let u: URL
  try { u = new URL(/^https?:\/\//i.test(s) ? s : 'https://' + s) } catch { return { kind: 'unknown' } }
  const host = u.hostname.toLowerCase()
  if (/(^|\.)amzn\.(asia|to)$/.test(host) || host === 'a.co') return { kind: 'short', url: u.toString() }
  if (/(^|\.)amazon\.co\.jp$/.test(host) || /(^|\.)amazon\.com$/.test(host)) {
    const asin = asinFromUrl(u.toString())
    return asin ? { kind: 'amazon', asin, url: `https://www.amazon.co.jp/dp/${asin}` } : { kind: 'url', url: u.toString() }
  }
  const m = decodeURIComponent(u.pathname + u.search).replace(/-/g, '').match(/97[89]\d{10}/)
  if (m && validIsbn13(m[0])) return { kind: 'url', isbn13: m[0], url: u.toString() }
  return { kind: 'url', url: u.toString() }
}

// Amazon の商品ページのリンクを https://www.amazon.co.jp/dp/<商品番号> の形にそろえる（インプットリストの書き方）。
// Amazon のリンクでない、または商品番号が読めない（短縮リンクのままなど）ときは、前後の空白を取っただけで返す。
export function canonAmazonUrl(url: string | null | undefined): string | null {
  const s = String(url || '').trim()
  if (!s) return null
  let host = ''
  try { host = new URL(s).hostname.toLowerCase() } catch { return s }
  if (!/(^|\.)amazon\.(co\.jp|com)$/.test(host)) return s
  const asin = asinFromUrl(s)
  return asin ? `https://www.amazon.co.jp/dp/${asin}` : s
}

export function asinFromUrl(url: string): string | null {
  const m = String(url).match(/\/(?:dp|gp\/product|gp\/aw\/d|o\/ASIN|exec\/obidos\/ASIN)\/([A-Z0-9]{10})(?:[/?#]|$)/i)
  return m ? m[1].toUpperCase() : null
}

function decode(s: string): string {
  return s
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&nbsp;/g, ' ').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
}
function stripTags(s: string): string {
  return decode(s.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|h\d)>/gi, '\n').replace(/<[^>]+>/g, ''))
}
function clean(s: string): string {
  return s.replace(/[\u200e\u200f\u202a-\u202e]/g, '').replace(/[ \t\u3000]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim()
}

// 日本語の名前の間の空白をとる（「佐藤 優」→「佐藤優」）。英字どうしの空白は残す。
export function tidyName(s: string): string {
  return clean(s).replace(/([^\x00-\x7f])\s+(?=[^\x00-\x7f])/g, '$1').trim()
}

const TRANSLATOR_ROLES = /翻訳|訳|監訳|Translator/i

export function looksBlocked(html: string): boolean {
  return /validateCaptcha|api-services-support@amazon\.com|To discuss automated access/i.test(html) || !/productTitle/.test(html)
}

export interface Draft {
  title?: string; authors?: string; publisher?: string; published_year?: number | null
  isbn?: string; description?: string; cover_url?: string; kindle?: boolean
}

export function parseAmazon(html: string): Draft {
  const out: Draft = {}
  const t = html.match(/id="productTitle"[^>]*>([\s\S]*?)<\/span>/)
  if (t) out.title = clean(stripTags(t[1]))
  // 著者：bylineInfo の中の author ごとに名前と役割
  const by = html.indexOf('id="bylineInfo"')
  if (by >= 0) {
    const seg = html.slice(by, by + 12000)
    const main: string[] = [], tr: string[] = []
    const re = /<span class="author[^"]*"[\s\S]*?<a[^>]*>([\s\S]*?)<\/a>[\s\S]*?(?:<span class="contribution"[^>]*>\s*<span[^>]*>\(([^)]*)\)<\/span>)?/g
    let m: RegExpExecArray | null
    while ((m = re.exec(seg))) {
      const name = tidyName(stripTags(m[1]))
      if (!name || /さんのページ|フォロー|Follow/i.test(name)) continue
      const role = m[2] || ''
      if (TRANSLATOR_ROLES.test(role)) { if (!tr.includes(name)) tr.push(name) }
      else if (!main.includes(name)) main.push(name)
    }
    if (main.length || tr.length) out.authors = main.join(', ') + (tr.length ? `(${tr.join(', ')})` : '')
  }
  // 登録情報（新しい形の rpi と、古い形の detailBullets の両方を見る）
  const text = clean(stripTags(html.slice(Math.max(0, html.indexOf('detailBullets_feature_div')), html.length)))
  const pick = (label: string) => {
    const m2 = text.match(new RegExp(label + '\\s*[:：]?\\s*([^\\n]+)'))
    return m2 ? m2[1].trim() : ''
  }
  let pub = pick('出版社')
  if (pub) {
    pub = pub.replace(/\s*[;；].*$/, '').replace(/\s*\(\d{4}\/\d{1,2}\/\d{1,2}\)\s*$/, '').replace(/\s*発売日.*$/, '').trim()
    if (pub && pub.length < 60) out.publisher = pub
  }
  const date = pick('発売日') || (text.match(/出版社[^\n]*\((\d{4})\/\d{1,2}\/\d{1,2}\)/)?.[1] ?? '')
  const y = String(date).match(/(\d{4})/)
  if (y) out.published_year = Number(y[1])
  const i13 = pick('ISBN-13').replace(/[^0-9]/g, '')
  if (validIsbn13(i13)) out.isbn = i13
  else {
    const i10 = pick('ISBN-10').replace(/[^0-9Xx]/g, '')
    const c = i10 ? isbn10to13(i10) : null
    if (c) out.isbn = c
  }
  if (/Kindle版|Kindle Edition|kindle_meta_binding/.test(html) && !out.isbn) out.kindle = true
  // 紹介文
  const d = html.match(/data-a-expander-name="book_description_expander"[^>]*>([\s\S]*?)<\/div>\s*<div class="a-expander-header/)
    || html.match(/id="bookDescription_feature_div"[\s\S]*?<noscript>([\s\S]*?)<\/noscript>/)
  if (d) {
    const desc = clean(stripTags(d[1]))
    if (desc) out.description = desc.slice(0, 4000)
  }
  // 表紙：いちばん大きい画像
  const hi = html.match(/"hiRes":"(https:\/\/[^"]+)"/) || html.match(/data-old-hires="(https:\/\/[^"]+)"/)
  if (hi) out.cover_url = hi[1]
  else {
    const dyn = html.match(/id="(?:landingImage|imgBlkFront|ebooksImgBlkFront)"[^>]*data-a-dynamic-image="([^"]+)"/) ||
      html.match(/data-a-dynamic-image="([^"]+)"[^>]*id="(?:landingImage|imgBlkFront|ebooksImgBlkFront)"/)
    if (dyn) {
      try {
        const obj = JSON.parse(decode(dyn[1]))
        const best = Object.entries(obj).sort((a: any, b: any) => (b[1][0] * b[1][1]) - (a[1][0] * a[1][1]))[0]
        if (best) out.cover_url = best[0]
      } catch { /* そのまま */ }
    }
  }
  if (out.cover_url) out.cover_url = out.cover_url.replace(/\._[A-Z0-9_,]+_\./, '.')
  return out
}

// openBD の人名「姓,名」をそろえる（日本語なら「姓名」、英字なら「名 姓」）
export function tidyOnixName(n: string): string {
  const t = clean(String(n || ''))
  const m = t.match(/^([^,，]+)[,，]\s*(.+)$/)
  if (!m) return tidyName(t)
  const ascii = /^[\x00-\x7f]+$/
  return ascii.test(m[1]) && ascii.test(m[2]) ? `${m[2].trim()} ${m[1].trim()}` : tidyName(m[1] + m[2])
}

// openBD（https://api.openbd.jp/v1/get?isbn=...）の1件
export function parseOpenBD(rec: any): Draft {
  if (!rec || !rec.summary) return {}
  const s = rec.summary
  const out: Draft = {}
  if (s.title) out.title = clean(String(s.title))
  // 著者と訳者は ONIX の役割（A01 著者・B01 編者・B06 訳者 など）で分ける
  const contrib = rec.onix?.DescriptiveDetail?.Contributor || []
  if (contrib.length) {
    const main: string[] = [], tr: string[] = []
    for (const c of contrib) {
      const name = tidyOnixName(c.PersonName?.content || c.PersonName || '')
      if (!name) continue
      const roles: string[] = c.ContributorRole || []
      if (roles.some((r) => r === 'B06')) tr.push(name); else main.push(name)
    }
    if (main.length || tr.length) out.authors = main.join(', ') + (tr.length ? `(${tr.join(', ')})` : '')
  } else if (s.author) {
    const parts = String(s.author).split(/[ 　]+/).filter(Boolean)
    const tr = parts.filter((a: string) => /訳$/.test(a)).map((a: string) => tidyOnixName(a.replace(/／?(翻訳|訳|監訳)$/, '')))
    const main = parts.filter((a: string) => !/訳$/.test(a)).map((a: string) => tidyOnixName(a.replace(/／?(著|著者|編|編著|作|文|監修)$/, '')))
    out.authors = main.join(', ') + (tr.length ? `(${tr.join(', ')})` : '')
  }
  if (s.publisher) out.publisher = clean(String(s.publisher))
  const y = String(s.pubdate || '').match(/^(\d{4})/)
  if (y) out.published_year = Number(y[1])
  if (s.isbn && validIsbn13(s.isbn)) out.isbn = String(s.isbn)
  if (s.cover) out.cover_url = String(s.cover)
  const tc = rec.onix?.CollateralDetail?.TextContent || []
  const desc = tc.find((x: any) => x.TextType === '03') || tc.find((x: any) => x.TextType === '02')
  if (desc?.Text) out.description = clean(String(desc.Text))
  return out
}

// 国立国会図書館サーチの OpenSearch（RSS）の最初の1件
export function parseNdl(xml: string): Draft {
  const item = xml.match(/<item>([\s\S]*?)<\/item>/)
  if (!item) return {}
  const it = item[1]
  const tag = (name: string) => { const m = it.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`)); return m ? decode(m[1]).trim() : '' }
  const out: Draft = {}
  const title = tag('dc:title') || tag('title')
  if (title) out.title = title
  const creators = [...it.matchAll(/<dc:creator[^>]*>([\s\S]*?)<\/dc:creator>/g)].map((m) => decode(m[1]).trim())
  if (creators.length) out.authors = creators.map((c) => tidyName(c.replace(/,\s*\d{4}-?(\d{4})?/, '').replace(/\s*(著|編|訳)$/, '').replace(/,/g, ''))).join(', ')
  const pub = tag('dc:publisher')
  if (pub) out.publisher = pub
  const y = (tag('dcterms:issued') || tag('dc:date')).match(/(\d{4})/)
  if (y) out.published_year = Number(y[1])
  return out
}

export function parseGoogleBooks(data: any): Draft {
  const v = data?.items?.[0]?.volumeInfo
  if (!v) return {}
  const out: Draft = {}
  if (v.title) out.title = v.subtitle ? `${v.title} ${v.subtitle}` : v.title
  if (v.authors?.length) out.authors = v.authors.map((a: string) => tidyName(a)).join(', ')
  if (v.publisher) out.publisher = v.publisher
  const y = String(v.publishedDate || '').match(/(\d{4})/)
  if (y) out.published_year = Number(y[1])
  const i = (v.industryIdentifiers || []).find((x: any) => x.type === 'ISBN_13')
  if (i && validIsbn13(i.identifier)) out.isbn = i.identifier
  if (v.description) out.description = clean(stripTags(v.description))
  const img = v.imageLinks?.thumbnail || v.imageLinks?.smallThumbnail
  if (img) out.cover_url = String(img).replace(/^http:/, 'https:').replace('&edge=curl', '')
  return out
}

// 足りない項目だけを後から来た結果で埋める。どこから取れたかも記録する。
export function merge(into: Draft & { sources?: Record<string, string> }, from: Draft, source: string) {
  into.sources = into.sources || {}
  for (const [k, v] of Object.entries(from)) {
    if (v == null || v === '' || k === 'kindle') continue
    if ((into as any)[k] == null || (into as any)[k] === '') { (into as any)[k] = v; into.sources[k] = source }
  }
  if (from.kindle) into.kindle = true
  return into
}
