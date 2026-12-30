import { useState, type ReactNode } from 'react'
import { useStore } from 'zustand'
import { Crosshair, Eye, EyeOff, Focus, LocateFixed, RotateCcw, Scan, Sun, Target } from 'lucide-react'
import type { SceneObject } from '../api.ts'
import { boneName } from '../pose/names.ts'
import { bonesOf } from '../pose/pick.ts'
import { DarkroomSelect } from '../components/DarkroomSelect.tsx'
import { shownIn } from '../objects/shadowBudget.ts'
import { bindings } from './attachmentRuntime.ts'
import { shownPosables } from './pose.ts'
import { authoredObject, targetFilter, trackingOf, type TrackPoint } from './tracking.ts'
import {
  aimAt,
  editable,
  fixAim,
  rollOf,
  setFocusPoint,
  setFollow,
  writeTrack,
  type TrackEdit,
} from './trackEdit.ts'
import './tracking.css'

function Row({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="ct-row">
      <span>{name}</span>
      {children}
    </div>
  )
}

function Toggle({ label, active, run }: { label: string; active: boolean; run: () => void }) {
  return (
    <label className="ct-check">
      <input type="checkbox" checked={active} onChange={run} />
      {label}
    </label>
  )
}

function Numeric({
  label,
  value,
  unit,
  min,
  max,
  change,
}: {
  label: string
  value: number
  unit: string
  min: number
  max: number
  change: (value: number) => void
}) {
  const [draft, edit] = useState<string>()
  const commit = () => {
    const n = Number(draft)
    if (draft?.trim() && Number.isFinite(n) && n !== value) change(Math.max(min, Math.min(max, n)))
    edit(undefined)
  }
  return (
    <span className="ct-number">
      <input
        aria-label={label}
        inputMode="decimal"
        value={draft ?? Number(value.toFixed(1))}
        onFocus={(e) => e.target.select()}
        onBlur={commit}
        onChange={(e) => edit(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur()
          if (e.key === 'Escape') {
            e.stopPropagation()
            edit(undefined)
          }
        }}
      />
      <span>{unit}</span>
    </span>
  )
}

function Slide({
  name,
  value,
  min,
  max,
  unit,
  change,
}: {
  name: string
  value: number
  min: number
  max: number
  unit: string
  change: (n: number) => void
}) {
  return (
    <Row name={name}>
      <input
        type="range"
        aria-label={name}
        min={min}
        max={max}
        step={1}
        value={value}
        onChange={(e) => change(e.target.valueAsNumber)}
      />
      <Numeric label={'输入' + name} value={value} min={min} max={max} unit={unit} change={change} />
    </Row>
  )
}

function skeleton(o?: SceneObject) {
  if (!o?.model) return
  return bindings?.rigOf?.(o) ?? shownPosables.getState()[o.id]
}
function defaultPoint(o: SceneObject): TrackPoint {
  return { object_id: o.id, ...(skeleton(o)?.mapping.head ? { bone: 'head' } : {}) }
}
const names: Record<string, string> = { head: '头部', chest: '胸口', hips: '腰部' }
const titleOf = (key: string) => names[key] ?? boneName(key)
function PointFields({
  edit,
  field,
  point,
  items,
  select,
}: {
  edit: TrackEdit
  field: 'target' | 'focus'
  point: TrackPoint
  items: SceneObject[]
  select: (p: TrackPoint) => void
}) {
  const chosen = items.find((o) => o.id === point.object_id)
  const rig = skeleton(chosen)
  const bones = rig ? bonesOf(rig).map((b) => b.key) : []
  const fieldName = field === 'focus' ? '对焦' : '跟踪'
  const options = items.map((o) => ({ value: o.id, label: o.name || '未命名' }))
  if (!chosen) options.unshift({ value: point.object_id, label: '目标已移除' })
  const keys = Array.from(
    new Set(
      ['head', 'chest', 'hips', 'rightShoulder', 'leftShoulder', 'rightHand', 'leftHand', ...bones].filter(
        (b) => bones.includes(b),
      ),
    ),
  )
  if (point.bone && !keys.includes(point.bone)) keys.push(point.bone)
  return (
    <>
      <Row name={fieldName + '目标'}>
        <DarkroomSelect
          value={point.object_id}
          options={options}
          ariaLabel={fieldName + '目标'}
          searchable={items.length > 8}
          onChange={(id) => {
            const o = items.find((item) => item.id === id)
            if (o) select(defaultPoint(o))
          }}
        />
        <Pick edit={edit} field={field} />
      </Row>
      {!!keys.length && (
        <Row name="部位">
          <DarkroomSelect
            value={point.bone ?? ''}
            options={[
              { value: '', label: '物件原点' },
              ...keys.map((k) => ({ value: k, label: titleOf(k) })),
            ]}
            ariaLabel={fieldName + '部位'}
            searchable={keys.length > 10}
            onChange={(bone) => select({ object_id: point.object_id, bone: bone || undefined })}
          />
        </Row>
      )}
    </>
  )
}

function Pick({ edit, field }: { edit: TrackEdit; field: 'target' | 'focus' }) {
  const picker = edit.stage.targetPick
  const active = useStore(picker, (p) => p?.owner === edit.owner.id && p.field === field)
  const name = field === 'target' ? '拾取跟踪目标' : '拾取对焦点'
  return (
    <button
      type="button"
      className="ct-icon"
      aria-label={name}
      title={name}
      aria-pressed={active}
      onClick={() => picker.setState(active ? null : { owner: edit.owner.id, field }, true)}
    >
      <Crosshair size={15} />
    </button>
  )
}

export function AnchorGrid({ value, change }: { value: number[]; change: (point: number[]) => void }) {
  const xs = [1 / 3, 0.5, 2 / 3]
  return (
    <Row name="构图位置">
      <div className="ct-composition">
        <div className="ct-grid" aria-label="选择构图位置">
          {['左上', '上方', '右上', '左侧', '居中', '右侧', '左下', '下方', '右下'].map((name, i) => {
            const x = xs[i % 3],
              y = xs[Math.floor(i / 3)]
            return (
              <button
                type="button"
                aria-label={'构图' + name}
                title={name}
                key={name}
                aria-pressed={Math.hypot(value[0] - x, value[1] - y) < 0.005}
                onClick={() => change([x, y])}
              >
                <i />
              </button>
            )
          })}
        </div>
        <div>
          {[0, 1].map((i) => (
            <Numeric
              key={i}
              label={i ? '构图垂直位置' : '构图水平位置'}
              value={100 * value[i]}
              min={0}
              max={100}
              unit="%"
              change={(v) => change(value.map((n, j) => (i === j ? v / 100 : n)))}
            />
          ))}
        </div>
      </div>
    </Row>
  )
}

function Offset({ edit, point }: { edit: TrackEdit; point: TrackPoint }) {
  const values = point.offset_m ?? [0, 0, 0]
  const [open, toggle] = useState(false)
  const distance = Math.hypot(...values) * 100
  return (
    <details className="ct-details" open={open} onToggle={(e) => toggle(e.currentTarget.open)}>
      <summary>
        目标偏移 <span>{distance < 0.05 ? '无偏移' : Number(distance.toFixed(1)) + ' cm'}</span>
      </summary>
      {['左右', '上下', '前后'].map((name, i) => (
        <Slide
          key={name}
          name={name}
          value={values[i] * 100}
          min={Math.min(-100, Math.floor(values[i] * 100))}
          max={Math.max(100, Math.ceil(values[i] * 100))}
          unit="cm"
          change={(n) =>
            writeTrack(
              edit,
              { target: { ...point, offset_m: values.map((x, j) => (j === i ? n / 100 : x)) } },
              'target' + i,
            )
          }
        />
      ))}
      <button
        type="button"
        className="ct-quiet"
        onClick={() => writeTrack(edit, { target: { ...point, offset_m: undefined } })}
      >
        <RotateCcw size={12} /> 清除偏移
      </button>
    </details>
  )
}

export function TrackingPanel({ edit, photo = false }: { edit: TrackEdit; photo?: boolean }) {
  const { owner: o, objects, frame, subject } = edit
  const t = o.tracking ?? {}
  const report = trackingOf(o)
  const visible = shownIn(objects)
  const allowed = targetFilter(objects, o.id, frame)
  const items = objects.filter(
    (item) =>
      item.id !== o.id &&
      (visible(item.id) || item.id === t.target?.object_id || item.id === t.focus?.object_id) &&
      allowed(item.id),
  )
  const candidate =
    items.find((item) => item.id === subject) ??
    items.find((item) => skeleton(item)?.mapping.head) ??
    items.find((item) => item.model) ??
    items[0]
  const point = t.target ?? (candidate && defaultPoint(candidate))
  const active = !!t.mode
  const position = !!t.origin_m,
    turn = !!t.basis
  const has = !!(t.target || t.focus)
  const enabled = editable(edit)
  const heading = o.camera ? '取景跟踪' : o.light ? '照射目标' : '目标跟踪'
  const Icon = o.camera ? Scan : o.light ? Sun : Target
  if (o.light?.type === 'point') return <div className="ct-empty">点光源向四周发光，无需指定照射方向。</div>
  return (
    <section className="ct-panel" aria-label={heading} data-kind={photo ? 'photo' : 'general'}>
      <div className="ct-heading">
        <Icon size={14} />
        <b>{heading}</b>
        {has && (
          <button
            type="button"
            className="ct-icon"
            aria-label={t.disabled ? '启用约束' : '暂停约束'}
            title={t.disabled ? '启用约束' : '暂停约束'}
            disabled={!enabled}
            onClick={() => writeTrack(edit, { disabled: !t.disabled })}
          >
            {t.disabled ? <EyeOff size={15} /> : <Eye size={15} />}
          </button>
        )}
      </div>
      {report?.error && <p role="status">{report.error}</p>}
      {!enabled && <p>已锁定、受骨骼驱动或暂时不可编辑。</p>}
      {t.disabled && <p>已暂停，正在显示基础变换。</p>}
      <fieldset disabled={!enabled || t.disabled}>
        <div className="ct-pair">
          <button type="button" aria-pressed={!active} onClick={() => active && fixAim(edit)}>
            固定朝向
          </button>
          <button
            type="button"
            aria-pressed={active}
            disabled={!point}
            onClick={() => !active && point && aimAt(edit, point)}
          >
            <LocateFixed size={13} />
            跟踪目标
          </button>
        </div>
        {!point && <p>添加人物或其他物件后可指定目标。</p>}
        {t.target && (
          <PointFields
            edit={edit}
            field="target"
            point={t.target}
            items={items}
            select={(p) => (active ? aimAt(edit, p) : setFollow(edit, p, position, turn))}
          />
        )}
        {!t.target && point && (
          <button
            className="ct-pick"
            type="button"
            onClick={() => edit.stage.targetPick.setState({ owner: o.id, field: 'target' }, true)}
          >
            <Crosshair size={13} />
            从视口拾取
          </button>
        )}
        {active && t.target && (
          <>
            {o.camera && (
              <AnchorGrid
                value={t.anchor ?? [0.5, 0.5]}
                change={(anchor) => writeTrack(edit, { anchor, rotation_offset: undefined })}
              />
            )}
            {photo && (t.influence ?? 1) < 1 && (
              <p>
                跟踪权重 {Math.round(100 * t.influence!)}% ·{' '}
                <button type="button" className="ct-quiet" onClick={() => writeTrack(edit, { influence: 1 })}>
                  恢复完整跟踪
                </button>
              </p>
            )}
            <Offset edit={edit} point={t.target} />
            <Slide
              name={rollOf(o)}
              unit="°"
              value={t.roll_deg ?? 0}
              min={-180}
              max={180}
              change={(roll_deg) => writeTrack(edit, { roll_deg }, 'track-roll')}
            />
            {t.rotation_offset && (
              <button
                className="ct-quiet"
                type="button"
                onClick={() => writeTrack(edit, { rotation_offset: undefined })}
              >
                <RotateCcw size={12} /> 清除手动偏转
              </button>
            )}
            {!photo && (
              <>
                <Row name="跟踪方式">
                  <DarkroomSelect
                    value={t.mode!}
                    ariaLabel="跟踪方式"
                    onChange={(mode) => writeTrack(edit, { mode })}
                    options={[
                      { value: 'damped', label: '阻尼跟踪' },
                      { value: 'upright', label: '保持向上' },
                    ]}
                  />
                </Row>
                {!o.camera && !o.light && (
                  <Row name="跟踪轴">
                    <DarkroomSelect
                      value={t.axis ?? 'z'}
                      ariaLabel="跟踪轴"
                      options={(['x', 'y', 'z', '-x', '-y', '-z'] as const).map((value) => ({
                        value,
                        label: value.toUpperCase(),
                      }))}
                      onChange={(axis) => writeTrack(edit, { axis })}
                    />
                  </Row>
                )}
                <Slide
                  name="影响权重"
                  value={(t.influence ?? 1) * 100}
                  unit="%"
                  min={0}
                  max={100}
                  change={(v) => writeTrack(edit, { influence: v / 100 }, 'track-weight')}
                />
              </>
            )}
          </>
        )}
        {point && (o.camera || !photo || turn || position) && (
          <div className="ct-pair ct-follow">
            <Toggle label="跟随移动" active={position} run={() => setFollow(edit, point, !position, turn)} />
            <Toggle label="跟随转身" active={turn} run={() => setFollow(edit, point, position, !turn)} />
          </div>
        )}
        {!!o.camera && point && (
          <div className="ct-focus">
            <div>
              <Focus size={14} />
              <Toggle
                label="跟踪对焦"
                active={!!t.focus}
                run={() => setFocusPoint(edit, t.focus ? undefined : { ...point, offset_m: undefined })}
              />
              {t.focus && <span>{(o.camera.focus ?? 0).toFixed(2)} m</span>}
            </div>
            {t.focus && (
              <PointFields
                field="focus"
                edit={edit}
                point={t.focus}
                items={items}
                select={(p) => setFocusPoint(edit, p)}
              />
            )}
          </div>
        )}
        {has && !photo && (
          <div className="ct-pair">
            <button type="button" title="保留当前姿态并移除约束" onClick={() => fixAim(edit, true)}>
              应用当前变换
            </button>
            <button
              type="button"
              title="恢复未约束的变换"
              onClick={() => edit.change({ ...authoredObject(o), tracking: {} })}
            >
              解除约束
            </button>
          </div>
        )}
      </fieldset>
    </section>
  )
}
