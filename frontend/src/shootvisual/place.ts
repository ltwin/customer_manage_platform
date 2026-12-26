import { addReference } from '../shootstudio/characters.ts'
import { preview, type Sketch } from './visual.ts'

export async function placeSketch(canvas: string, v: Sketch) {
  const svg = new Image()
  svg.src = preview(v)
  await svg.decode()
  const el = document.createElement('canvas')
  const scale = 1200 / Math.max(svg.naturalWidth, svg.naturalHeight)
  el.width = Math.round(scale * svg.naturalWidth)
  el.height = Math.round(scale * svg.naturalHeight)
  const ctx = el.getContext('2d')
  if (!ctx) throw Error('当前浏览器无法预览')
  ctx.drawImage(svg, 0, 0, el.width, el.height)
  const blob = await new Promise<Blob | null>((done) => el.toBlob(done, 'image/png'))
  if (!blob) throw Error('未能生成草图预览。')
  const file = new File([blob], '草图 · ' + v.title.replace(/[/\\]/g, ' ') + '.png', { type: 'image/png' })
  return (await addReference(canvas, file)).id
}
