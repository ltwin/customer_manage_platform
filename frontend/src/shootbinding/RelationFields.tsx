import { Euler, MathUtils, Quaternion } from 'three'
import { ArrowLeftRight, Hand, Minus, Plus, RotateCcw } from 'lucide-react'
import { NumberField } from '../creative-scene/panels/Properties.tsx'
import { summaryOf } from '../creative-scene/models/catalog.ts'
import { positionToDoc, positionToView, rotationToDoc, rotationToView } from '../creative-scene/space.ts'
import type { BindingPanelProps } from '../creative-scene/rig/attachmentRuntime.ts'
import type { Relation } from '../creative-scene/rig/relations.ts'
import { report, needsUniformScale, type Socket } from '../creative-scene/rig/attachments.ts'
import { contacts, type Action } from './actions.ts'
import { context } from './native.ts'
import { labelBone, printDistance } from './captions.ts'

type Controls = { disabled: boolean; run: (a: Action, text: string) => void }
type Details = { props: BindingPanelProps; relation: Relation }
const axes = ['x', 'y', 'z'] as const

export function VectorFields({
  label,
  values,
  disabled,
  change,
  angle = false,
}: {
  label: string
  values: number[]
  disabled: boolean
  change: (values: number[]) => void
  angle?: boolean
}) {
  return (
    <div className="rel-vector" role="group" aria-label={label}>
      <span>{label}</span>
      {axes.map((axis, i) => (
        <NumberField
          key={axis}
          axis={axis}
          label={axis.toUpperCase()}
          step={angle ? 1 : 0.1}
          value={values[i]}
          min={angle ? -3600 : -10000}
          max={angle ? 3600 : 10000}
          disabled={disabled}
          onCommit={(n) => change(values.map((x, j) => (i === j ? n : x)))}
        />
      ))}
    </div>
  )
}

export function OffsetFields({ driver, run, disabled }: Controls & { driver: Socket }) {
  const e = new Euler().setFromQuaternion(new Quaternion(...rotationToView(driver.rotation)), 'XYZ')
  const angles = [e.x, e.y, e.z].map((n) => MathUtils.radToDeg(n))
  return (
    <details className="rel-detail">
      <summary>
        骨骼空间偏移<span>XYZ</span>
      </summary>
      <div className="rel-stack">
        <VectorFields
          label="位置 (cm)"
          values={positionToView(driver.position).map((n) => n * 100)}
          disabled={disabled}
          change={(v) =>
            run(
              { op: 'offset', position: positionToDoc(v.map((n) => n / 100)), rotation: driver.rotation },
              '调整骨骼位置偏移',
            )
          }
        />
        <VectorFields
          label="旋转 (°)"
          values={angles}
          disabled={disabled}
          angle
          change={(v) => {
            const [x, y, z] = v.map((n) => MathUtils.degToRad(n))
            const q = new Quaternion().setFromEuler(new Euler(x, y, z, 'XYZ'))
            run(
              { op: 'offset', position: driver.position, rotation: rotationToDoc(q.toArray()) },
              '调整骨骼旋转偏移',
            )
          }}
        />
        <button
          type="button"
          className="rel-button"
          disabled={disabled}
          title="将局部挂点对齐骨骼原点，旋转偏移归零"
          onClick={() => run({ op: 'offset', position: [0, 0, 0], rotation: [0, 0, 0, 1] }, '清除骨骼偏移')}
        >
          <RotateCcw />
          清除偏移
        </button>
      </div>
    </details>
  )
}

export function Measurements({ props, relation: { actor, child, link } }: Details) {
  try {
    const s = context(props.objects, actor, child)
    const values = contacts(link).map((h) => report(s, h, child.transform))
    const attached = link.mode === 'parent'
    const gap = values.find((r) => r.error > 0.003)
    const offset = !attached && values.find((r) => r.error <= 0.003 && (r.palmGap ?? 0) > 0.003)
    return (
      <>
        {!attached && (
          <div className="rel-measure" aria-label="接触距离">
            {values.map((r) => (
              <span
                key={r.bone}
                data-gap={r.error}
                data-missed={r.error > 0.003}
                title={'挂点误差 ' + (r.error * 1000).toFixed(2) + ' mm'}
              >
                {labelBone(r.bone)} ·{' '}
                {r.error < 0.003 && (r.palmGap ?? 0) > 0.003 ? '保留偏移' : printDistance(r.error)}
              </span>
            ))}
          </div>
        )}
        {needsUniformScale(s) && (
          <small className="rel-message">骨架或父级非等比缩放，旋转可能产生剪切。</small>
        )}
        {gap && (
          <small className="rel-message">
            {labelBone(gap.bone)}还差 {printDistance(gap.error)}，请调整目标或肩部。
          </small>
        )}
        {offset && (
          <small className="rel-message">
            握点距{labelBone(offset.bone)}掌心约 {printDistance(offset.palmGap!)}。
          </small>
        )}
      </>
    )
  } catch (e) {
    return (
      <div className="rel-message" role="status">
        {(e as Error).message}
      </div>
    )
  }
}

function Step({
  label,
  value,
  unit,
  onStep,
  disabled,
}: {
  label: string
  value: number
  unit: string
  disabled: boolean
  onStep: (n: number) => void
}) {
  return (
    <div className="rel-row rel-step">
      <span>{label}</span>
      <button
        className="rel-icon"
        type="button"
        aria-label={label + '减小'}
        disabled={disabled}
        onClick={() => onStep(-value)}
      >
        <Minus />
      </button>
      <span>
        {value}
        {unit}
      </span>
      <button
        className="rel-icon"
        type="button"
        aria-label={label + '增加'}
        disabled={disabled}
        onClick={() => onStep(value)}
      >
        <Plus />
      </button>
    </div>
  )
}

export function HandConstraints({ props, relation, run, disabled }: Details & Controls) {
  const { child, link } = relation
  const [main, second] = contacts(link)
  const axis = main.grip_axis ?? 'y'
  const i = 'xyz'.indexOf(axis.slice(-1))
  const anchors = summaryOf(props.models, child.model)?.manifest?.anchors ?? []
  const low = i === 1 ? anchors.find((a) => a.id === 'grip_low')?.position[i] : undefined
  const high = i === 1 ? anchors.find((a) => a.id === 'grip_high')?.position[i] : undefined
  const scale = child.transform.scale[i]
  const dir =
    low !== undefined && high !== undefined
      ? main.point[i] - low < high - main.point[i]
        ? 1
        : -1
      : axis.startsWith('-')
        ? 1
        : -1
  const min = (low ?? main.point[i] - 1) + 0.026 / scale
  const max = (high ?? main.point[i] + 1) - 0.026 / scale
  const point = [...main.point]
  point[i] = Math.max(min, Math.min(max, point[i] + (dir * 0.14) / scale))
  return (
    <details className="rel-detail" open={!!second || link.mode === 'fixed'}>
      <summary>
        手部约束<span>{second ? '双手' : '单手'}</span>
      </summary>
      <div className="rel-stack">
        {second && (
          <div className="rel-row">
            <span>IK 目标</span>
            <button
              type="button"
              className="rel-value"
              disabled={disabled}
              onClick={() => props.select(relation.actor.id, second.bone)}
            >
              <Hand />
              {labelBone(second.bone)}
            </button>
          </div>
        )}
        <div className="rel-buttons">
          <button
            type="button"
            className="rel-button"
            disabled={disabled}
            onClick={() => run({ op: link.driver ? 'fixed' : 'unpin' }, '切换 IK 驱动方向')}
          >
            {link.driver ? '固定物件' : '手部驱动'}
          </button>
          <button
            type="button"
            className="rel-button"
            disabled={disabled}
            onClick={() => run({ op: 'transfer' }, '切换主手')}
          >
            <ArrowLeftRight />
            {second ? '交换主副手' : '切换主手'}
          </button>
        </div>
        {link.driver && (
          <Step
            label="转腕"
            value={15}
            unit="°"
            disabled={disabled}
            onStep={(degrees) => run({ op: 'turn', degrees }, '转动手腕')}
          />
        )}
        {second && (
          <>
            <Step
              label="副手肘向"
              value={10}
              unit="°"
              disabled={disabled}
              onStep={(degrees) => run({ op: 'elbow', degrees }, '调整副手肘向')}
            />
            <div className="rel-row">
              <span>副握点 {axes[i].toUpperCase()}</span>
              <NumberField
                label="cm"
                value={second.point[i] * 100}
                min={min * 100}
                max={max * 100}
                step={0.1}
                disabled={disabled}
                onCommit={(n) =>
                  run(
                    { op: 'slide', point: second.point.map((x, j) => (i === j ? n / 100 : x)) },
                    '移动副握点',
                  )
                }
              />
            </div>
          </>
        )}
        <Step
          label="转面"
          value={10}
          unit="°"
          disabled={disabled}
          onStep={(degrees) => run({ op: 'roll', degrees }, '转动物件')}
        />
        <Step
          label="物件高度"
          value={5}
          unit=" cm"
          disabled={disabled}
          onStep={(n) => run({ op: 'move', axis: 1, metres: n / 100 }, '移动物件')}
        />
        <button
          type="button"
          className="rel-button"
          disabled={disabled}
          onClick={() => run(second ? { op: 'dropSupport' } : { op: 'support', point }, '调整副手')}
        >
          {second ? '松开副手' : '添加副手 IK'}
        </button>
      </div>
    </details>
  )
}
