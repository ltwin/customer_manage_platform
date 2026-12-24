import { useRef, useState } from 'react'
import { DarkroomSelect } from '../creative-scene/components/DarkroomSelect.tsx'
import { createPortal } from 'react-dom'
import {
  GripHorizontal,
  Link2,
  X,
  ArrowLeftRight,
  MapPin,
  RotateCcw,
  Hand,
  MousePointer2,
} from 'lucide-react'
import type { BindingPanelProps } from '../creative-scene/rig/attachmentRuntime.ts'
import {
  atFrame,
  report,
  v3,
  shaft,
  palmPoint,
  needsUniformScale,
  type GripAxis,
} from '../creative-scene/rig/attachments.ts'
import { humanBones } from '../creative-scene/rig/bones.ts'
import { nodeOf } from '../creative-scene/rig/poseEdit.ts'
import { summaryOf } from '../creative-scene/models/catalog.ts'
import { modelKey } from '../creative-scene/models/key.ts'
import { actorRig, context } from './native.ts'
import { bindingCommand, contacts, isHand, type Action } from './actions.ts'
import { labelBone } from './captions.ts'
import { Gauge, Nudge, Scale } from './Controls.tsx'

export function NativePanel(props: BindingPanelProps) {
  const [open, toggle] = useState(false)
  const [position, place] = useState<{ x: number; y: number }>()
  const drag = useRef<{ x: number; y: number; w: number; h: number }>(undefined)
  const [p, pick] = useState('')
  const [actorID, selectActor] = useState('')
  const [selectedBone, setBone] = useState('')
  const [chosen, choose] = useState('')
  const [override, orient] = useState<GripAxis>()
  const [offset, mark] = useState<number[]>([0, 0, 0])
  const [error, fail] = useState('')
  const [snap, align] = useState(true)
  const [freeWrist, allow] = useState(false)
  const { objects, frame, markers, selected, bones, models } = props
  const actors = objects.filter((o) => o.model && actorRig(o))
  const items = objects.filter(
    (o) => !actorRig(o) && !['camera', 'light'].includes(o.kind) && o.primitive?.builtin !== 'ground@1',
  )
  const selectedProp = items.find((o) => o.id === selected)
  const prop =
    items.find((o) => o.id === p) ??
    selectedProp ??
    items.find((o) => o.visible && atFrame(o.bone_links, frame)) ??
    items.find((o) => o.visible) ??
    items[0]
  const link = atFrame(prop?.bone_links, frame)
  const actor =
    actors.find((o) => o.id === actorID) ??
    actors.find((o) => o.id === link?.actor_id) ??
    actors.find((o) => o.id === selected) ??
    actors.find((o) => o.visible) ??
    actors[0]
  const rig = actor && actorRig(actor)
  const options = rig
    ? [...humanBones.filter((b) => nodeOf(rig, b)), ...rig.skeleton.joints.map((j) => 'node:' + j.node)]
    : []
  const existing = link?.actor_id === actor?.id && link?.mode !== 'free'
  const slots = existing ? contacts(link) : []
  const main = slots[0],
    second = slots[1]
  const pickedBone = actor?.id === selected ? bones.at(-1) : undefined
  const bone =
    [selectedBone, pickedBone, main?.bone, 'rightHand'].find((b) => b && options.includes(b)) ??
    options[0] ??
    ''
  const summary = summaryOf(models, prop?.model)
  const anchors = summary?.manifest?.anchors ?? []
  const selectedPoint =
    chosen || (anchors.some((a) => a.id === 'grip') ? 'grip' : (anchors[0]?.id ?? 'origin'))
  const point =
    selectedPoint === 'custom' ? offset : (anchors.find((a) => a.id === selectedPoint)?.position ?? [0, 0, 0])
  const locked = !!actor?.locked || !!prop?.locked
  const blocked = props.disabled || locked || props.pending
  const offHand = main?.bone === 'leftHand' ? '右手' : '左手'
  const axis = main?.grip_axis ?? 'y'
  const along = shaft(axis)
  const component = 'xyz'.indexOf(axis.slice(-1))
  const low = component === 1 ? anchors.find((a) => a.id === 'grip_low')?.position[1] : undefined
  const high = component === 1 ? anchors.find((a) => a.id === 'grip_high')?.position[1] : undefined
  const direction =
    main && low !== undefined && high !== undefined && main.point[1] - low < high - main.point[1] ? 1 : -1
  const secondPoint = main ? v3(main.point) : null
  const padding = 0.026 / (prop?.transform.scale[component] ?? 1)
  if (secondPoint) {
    secondPoint.addScaledVector(along, (direction * 0.14) / prop.transform.scale[component])
    if (low !== undefined && high !== undefined)
      secondPoint.y = Math.max(low + padding, Math.min(high - padding, secondPoint.y))
  }
  const clear = () => {
    fail('')
    setBone('')
    selectActor('')
    choose('')
    orient(undefined)
    mark([0, 0, 0])
  }
  const run = (action: Action, label: string) => {
    if (!prop || !actor || blocked) return
    try {
      const updates = bindingCommand(props.source, objects, frame, actor, prop, action)
      props.edit(updates, label)
      fail('')
      setBone('')
    } catch (e) {
      fail((e as Error).message)
    }
  }
  const samplePalm = () => {
    if (!prop || !actor) return
    try {
      const centre = palmPoint(context(objects, actor, prop), bone, prop.transform)
      mark(centre)
      choose('custom')
      align(false)
      fail('')
    } catch (e) {
      fail((e as Error).message)
    }
  }
  const gauges = () => {
    if (!existing || !prop || !actor || !open) return null
    try {
      const s = context(objects, actor, prop)
      const values = slots.map((h) => report(s, h, prop.transform))
      return (
        <>
          <Gauge values={values} />
          {needsUniformScale(s) && (
            <p className="gr-alert">
              人物或父级使用了非等比缩放，旋转时可能出现剪切。请用等比缩放再核对刃面。
            </p>
          )}
          {values.some((v) => v.error > 0.003) && (
            <p className="gr-alert">手臂够不到目标，请移动物件或调整肩部。</p>
          )}
        </>
      )
    } catch (e) {
      return <p className="gr-alert">{(e as Error).message}</p>
    }
  }
  const focus = () => {
    pick('')
    clear()
  }
  return (
    <>
      <button
        type="button"
        className="btn is-ghost gr-entry"
        aria-label="骨骼绑定"
        title="道具跟随、手部接触与换手"
        aria-pressed={open}
        onClick={() => {
          if (!open) focus()
          toggle(!open)
        }}
      >
        <Link2 size={16} />
        <span>骨骼绑定</span>
      </button>
      {open &&
        createPortal(
          <aside
            className="gr-native gr-ui"
            style={
              position
                ? {
                    left: `clamp(8px, ${position.x}px, max(8px,100vw - 314px))`,
                    right: 'auto',
                    top: `clamp(48px,${position.y}px,100dvh - 100px)`,
                    maxHeight: `max(90px,calc(100dvh - ${position.y + 12}px))`,
                  }
                : undefined
            }
            aria-label="骨骼绑定面板"
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation()
                toggle(false)
              } else if (!e.metaKey && !e.ctrlKey) e.stopPropagation()
            }}
          >
            <header
              className="gr-head"
              onPointerDown={(e) => {
                if (e.button !== 0 || (e.target as Element).closest('button')) return
                const box = e.currentTarget.parentElement!.getBoundingClientRect()
                e.currentTarget.setPointerCapture(e.pointerId)
                drag.current = { x: e.clientX - box.x, y: e.clientY - box.y, w: box.width, h: box.height }
              }}
              onDoubleClick={() => place(undefined)}
              onPointerMove={(e) => {
                const d = drag.current
                if (d)
                  place({
                    x: Math.min(innerWidth - d.w - 8, Math.max(8, e.clientX - d.x)),
                    y: Math.min(innerHeight - d.h - 8, Math.max(48, e.clientY - d.y)),
                  })
              }}
              onLostPointerCapture={() => {
                drag.current = undefined
              }}
            >
              <h3 title="拖动面板，双击恢复位置">
                <GripHorizontal />
                骨骼绑定
              </h3>
              <small>第 {frame} 帧</small>
              <button aria-label="关闭骨骼绑定" onClick={() => toggle(false)}>
                <X />
              </button>
            </header>
            {markers.length > 1 && (
              <nav aria-label="切换分镜">
                {markers.map((m, i) => (
                  <button
                    key={m.id}
                    title={m.name}
                    aria-pressed={frame === m.frame}
                    onClick={() => {
                      props.visit(m)
                      clear()
                      pick('')
                    }}
                  >
                    {String(i + 1).padStart(2, '0')}
                  </button>
                ))}
              </nav>
            )}
            {!actor || !prop ? (
              <p>
                {!actor
                  ? '请在「添加 → 素体」中放入人物，或等待骨架载入。'
                  : '先从「资产浏览器 → 模型」拖入道具，或添加基础体。'}
              </p>
            ) : (
              <>
                <div className="gr-select">
                  <label>
                    道具
                    <DarkroomSelect
                      ariaLabel="绑定物件"
                      value={prop.id}
                      onChange={(id) => {
                        pick(id)
                        clear()
                      }}
                      searchable={items.length > 7}
                      options={items.map((o) => ({
                        value: o.id,
                        label: o.name || '未命名物件',
                        subtitle: !o.visible ? '本帧隐藏' : undefined,
                      }))}
                    />
                  </label>
                  <button title="使用当前选择" aria-label="使用当前选择" onClick={focus}>
                    <MousePointer2 />
                  </button>
                </div>
                <label>
                  人物
                  <DarkroomSelect
                    ariaLabel="绑定人物"
                    value={actor.id}
                    onChange={(id) => {
                      selectActor(id)
                      setBone('')
                      fail('')
                    }}
                    options={actors.map((a) => ({
                      value: a.id,
                      label: a.name || modelKey(a.model) || '人物',
                      subtitle: !a.visible ? '本帧隐藏' : undefined,
                    }))}
                  />
                </label>
                {props.pending && (
                  <div className="gr-pending" role="status">
                    本帧有未记录的修改。请先记录，或撤销后再调整绑定。
                    <button onClick={props.record} disabled={props.disabled}>
                      记录此帧修改
                    </button>
                  </div>
                )}
                {locked && <p className="gr-alert">请先解锁当前人物或道具。</p>}
                <fieldset disabled={blocked}>
                  {link?.mode === 'free' && <p>物件已松开，仍保留在原处。可以指定新挂点。</p>}
                  {existing && main && (
                    <>
                      <div className="gr-desc">
                        {link?.driver ? labelBone(main.bone) + '带动道具' : '道具固定，手跟随'}
                        {second && ' · 双手'}
                      </div>
                      {gauges()}
                      <div className="gr-actions">
                        <button
                          onClick={() => {
                            props.select(actor.id, main.bone)
                            setBone(main.bone)
                          }}
                        >
                          进入姿态模式
                        </button>
                        <button onClick={() => run({ op: 'release' }, '松开并保留位置')}>
                          松开并留在原处
                        </button>
                      </div>
                      {isHand(main.bone) && (
                        <>
                          <div className="gr-actions">
                            <button
                              onClick={() => run({ op: link?.driver ? 'fixed' : 'unpin' }, '切换握持方向')}
                            >
                              <MapPin />
                              {link?.driver ? '固定道具' : '改为手带道具'}
                            </button>
                            <button onClick={() => run({ op: 'transfer' }, '换手')}>
                              <ArrowLeftRight />
                              {second ? '交换主副手' : '换到' + offHand}
                            </button>
                          </div>
                          <div className="gr-actions">
                            <button
                              onClick={() =>
                                run(
                                  second
                                    ? { op: 'dropSupport' }
                                    : { op: 'support', point: secondPoint!.toArray() },
                                  '调整副手',
                                )
                              }
                            >
                              <Hand />
                              {second ? '松开副手' : '双手握持'}
                            </button>
                          </div>
                          {link?.driver && (
                            <Nudge
                              label="转腕"
                              step={15}
                              run={(degrees) => run({ op: 'turn', degrees }, '转动主手手腕')}
                            />
                          )}
                          {second && (
                            <>
                              <Nudge
                                label="副手肘向"
                                run={(degrees) => run({ op: 'elbow', degrees }, '调整副手肘向')}
                              />
                              <Scale
                                label={'副握点 ' + 'XYZ'[component]}
                                min={((low ?? main.point[component] - 1) + padding) * 100}
                                max={((high ?? main.point[component] + 1) - padding) * 100}
                                value={second.point[component] * 100}
                                step={0.1}
                                onChange={(n) =>
                                  run(
                                    {
                                      op: 'slide',
                                      point: second.point.map((x, i) => (i === component ? n / 100 : x)),
                                    },
                                    '移动副握点',
                                  )
                                }
                              />
                            </>
                          )}
                        </>
                      )}
                      <Nudge label="转面" run={(degrees) => run({ op: 'roll', degrees }, '转动道具')} />
                      <Nudge
                        label="物件高度"
                        step={5}
                        unit=" cm"
                        run={(n) => run({ op: 'move', axis: 1, metres: n / 100 }, '移动道具')}
                      />
                    </>
                  )}
                  <details open={!existing} key={prop.id + '-' + actor.id + '-' + existing}>
                    <summary>{existing ? '更换挂点或绑定方式' : '设置挂点'}</summary>
                    <label>
                      骨骼
                      <DarkroomSelect
                        ariaLabel="骨骼挂点"
                        disabled={blocked}
                        value={bone}
                        onChange={setBone}
                        searchable
                        options={options.map((b) => ({
                          value: b,
                          label: labelBone(b),
                          subtitle: b.startsWith('node:') ? undefined : b,
                        }))}
                      />
                    </label>
                    {pickedBone && (
                      <button className="gr-text" onClick={() => setBone(pickedBone)}>
                        使用选中骨骼 · {labelBone(pickedBone)}
                      </button>
                    )}
                    <label>
                      物件
                      <DarkroomSelect
                        ariaLabel="物件挂点"
                        disabled={blocked}
                        value={selectedPoint}
                        onChange={(id) => {
                          if (id === 'custom') mark([...point])
                          choose(id)
                        }}
                        options={[
                          ...anchors.map((a) => ({
                            value: a.id,
                            label:
                              a.id === 'grip'
                                ? '握点'
                                : a.id === 'grip_high'
                                  ? '握柄上沿'
                                  : a.id === 'grip_low'
                                    ? '握柄下沿'
                                    : a.id,
                          })),
                          { value: 'origin', label: '物件原点' },
                          { value: 'custom', label: '自定局部坐标' },
                        ]}
                      />
                    </label>
                    {isHand(bone) && (
                      <button
                        className="gr-text"
                        onClick={samplePalm}
                        title="先把手和道具摆好，用当前掌心位置换算出物件局部坐标"
                      >
                        <Hand />
                        用当前掌心标记握点
                      </button>
                    )}
                    {selectedPoint === 'custom' && (
                      <div className="gr-xyz">
                        {['X', 'Y', 'Z'].map((axis, i) => (
                          <label key={axis}>
                            {axis} (cm)
                            <input
                              aria-label={'局部 ' + axis}
                              type="number"
                              min={-10000}
                              max={10000}
                              step="any"
                              value={+(offset[i] * 100).toFixed(4)}
                              onChange={(e) => {
                                const n = e.target.valueAsNumber
                                if (Number.isFinite(n) && Math.abs(n) <= 10000)
                                  mark(offset.map((v, j) => (j === i ? n / 100 : v)))
                              }}
                            />
                          </label>
                        ))}
                      </div>
                    )}
                    <label>
                      柄轴
                      <DarkroomSelect<GripAxis>
                        ariaLabel="道具局部柄轴"
                        disabled={blocked}
                        value={override ?? axis}
                        onChange={orient}
                        options={(['y', 'x', 'z', '-y', '-x', '-z'] as const).map((key) => ({
                          value: key,
                          label:
                            (key.startsWith('-') ? '−' : '+') +
                            key.slice(-1).toUpperCase() +
                            (key === 'y' ? ' · 内置道具默认' : ''),
                        }))}
                      />
                    </label>
                    <label className="gr-check">
                      <input type="checkbox" checked={snap} onChange={(e) => align(e.target.checked)} />
                      对齐挂点{!snap && ' · 将保留当前偏移'}
                    </label>
                    <div className="gr-actions">
                      <button
                        disabled={!bone}
                        onClick={() =>
                          run(
                            { op: 'attach', bone, point, snap, gripAxis: override ?? main?.grip_axis },
                            '绑定至骨骼',
                          )
                        }
                      >
                        <Link2 />
                        让物件跟随{labelBone(bone)}
                      </button>
                    </div>
                    {isHand(bone) && (
                      <>
                        <label className="gr-check">
                          <input
                            type="checkbox"
                            checked={freeWrist}
                            onChange={(e) => allow(e.target.checked)}
                          />
                          只贴位置，保留指形和手腕朝向
                        </label>
                        <div className="gr-actions">
                          <button
                            onClick={() =>
                              run(
                                {
                                  op: 'contact',
                                  bone,
                                  point,
                                  positionOnly: freeWrist,
                                  gripAxis: override ?? main?.grip_axis,
                                },
                                '固定物件并接触',
                              )
                            }
                          >
                            <MapPin />
                            保持物件位置，让{labelBone(bone)}靠近
                          </button>
                        </div>
                      </>
                    )}
                  </details>
                  {link?.frame === frame && (
                    <button className="gr-text" onClick={() => run({ op: 'clear' }, '删除当前绑定记录')}>
                      <RotateCcw />
                      移除此帧的绑定记录
                    </button>
                  )}
                </fieldset>
                {error && (
                  <p role="alert" className="gr-alert">
                    {error}
                  </p>
                )}
                <p>切换握法从本帧起生效。贴合只表示挂点已对齐，请从侧面检查手指和握柄。</p>
              </>
            )}
          </aside>,
          document.body,
        )}
    </>
  )
}
