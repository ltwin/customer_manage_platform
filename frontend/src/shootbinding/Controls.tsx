import { Choice } from '../shootpose/Choice.tsx'
import { names, labelBone, printDistance } from './captions.ts'
import { useState, type ReactNode } from 'react'
import {
  ArrowLeftRight,
  ArrowUpRight,
  Link2,
  Link2Off,
  Lock,
  Move3D,
  Redo2,
  Undo2,
  Hand,
  RotateCcw,
  Settings2,
  Plus,
} from 'lucide-react'
import { Vector3 } from 'three'
import { builtinModelThumbnail } from '../creative-canvas/assets/builtin.ts'
import { hand, sideOf, quat, type Report } from '../creative-scene/rig/attachments.ts'
import { humanBones } from '../creative-scene/rig/bones.ts'
import type { HandSide } from '../creative-scene/pose/semantic.ts'
import type { Take } from '../shootpose/frame.ts'
import { type Edit, type Handle, twist, move, centerGrip } from '../shootpose/adjust.ts'
import { up } from '../shootpose/body.ts'
import {
  type Gear,
  type Item,
  itemKinds,
  gear,
  propIDs,
  swap,
  canShare,
  implementsList,
} from '../shootpose/props.ts'
import {
  syncGrip,
  sockets,
  gripStats,
  attachKept,
  releaseItem,
  lockItem,
  addSupport,
  freeSupport,
  transfer,
  adjustItem,
  currentPose,
  supportSlide,
  poleTurn,
  place,
  stand,
  selectItem,
  gripBounds,
  hasHand,
} from './grip.ts'

const sideName = (side: HandSide) => names[hand(side)]

export function Gauge({ values }: { values: Report[] }) {
  const offset = values.find((r) => (r.palmGap ?? 0) > 0.003 && r.error < 0.003)
  return (
    <>
      {values.some((r) => /Hand$/.test(r.bone) && r.palmGap == null) && (
        <p className="gr-alert">缺少指节，无法验证掌心接触。</p>
      )}
      <div className="gr-reports" aria-label="接触距离">
        {values.map((v) => (
          <div
            className={v.error > 0.003 ? 'miss' : ''}
            key={v.bone}
            title={'挂点误差 ' + (v.error * 1000).toFixed(2) + ' mm'}
            data-gap={v.error}
          >
            <i />
            {labelBone(v.bone)}{' '}
            <strong>
              {v.error < 0.003 && (v.palmGap ?? 0) > 0.003 ? '保留偏移' : printDistance(v.error)}
            </strong>
          </div>
        ))}
      </div>
      {offset && (
        <p className="gr-alert">
          握点距离{labelBone(offset.bone)}掌心约 {printDistance(offset.palmGap!)}，请检查偏移或重新对齐。
        </p>
      )}
    </>
  )
}

type ScaleProps = {
  label: string
  min: number
  max: number
  value: number
  unit?: string
  step?: number
  onChange: (n: number) => void
}
export function Scale({ label, min, max, value, unit = ' cm', step = 1, onChange }: ScaleProps) {
  return (
    <label className="gr-range">
      <span>{label}</span>
      <input
        aria-label={label}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(e.currentTarget.valueAsNumber)}
      />
      <output>
        {+value.toFixed(step < 1 ? 1 : 0)}
        {unit}
      </output>
    </label>
  )
}
export function Nudge({
  label,
  step = 10,
  run,
  unit = '°',
}: {
  label: string
  step?: number
  unit?: string
  run: (d: number) => void
}) {
  return (
    <div className="gr-nudge">
      <span>{label}</span>
      <button aria-label={label + '减小'} onClick={() => run(-step)}>
        <Undo2 />
        {step}
        {unit}
      </button>
      <button aria-label={label + '增加'} onClick={() => run(step)}>
        {step}
        {unit}
        <Redo2 />
      </button>
    </div>
  )
}
type Props = Edit & {
  measurements?: (gear: Gear) => Report[] | undefined
  side?: HandSide
  pickSide: (s: HandSide) => void
  models?: () => void
  setHandle: (h: Handle) => void
  toggle: () => void
  editJoints: boolean
  children?: ReactNode
}
export function Controls({
  rig,
  take,
  change,
  side,
  pickSide,
  measurements,
  models,
  editJoints,
  toggle,
  setHandle,
  children,
}: Props) {
  const [error, warn] = useState('')
  const [picking, choose] = useState(false)
  const [bone, target] = useState('rightHand')
  const [shown, show] = useState(false)
  const selected = side ?? take.gear[0]?.side ?? 'right'
  const g = take.gear.find((a) => a.side === selected) ?? take.gear.find((a) => hasHand(a, selected))
  const k = g?.link
  const v = g && k ? (measurements?.(g) ?? gripStats(rig, take, g)) : []
  const missed = v.filter((r) => r.error > 0.003).sort((a, b) => b.error - a.error)[0]
  const sideBusy = (s: HandSide) => take.gear.some((a) => a !== g && (a.side === s || hasHand(a, s)))
  const t = g && k ? currentPose(rig, take, g) : undefined
  const set = (fn: () => Take, key?: string) => {
    try {
      warn('')
      const next = fn()
      change(next, key)
      if (g) {
        const item = next.gear[take.gear.indexOf(g)]
        if (item && item.side !== g.side) pickSide(item.side)
      }
    } catch (e) {
      warn((e as Error).message)
    }
  }
  const other = g && swap(g.side)
  const lead = g && (hand(g.side) as 'rightHand' | 'leftHand')
  const holding = g && k && k.mode !== 'free' && sockets(g).some((s) => s.bone === hand(g.side))
  const sub = g && other && k?.targets?.find((s) => s.bone === hand(other))
  const [lo, hi] = g ? gripBounds(g) : [0, 0]
  const main = k?.driver ?? k?.targets?.[0]
  const item = (kind: Item) => {
    set(() => selectItem(rig, take, selected, kind))
    choose(false)
  }
  return (
    <div className="gr-ui">
      <section>
        <div className="gr-head">
          <h3>道具绑定</h3>
          {models && (
            <button className="gr-text" onClick={models}>
              内置模型
              <ArrowUpRight />
            </button>
          )}
        </div>
        <div className="gr-handbar">
          {(['left', 'right'] as const).map((s) => {
            const found = take.gear.find((a) => hasHand(a, s)) ?? take.gear.find((a) => a.side === s)
            return (
              <button
                key={s}
                onClick={() => {
                  pickSide(s)
                  warn('')
                  choose(false)
                }}
                aria-label={sideName(s)}
                aria-pressed={selected === s}
              >
                <span>{sideName(s)}</span>
                <small>
                  {found
                    ? found.link?.mode === 'free'
                      ? '已松开'
                      : found.two
                        ? found.side === s
                          ? '主手'
                          : '副手'
                        : found.kind
                    : '空手'}
                </small>
              </button>
            )
          })}
        </div>
        {g && (
          <button className="gr-current" onClick={() => choose(!picking)} aria-expanded={picking}>
            <img src={builtinModelThumbnail(propIDs[g.kind])} alt="" />
            <span>
              <b>{g.kind}</b>
              <small>约 {Math.round(implementsList[g.kind] * g.size * 100)} cm</small>
            </span>
            {picking ? '收起' : g.side !== selected ? '另拿道具' : '替换'}
            <ArrowLeftRight />
          </button>
        )}
        {(picking || !g) && (
          <div className="gr-choose">
            {itemKinds.map((name) => (
              <button key={name} onClick={() => item(name)} title={name} aria-pressed={g?.kind === name}>
                <img alt="" src={builtinModelThumbnail(propIDs[name])} />
                <span>{name}</span>
              </button>
            ))}
          </div>
        )}
        {g && k && (
          <>
            <div role="group" aria-label="跟随方式" className="gr-ways">
              <button
                aria-pressed={k.mode === 'follow'}
                onClick={() => {
                  if (k.mode !== 'follow')
                    set(() => attachKept(rig, take, g, hand(g.side), k.mode === 'free'))
                }}
              >
                <Link2 />
                跟随
              </button>
              <button
                aria-pressed={k.mode === 'fixed'}
                disabled={!holding}
                onClick={() => {
                  if (k.mode !== 'fixed') set(() => lockItem(rig, take, g))
                }}
              >
                <Lock />
                固定
              </button>
              <button
                aria-pressed={k.mode === 'free'}
                onClick={() => {
                  if (k.mode !== 'free') set(() => releaseItem(rig, take, g))
                }}
              >
                <Link2Off />
                松开
              </button>
            </div>
            <p>
              {k.mode === 'follow'
                ? labelBone(k.driver!.bone) +
                  '带动' +
                  g.kind +
                  (g.two ? '，' + sideName(swap(g.side)) + '跟随握柄。' : '，随骨骼一起移动和旋转。')
                : k.mode === 'fixed'
                  ? '移动道具，手臂跟随。调整身体时道具保持原位。'
                  : '道具已留在原处，可移动后再次握住。'}
            </p>
            {!!v.length && <Gauge values={v} />}
            {g.two && editJoints && (
              <p>
                {k.mode === 'fixed'
                  ? '拖动手腕可移动道具和双手。'
                  : '拖动主手调整动作，沿柄拖动副手可改变间距。'}
              </p>
            )}
            {missed && (
              <p className="gr-alert" role="status">
                {labelBone(missed.bone)}还差 {printDistance(missed.error)}。请移近道具、转肩或松开副手。
              </p>
            )}
            {error && (
              <p className="gr-alert" role="alert">
                {error}
              </p>
            )}
            <div className="gr-actions">
              {holding && other && (
                <>
                  {canShare(g.kind) && (
                    <button
                      disabled={sideBusy(other)}
                      onClick={() => set(() => (g.two ? freeSupport(take, g) : addSupport(rig, take, g)))}
                    >
                      <Hand />
                      {g.two ? '松开副手' : '双手握持'}
                    </button>
                  )}
                  <button disabled={sideBusy(other)} onClick={() => set(() => transfer(rig, take, g))}>
                    <ArrowLeftRight />
                    {g.two ? '交换主副手' : '换到' + sideName(other)}
                  </button>
                </>
              )}
              {!holding && (
                <button onClick={() => set(() => attachKept(rig, take, g, hand(g.side), true))}>
                  <Hand />
                  {sideName(g.side)}握住
                </button>
              )}
            </div>
          </>
        )}
      </section>
      {g && k && t && lead && (
        <>
          {k.mode === 'follow' && holding && (
            <section>
              <div className="gr-head">
                <h3>
                  {g.two ? '主手 · ' : ''}
                  {sideName(g.side)}
                </h3>
                <button
                  className="gr-text"
                  aria-pressed={editJoints}
                  onClick={() => {
                    setHandle(lead)
                    toggle()
                  }}
                >
                  <Move3D />
                  {editJoints ? '收起关节' : '画面上拖动'}
                </button>
              </div>
              <Nudge
                label="转腕"
                step={15}
                run={(d) =>
                  set(() => twist(rig, take, lead, up.clone().applyQuaternion(quat(t.rotation)).toArray(), d))
                }
              />
              {(['x', 'y', 'z'] as const).map((key, i) => (
                <Scale
                  key={key}
                  label={['手腕左右', '手腕高度', '手腕前后'][i]}
                  min={i === 1 ? 0 : -110}
                  max={i === 1 ? 212 : 120}
                  value={rig.point(lead)[key] * 100}
                  onChange={(n) =>
                    set(() => {
                      const point = rig.point(lead)
                      point[key] = n / 100
                      return move(rig, take, lead, point)
                    }, 'arm' + key)
                  }
                />
              ))}
            </section>
          )}
          {k.mode !== 'follow' && (
            <section>
              <div className="gr-head">
                <h3>道具位置</h3>
                {k.mode === 'fixed' &&
                  ['中世纪双手剑', '大剑', '直剑', '武士刀', '长棍', '长枪'].includes(g.kind) && (
                    <button className="gr-text" onClick={() => set(() => stand(rig, take, g))}>
                      {g.kind === '长棍' ? '棍端抵地' : g.kind === '长枪' ? '枪尖抵地' : '剑尖抵地'}
                    </button>
                  )}
              </div>
              {['左右', '高度', '前后'].map((key, i) => (
                <Scale
                  key={key}
                  label={'道具' + key}
                  min={i === 1 ? 0 : -150}
                  max={i === 1 ? 240 : 150}
                  value={t.position[i] * 100}
                  onChange={(n) =>
                    set(
                      () =>
                        place(take, g, { ...t, position: t.position.map((v, j) => (i === j ? n / 100 : v)) }),
                      'world' + key,
                    )
                  }
                />
              ))}
              {['俯仰', '方向', '倾斜'].map((label, i) => (
                <Nudge
                  key={label}
                  label={label}
                  run={(d) =>
                    set(() =>
                      place(take, g, {
                        ...t,
                        rotation: quat(t.rotation)
                          .premultiply(
                            quat([0, 0, 0, 1]).setFromAxisAngle(
                              new Vector3().setComponent(i, 1),
                              (d * Math.PI) / 180,
                            ),
                          )
                          .toArray(),
                      }),
                    )
                  }
                />
              ))}
            </section>
          )}
          {sub && other && main && (
            <section>
              <div className="gr-head">
                <h3>副手 · {sideName(other)}</h3>
                <button
                  className="gr-text"
                  onClick={() =>
                    set(() => {
                      const next = centerGrip(rig, take, { ...g, link: undefined })
                      return syncGrip(rig, next)
                    })
                  }
                >
                  胸前重新握持
                </button>
              </div>
              <Scale
                label="手间距"
                min={8.5}
                step={0.1}
                max={Math.max(
                  8.5,
                  (sub.point[1] < main.point[1] ? main.point[1] - lo : hi - main.point[1]) * 100 * g.size,
                )}
                value={Math.abs(sub.point[1] - main.point[1]) * 100 * g.size}
                onChange={(n) =>
                  set(
                    () =>
                      supportSlide(
                        take,
                        g,
                        main.point[1] + (Math.sign(sub.point[1] - main.point[1]) * n) / (100 * g.size),
                      ),
                    'span',
                  )
                }
              />
              <Nudge label="副手肘向" run={(d) => set(() => poleTurn(rig, take, g, other, d))} />
            </section>
          )}
          <section>
            <div className="gr-head">
              <h3>握法与尺寸</h3>
              <button className="gr-text" onClick={() => set(() => changeItemDefault(rig, take, g))}>
                <RotateCcw />
                恢复握法
              </button>
            </div>
            <Scale
              label="转面"
              min={-180}
              max={180}
              value={g.roll}
              unit="°"
              onChange={(n) => set(() => adjustItem(take, g, { roll: n }), 'blade')}
            />
            {k.driver && holding && (
              <Scale
                label="握点"
                min={-hi * g.size * 100}
                max={-lo * g.size * 100}
                value={g.slide * 100}
                step={0.1}
                onChange={(n) => set(() => adjustItem(take, g, { slide: n / 100 }), 'slide')}
              />
            )}
            <Scale
              label="大小"
              min={50}
              max={180}
              value={g.size * 100}
              unit="%"
              onChange={(n) => set(() => adjustItem(take, g, { size: n / 100 }), 'size')}
            />
            <Scale
              label="宽度"
              min={50}
              max={190}
              value={g.width * 100}
              unit="%"
              onChange={(n) => set(() => adjustItem(take, g, { width: n / 100 }), 'width')}
            />
            {g.kind === '双截棍' && (
              <Scale
                label="副柄"
                min={0}
                max={180}
                unit="°"
                value={g.hinge}
                onChange={(n) => set(() => adjustItem(take, g, { hinge: n }), 'hinge')}
              />
            )}
            <div className="gr-actions">
              {k.driver && !g.two && holding && (
                <button
                  aria-pressed={g.reverse}
                  onClick={() => set(() => adjustItem(take, g, { reverse: !g.reverse }))}
                >
                  反握
                </button>
              )}
              <button onClick={() => set(() => ({ ...take, gear: take.gear.filter((a) => a !== g) }))}>
                移除道具
              </button>
            </div>
          </section>
          <section>
            <button className="gr-head gr-full" aria-expanded={shown} onClick={() => show(!shown)}>
              <Settings2 />
              挂到其他骨骼
              <Plus />
            </button>
            {shown && (
              <>
                <Choice
                  name="目标骨骼"
                  value={bone}
                  change={target}
                  options={humanBones
                    .filter((b) => rig.rig.mapping[b])
                    .map((value) => ({
                      value,
                      label: labelBone(value),
                    }))}
                />
                <div className="gr-actions">
                  {[false, true].map((snap) => (
                    <button
                      key={String(snap)}
                      disabled={['leftHand', 'rightHand'].includes(bone) && sideBusy(sideOf(bone))}
                      onClick={() => set(() => attachKept(rig, take, g, bone, snap))}
                    >
                      {snap ? '对齐挂点' : '保持位置'}
                    </button>
                  ))}
                </div>
                <p>保持位置可保留构图。对齐挂点会把握柄移到目标骨骼。</p>
              </>
            )}
          </section>
        </>
      )}
      {children}
    </div>
  )
}
function changeItemDefault(rig: Props['rig'], t: Take, g: Gear) {
  const items = t.gear.map((item) => (item === g ? gear(g.kind, g.side, g.two) : item))
  return syncGrip(rig, { ...t, gear: items })
}
