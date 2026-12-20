import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react'
import { Box, RotateCcw, Trash2, LocateFixed, Hand } from 'lucide-react'
import * as T from 'three'
import type { CompositionTools } from '../useComposition.ts'
import type { Pin, Volume } from './types.ts'
import { fitVolume, readSilhouette } from './field.ts'
import { editSubject } from './tools.ts'
import { enableModel } from '../proxy/geometry.ts'
import { volumeGeometry } from './volume.ts'
import { Adjust, Tile } from './Controls.tsx'
import { entryFor, renderables } from '../document.ts'

export function Spin({ mesh, compare = false }: { mesh: T.BufferGeometry; compare?: boolean }) {
  const el = useRef<HTMLCanvasElement>(null)
  const view = useRef<T.WebGLRenderer | undefined>(undefined)
  const [failed, fail] = useState(false)
  const [angle, setAngle] = useState(63)
  const drag = useRef<{ angle: number; x: number } | null>(null)
  useEffect(() => {
    try {
      view.current = new T.WebGLRenderer({
        canvas: el.current!,
        alpha: true,
        antialias: true,
        preserveDrawingBuffer: true,
      })
    } catch {
      fail(true)
    }
    return () => {
      view.current?.dispose()
      view.current = undefined
    }
  }, [])
  useEffect(() => {
    const renderer = view.current
    if (!renderer) return
    renderer.setSize(compare ? 840 : 280, compare ? 1020 : 340, false)
    const scene = new T.Scene()
    if (!mesh.boundingBox) mesh.computeBoundingBox()
    const box = mesh.boundingBox!
    const center = box.getCenter(new T.Vector3())
    const size = box.getSize(new T.Vector3())
    const extent = Math.max(size.y, Math.hypot(size.x, size.z) * 1.22) * 0.59
    const camera = new T.OrthographicCamera(
      (-extent * 28) / 34,
      (extent * 28) / 34,
      extent,
      -extent,
      0.001,
      extent * 9,
    )
    camera.position.set(0, 0, extent * 4)
    camera.lookAt(0, 0, 0)
    const group = new T.Group()
    group.rotation.set(0.11, (angle * Math.PI) / 180, 0)
    const material = compare
      ? new T.MeshStandardMaterial({ color: 0xbfccd7, roughness: 0.8, side: T.DoubleSide })
      : new T.MeshNormalMaterial()
    if (compare) {
      const key = new T.DirectionalLight(0xfff5ec, 2.4)
      key.position.set(-2, 4, 3)
      const rim = new T.DirectionalLight(0xc4deff, 1.8)
      rim.position.set(2, 1, -1)
      scene.add(key, rim, new T.HemisphereLight(0xd0edff, 0x646c78, 0.86))
    }
    const object = new T.Mesh(mesh, material)
    object.position.copy(center).negate()
    group.add(object)
    scene.add(group)
    renderer.render(scene, camera)
    return () => material.dispose()
  }, [angle, mesh, compare])
  useEffect(() => () => mesh.dispose(), [mesh])
  return (
    <div className="sx-box sx-spin">
      {failed ? (
        <small>请在自由视角检查</small>
      ) : (
        <canvas
          aria-label="拖动旋转体积预览"
          ref={el}
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId)
            drag.current = { angle, x: e.clientX }
          }}
          onPointerMove={(e) => {
            if (drag.current) setAngle(drag.current.angle + (e.clientX - drag.current.x) * 1.8)
          }}
          onLostPointerCapture={() => {
            drag.current = null
          }}
        />
      )}
      <span>侧视 · 拖动</span>
    </div>
  )
}

function Pins({
  pixels,
  shape,
  index,
  pick,
  apply,
}: {
  pixels: HTMLCanvasElement
  shape: Volume
  index: number
  pick: (i: number) => void
  apply: (next: Pin[], merge?: string) => void
}) {
  const active = useRef<number | null>(null)
  const ratio = pixels.width / pixels.height
  function locate(e: PointerEvent<HTMLDivElement>) {
    const rect = e.currentTarget.getBoundingClientRect()
    return {
      x: Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)),
      y: Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height)),
    }
  }
  const ref = useRef<HTMLDivElement>(null)
  const [note, hint] = useState('')
  const [radius, setRadius] = useState(0)
  const pin = shape.pins[index]
  useLayoutEffect(() => {
    if (!pin || !ref.current) return
    const el = ref.current
    const sync = () => setRadius(pin.radius * Math.max(el.clientWidth, el.clientHeight))
    const observer = new ResizeObserver(sync)
    observer.observe(el)
    sync()
    return () => observer.disconnect()
  }, [pin])
  return (
    <div className="sx-box sx-pins">
      <div
        className="sx-hot"
        ref={ref}
        style={{ aspectRatio: String(ratio), width: 'min(100cqw, calc(100cqh * ' + ratio + '))' }}
        aria-label="在轮廓上添加调节点"
        onPointerDown={(e) => {
          if (e.button !== 0) return
          const point = locate(e)
          const target = (e.target as Element).closest('button')
          let current = Number(target?.dataset.pin)
          if (!target) {
            const x = Math.min(pixels.width - 1, Math.floor(point.x * pixels.width))
            const y = Math.min(pixels.height - 1, Math.floor(point.y * pixels.height))
            if (!pixels.getContext('2d')!.getImageData(x, y, 1, 1).data[3]) return hint('请点在轮廓内')
            current = shape.pins.length
            apply([...shape.pins, { ...point, depth: 1, radius: 0.18, shift: 0 }], 'pin-' + current)
          }
          hint('')
          pick(current)
          active.current = current
          e.currentTarget.setPointerCapture(e.pointerId)
        }}
        onPointerMove={(e) => {
          if (active.current === null) return
          const point = locate(e)
          apply(
            shape.pins.map((p, i) => (i === active.current ? { ...p, ...point } : p)),
            'pin-' + active.current,
          )
        }}
        onLostPointerCapture={() => {
          active.current = null
        }}
      >
        <Tile pixels={pixels} label="主体轮廓" />
        {pin && (
          <i
            style={{ left: pin.x * 100 + '%', top: pin.y * 100 + '%', width: radius * 2, height: radius * 2 }}
          />
        )}
        {shape.pins.map((p, i) => (
          <button
            key={i}
            data-pin={i}
            aria-label={'调节点 ' + (i + 1)}
            aria-pressed={i === index}
            onClick={() => pick(i)}
            style={{ left: p.x * 100 + '%', top: p.y * 100 + '%' }}
          >
            {i + 1}
          </button>
        ))}
      </div>
      <span>{note || '正视 · 点选'}</span>
    </div>
  )
}

export function VolumePanel({ c }: { c: CompositionTools }) {
  const { image, subject: s, flags } = c.entry!,
    object = c.active!,
    id = object.id
  const [index, setIndex] = useState(0)
  const [problem, setProblem] = useState('')
  const linked = c.objects.filter(
    (o) => c.doc.entries[o.id]?.proxyFor === id && !c.doc.entries[o.id]?.fittedProxy,
  )
  const independent = c.objects.find(
    (o) => c.doc.entries[o.id]?.proxyFor === id && c.doc.entries[o.id]?.fittedProxy,
  )
  const receivers = renderables(c.objects).filter((o) => o.id !== id && entryFor(c.doc, o.id).flags.receive)
  const accepting = receivers.filter((o) => !s?.skipReceivers?.includes(o.id))
  const mode = s?.proxyMode ?? (linked.length ? 'linked' : 'card')
  const shape = s?.shape
  const pin = shape?.pins[index]
  const mesh = useMemo(
    () => (mode === 'volume' && shape ? volumeGeometry(object, image!, shape).clone() : undefined),
    [shape, object, image, mode],
  )
  const patchShape = (value: Partial<Volume>, merge?: string) => {
    if (!shape) return
    c.patch(
      [id],
      (e) => editSubject(e, { shape: { ...shape, ...value } }),
      '调整投影体积',
      merge && id + ':' + merge,
    )
  }
  const patchPin = (change: Partial<Pin>, merge: string) =>
    patchShape(
      { pins: shape!.pins.map((p, i) => (i === index ? { ...p, ...change } : p)) },
      'pin' + index + merge,
    )
  const useVolume = () => c.subjectTool({ name: 'fit_volume', args: { subject: id } }, '拟合主体体积')
  const fit = () => {
    try {
      const next = fitVolume(readSilhouette(image!.pixels))
      c.patch([id], (e) => editSubject(e, { proxyMode: 'volume', shape: next }), '按新轮廓重拟合')
      setIndex(0)
      setProblem('')
    } catch (e) {
      setProblem(e instanceof Error ? e.message : '拟合失败')
    }
  }
  return (
    <>
      <div className="cx-row sx-title">
        <label className="cx-check">
          <input
            type="checkbox"
            checked={flags.cast}
            onChange={() =>
              c.patch([id], (e) => ({ ...e, flags: { ...e.flags, cast: !e.flags.cast } }), '开关主体投影')
            }
          />
          向外投影
        </label>
        <button
          onClick={() => c.show(c.mode === 'shadows' ? 'composite' : 'shadows')}
          aria-pressed={c.mode === 'shadows'}
        >
          检查影子
        </button>
      </div>
      <div className="cx-segment sx-tabs" aria-label="投影形体">
        <button
          aria-pressed={mode === 'card'}
          onClick={() => c.patch([id], (e) => editSubject(e, { proxyMode: 'card' }), '使用平面投影')}
        >
          透明平面
        </button>
        <button aria-pressed={mode === 'volume'} onClick={useVolume}>
          拟合体积
        </button>
        <button
          aria-pressed={mode === 'mesh'}
          onClick={() =>
            s?.rig && mode !== 'mesh'
              ? c.patch([id], (entry) => enableModel(entry, true), '启用模型代理')
              : c.openSubject('mesh')
          }
        >
          模型代理
        </button>
        {linked.length > 0 && (
          <button
            aria-pressed={mode === 'linked'}
            onClick={() => c.patch([id], (e) => editSubject(e, { proxyMode: 'linked' }), '使用联动物件')}
          >
            手工
          </button>
        )}
      </div>
      {!flags.cast && <p>当前保留原有阴影。可先调形状，需要新影时再开启投影。</p>}
      {flags.cast &&
        (receivers.length ? (
          <details className="sx-catch">
            <summary>
              投影到 · {accepting.length} / {receivers.length} 个接影物件
            </summary>
            {receivers.map((o) => (
              <label className="cx-check" key={o.id}>
                <input
                  type="checkbox"
                  aria-label={'投影到 ' + o.name}
                  checked={!s?.skipReceivers?.includes(o.id)}
                  onChange={(ev) =>
                    c.subjectTool(
                      {
                        name: 'set_receiver',
                        args: { subject: id, receiver: o.id, cast: ev.target.checked },
                      },
                      '更改投影接收范围',
                    )
                  }
                />
                {o.name}
              </label>
            ))}
            <p>照片地面已有真实阴影时，可只投到新增墙面或物件。其他主体不受影响。</p>
          </details>
        ) : (
          <p className="sx-warning">尚无接影物件。可以加一个接影地面。</p>
        ))}
      {mode === 'mesh' && (
        <>
          <p>模型同时提供投影、遮挡和受光信息。切换为其他形体会停用模型，保留模型和参数。</p>
          <button className="cx-primary" onClick={() => c.openSubject('mesh')}>
            调整模型代理
          </button>
        </>
      )}
      {mode === 'card' && (
        <>
          <p>平面沿灯光侧向变薄。侧光或长影可从蒙版估计厚度，保留原图入镜。</p>
          <button className="cx-primary" onClick={useVolume}>
            <Box />
            自动拟合体积
          </button>
        </>
      )}
      {mode === 'linked' && (
        <>
          <p>使用下列场景物件投影。可单独选择、旋转、缩放。</p>
          {linked.map((o) => (
            <button key={o.id} onClick={() => c.choose([o.id])}>
              <Hand />
              {o.name}
            </button>
          ))}
        </>
      )}
      {mode === 'volume' && shape && mesh && (
        <>
          <div className="sx-pair">
            <Pins
              pixels={image!.pixels}
              shape={shape}
              index={index}
              pick={setIndex}
              apply={(pins, key) => patchShape({ pins }, key)}
            />
            <Spin mesh={mesh} />
          </div>
          <button className="cx-wide" onClick={c.moveProxy}>
            <Box />
            {independent ? '选择体积代理' : '单独移动代理'}
          </button>
          <div className="cx-row sx-title">
            <strong>整体形状</strong>
            <button onClick={fit} title="重新从轮廓估计，会清空局部调节点，可撤销">
              <RotateCcw />
              重新拟合
            </button>
          </div>
          <Adjust
            label="厚度"
            min={2}
            max={200}
            value={shape.depth}
            change={(depth) => patchShape({ depth }, 'depth')}
          />
          <Adjust
            label="前后"
            min={-100}
            value={shape.shift}
            change={(shift) => patchShape({ shift }, 'shift')}
          />
          <Adjust
            label="圆润度"
            value={shape.roundness}
            change={(roundness) => patchShape({ roundness }, 'round')}
          />
          <p>厚度以裁片短边为基准。正值朝向镜头，负值向后。</p>
          <div className="cx-row sx-title">
            <strong>
              <LocateFixed />
              局部调节{pin ? ' · ' + (index + 1) : ''}
            </strong>
            {pin && (
              <button
                onClick={() => {
                  patchShape({ pins: shape.pins.filter((_, i) => i !== index) })
                  setIndex(Math.max(0, index - 1))
                }}
              >
                <Trash2 />
                删除点
              </button>
            )}
          </div>
          {pin ? (
            <>
              <Adjust
                label="范围"
                value={pin.radius}
                min={2}
                change={(radius) => patchPin({ radius }, 'radius')}
              />
              <Adjust
                label="局部厚度"
                value={pin.depth}
                min={5}
                max={300}
                change={(depth) => patchPin({ depth }, 'depth')}
              />
              <Adjust
                label="局部前后"
                value={pin.shift}
                min={-100}
                change={(shift) => patchPin({ shift }, 'shift')}
              />
            </>
          ) : (
            <p>点左上方的主体添加调节点，拖动可改位置。可分别调整前后关系和体积。</p>
          )}
        </>
      )}
      {problem && <p role="alert">{problem}</p>}
    </>
  )
}
