import { useLayoutEffect, useState } from 'react'
import { Expand, Shrink } from 'lucide-react'
import { type BodyRig } from './body.ts'
import { fit, lens, camera, type Take } from './frame.ts'
import type { Studio } from './studio.ts'
import { contacts } from './retarget.ts'
import { mount } from './props.ts'
import { Dialog } from './Dialog.tsx'

type View = { title: string; image: string }
type Props = {
  studio: Studio
  rig: BodyRig
  take: Take
  visible: Take
  ink: boolean
  close: () => void
}

// Screen-space guides come from the joint projections of each camera.
// Neither bones nor overlay pixels are written into the adopted shot.
function guides(rig: BodyRig, frame: Take, canvas: HTMLCanvasElement) {
  const layer = document.createElement('canvas')
  const { width, height } = canvas
  layer.width = width
  layer.height = height
  const c = camera(frame.lens)
  const ctx = layer.getContext('2d')!
  ctx.drawImage(canvas, 0, 0)
  const point = (key: string) => {
    const p = rig.point(key).project(c)
    return { x: ((1 + p.x) * width) / 2, y: ((1 - p.y) * height) / 2, z: p.z }
  }
  function line(keys: string[], color: string) {
    const path = keys.map(point)
    if (path.some((p) => Math.abs(p.z) > 1)) return
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.beginPath()
    path.forEach((p) => ctx.lineTo(p.x, p.y))
    ctx.strokeStyle = '#112029ac'
    ctx.lineWidth = 10
    ctx.stroke()
    ctx.strokeStyle = color
    ctx.lineWidth = 5
    ctx.stroke()
    for (const p of [path[0], path.at(-1)!]) {
      ctx.beginPath()
      ctx.arc(p.x, p.y, 8, 0, 2 * Math.PI)
      ctx.fillStyle = color
      ctx.fill()
      ctx.strokeStyle = '#162025'
      ctx.lineWidth = 3
      ctx.stroke()
    }
  }
  line(['head', 'neck', 'chest', 'spine', 'hips'], '#fff')
  line(['leftUpperArm', 'rightUpperArm'], '#69f1d5')
  line(['leftUpperLeg', 'rightUpperLeg'], '#ffab79')
  return layer
}

function contactNote(rig: BodyRig, t: Take) {
  rig.set(t.pose)
  const levels = contacts(rig)
  const parts: Record<string, string> = {
    leftFoot: '左脚',
    rightFoot: '右脚',
    leftLowerLeg: '左膝',
    rightLowerLeg: '右膝',
    leftHand: '左手',
    rightHand: '右手',
    hips: '髋',
  }
  const touch = Object.entries(parts)
    .filter(([k]) => Math.abs(levels[k]) < 0.014)
    .map(([, name]) => name)
  const items = touch.length ? ['近地　' + touch.join('、')] : []
  if (levels.min < -0.012) items.push('低于地面 ' + Math.round(-100 * levels.min) + ' cm')
  const g = t.gear.find((g) => g.two)
  if (g) items.push('双手间距 ' + (mount(rig, g).gap * 100).toFixed(1) + ' cm')
  if (t.seat)
    items.push(
      t.seat.kind + ' ' + Math.round(t.seat.height * 100) + ' cm' + (t.seat.kind === '台阶' ? ' / 级' : ''),
    )
  return items.join('　·　')
}

// Render extra views on demand from the actual skinned mesh. Keep them out of
// the asset record and out of undo history. A single WebGL context suffices.
export function Review({ studio, rig, take, visible, ink, close }: Props) {
  const [side, flip] = useState(90)
  const [silhouette, toggle] = useState(ink)
  const [lines, showLines] = useState(false)
  const [note, describe] = useState('')
  const [selected, pick] = useState(-1)
  const [views, set] = useState<View[]>([])
  const [failure, fail] = useState('')
  useLayoutEffect(() => {
    const { width, height } = studio.canvas
    function render(title: string, frame: Take) {
      const a = camera(frame.lens).aspect
      studio.draw(
        rig,
        frame,
        Math.max(1, Math.round(1000 * Math.min(a, 1))),
        Math.max(1, Math.round(1000 * Math.min(1 / a, 1))),
        silhouette ? 'ink' : 'studio',
      )
      const img = lines ? guides(rig, frame, studio.canvas) : studio.canvas
      return { title, image: img.toDataURL('image/jpeg', 0.95) }
    }
    function alternate(title: string, yaw: number) {
      const frame = { ...take, lens: lens(yaw, 0, 80, '1:1') }
      return render(title, { ...frame, lens: fit(rig, frame) })
    }
    try {
      set([
        render('取景机位', take),
        alternate('正面', 0),
        alternate(side > 0 ? '人物左侧' : '人物右侧', side),
        alternate('背面', 180),
      ])
      describe(contactNote(rig, take))
      fail('')
    } catch (e) {
      fail((e as Error).message)
    } finally {
      studio.draw(rig, visible, width, height, ink ? 'ink' : 'studio')
    }
  }, [side, take, visible, rig, studio, silhouette, ink, lines])
  return (
    <Dialog name="多角度检查" close={close}>
      <div className="pr-row pr-angle-tools">
        <button className="pr-flat" onClick={() => flip(-side)}>
          切换左右侧
        </button>
        <button className="pr-flat" aria-pressed={silhouette} onClick={() => toggle(!silhouette)}>
          剪影
        </button>
        <button className="pr-flat" aria-pressed={lines} onClick={() => showLines(!lines)}>
          肩胯线
        </button>
        <span className="pr-grow" />
        <small>只查看，保留机位</small>
      </div>
      {(note || lines) && (
        <div className="pr-inspection">
          {lines && (
            <span>
              <b>肩线</b>　<i>胯线</i>　躯干中线
            </span>
          )}
          <small>{note}</small>
        </div>
      )}
      {failure && (
        <p className="pr-failure" role="alert">
          {failure}
        </p>
      )}
      <div className={'pr-angles' + (selected >= 0 ? ' solo' : '')}>
        {views.map(({ title, image }, i) =>
          selected < 0 || i === selected ? (
            <button
              key={title}
              type="button"
              aria-label={title}
              title={selected === i ? '返回四视图' : '放大'}
              onClick={() => pick(i === selected ? -1 : i)}
            >
              <img src={image} alt={title + '视图'} />
              <span>
                {title}
                {selected === i ? <Shrink /> : <Expand />}
              </span>
            </button>
          ) : null,
        )}
      </div>
    </Dialog>
  )
}
