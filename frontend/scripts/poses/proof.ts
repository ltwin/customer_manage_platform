import { loadBody, female } from '../../src/shootpose/body.ts'
import { Studio, prepareStudio } from '../../src/shootpose/studio.ts'
import { fit } from '../../src/shootpose/frame.ts'
import { contacts } from '../../src/shootpose/retarget.ts'
import { studies } from './studies.ts'
import { make, validSupport } from './compose.ts'

export const count = studies.length
// Square contact sheets show the complete silhouette. Individual assets
// retain their intended photographic aspect ratio and focal length.
export async function sheet(indices: number[], yaw?: number, side = 360, gallery = false, ink = false) {
  const rig = await loadBody(female)
  await prepareStudio()
  const display = new Studio(document.createElement('canvas'))
  const canvas = document.createElement('canvas'),
    ctx = canvas.getContext('2d')!
  const cols = Math.min(indices.length, indices.length > 15 ? 5 : 4)
  const gutter = gallery ? 14 : 0,
    inset = gallery ? 40 : 0,
    header = gallery ? 132 : 0,
    caption = gallery ? 62 : 30
  canvas.width = 2 * inset + cols * (side + gutter) - gutter
  canvas.height = header + Math.ceil(indices.length / cols) * (side + caption) + inset
  ctx.fillStyle = '#191d20'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  const type = (
    text: string,
    x: number,
    y: number,
    size: number,
    color: string,
    weight = 400,
    width = side,
  ) => {
    ctx.fillStyle = color
    ctx.font = weight + ' ' + size + 'px -apple-system, "PingFang SC", sans-serif'
    ctx.fillText(text, x, y, width)
  }
  if (gallery) {
    type(
      indices[0] > 55
        ? 'COSPLAY    /    ACTION STUDIES                     V20'
        : 'COSPLAY    /    POSE STUDIES                                       V11.1',
      inset,
      44,
      16,
      '#a8e6cd',
      550,
      580,
    )
    type('分镜预演   ·   姿态索引', inset, 97, 34, '#eff3f5', 600, 640)
    ctx.textAlign = 'right'
    type(
      indices.length + ' 个动作     /     方形全身预览，正式画幅见分镜预演',
      canvas.width - inset,
      96,
      20,
      '#b1b9be',
      400,
      680,
    )
    ctx.textAlign = 'left'
  }
  const report = []
  try {
    for (const [i, n] of indices.entries()) {
      const study = studies[n - 1]
      const { take, errors } = make(rig, study)
      take.lens.aspect = '1:1'
      if (yaw !== undefined) {
        take.lens.yaw = yaw
        take.lens.elevation = 0
        take.lens.roll = 0
      }
      take.lens = fit(rig, take, gallery ? 1.08 : 1.045)
      display.draw(rig, take, side * 2, side * 2, ink ? 'ink' : 'studio')
      const x = inset + (i % cols) * (side + gutter),
        y = header + Math.floor(i / cols) * (side + caption)
      ctx.save()
      ctx.beginPath()
      ctx.roundRect(x, y, side, side, gallery ? 10 : 0)
      ctx.clip()
      ctx.drawImage(display.canvas, x, y, side, side)
      ctx.restore()
      const foot = Math.round(contacts(rig).min * 1000)
      if (gallery) {
        type(String(n).padStart(2, '0'), x + 3, y + side + 32, 17, '#93d9bc', 550)
        type(study.title, x + 39, y + side + 32, 21, '#eff3f5', 550, side - 145)
        ctx.textAlign = 'right'
        type(study.view[2] + ' mm', x + side - 5, y + side + 32, 16, '#b1b9be')
        ctx.textAlign = 'left'
      } else
        type(
          n + ' · ' + study.title + '   ' + foot + ' mm   ' + errors.join(' '),
          x + 12,
          y + side + 19,
          14,
          errors.length || !validSupport(study, foot / 1000) ? '#f9b686' : '#cbdfcd',
          400,
          side - 20,
        )
      report.push([n, study.title, foot, ...errors])
    }
    return { url: canvas.toDataURL('image/jpeg', 0.95), report }
  } finally {
    display.dispose()
  }
}
