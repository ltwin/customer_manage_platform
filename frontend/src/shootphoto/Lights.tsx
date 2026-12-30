import { rated, stepOf, powerLabel } from '../creative-scene/fixtures/flash.ts'
import { FixtureControls } from '../creative-scene/fixtures/FixtureControls.tsx'
import { TrackingPanel } from '../creative-scene/rig/TrackingPanel.tsx'
import { authoredObject } from '../creative-scene/rig/tracking.ts'
import { trackSubject } from './trackSubject.ts'
import { constraintStudio, fixtureStudio, meterStudio } from '../shootbinding/version.ts'
import { aperture, fitted, kitLabel, dimensions } from '../creative-scene/fixtures/catalog.ts'
import { useState, type ReactNode } from 'react'
import { Euler, Quaternion } from 'three'
import { Aperture, ArrowDownToLine, Focus, LockKeyhole, Move3D, Plus, Power, Sun, Trash2 } from 'lucide-react'
import type { SceneObject } from '../creative-scene/api.ts'
import { lightDefaultsOf, maxLightIntensity } from '../creative-scene/state/apply.ts'
import { useAssets } from './audition.ts'
import { useStudio, canMove, useServices } from './session.ts'
import {
  moveActor,
  position,
  protectedObject,
  relocate,
  setPower,
  targetOf,
  toAngle,
  turnObject,
  withObject,
  type Aim,
} from './spatial.ts'
import { rad } from '../shootpose/body.ts'

type Dial = {
  label: string
  min: number
  max: number
  value: number
  step?: number
  unit?: string
  change: (n: number) => void
}
export function Dial({ label, min, max, value, unit = '', step = 0.01, change }: Dial) {
  const [input, edit] = useState<string>()
  const lo = Math.min(min, value),
    hi = Math.max(max, value)
  const digits = step >= 1 ? 0 : step >= 0.1 ? 1 : 2
  const pretty = value.toFixed(digits)
  return (
    <label className="ph-dial">
      <span>{label}</span>
      <input
        type="range"
        aria-label={label}
        value={value}
        min={lo}
        max={hi}
        step={step}
        onChange={(e) => change(e.target.valueAsNumber)}
        style={{
          background:
            'linear-gradient(to right,var(--ph-focus) ' + (100 * (value - lo)) / (hi - lo) + '%,#494c53 0)',
        }}
      />
      <span className="ph-readout">
        <input
          aria-label={'输入' + label}
          inputMode="decimal"
          value={input ?? pretty}
          onFocus={(e) => e.target.select()}
          onChange={(e) => edit(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur()
            else if (e.key === 'Escape') {
              e.preventDefault()
              edit(undefined)
              e.currentTarget.select()
            }
          }}
          onBlur={() => {
            if (
              input !== undefined &&
              input.trim() &&
              Number.isFinite(Number(input)) &&
              Number(input) !== value
            )
              change(Math.min(hi, Math.max(lo, Number(input))))
            edit(undefined)
          }}
        />
        {unit}
      </span>
    </label>
  )
}
function Group({
  title,
  icon,
  children,
  action,
}: {
  title: string
  icon: ReactNode
  children: ReactNode
  action?: ReactNode
}) {
  return (
    <section>
      <h3 className="ph-line">
        {icon}
        {title}
        <span className="ph-fill" />
        {action}
      </h3>
      {children}
    </section>
  )
}
export function Locator({ object: o }: { object: SceneObject }) {
  const s = useStudio()
  const { b, world, edit, set } = s
  const at = position(world(o.id))
  const main = o.id === b.actor.id
  if (!canMove(s, o))
    return (
      <section className="ph-line">
        <LockKeyhole />
        <small>物件已锁定或受约束，可在通用模式检查层级。</small>
      </section>
    )
  return (
    <Group
      title={o.light ? '灯位' : main ? '人物站位' : '位置'}
      icon={<Move3D />}
      action={
        main ? constraintStudio ? null : (
          <label>
            <input type="checkbox" checked={s.follow} onChange={(e) => s.track(e.target.checked)} />
            机位跟随
          </label>
        ) : !o.light ? (
          <button onClick={() => set(relocate(b, edit, o, at.clone().setY(0)))}>
            <ArrowDownToLine />
            落地
          </button>
        ) : null
      }
    >
      {(['x', 'y', 'z'] as const).map((key, i) => (
        <Dial
          key={key}
          label={['横向', '高度', '纵深'][i]}
          value={at[key]}
          min={i === 1 ? 0 : -5}
          max={5}
          unit="m"
          change={(n) => {
            const next = at.clone()
            next[key] = n
            set(relocate(b, edit, o, next, s.follow), o.id + key)
          }}
        />
      ))}
      {main && (
        <Dial
          label="转身"
          min={-180}
          max={180}
          step={1}
          unit="°"
          value={edit.turn ?? 0}
          change={(deg) => {
            set(moveActor(b, edit, { turn: deg }, s.follow), 'body-yaw')
          }}
        />
      )}
      {!main && !o.light && (
        <>
          <Dial
            label="朝向"
            min={-180}
            max={180}
            step={1}
            unit="°"
            value={yawOf(o)}
            change={(n) => set(withObject(edit, turnObject(o, n - yawOf(o))), o.id + 'yaw')}
          />
          <div className="ph-line">
            <button onClick={() => set(withObject(edit, turnObject(o, 90)))}>旋转 90°</button>
            <span className="ph-fill" />
            <button onClick={() => s.remove(o)}>
              <Trash2 />
              从本镜移除
            </button>
          </div>
        </>
      )}
    </Group>
  )
}
const yawOf = (o: SceneObject) =>
  toAngle(new Euler().setFromQuaternion(new Quaternion().fromArray(o.transform.rotation), 'YXZ').y)
const tones = [
  ['烛光', '#ffac64'],
  ['暖光', '#ffdbac'],
  ['日光', '#fff4e8'],
  ['白光', '#ffffff'],
  ['冷光', '#b8ddff'],
  ['蓝光', '#6a9dff'],
  ['紫光', '#b299ff'],
  ['红光', '#ff775e'],
] as const
const targetLabels = { head: '头部', chest: '胸口', hips: '腰部', free: '固定' }
const typeLabels = { area: '面光源', directional: '平行光', spot: '聚光灯', point: '点光源' }
export function Lights() {
  const s = useStudio()
  const { b, edit, set, current: o, solo, isolate } = s
  const assets = useAssets()
  const services = useServices()
  const previewPair = () => {
    s.showLights()
    assets.preview({ kind: 'fixture', id: 'pair' }, '冷暖双灯', s.focus.id)
  }
  const addBar = (
    <div className="ph-more">
      <button onClick={s.showLights} title="从器材栏选择或拖入灯具">
        <Plus />
        添加灯具
      </button>
      <button
        title={services ? '预览冷暖双灯，保留原有灯光' : '预览冷暖双灯，确认后替换当前可调灯光'}
        onClick={previewPair}
      >
        冷暖双灯
      </button>
    </div>
  )
  const env = (
    <Group title="环境" icon={<Sun />}>
      {edit.optics.exposure_mode === 'photo' && b.base.state.environment.sky.kind === 'color' ? (
        <>
          <Dial
            label="环境照度"
            min={0}
            max={10000}
            step={1}
            unit="lx"
            value={Math.round((edit.ambient ?? b.base.state.environment.ambient.intensity) * 1000)}
            change={(v) => set({ ...edit, ambient: v / 1000 }, 'ambient')}
          />
          <button type="button" className="ph-match" onClick={() => s.meter.open(true)}>
            在测光表匹配环境
          </button>
        </>
      ) : (
        <Dial
          label="环境填充"
          value={edit.ambient ?? b.base.state.environment.ambient.intensity}
          min={0}
          max={2}
          change={(ambient) => set({ ...edit, ambient }, 'ambient')}
        />
      )}
      {edit.optics.exposure_mode !== 'photo' && (
        <Dial
          label="曝光补偿"
          min={-10}
          max={10}
          step={0.1}
          unit="EV"
          value={edit.ev}
          change={(ev) => set({ ...edit, ev }, 'ev')}
        />
      )}
    </Group>
  )
  if (!o?.light)
    return (
      <>
        <section>当前分镜还没有灯具{addBar}</section>
        {env}
      </>
    )
  const l = { ...lightDefaultsOf(o.light.type), ...o.light }
  const kit = fitted(l)
  const stored = b.doc.scene.objects.find((item) => item.id === o.id)
  const marks = b.doc.scene.timeline.markers
  const applyEverywhere =
    kit && services && stored && marks.length > 1 && !assets.showing && !solo
      ? () => {
          services.write({
            id: o.id,
            tab: 'light',
            label: '全场沿用「' + o.name + '」的装配',
            ops: [
              {
                op: 'update_objects',
                updates: [
                  {
                    object_id: o.id,
                    light: { fixture: kit },
                    ...(stored.animation?.['light.fixture']
                      ? { animation: { clear: ['light.fixture'] } }
                      : {}),
                  },
                ],
              },
            ],
          })
        }
      : undefined
  const face = aperture(l)
  const level = l.intensity
  const locked = services ? !canMove(s, o) : protectedObject(o)
  const limit = maxLightIntensity(l.type)
  const update = (patch: Partial<typeof l>, key?: string) =>
    set(withObject(edit, { ...authoredObject(o), light: { ...o.light!, ...patch } }), key && o.id + key)
  const power = (n: number, key?: string) => set(setPower(edit, o, Math.min(limit, n)), key)
  const head = targetOf(b, edit, 'head'),
    at = position(s.world(o.id))
  const dist = head.distanceTo(at)
  const parentScale = o.parent_id ? s.world(o.parent_id).getMaxScaleOnAxis() : 1
  const size = (axis: number) =>
    parentScale * o.transform.scale[axis] * (axis === 0 ? face.width : face.height)
  const controls = trackSubject(s, o)
  const target = s.ready ? edit.tracking?.[o.id] : 'free'
  const aim = (key: Aim | 'free') =>
    set({ ...withObject(edit, o), tracking: { ...edit.tracking, [o.id]: key } })
  return (
    <>
      <section className="ph-who" data-rated={rated(kit)}>
        <div className="ph-line">
          <div className="ph-icon-tile">
            <Sun />
          </div>
          <div>
            <strong title={o.name}>{o.name}</strong>
            <small>
              {kit ? kitLabel(kit) : typeLabels[l.type]}{' '}
              {l.type === 'area'
                ? kit && kitLabel(kit).includes(dimensions(size(0), size(1)))
                  ? ''
                  : ' · ' + dimensions(size(0), size(1))
                : l.type === 'directional'
                  ? ' · 仅方向生效'
                  : ''}
            </small>
          </div>
          <span className="ph-fill" />
          <button
            aria-label={level ? '关灯' : '开灯'}
            title={level ? '关灯' : '开灯'}
            aria-pressed={!!level}
            disabled={locked}
            onClick={() => power(level ? 0 : edit.recall?.[o.id] || b.initial.power[o.id] || 1)}
          >
            <Power />
          </button>
        </div>
        <div className="ph-line ph-solo">
          <button aria-pressed={solo === o.id} onClick={() => isolate(solo ? '' : o.id)}>
            单灯预览
          </button>
          <button title="从当前分镜撤下" disabled={locked} onClick={() => s.remove(o)}>
            <Trash2 />
            撤下
          </button>
        </div>
      </section>
      {locked ? (
        <p>灯具已锁定、受绑定约束或父级缩放不一致，请在通用模式中检查。</p>
      ) : (
        <>
          {controls && l.type!=='point' && <TrackingPanel key={o.id} edit={controls} photo/>}
          {fixtureStudio && l.type === 'area' && (
            <Group
              title="灯头与附件"
              icon={<Sun />}
              action={<small>{rated(kit) ? powerLabel(stepOf(kit)) : b.hasMarker ? '本镜' : '试灯'}</small>}
            >
              <FixtureControls
                key={o.id}
                light={l}
                gallery
                disabled={assets.showing || (!!solo && (!meterStudio || solo !== o.id))}
                saveKit={
                  services?.library && stored && !solo
                    ? () => {
                        const error = services.library?.saveAssembly([o.id])
                        if (error) s.message(error)
                      }
                    : undefined
                }
                applyEverywhere={applyEverywhere}
                shotCount={marks.length}
                measures={dimensions(size(0), size(1))}
                onChange={(fixture) => update({ fixture })}
              />
            </Group>
          )}
          <Group title={rated(kit) ? '灯光颜色' : kit ? '基准输出' : '灯光输出'} icon={<Aperture />}>
            {!rated(kit) && (
              <>
                <div className="ph-steps">
                  <button disabled={!level} onClick={() => power(level / 2)}>
                    −1 档
                  </button>
                  <span title={kit ? '附件前的基准亮度，换罩保留灯头输出' : '场景渲染强度'}>
                    {Number(level.toFixed(2))}{' '}
                    <small>{l.type === 'area' ? 'cd/m²' : l.type === 'directional' ? '强度' : 'cd'}</small>
                  </span>
                  <button disabled={!level || level === limit} onClick={() => power(level * 2)}>
                    +1 档
                  </button>
                </div>
                <Dial
                  label="强度"
                  value={level}
                  min={0}
                  max={Math.min(
                    limit,
                    Math.max(8, (b.initial.power[o.id] ?? (l.type === 'area' ? 42 : 12)) * 3),
                  )}
                  step={0.05}
                  change={(v) => power(v, o.id + 'power')}
                />
              </>
            )}
            <div className="ph-palette">
              <input
                type="color"
                aria-label="灯光颜色"
                value={l.color}
                onChange={(e) => update({ color: e.target.value }, 'color')}
              />
              {tones.map(([name, color]) => (
                <button
                  key={color}
                  title={name}
                  aria-label={name}
                  aria-pressed={color === l.color}
                  style={{ background: color }}
                  onClick={() => update({ color })}
                />
              ))}
            </div>
          </Group>
          <Locator object={o} />
          {l.type !== 'point' && (!controls || !o.tracking?.mode) && (
            <Group
              title={controls?'手动方向':'照射目标'}
              icon={<Focus />}
              action={
                <small>
                  {!s.ready || l.type === 'directional' ? '' : '距头部 ' + dist.toFixed(2) + ' m'}
                </small>
              }
            >
              {!controls&&<div className="pr-options">
                {(Object.keys(targetLabels) as (Aim | 'free')[]).map((k) => (
                  <button
                    key={k}
                    disabled={!s.ready && k !== 'free'}
                    aria-pressed={target === k}
                    onClick={() => aim(k)}
                  >
                    {targetLabels[k]}
                  </button>
                ))}
              </div>}
              {controls || target === 'free' ? (
                <>
                  <Dial
                    label="水平角"
                    min={-180}
                    max={180}
                    unit="°"
                    step={1}
                    value={yawOf(o)}
                    change={(deg) => set(withObject(edit, turnObject(o, deg - yawOf(o))), o.id + 'angle')}
                  />
                  <Dial
                    label="俯仰角"
                    min={-90}
                    max={90}
                    unit="°"
                    step={1}
                    value={toAngle(
                      new Euler().setFromQuaternion(new Quaternion().fromArray(o.transform.rotation), 'YXZ')
                        .x,
                    )}
                    change={(n) => {
                      const a = new Euler().setFromQuaternion(
                        new Quaternion().fromArray(o.transform.rotation),
                        'YXZ',
                      )
                      a.x = rad(n)
                      set(
                        withObject(edit, {
                          ...o,
                          transform: { ...o.transform, rotation: new Quaternion().setFromEuler(a).toArray() },
                        }),
                        o.id + 'pitch',
                      )
                    }}
                  />
                </>
              ) : (
                <small>
                  {target ? '调整时跟随主角，拍摄后记录灯的朝向。' : '保持现场朝向，移动灯具时默认照向头部。'}
                </small>
              )}
            </Group>
          )}
          {l.type === 'area' && (
            <Group title="发光面" icon={<Aperture />}>
              {(['宽度', '高度'] as const).map((label, i) => (
                <Dial
                  key={label}
                  label={'灯面' + label}
                  min={0.05}
                  max={3}
                  value={size(i)}
                  unit="m"
                  change={(n) => {
                    const next = [...o.transform.scale]
                    next[i] = n / (i ? face.height : face.width) / parentScale
                    set(
                      withObject(edit, { ...authoredObject(o), transform: { ...authoredObject(o).transform, scale: next } }),
                      o.id + 'width' + i,
                    )
                  }}
                />
              ))}
            </Group>
          )}
          {l.type === 'spot' && (
            <Group title="光束" icon={<Aperture />}>
              <Dial
                label="光锥角"
                min={2}
                max={178}
                unit="°"
                step={1}
                value={toAngle(l.angle) * 2}
                change={(n) => update({ angle: rad(n / 2) }, 'cone')}
              />
              <Dial
                label="柔化"
                min={0}
                max={1}
                value={l.penumbra}
                change={(n) => update({ penumbra: n }, 'penumbra')}
              />
            </Group>
          )}
        </>
      )}
      {env}
      {addBar}
    </>
  )
}
