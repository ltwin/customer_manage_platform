import { useMemo, useRef, useState } from 'react'
import { Expand, LocateFixed, RotateCcw, Trash2, X } from 'lucide-react'
import { difference } from './requests.ts'
import type { CompositionTools } from '../useComposition.ts'
import { readSilhouette } from '../subject/field.ts'
import { Adjust, Tile } from '../subject/Controls.tsx'
import { Spin } from '../subject/VolumePanel.tsx'
import { changePart, eyeFor, meshGeometry } from './geometry.ts'
import { fitModel } from './match.ts'
import type { Handle, Part, Pose, Rig } from './model.ts'

type Props = { c: CompositionTools; rig: Rig; index: number; editable?: boolean }
const poseValues: [keyof Pose, string, number, number][] = [
  ['x', '水平偏移', -100, 100],
  ['y', '垂直偏移', -100, 100],
  ['z', '前后位置', -150, 150],
  ['scale', '整体比例', 2, 250],
  ['width', '宽度比例', 5, 250],
  ['height', '高度比例', 5, 250],
  ['depth', '厚度比例', 1, 300],
  ['yaw', '左右转动', -180, 180],
  ['pitch', '俯仰', -180, 180],
  ['roll', '画面旋转', -180, 180],
]
export function Alignment({ c, rig, index, editable }: Props) {
  const image = c.entry!.image!,
    o = c.active!
  const part = rig.parts[index]
  const { pixels, percent, box: viewport } = useMemo(() => difference(rig.parts, image), [rig.parts, image])
  const mesh = useMemo(() => meshGeometry(o, image, rig), [o, image, rig])
  const [picked, pick] = useState(-1)
  const [large, enlarge] = useState(false)
  const move = useRef<{
    at: number
    x: number
    y: number
    width: number
    height: number
    startX: number
    startY: number
  } | null>(null)
  const pin = part?.pins[picked]
  const b = viewport,
    a = part?.bounds ?? b
  const ratio = b.width / b.height
  function patch(change: Partial<Part>, merge?: string) {
    c.patch(
      [o.id],
      (e) => changePart(e, index, (p) => ({ ...p, ...change })),
      '调整模型匹配',
      merge && o.id + ':model:' + index + ':' + merge,
    )
  }
  function update(at: number, values: Partial<Handle>) {
    c.patch(
      [o.id],
      (e) =>
        changePart(e, index, (p) => ({
          ...p,
          pins: p.pins.map((s, i) => (i === at ? { ...s, ...values } : s)),
        })),
      '微调局部模型',
      o.id + ':model:' + index + ':pin:' + at,
    )
  }
  function align() {
    const next = {
      ...fitModel(part.asset, readSilhouette(image.pixels), image.bounds),
      cast: part.cast,
      block: part.block,
      shade: part.shade,
      original: part.original,
    }
    const eye = eyeFor(c.objects, o.id, c.frame?.camera)
    c.patch(
      [o.id],
      (e) => {
        const changed = changePart(e, index, () => next)
        return { ...changed, subject: { ...changed.subject, rig: { ...changed.subject.rig!, eye } } }
      },
      '重新匹配照片机位',
    )
    pick(-1)
  }
  return (
    <>
      <div className="cx-row sx-title">
        <strong>轮廓重合 {percent}%</strong>
        {editable && (
          <button
            disabled={rig.parts.some((p) => p.locked && p.enabled)}
            onClick={align}
            title="按当前机位重拟合，重置选中部件的局部修改，可撤销"
          >
            <RotateCcw />
            重新匹配
          </button>
        )}
      </div>
      <div className={'sx-pair px-compare' + (large ? ' px-large' : '')}>
        <div className="sx-box sx-pins">
          <div
            className="sx-hot"
            aria-label="模型轮廓对比"
            style={{
              aspectRatio: String(ratio),
              width: 'min(100cqw, calc(100cqh * ' + ratio + '))',
              cursor: editable ? 'crosshair' : 'default',
            }}
            onPointerDown={(e) => {
              if (!editable || e.button !== 0) return
              const box = e.currentTarget.getBoundingClientRect()
              const button = (e.target as Element).closest('button')
              const at = button ? Number(button.dataset.index) : part.pins.length
              const x = (b.x + ((e.clientX - box.left) / box.width) * b.width - a.x) / a.width
              const y = (b.y + ((e.clientY - box.top) / box.height) * b.height - a.y) / a.height
              if (!button)
                patch({ pins: [...part.pins, { x, y, dx: 0, dy: 0, dz: 0, radius: 0.16 }] }, 'pin:' + at)
              const start = part.pins[at]
              move.current = {
                at,
                x: start?.dx ?? 0,
                y: start?.dy ?? 0,
                width: (box.width * a.width) / b.width,
                height: (box.height * a.height) / b.height,
                startX: e.clientX,
                startY: e.clientY,
              }
              pick(at)
              e.currentTarget.setPointerCapture(e.pointerId)
            }}
            onPointerMove={(e) => {
              const drag = move.current
              if (!drag || !editable) return
              if (part.pins[drag.at]?.fixed) return
              update(drag.at, {
                dx: drag.x + (e.clientX - drag.startX) / drag.width,
                dy: drag.y + (e.clientY - drag.startY) / drag.height,
              })
            }}
            onLostPointerCapture={() => {
              move.current = null
            }}
          >
            <Tile pixels={pixels} label="原片与网格差异" />
            {editable &&
              part.pins.map((p, i) => (
                <button
                  key={i}
                  aria-label={'模型控制点 ' + (i + 1)}
                  aria-pressed={i === picked}
                  data-index={i}
                  onClick={() => pick(i)}
                  style={{
                    left: (100 * (a.x + (p.x + p.dx) * a.width - b.x)) / b.width + '%',
                    top: (100 * (a.y + (p.y + p.dy) * a.height - b.y)) / b.height + '%',
                  }}
                >
                  {i + 1}
                </button>
              ))}
          </div>
          <span>{editable ? '拖动局部' : '照片机位'}</span>
        </div>
        <Spin mesh={mesh} />
        <button
          className="px-zoom"
          aria-label={large ? '缩小对比' : '放大对比'}
          onClick={() => enlarge(!large)}
        >
          {large ? <X /> : <Expand />}
        </button>
      </div>
      <div className="px-legend">
        <span>缺少几何</span>
        <span>超出原片</span>
        <span>吻合边缘</span>
      </div>
      {editable && (
        <>
          {pin && (
            <div className="px-block">
              <div className="cx-row sx-title">
                <strong>
                  <LocateFixed />
                  {pin.fixed ? '固定点' : '控制点'} {picked + 1}
                </strong>
                <button
                  onClick={() => {
                    patch({ pins: part.pins.filter((_, i) => i !== picked) })
                    pick(-1)
                  }}
                >
                  <Trash2 />
                  移除控制点
                </button>
              </div>
              <Adjust
                label="影响范围"
                min={2}
                value={pin.radius}
                change={(radius) => update(picked, { radius })}
              />
              <Adjust
                disabled={pin.fixed}
                label="局部深度"
                min={-100}
                value={pin.dz}
                change={(dz) => update(picked, { dz })}
              />
            </div>
          )}
          <details className="px-block">
            <summary>位置、比例和朝向</summary>
            <div className="cx-row cx-equal">
              <button
                onClick={() =>
                  patch({
                    pose: {
                      ...part.pose,
                      yaw: part.pose.yaw > 0 ? part.pose.yaw - 180 : part.pose.yaw + 180,
                    },
                  })
                }
              >
                前后转向 180°
              </button>
              <button onClick={() => patch({ pins: [] })} disabled={!part.pins.length}>
                清空控制点
              </button>
            </div>
            {poseValues.map(([key, label, min, max]) => {
              const angle = ['yaw', 'pitch', 'roll'].includes(key)
              return (
                <Adjust
                  key={key}
                  label={label}
                  min={min}
                  max={max}
                  value={part.pose[key] / (angle ? 100 : 1)}
                  suffix={angle ? '°' : '%'}
                  change={(value) =>
                    patch({ pose: { ...part.pose, [key]: angle ? Math.round(value * 100) : value } }, key)
                  }
                />
              )
            })}
            <small>位置相对裁片宽高，前后按短边计算。轮廓接近时请在侧视手动核对朝向。</small>
          </details>
        </>
      )}
    </>
  )
}
