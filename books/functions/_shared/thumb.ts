// 表紙の縮小。Notion の表紙は 1200px 前後の大きな画像が多く、そのまま本棚に並べると重いので、
// Storage には幅 360px の JPEG（1枚 20〜40KB ほど）だけを置く。
// 縮小は CPU を使う（1500px の画像で 0.1 秒ほど）。Edge Function は1回あたりの CPU 時間に上限（2秒）があるので、
// 1回で縮める枚数は呼ぶ側で抑える（syncCovers の maxThumbs、8枚）。
import { decode, Image } from 'jsr:@matmen/imagescript@1.3.1'

export const THUMB_WIDTH = 360

export async function makeThumb(bytes: Uint8Array): Promise<{ bytes: Uint8Array; type: string; ext: string } | null> {
  try {
    const img = await decode(bytes)
    if (!(img instanceof Image)) return null
    if (img.width > THUMB_WIDTH) img.resize(THUMB_WIDTH, Image.RESIZE_AUTO)
    const out = await img.encodeJPEG(78)
    return { bytes: out, type: 'image/jpeg', ext: 'jpg' }
  } catch (_) {
    return null   // 読めない形式（WebP など）は元の画像のまま置く
  }
}
