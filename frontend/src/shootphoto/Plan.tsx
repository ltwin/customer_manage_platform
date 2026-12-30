import { useEffect, useRef, useState, type PointerEvent as Pointer } from 'react'
import {
  Camera,
  Focus,
  LampDesk,
  Lock,
  Minus,
  Plus,
  Power,
  Scan,
  UserRound,
  Box,
  ScanLine,
  ListTree,
} from 'lucide-react'
import { Vector3 } from 'three'
import { shownIn } from '../creative-scene/objects/shadowBudget.ts'
import type { SceneObject } from '../creative-scene/api.ts'
import { actorType, type Draft } from './scene.ts'
import { camera } from '../shootpose/frame.ts'
import { rated, powerLabel, stepOf } from '../creative-scene/fixtures/flash.ts'
import { IncidentPanel, FieldExport } from './IncidentPanel.tsx'
import { ScanFace } from 'lucide-react'
import { meterStudio, fixtureStudio, poseViewport } from '../shootbinding/version.ts'
import { fitted, gels } from '../creative-scene/fixtures/catalog.ts'
import { distribution } from '../creative-scene/fixtures/photometry.ts'
import { position, relocate, facing, protectedObject, setPower } from './spatial.ts'
import { isGroup } from './sites.ts'
import { canMove, useStudio, useServices } from './session.ts'
import { useAssets } from './audition.ts'

type Move = {
  id: number
  start: DOMPoint
  matrix: DOMMatrix
  draft: Draft
  object: SceneObject
  origin: Vector3
  key: symbol
  scale: number
}
type Offset = { x: number; y: number }
// Keep the beam origin exact. Spread only the handles when several lamps
// share a stand or stack at the same XZ position.
function separate(lights: SceneObject[], obstacles: Offset[], project: (o: SceneObject) => Offset) {
  const offsets = new Map<string, Offset>()
  if (!fixtureStudio) return offsets
  const busy = [...obstacles]
  for (const lamp of lights) {
    const p = project(lamp)
    let at = p
    for (let step = 0; step < 32; step++) {
      if (!busy.some((q) => Math.hypot(q.x - at.x, q.y - at.y) < 25)) break
      const radius = 31 * (1 + Math.floor(step / 8))
      const theta = (step * Math.PI) / 4
      const x = p.x + radius * Math.cos(theta),
        y = p.y + radius * Math.sin(theta)
      if (x < 16 || x > 352 || y < 16 || y > 220) continue
      at = { x, y }
    }
    busy.push(at)
    if (at !== p) offsets.set(lamp.id, { x: at.x - p.x, y: at.y - p.y })
  }
  return offsets
}
const fmt = (n: number) => String(n).padStart(2, '0')
export function Plan() {
  const s = useStudio()
  const services = useServices()
  const [basket, pick] = useState<string[] | null>(null)
  const assets = useAssets()
  const { scene, b, world, edit, set, current, select, solo, isolate } = s
  const [over, hover] = useState('')
  const [list, show] = useState(s.memory.list ?? false),
    [zoom, scale] = useState(1)
  const memory = s.memory
  const meter = s.meter.active
  const panel = (next: boolean) => {
    s.meter.open(false)
    show(next)
  }
  useEffect(() => {
    memory.list = list
  }, [memory, list])
  const drag = useRef<Move | undefined>(undefined)
  const [frozen, lock] = useState<{ center: Vector3; size: number; offsets: Map<string, Offset> }>()
  const shown = shownIn(scene.objects)
  const items = scene.objects.filter((o) =>
    services && isGroup(o)
      ? list || (o.id === current?.id && shown(o.id))
      : shown(o.id) &&
        (o.camera
          ? o.id === b.shot.camera_object_id
          : o.light ||
            o.model ||
            o.id === current?.id ||
            (services &&
              list &&
              o.primitive &&
              (!o.parent_id || (poseViewport && canMove(s, o))) &&
              o.primitive.builtin !== 'ground@1')),
  )
  const props = items.filter((o) => !o.light && !o.camera && !actorType(o))
  const lamps = items.filter((o) => o.light)
  const roles = items.filter(actorType)
  const centre = frozen?.center ?? position(world(b.actor.id))
  const radius = Math.max(
    2,
    ...items.map((o) => {
      const p = position(world(o.id))
      return Math.hypot(p.x - centre.x, p.z - centre.z)
    }),
  )
  const size = frozen?.size ?? (96 / Math.ceil(radius * 1.1)) * zoom
  const project = (at: Vector3) => ({ x: 184 + (at.x - centre.x) * size, y: 118 + (at.z - centre.z) * size })
  const pointOf = (o: SceneObject) => project(position(world(o.id)))
  const offsets =
    frozen?.offsets ??
    separate(lamps, items.filter((o) => !o.light && (o.camera || actorType(o))).map(pointOf), pointOf)
  const cam = camera(edit.take.lens)
  const cone = 2 * Math.atan(Math.tan((cam.fov * Math.PI) / 360) * cam.aspect)
  const begin = (e: Pointer<SVGGElement>, o: SceneObject) => {
    e.stopPropagation()
    e.preventDefault()
    if (assets.showing) return
    select(o.id)
    if (!canMove(s, o)) return
    const svg = e.currentTarget.ownerSVGElement!
    const matrix = svg.getScreenCTM()?.inverse()
    if (!matrix) return
    svg.setPointerCapture(e.pointerId)
    lock({ center: centre, size, offsets })
    drag.current = {
      id: e.pointerId,
      start: new DOMPoint(e.clientX, e.clientY).matrixTransform(matrix),
      matrix,
      object: o,
      origin: position(world(o.id)),
      draft: edit,
      key: Symbol('plan drag'),
      scale: size,
    }
  }
  const travel = (e: Pointer) => {
    const d = drag.current
    if (!d || d.id !== e.pointerId) return
    const point = new DOMPoint(e.clientX, e.clientY).matrixTransform(d.matrix)
    const x = point.x - d.start.x,
      z = point.y - d.start.y
    if (Math.hypot(x, z) < 1) return
    const target = d.origin.clone().add(new Vector3(x / d.scale, 0, z / d.scale))
    set(relocate(b, d.draft, d.object, target, s.follow), d.key)
  }
  function end(e: Pointer) {
    if (e.pointerId === drag.current?.id) {
      drag.current = undefined
      lock(undefined)
    }
  }
  return (
    <section className="ph-plan" data-photo={meterStudio}>
      <header className="ph-line">
        <button aria-pressed={!list && !meter} onClick={() => panel(false)}>
          <ScanLine />
          顶视图
        </button>
        <button aria-pressed={list && !meter} onClick={() => panel(true)}>
          <ListTree />
          现场清单
        </button>
        {meterStudio && (
          <button aria-pressed={meter} onClick={() => s.meter.open(true)}>
            <ScanFace />
            测光表
          </button>
        )}
        <span className="ph-fill" />
        {meter && (
          <a
            className="ex-gallery"
            aria-label="试灯对照"
            title="试灯对照"
            href="/v37-plates/index.html"
            target="_blank"
            rel="noreferrer"
          >
            <span>试灯对照 </span>↗
          </a>
        )}
        {meter && <FieldExport />}
        {!meter && services?.library && list && (
          <button aria-pressed={!!basket} onClick={() => pick(basket ? null : [])}>
            {basket ? '取消' : '多选'}
          </button>
        )}
        {!list && !meter && (
          <div className="ph-line">
            <button aria-label="缩小顶视图" title="缩小" onClick={() => scale(Math.max(0.25, zoom / 1.4))}>
              <Minus />
            </button>
            <button aria-label="复位顶视图" title="适合所有器材" onClick={() => scale(1)}>
              <Scan />
            </button>
            <button aria-label="放大顶视图" title="放大" onClick={() => scale(Math.min(6, zoom * 1.4))}>
              <Plus />
            </button>
          </div>
        )}
      </header>
      {meter ? (
        <IncidentPanel />
      ) : list ? (
        <div className="ph-setlist" inert={assets.showing}>
          {basket && services?.library && (
            <div className="ph-basket ph-line">
              <button onClick={() => pick(lamps.map((o) => o.id))} disabled={!lamps.length}>
                全选灯具
              </button>
              <span className="ph-fill" />
              <button
                className="pr-key"
                disabled={!basket.length}
                onClick={() => {
                  const issue = services.library?.saveAssembly(basket)
                  if (issue) s.message(issue)
                  else pick(null)
                }}
              >
                存为组合 · {basket.length}
              </button>
            </div>
          )}
          {[...roles, ...items.filter((o) => o.camera), ...lamps, ...props].map((o) => {
            const Icon = o.light ? LampDesk : o.camera ? Camera : actorType(o) ? UserRound : Box
            const intensity = o.light?.intensity
            return (
              <div className="ph-listrow" data-active={s.selection.selected.includes(o.id)} key={o.id}>
                {basket && (
                  <input
                    type="checkbox"
                    aria-label={'选入组合 ' + o.name}
                    checked={basket.includes(o.id)}
                    onChange={(e) =>
                      pick(e.target.checked ? [...basket, o.id] : basket.filter((id) => id !== o.id))
                    }
                  />
                )}
                <button
                  className="ph-list-name"
                  onClick={(event) =>
                    basket
                      ? pick(basket.includes(o.id) ? basket.filter((id) => id !== o.id) : [...basket, o.id])
                      : select(o.id, event.shiftKey)
                  }
                  title={o.name}
                  aria-label={'选中 ' + o.name}
                >
                  <Icon style={{ color: o.light?.color }} />
                  <span>
                    {o.name}
                    {!o.visible ? ' · 已隐藏' : ''}
                  </span>
                  {o.light && (
                    <small>
                      {intensity === 0
                        ? '已关闭'
                        : rated(o.light.fixture)
                          ? powerLabel(stepOf(o.light.fixture))
                          : Number((intensity ?? 1).toFixed(2))}
                    </small>
                  )}
                  {(poseViewport || (services && o.light) ? !canMove(s, o) : protectedObject(o)) && <Lock />}
                </button>
                {o.light && !basket && (
                  <>
                    <button
                      title="单灯预览"
                      aria-label={'单独预览 ' + o.name}
                      aria-pressed={solo === o.id}
                      onClick={() => {
                        select(o.id)
                        isolate(solo === o.id ? '' : o.id)
                      }}
                    >
                      <Focus />
                    </button>
                    <button
                      aria-label={'切换开关 ' + o.name}
                      title="开关"
                      disabled={services ? !canMove(s, o) : protectedObject(o)}
                      aria-pressed={intensity !== 0}
                      onClick={() =>
                        set(
                          setPower(
                            edit,
                            o,
                            intensity ? 0 : edit.recall?.[o.id] || b.initial.power[o.id] || 1,
                          ),
                        )
                      }
                    >
                      <Power />
                    </button>
                  </>
                )}
              </div>
            )
          })}
        </div>
      ) : (
        <div className="ph-plan-space">
          <svg
            className="ph-map"
            viewBox="0 0 368 236"
            aria-label="布光顶视图"
            role="group"
            onDragOver={(e) => {
              if (assets.dragging(e)) {
                e.preventDefault()
                e.dataTransfer.dropEffect = 'copy'
                if (assets.forActor() || assets.forLight())
                  hover((e.target as Element).closest('[data-id]')?.getAttribute('data-id') ?? '')
              }
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) hover('')
            }}
            onDrop={(e) => {
              e.preventDefault()
              hover('')
              const matrix = e.currentTarget.getScreenCTM()?.inverse()
              if (!matrix) return
              const at = new DOMPoint(e.clientX, e.clientY).matrixTransform(matrix)
              assets.drop(e, {
                actor: (e.target as Element).closest('[data-id]')?.getAttribute('data-id') ?? undefined,
                point: new Vector3(centre.x + (at.x - 184) / size, 0, centre.z + (at.y - 118) / size),
              })
            }}
            onPointerMove={travel}
            onPointerUp={end}
            onPointerCancel={end}
            onLostPointerCapture={end}
          >
            <defs>
              <pattern
                id="ph-plan-grid"
                x="184"
                y="118"
                width={size}
                height={size}
                patternUnits="userSpaceOnUse"
              >
                <path d={'M' + size + ' 0H0V' + size} stroke="#42464e" strokeWidth="1" fill="none" />
              </pattern>
            </defs>
            <rect x="-800" y="-400" width="2000" height="1200" fill="url(#ph-plan-grid)" />
            {scene.objects.map((o) => {
              const p = o.primitive
              if (!shown(o.id) || !p || !p.params || p.builtin === 'ground@1') return
              const at = position(world(o.id)),
                dir = facing(world(o.id))
              if (at.y > centre.y + 2.9) return
              const { x, y } = project(at)
              return (
                <g
                  key={o.id}
                  transform={`translate(${x} ${y}) rotate(${(Math.atan2(dir.x, -dir.z) * 180) / Math.PI})`}
                  fill="#383b42"
                  stroke="#646772"
                  strokeWidth=".8"
                >
                  {p.builtin === 'box@1' ? (
                    <rect
                      x={(-Number(p.params.width) * size) / 2}
                      y={(-Number(p.params.depth) * size) / 2}
                      width={Number(p.params.width) * size}
                      height={Number(p.params.depth) * size}
                    />
                  ) : p.builtin === 'cylinder@1' ? (
                    <circle r={Number(p.params.radius_bottom) * size} />
                  ) : null}
                </g>
              )
            })}
            {items.map((o) => {
              if (!o.camera && !o.light) return null
              const m = world(o.id),
                at = position(m),
                { x, y } = project(at)
              const dir = facing(m)
              const turn = Math.atan2(dir.x, -dir.z)
              const length = o.camera
                ? Math.min(400, edit.take.lens.distance * size * world(b.actor.id).getMaxScaleOnAxis())
                : Math.hypot(at.x - centre.x, at.z - centre.z) * size
              const kit = fitted(o.light)
              const tint = o.camera
                ? '#82bafa'
                : kit?.gel && kit.gel !== 'clear'
                  ? gels[kit.gel][1]
                  : (o.light?.color ?? 'white')
              const half = o.camera
                ? cone / 2
                : kit
                  ? (Math.min(89, distribution(kit).halfPeak / 2) * Math.PI) / 180
                  : o.light?.type === 'spot'
                    ? (o.light?.angle ?? 0.45)
                    : 0.33
              const wide = Math.min(340, Math.tan(half) * length)
              return (
                <g
                  key={o.id}
                  transform={`translate(${x} ${y}) rotate(${(turn * 180) / Math.PI})`}
                  opacity={o.light?.intensity === 0 ? 0.16 : 1}
                >
                  {o.light?.type === 'point' ? (
                    <circle r={size} fill={tint} opacity=".12" />
                  ) : (
                    <>
                      <path
                        d={`M0 0 L${-wide} ${-length} L${wide} ${-length}Z`}
                        fill={tint}
                        opacity={o.camera ? 0.15 : 0.09}
                        data-beam={kit ? distribution(kit).halfPeak : undefined}
                      />
                      <path
                        d={o.camera ? `M${-wide} ${-length} L0 0 L${wide} ${-length}` : `M0 0V${-length}`}
                        stroke={tint}
                        strokeDasharray={o.camera ? '' : '3 4'}
                        opacity=".75"
                        fill="none"
                        strokeWidth="1.1"
                      />
                    </>
                  )}
                </g>
              )
            })}
            {[...items]
              .sort((a, h) => Number(a.id === current?.id) - Number(h.id === current?.id))
              .map((o) => {
                const offset = offsets.get(o.id)
                const { x, y } = pointOf(o),
                  on = current?.id === o.id
                const color = on
                  ? '#ffbe69'
                  : o.camera
                    ? '#88c5ff'
                    : o.light
                      ? (o.light.color ?? 'white')
                      : '#dddddf'
                const person = actorType(o)
                const dir = facing(world(o.id))
                const angle = (Math.atan2(dir.x, -dir.z) * 180) / Math.PI
                const index = lamps.indexOf(o)
                return (
                  <g
                    key={o.id}
                    data-id={o.id}
                    data-active={on}
                    data-recipient={(person || !!o.light) && over === o.id}
                    role="button"
                    tabIndex={0}
                    aria-label={
                      '顶视图选择 ' + (o.camera ? '摄影机' : o.light ? '灯 ' + (index + 1) : o.name)
                    }
                    transform={`translate(${x + (offset?.x ?? 0)} ${y + (offset?.y ?? 0)})`}
                    onKeyDown={(e) => {
                      if (!assets.showing && (e.key === 'Enter' || e.key === ' ')) select(o.id)
                    }}
                    onPointerDown={(e) => begin(e, o)}
                  >
                    <title>{o.name}</title>
                    {offset && (
                      <line
                        x2={-offset.x}
                        y2={-offset.y}
                        stroke={color}
                        strokeDasharray="2 2"
                        pointerEvents="none"
                      />
                    )}
                    <circle r="16" fill="transparent" stroke={on ? color : 'none'} strokeWidth="1.4" />
                    {o.camera ? (
                      <path
                        transform={`rotate(${angle})`}
                        fill={color}
                        d="M-10 5V-4H-5L-6 -10H6L5 -4H10V5Z"
                      />
                    ) : person ? (
                      <g fill={color} transform={`rotate(${angle})`}>
                        <rect x="-10" y="-3.5" width="20" height="7" rx="3.5" />
                        <circle r="6" stroke="#34363e" strokeWidth="1" />
                        <path d="M-3 5L0 10L3 5Z" />
                      </g>
                    ) : o.light ? (
                      <g>
                        <circle r="10" fill={o.light.intensity === 0 ? '#393a3d' : color} />
                        <path d="M-8 -12H8" transform={`rotate(${angle})`} stroke={color} strokeWidth="2" />
                        <text
                          fontSize="10"
                          fill={o.light.intensity === 0 ? '#bbb' : '#14161a'}
                          fontWeight="700"
                          x="0"
                          y="3.2"
                          textAnchor="middle"
                        >
                          {fmt(index + 1)}
                        </text>
                      </g>
                    ) : (
                      <rect x="-6" y="-6" width="12" height="12" fill={color} stroke="#27292c" />
                    )}
                  </g>
                )
              })}
          </svg>
          <span className="ph-map-scale">1 格 · 1 m</span>
          <span className="ph-map-hint">拖动调整位置</span>
        </div>
      )}
    </section>
  )
}
