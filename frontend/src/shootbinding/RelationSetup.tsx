import { useState } from 'react'
import { Bone, Hand, Link2 } from 'lucide-react'
import { DarkroomSelect } from '../creative-scene/components/DarkroomSelect.tsx'
import { summaryOf } from '../creative-scene/models/catalog.ts'
import { lockedIn } from '../creative-scene/objects/shadowBudget.ts'
import { humanBones } from '../creative-scene/rig/bones.ts'
import { nodeOf } from '../creative-scene/rig/poseEdit.ts'
import { palmPoint, type GripAxis } from '../creative-scene/rig/attachments.ts'
import { relationCycle } from '../creative-scene/rig/relations.ts'
import type { BindingPanelProps } from '../creative-scene/rig/attachmentRuntime.ts'
import type { SceneObject } from '../creative-scene/api.ts'
import { contacts, isHand, type Action } from './actions.ts'
import { actorRig, context } from './native.ts'
import { labelBone } from './captions.ts'
import { VectorFields } from './RelationFields.tsx'

type Mode = 'parent' | 'attach' | 'contact'
const gripAxes = ['y', 'x', 'z', '-y', '-x', '-z'] as const
const anchorNames: Record<string, string> = { grip: '握点', grip_low: '握柄下沿', grip_high: '握柄上沿' }
const origin = [0, 0, 0]
export function Setup({
  props,
  disabled,
  cancel,
  run,
}: {
  props: BindingPanelProps
  disabled: boolean
  cancel: () => void
  run: (action: Action, label: string, actor: SceneObject) => void
}) {
  const { objects, object, models, relations, frame, request } = props
  const current = relations.byChild.get(object.id)
  const key = current?.link
  const main = contacts(key)[0]
  const locked = lockedIn(objects)
  const actors = objects.filter((o) => o.id !== object.id && !!actorRig(o))
  const [actorID, selectActor] = useState(request?.actorID ?? current?.actor.id ?? '')
  const actor =
    actors.find((o) => o.id === actorID) ??
    (!actorID
      ? (actors.find((o) => !locked(o.id) && o.visible && !relationCycle(objects, object.id, o.id)) ??
        actors[0])
      : undefined)
  const rig = actor && actorRig(actor)
  const human = rig ? humanBones.filter((b) => nodeOf(rig, b)) : []
  const mapped = new Set(human.map((b) => rig && nodeOf(rig, b)))
  const extra = rig
    ? rig.skeleton.joints
        .filter((j) => !mapped.has(rig.instance.nodes.get(j.node)) && rig.instance.nodes.has(j.node))
        .map((j) => 'node:' + j.node)
    : []
  const all = [...human, ...extra]
  if (main && rig && nodeOf(rig, main.bone) && !all.includes(main.bone)) all.push(main.bone)
  const [boneID, pick] = useState(request?.bone ?? main?.bone ?? '')
  const bone = all.includes(boneID) ? boneID : ''
  const [mode, changeMode] = useState<Mode>(
    request?.setup
      ? 'parent'
      : key?.mode === 'fixed'
        ? 'contact'
        : key?.mode === 'follow' && main && isHand(main.bone)
          ? 'attach'
          : 'parent',
  )
  const allowGrip = !object.camera && !object.light && human.some(isHand)
  const type = allowGrip ? mode : 'parent'
  const available = type === 'parent' ? all : human.filter(isHand)
  const target = available.includes(bone) ? bone : ''
  const [keep, hold] = useState(true)
  const [positionOnly, setPositionOnly] = useState(main?.position_only ?? false)
  const [axis, orient] = useState<GripAxis>(main?.grip_axis ?? 'y')
  const anchors = summaryOf(models, object.model)?.manifest?.anchors ?? []
  const [custom, mark] = useState(main?.point ?? origin)
  const [selectedPoint, choose] = useState(() => {
    if (!main || request?.setup) return ''
    if (main.point.every((n) => n === 0)) return 'origin'
    return anchors.find((a) => a.position.every((n, i) => Math.abs(n - main.point[i]) < 1e-6))?.id ?? 'custom'
  })
  const grip = anchors.some((a) => a.id === 'grip') ? 'grip' : 'origin'
  const anchor = selectedPoint || (type === 'parent' ? 'origin' : grip)
  const point = anchor === 'custom' ? custom : (anchors.find((a) => a.id === anchor)?.position ?? origin)
  const [error, fail] = useState('')
  const blocked = actor
    ? (relationCycle(objects, object.id, actor.id) ?? (locked(actor.id) ? '请先解锁目标骨架' : null))
    : null
  const end = Math.min(
    object.bone_links?.find((k) => k.frame > frame)?.frame ?? Infinity,
    props.source.timeline.markers.find((m) => m.frame > frame)?.frame ?? Infinity,
  )
  const losesHands =
    main &&
    key?.mode !== 'parent' &&
    isHand(main.bone) &&
    (type === 'parent' ||
      (contacts(key).length > 1 && (target !== main.bone || actor?.id !== current?.actor.id)))
  const unchanged =
    !!main &&
    actor?.id === current?.actor.id &&
    main.bone === target &&
    ((type === 'parent' && key?.mode === 'parent' && keep) ||
      (type === 'attach' && key?.mode === 'follow' && keep) ||
      (type === 'contact' && key?.mode === 'fixed' && positionOnly === !!main.position_only)) &&
    (type === 'parent' || axis === (main?.grip_axis ?? 'y')) &&
    point.every((n, i) => Math.abs(n - main.point[i]) < 1e-7)
  function sample() {
    if (!actor || !target) return
    try {
      mark(palmPoint(context(objects, actor, object), target, object.transform))
      choose('custom')
      hold(true)
      fail('')
    } catch (e) {
      fail((e as Error).message)
    }
  }
  function submit() {
    if (!actor || !target || blocked || disabled || unchanged) return
    if (type === 'parent') run({ op: 'parent', bone: target, point, snap: !keep }, '设置骨骼父级', actor)
    if (type === 'attach')
      run({ op: 'attach', bone: target, point, snap: !keep, gripAxis: axis }, '设置握持', actor)
    if (type === 'contact')
      run({ op: 'contact', bone: target, point, positionOnly, gripAxis: axis }, '设置 IK 接触', actor)
  }
  return (
    <div
      className="rel-stack"
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.nativeEvent.isComposing || e.defaultPrevented) return
        e.stopPropagation()
        cancel()
      }}
    >
      <div className="rel-heading">
        <Bone />
        {current ? '编辑关系' : '设置关系'}
        <span>{Number.isFinite(end) ? frame + ' – ' + (end - 1) + ' 帧' : frame + ' 帧起'}</span>
      </div>
      {!actors.length ? (
        <small>请先添加带骨架的模型，等待骨架载入。</small>
      ) : (
        <>
          <div className="rel-row">
            <span>骨架</span>
            <DarkroomSelect
              ariaLabel="目标骨架"
              size="sm"
              value={actor?.id ?? ''}
              disabled={disabled}
              searchable={actors.length > 5}
              placeholder="选择骨架…"
              onChange={(v) => {
                selectActor(v)
                pick('')
                fail('')
              }}
              options={actors.map((o) => ({
                value: o.id,
                label: o.name || '未命名骨架',
                subtitle: locked(o.id) ? '已锁定' : !o.visible ? '本帧隐藏' : undefined,
              }))}
            />
          </div>
          <div className="rel-row">
            <span>类型</span>
            <DarkroomSelect<Mode>
              ariaLabel="关系类型"
              size="sm"
              value={type}
              disabled={disabled || !allowGrip}
              onChange={(v) => {
                changeMode(v)
                choose('')
                fail('')
              }}
              options={[
                { value: 'parent', label: '骨骼父级', subtitle: '仅跟随，不改变姿态' },
                { value: 'attach', label: '手部握持', subtitle: '手带动物件，可添加副手' },
                { value: 'contact', label: 'IK 接触', subtitle: '物件固定，手臂跟随' },
              ]}
            />
          </div>
          <div className="rel-row">
            <span>{type === 'parent' ? '父骨骼' : '手部'}</span>
            <DarkroomSelect
              ariaLabel="目标骨骼"
              size="sm"
              value={target}
              disabled={disabled || !available.length}
              onChange={(b) => {
                pick(b)
                fail('')
              }}
              placeholder="选择骨骼…"
              searchable={available.length > 4}
              options={available.map((b) => ({
                value: b,
                label: b.startsWith('node:') && rig ? nodeOf(rig, b)?.name || b : labelBone(b),
                subtitle: b,
                dividerBefore: human.length > 0 && b === extra[0],
              }))}
            />
          </div>
          {type !== 'contact' && (
            <label className="rel-check">
              <input
                type="checkbox"
                checked={keep}
                disabled={disabled}
                onChange={(e) => hold(e.target.checked)}
              />
              保持变换
            </label>
          )}
          {type === 'contact' && (
            <label className="rel-check">
              <input
                type="checkbox"
                checked={positionOnly}
                disabled={disabled}
                onChange={(e) => setPositionOnly(e.target.checked)}
              />
              仅位置，保留手腕朝向和指形
            </label>
          )}
          <details key={type} open={type !== 'parent' || !keep} className="rel-detail">
            <summary>
              局部挂点
              <span>
                {anchorNames[anchor] ??
                  (anchor === 'origin' ? '原点' : anchor === 'custom' ? '自定义' : anchor)}
              </span>
            </summary>
            <div className="rel-stack">
              <div className="rel-row">
                <span>物件挂点</span>
                <DarkroomSelect
                  ariaLabel="物件挂点"
                  size="sm"
                  value={anchor}
                  disabled={disabled}
                  onChange={(id) => {
                    if (id === 'custom') mark([...point])
                    choose(id)
                  }}
                  options={[
                    { value: 'origin', label: '物件原点' },
                    ...anchors.map((a) => ({ value: a.id, label: anchorNames[a.id] ?? a.id })),
                    { value: 'custom', label: '自定义坐标' },
                  ]}
                />
              </div>
              {anchor === 'custom' && (
                <VectorFields
                  label="模型局部坐标 (cm)"
                  values={point.map((n) => n * 100)}
                  change={(v) => mark(v.map((n) => n / 100))}
                  disabled={disabled}
                />
              )}
              {type !== 'parent' && (
                <>
                  <div className="rel-row">
                    <span>柄轴</span>
                    <DarkroomSelect<GripAxis>
                      ariaLabel="道具局部柄轴"
                      size="sm"
                      value={axis}
                      disabled={disabled}
                      onChange={orient}
                      options={gripAxes.map((k) => ({
                        value: k,
                        label: (k.startsWith('-') ? '−' : '+') + k.slice(-1).toUpperCase(),
                      }))}
                    />
                  </div>
                  <button
                    type="button"
                    className="rel-button"
                    disabled={disabled || !target || !!blocked}
                    onClick={sample}
                  >
                    <Hand />
                    用当前掌心标记握点
                  </button>
                </>
              )}
            </div>
          </details>
          {losesHands && !blocked && target && (
            <div className="rel-message" role="status">
              {type === 'parent'
                ? '应用后将解除手部约束，只跟随骨骼。'
                : '更换主手将解除副手约束。要保留双手，可返回选择「交换主副手」。'}
            </div>
          )}
          {blocked || error ? (
            <div role="alert" className="rel-message">
              {blocked || error}
            </div>
          ) : (
            type !== 'contact' &&
            !keep && (
              <small>将物件挂点对齐{type === 'parent' ? '骨骼原点' : '掌心'}，位置和朝向会改变。</small>
            )
          )}
        </>
      )}
      <div className="rel-buttons">
        <button type="button" className="rel-button" onClick={cancel}>
          取消
        </button>
        {actors.length > 0 && (
          <button
            type="button"
            className="rel-button is-confirm"
            onClick={submit}
            disabled={disabled || !target || !!blocked || !actor || unchanged}
          >
            <Link2 />
            应用关系
          </button>
        )}
      </div>
    </div>
  )
}
