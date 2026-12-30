import { GripCenter } from './GripCenter.tsx'
import { useLayoutEffect, useRef, useState } from 'react'
import {
  ArrowUpRight,
  Bone,
  ChevronDown,
  CornerDownRight,
  Diamond,
  Link2,
  Link2Off,
  Pencil,
  Plus,
  X,
} from 'lucide-react'
import type { SceneObject } from '../creative-scene/api.ts'
import { DarkroomSelect } from '../creative-scene/components/DarkroomSelect.tsx'
import { lockedIn } from '../creative-scene/objects/shadowBudget.ts'
import { atFrame, type Link } from '../creative-scene/rig/attachments.ts'
import type { BindingPanelProps } from '../creative-scene/rig/attachmentRuntime.ts'
import { subtree } from '../creative-scene/state/apply.ts'
import { actorRig } from './native.ts'
import { bindingCommand, contacts, isHand, type Action } from './actions.ts'
import { labelBone } from './captions.ts'
import { Setup } from './RelationSetup.tsx'
import { HandConstraints, OffsetFields, Measurements } from './RelationFields.tsx'
import './relations.css'

const name = (o: SceneObject) => o.name || '未命名物件'
const kind = (key: Link) =>
  key.mode === 'fixed'
    ? 'IK 接触'
    : key.mode === 'parent' || !isHand(key.driver?.bone ?? '')
      ? '骨骼父级'
      : '握持'

function ObjectParent({ props, disabled }: { props: BindingPanelProps; disabled: boolean }) {
  const { object, objects, setParent } = props
  const parent = objects.find((o) => o.id === object.parent_id)
  const descendants = subtree(objects, [object.id])
  const candidates = objects.filter((o) => !descendants.has(o.id))
  return (
    <div className="rel-row">
      <span>物件父级</span>
      <DarkroomSelect
        size="sm"
        ariaLabel="物件父级"
        value={parent?.id ?? ''}
        disabled={disabled}
        searchable={candidates.length > 7}
        title="场景大纲中的层级，对所有帧生效。更换时保持本帧世界变换"
        options={[{ value: '', label: '无' }, ...candidates.map((o) => ({ value: o.id, label: name(o) }))]}
        onChange={(id) => setParent(id || null)}
      />
      {parent && (
        <button
          type="button"
          className="rel-icon"
          title="选中物件父级"
          aria-label="选中物件父级"
          onClick={() => props.open(parent.id)}
        >
          <ArrowUpRight />
        </button>
      )}
      {parent && (
        <button
          type="button"
          className="rel-icon"
          disabled={disabled}
          title="清除物件父级，保持变换"
          aria-label="清除物件父级"
          onClick={() => setParent(null)}
        >
          <X />
        </button>
      )}
    </div>
  )
}

/** The other direction is available on the rig and on the active pose bone.
 * Selecting a child opens its own properties. Nothing is written on pick. */
function Dependents({ props }: { props: BindingPanelProps }) {
  const { object, objects, relations, poseBone, open } = props
  const list = (relations.byActor.get(object.id) ?? []).filter(
    (r) => !poseBone || contacts(r.link).some((c) => c.bone === poseBone),
  )
  const locked = lockedIn(objects)
  const choices = objects.filter(
    (o) => !actorRig(o) && o.id !== object.id && o.primitive?.builtin !== 'ground@1',
  )
  return (
    <div className="rel-dependents">
      <div className="rel-heading">
        <Bone />
        {poseBone ? labelBone(poseBone) : '骨架'}
        <span>关联物件 · {list.length}</span>
      </div>
      {list.map(({ child, link }) => {
        const driven = link.driver && (!poseBone || poseBone === link.driver.bone)
        return (
          <button
            key={child.id}
            type="button"
            className="rel-ref"
            onClick={() => open(child.id)}
            title={
              name(child) +
              ' · ' +
              contacts(link)
                .map((h) => labelBone(h.bone))
                .join('、')
            }
          >
            <CornerDownRight />
            <span>{name(child)}</span>
            <small>{driven ? labelBone(link.driver!.bone) : 'IK 接触'}</small>
            <ArrowUpRight />
          </button>
        )
      })}
      <DarkroomSelect
        size="sm"
        ariaLabel="选择要绑定的子物件"
        value=""
        disabled={props.disabled || locked(object.id) || !choices.length}
        placeholder={choices.length ? '选择子物件…' : '暂无可绑定物件'}
        searchable={choices.length > 6}
        options={choices.map((o) => ({
          value: o.id,
          label: name(o),
          disabled: locked(o.id),
          subtitle: locked(o.id)
            ? '已锁定'
            : relations.byChild.has(o.id)
              ? '已有关联，确认后才会替换'
              : undefined,
        }))}
        onChange={(id) => open(id, { setup: true, actorID: object.id, bone: poseBone })}
      />
    </div>
  )
}

function Pending({ props }: { props: BindingPanelProps }) {
  return props.pending ? (
    <div className="rel-message" role="status">
      本帧有未记录的修改
      <button type="button" className="rel-button" onClick={props.record} disabled={props.disabled}>
        记录此帧修改
      </button>
    </div>
  ) : null
}

export function NativePanel(props: BindingPanelProps) {
  const { object, frame, request, poseBone, relations, objects } = props
  const active = relations.byChild.get(object.id)
  const parent = objects.find((o) => o.id === object.parent_id)
  const children = relations.byActor.get(object.id)
  const [open, expand] = useState(!!request || !!object.bone_links?.length || !!children?.length)
  const ref = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    if (request) ref.current?.closest('.cc-scene-props-content')?.scrollTo(0, 0)
  }, [request])
  if (poseBone)
    return (
      <section className="cc-relations is-pose" aria-label="骨骼关联物件">
        <Pending props={props} />
        <Dependents props={props} />
      </section>
    )
  const locked = lockedIn(objects)(object.id)
  const summary = active
    ? [name(active.actor), active.link.driver ? labelBone(active.link.driver.bone) : 'IK 接触'].join(' / ')
    : children?.length
      ? children.length + ' 个关联物件'
      : parent
        ? name(parent)
        : atFrame(object.bone_links, frame)?.mode === 'free'
          ? '已解除'
          : '无父级'
  return (
    <section ref={ref} className="cc-relations" aria-label="物件关系">
      <button
        className="rel-toggle"
        type="button"
        onClick={() => expand(!open)}
        aria-expanded={open}
        aria-label="关系"
        title={summary}
      >
        <ChevronDown />
        <Link2 />
        关系<span>{summary}</span>
      </button>
      {open && (
        <div className="rel-body">
          <Pending props={props} />
          <ObjectParent props={props} disabled={props.disabled || locked || props.pending} />
          {locked && <div className="rel-message">请先解锁物件或其父级</div>}
          {actorRig(object) || children?.length ? (
            <Dependents props={props} />
          ) : (
            <BoneRelation key={object.id + ':' + frame} props={props} locked={locked} />
          )}
        </div>
      )}
    </section>
  )
}

function BoneRelation({ props, locked }: { props: BindingPanelProps; locked: boolean }) {
  const { object, objects, request, source, frame, relations, select } = props
  const link = atFrame(object.bone_links, frame)
  const current = relations.byChild.get(object.id)
  const main = contacts(link)[0]
  const [editing, setEditing] = useState(!!request?.setup)
  const [preset, setPreset] = useState(request)
  const [error, fail] = useState('')
  const rigLocked = current && lockedIn(objects)(current.actor.id)
  const blocked = props.disabled || props.pending || locked || !!rigLocked
  const run = (action: Action, label: string, actor = current?.actor) => {
    if (blocked) return
    try {
      if (action.op === 'clear') {
        props.edit(
          [{ object_id: object.id, bone_links: object.bone_links?.filter((k) => k.frame !== frame) ?? [] }],
          label,
        )
      } else {
        if (!actor || lockedIn(objects)(actor.id)) throw Error('请先选择未锁定的骨架')
        props.edit(bindingCommand(source, objects, frame, actor, object, action, props.scope), label)
      }
      fail('')
      setPreset(undefined)
      setEditing(false)
    } catch (e) {
      fail((e as Error).message)
    }
  }
  const next = object.bone_links?.find((k) => k.frame > frame)
  const released = link?.mode === 'free'
  const hand = current && main && isHand(main.bone) && link?.mode !== 'parent'
  const change = (value: boolean) => {
    setEditing(value)
    setPreset(undefined)
    fail('')
  }
  return (
    <>
      {rigLocked && <div className="rel-message">目标骨架已锁定</div>}
      {editing ? (
        <Setup
          props={{ ...props, request: preset }}
          disabled={blocked}
          cancel={() => change(false)}
          run={run}
        />
      ) : current && main && link ? (
        <>
          {props.grip && (
            <GripCenter
              object={object}
              frame={frame}
              settings={props.grip.value}
              change={props.grip.change}
            />
          )}
          <div className="rel-heading">
            {link.driver ? <Bone /> : <Link2 />}
            {kind(link)}
            <span title="此关系的生效区间">
              {link.frame}
              {next ? ' – ' + (next.frame - 1) + ' 帧' : ' 帧起'}
            </span>
            <button
              type="button"
              className="rel-icon"
              aria-label="编辑骨骼关系"
              title="编辑骨架、骨骼和挂点"
              onClick={() => change(true)}
            >
              <Pencil />
            </button>
            <button
              type="button"
              className="rel-icon"
              aria-label="解除关系并保持变换"
              title="解除关系并保持变换 · Alt P"
              disabled={blocked}
              onClick={() => run({ op: 'release' }, '解除关系并保持变换')}
            >
              <Link2Off />
            </button>
          </div>
          <div className="rel-row">
            <span>骨架</span>
            <button
              className="rel-value"
              type="button"
              onClick={() => select(current.actor.id)}
              title={'选中骨架 · ' + name(current.actor)}
            >
              <span>{name(current.actor)}</span>
              <ArrowUpRight />
            </button>
          </div>
          <div className="rel-row">
            <span>{link.driver ? '父骨骼' : '接触骨骼'}</span>
            <button
              type="button"
              className="rel-value"
              aria-label="进入姿态模式"
              disabled={blocked || !actorRig(current.actor)}
              title={'进入姿态模式 · ' + main.bone}
              onClick={() => select(current.actor.id, main.bone)}
            >
              <Bone />
              <span>{labelBone(main.bone)}</span>
              <ArrowUpRight />
            </button>
          </div>
          <Measurements props={props} relation={current} />
          {link.driver && <OffsetFields driver={link.driver} run={run} disabled={blocked} />}
          {hand && <HandConstraints props={props} relation={current} run={run} disabled={blocked} />}
        </>
      ) : (
        <>
          {released && <div className="rel-released">第 {link.frame} 帧起已解除关系</div>}
          <button type="button" className="rel-button" disabled={blocked} onClick={() => change(true)}>
            <Plus />
            设置骨骼父级
          </button>
        </>
      )}
      {!editing && link?.frame === frame && (
        <button
          className="rel-key"
          type="button"
          disabled={blocked}
          onClick={() => run({ op: 'clear' }, '删除本帧关系键')}
          title="删除当前关系键，恢复上一段关系或原有动画"
        >
          <Diamond />
          删除本帧关系键
        </button>
      )}
      {error && (
        <div className="rel-message" role="alert">
          {error}
        </div>
      )}
    </>
  )
}
