import { Choice } from '../shootpose/Choice.tsx'
import { Controls } from '../shootbinding/Controls.tsx'
import { bindingDemo, productionDemo } from '../shootbinding/version.ts'
import { useState, type ReactNode } from 'react'
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Check,
  FlipHorizontal2,
  Lock,
  PersonStanding,
  Redo2,
  RotateCcw,
  Scan,
  Save,
  Sun,
  Swords,
  Camera,
  Undo2,
  X,
} from 'lucide-react'
import { builtinModelThumbnail } from '../creative-canvas/assets/builtin.ts'
import { fullFrame, presetOf, sensorPresets } from '../creative-scene/cameraOptics.ts'
import { HandDetail } from './HandDetail.tsx'
import {
  type FingerName,
  type PosePart,
  type HandSide,
  type HandPreset,
} from '../creative-scene/pose/semantic.ts'
import {
  type Gear,
  type Item,
  canShare,
  gear,
  implementsList,
  propIDs,
  itemKinds,
  seat,
  seatKinds,
  mount,
  swap,
} from './props.ts'
import { type Body, female, male, type Vec, sides } from './body.ts'
import {
  partNames,
  type Edit,
  type Handle,
  type Rotation,
  bend,
  move,
  rotations,
  twist,
  handles,
  gesture,
  joinGrip,
  centerGrip,
  gripProblem,
  tiltGear,
  put,
  changeGear,
  reframe,
  readFinger,
  tuneFinger,
} from './adjust.ts'
import { type Blend, type Lens, type Light, ratios } from './frame.ts'

export type Panel = 'pose' | 'gear' | 'camera' | 'light'
const names: Record<HandSide, string> = { left: '左手', right: '右手' }
const gestures: Record<HandPreset, string> = {
  relax: '放松',
  open: '张开',
  fist: '握拳',
  grip: '持握',
  point: '指向',
  pinch: '轻捏',
}
const fingerLabel: Record<FingerName, string> = {
  thumb: '拇指',
  index: '食指',
  middle: '中指',
  ring: '无名指',
  little: '小指',
}
const tabs = [
  ['pose', '摆姿', PersonStanding],
  ['gear', '道具', Swords],
  ['camera', '机位', Camera],
  ['light', '用光', Sun],
] as const
const modes = Object.entries(partNames) as [PosePart, string][]
type MeterProps = {
  name: string
  value: number
  min: number
  max: number
  step?: number
  unit?: string
  onChange: (v: number) => void
}
export function Meter({ name, value, min, max, step = 1, unit = '', onChange }: MeterProps) {
  return (
    <label className="pr-meter">
      <span>{name}</span>
      <input
        type="range"
        aria-label={name}
        min={min}
        max={max}
        step={step}
        value={value}
        style={{
          background:
            'linear-gradient(to right, var(--pr-green) ' +
            ((value - min) / (max - min)) * 100 +
            '%, var(--pr-border) 0)',
        }}
        onChange={(e) => onChange(e.target.valueAsNumber)}
      />
      <output>
        {Number(value.toFixed(step < 0.1 ? 2 : step < 1 ? 1 : 0))}
        {unit}
      </output>
    </label>
  )
}
function Heading({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="pr-row pr-heading">
      <h3>{children}</h3>
      <span className="pr-grow" />
      {action}
    </div>
  )
}
function Hands({ side, select }: { side: HandSide; select: (s: HandSide) => void }) {
  return (
    <div className="pr-switch small">
      {sides.map((s) => (
        <button key={s} aria-pressed={side === s} onClick={() => select(s)}>
          {names[s]}
        </button>
      ))}
    </div>
  )
}
type InspectorProps = Edit & {
  models: () => void
  side?: HandSide
  pickSide: (side: HandSide) => void
  tab: Panel
  open: (panel: Panel) => void
  handle: Handle
  setHandle: (h: Handle) => void
  editJoints: boolean
  toggle: () => void
  changeBody: (b: Body) => void
  save: () => void
  mirror: () => void
  mix: Blend
  alter: (b: Blend) => void
  noMatch: boolean
  isTrying: boolean
  done: () => void
  cancel: () => void
  description: string
  active?: string
}
function PoseControls({
  rig,
  take,
  change,
  handle,
  setHandle,
  editJoints,
  toggle,
  changeBody,
  save,
  mirror,
  mix,
  alter,
  isTrying,
  noMatch,
  description,
  active,
}: InspectorProps) {
  return (
    <>
      {active && (
        <DirectionLabel
          active={active}
          description={description}
          mirror={mirror}
          isTrying={isTrying}
          mix={mix}
        />
      )}
      <Scope
        save={save}
        mix={mix}
        alter={alter}
        active={active}
        mirror={mirror}
        noMatch={noMatch}
        isTrying={isTrying}
      />
      <Joints {...{ rig, take, change, handle, setHandle, editJoints, toggle, changeBody }} />
    </>
  )
}
type ScopeProps = Pick<
  InspectorProps,
  'active' | 'mirror' | 'mix' | 'alter' | 'noMatch' | 'isTrying' | 'save'
>
function DirectionLabel({
  active,
  description,
  mirror,
  isTrying,
  mix,
}: Pick<InspectorProps, 'active' | 'description' | 'mirror' | 'isTrying' | 'mix'>) {
  const [cue, ...lines] = description.split('\n')
  const direction = lines.join('\n')
  return (
    <>
      {active && (
        <section className="pr-direction">
          <div className="pr-row">
            <strong>{active}</strong>
            <span className="pr-grow" />
            <button
              className="pr-flat"
              onClick={mirror}
              title="左右镜像"
              aria-pressed={isTrying && mix.mirror}
            >
              <FlipHorizontal2 />
              镜像
            </button>
          </div>
          {cue && <p>{cue}</p>}
          {direction && (
            <details>
              <summary>拍摄提示</summary>
              <p>{direction}</p>
            </details>
          )}
        </section>
      )}
    </>
  )
}
function Scope({ save, mix, alter, active, mirror, noMatch, isTrying }: ScopeProps) {
  return (
    <section>
      <Heading
        action={
          <button className="pr-flat" onClick={save} title="另存为姿态">
            <Save />
            另存姿态
          </button>
        }
      >
        {isTrying ? '试用姿态' : '套用范围'}
      </Heading>
      <div className="pr-row pr-part">
        <select
          aria-label="套用部位"
          value={mix.part}
          onChange={(e) => alter({ ...mix, part: e.target.value as PosePart })}
        >
          {modes.map(([k, label]) => (
            <option value={k} key={k}>
              {label}
            </option>
          ))}
        </select>
        {!active && (
          <button className="pr-flat" onClick={mirror}>
            <FlipHorizontal2 />
            镜像
          </button>
        )}
        {mix.part !== 'all' ? (
          <small>
            <Lock />
            保留其他部位
          </small>
        ) : (
          <>
            <label title="使用姿态资产附带的道具建议">
              <input type="checkbox" checked={mix.gear} onChange={() => alter({ ...mix, gear: !mix.gear })} />
              道具
            </label>
            <label title="套用姿态的示范机位">
              <input
                type="checkbox"
                checked={mix.framing}
                onChange={() => alter({ ...mix, framing: !mix.framing })}
              />
              机位
            </label>
          </>
        )}
      </div>
      {isTrying ? (
        <>
          <Meter
            name="混合"
            value={mix.amount * 100}
            min={0}
            max={100}
            unit="%"
            onChange={(n) => alter({ ...mix, amount: n / 100 })}
          />
          {noMatch ? (
            <small className="pr-alert" role="status">
              没有对应骨骼，请换个部位或试试镜像。
            </small>
          ) : (
            <small>
              {productionDemo
                ? '调整只影响试姿。应用以替换原稿，复制可保留两版。'
                : '可自由观察。手调关节或道具会应用试姿，改动可撤销。'}
            </small>
          )}
        </>
      ) : (
        <small>选资产试姿，换姿时保留未勾选的部分。</small>
      )}
    </section>
  )
}
export function Joints({
  swivel = bend,
  offset = move,
  rotateBy = twist,
  compact = false,
  modeSwitch = false,
  activePart,
  rig,
  take,
  change,
  handle,
  setHandle,
  editJoints,
  toggle,
  changeBody,
}: Pick<InspectorProps, 'rig' | 'take' | 'change' | 'handle' | 'setHandle' | 'editJoints' | 'toggle'> &
  Partial<Pick<InspectorProps, 'changeBody'>> & {
    compact?: boolean
    modeSwitch?: boolean
    activePart?: string
    swivel?: typeof bend
    offset?: typeof move
    rotateBy?: typeof twist
  }) {
  const [manual, selectBone] = useState<Rotation>()
  const bone = manual ?? (Object.keys(rotations) as Rotation[]).find((k) => k === activePart) ?? 'head'
  const [hand, selectHand] = useState<HandSide>(handle === 'leftHand' ? 'left' : 'right')
  const [detail, showDetail] = useState(false)
  const [finger, point] = useState<FingerName>('index')
  const digit = detail ? readFinger(rig, take, hand, finger) : undefined
  rig.set(take.pose)
  const where = rig.point(handle)
  const rotate = (axis: Vec, amount: number) => change(rotateBy(rig, take, bone, axis, amount))
  return (
    <>
      <section>
        <Heading
          action={
            changeBody && (
              <div className="pr-switch small">
                {([female, male] as const).map((id, i) => (
                  <button key={id} aria-pressed={take.body === id} onClick={() => changeBody(id)}>
                    {i ? '男素体' : '女素体'}
                  </button>
                ))}
              </div>
            )
          }
        >
          关节
        </Heading>
        <div className="pr-row pr-part">
          <Choice
            name="移动关节"
            value={handle}
            change={(v) => {
              setHandle(v as Handle)
              if (!editJoints) toggle()
            }}
            options={Object.entries(handles).map(([value, label]) => ({ value, label }))}
          />
          {!modeSwitch && (
            <button className="pr-flat" aria-pressed={editJoints} onClick={toggle}>
              {editJoints ? '关闭拖动' : '在图上拖动'}
            </button>
          )}
        </div>
        {(['x', 'y', 'z'] as const).map((k, i) => (
          <Meter
            key={k}
            name={['左右', '高度', '前后'][i]}
            unit=" cm"
            value={where[k] * 100}
            min={i === 1 ? 0 : -120}
            max={i === 1 ? 225 : 120}
            onChange={(n) => {
              const point = where.clone()
              point[k] = n / 100
              change(offset(rig, take, handle, point), 'move' + handle + k)
            }}
          />
        ))}
        {handle !== 'hips' && (
          <div className="pr-row pr-nudge">
            <span>{handle.endsWith('Foot') ? '膝盖方向' : '肘部方向'}</span>
            <button aria-label="向左旋转弯曲方向" onClick={() => change(swivel(rig, take, handle, -10))}>
              <Undo2 />
              10°
            </button>
            <button aria-label="向右旋转弯曲方向" onClick={() => change(swivel(rig, take, handle, 10))}>
              10°
              <Redo2 />
            </button>
          </div>
        )}
      </section>
      <section>
        <Heading
          action={
            <Choice
              name="旋转部位"
              value={bone}
              change={(v) => selectBone(v as Rotation)}
              options={Object.entries(rotations).map(([value, label]) => ({ value, label }))}
            />
          }
        >
          旋转微调
        </Heading>
        <div className="pr-rotations">
          {(
            [
              ['朝左', [0, 1, 0], -5, ArrowLeft],
              ['抬起', [1, 0, 0], -5, ArrowUp],
              ['朝右', [0, 1, 0], 5, ArrowRight],
              ['左倾', [0, 0, 1], 5, Undo2],
              ['低下', [1, 0, 0], 5, ArrowDown],
              ['右倾', [0, 0, 1], -5, Redo2],
            ] as const
          ).map(([label, axis, n, Icon]) => (
            <button title={label + ' 5°'} key={label} onClick={() => rotate([...axis], n)}>
              <Icon />
              {label}
            </button>
          ))}
        </div>
      </section>
      <FingerGroup compact={compact}>
        <Heading action={<Hands side={hand} select={selectHand} />}>手势</Heading>
        <div className="pr-options">
          {(Object.keys(gestures) as HandPreset[]).map((g) => (
            <button key={g} onClick={() => change(gesture(rig, take, hand, g))}>
              {gestures[g]}
            </button>
          ))}
        </div>
        <button className="pr-full" aria-expanded={detail} onClick={() => showDetail(!detail)}>
          {detail ? '收起手指微调' : '手指微调'}
        </button>
        {digit && (
          <>
            <HandDetail rig={rig} take={take} side={hand} />
            <Heading
              action={
                <Choice
                  name="选择手指"
                  value={finger}
                  change={(v) => point(v as FingerName)}
                  options={Object.entries(fingerLabel).map(([value, label]) => ({ value, label }))}
                />
              }
            >
              {names[hand]}微调
            </Heading>
            <Meter
              name="弯曲"
              value={digit.curl * 100}
              min={0}
              max={100}
              unit="%"
              onChange={(n) =>
                change(
                  tuneFinger(rig, take, hand, finger, { ...digit, curl: n / 100 }),
                  hand + finger + 'curl',
                )
              }
            />
            {finger !== 'middle' && (
              <Meter
                name="张合"
                value={digit.spread * 100}
                min={-100}
                max={100}
                unit="%"
                onChange={(n) =>
                  change(
                    tuneFinger(rig, take, hand, finger, { ...digit, spread: n / 100 }),
                    hand + finger + 'spread',
                  )
                }
              />
            )}
            <small>这里只改选中的一根手指。放大图可旋转查看，不改变摄影机。</small>
          </>
        )}
      </FingerGroup>
    </>
  )
}

function FingerGroup({ compact, children }: { compact: boolean; children: React.ReactNode }) {
  return compact ? (
    <details className="pv-group">
      <summary>手势与手指微调</summary>
      <section>{children}</section>
    </details>
  ) : (
    <section>{children}</section>
  )
}

const propGroups = [
  ['刀剑', 0, 5],
  ['长柄与其他武器', 5, 13],
  ['随身道具', 13, 19],
] as const
function ItemPanel(props: InspectorProps) {
  const { rig, take, change, side: picked, pickSide, models } = props
  const side = picked ?? take.gear[0]?.side ?? 'right'
  rig.set(take.pose)
  const g = take.gear.find((o) => o.side === side)
  const supporting = take.gear.find((o) => o.side !== side && o.two)
  const item = (kind?: Item) => change(put(rig, take, side, kind))
  const set = (patch: Partial<Gear>, k?: string) => change(changeGear(take, side, patch), k)
  const s = take.seat
  return (
    <>
      {bindingDemo ? (
        <Controls {...props} />
      ) : (
        <>
          <section>
            <Heading
              action={
                <button className="pr-flat" onClick={models}>
                  内置模型 ↗
                </button>
              }
            >
              手持道具
            </Heading>
            <div className="pr-row pr-hold">
              <Hands side={side} select={pickSide} />
              <small>以人物自身为准</small>
            </div>
            {supporting && <p className="pr-notice">当前为副手。换道具会解除双手持握。</p>}
            <button className="pr-full" aria-pressed={!g && !supporting} onClick={() => item()}>
              空手
            </button>
            {propGroups.map(([group, a, b]) => (
              <div className="pr-kind" key={group}>
                <small>{group}</small>
                <div className="pr-options pr-props">
                  {itemKinds.slice(a, b).map((k) => (
                    <button key={k} aria-pressed={g?.kind === k} onClick={() => item(k)} title={k}>
                      <img src={builtinModelThumbnail(propIDs[k])} alt="" loading="lazy" draggable={false} />
                      {k}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </section>
          {g && (
            <section>
              <Heading action={<small>约 {Math.round(implementsList[g.kind] * g.size * 100)} cm</small>}>
                {g.kind}
              </Heading>
              {canShare(g.kind) && (
                <div className="pr-row pr-grip">
                  <button
                    aria-pressed={g.two}
                    disabled={!g.two && take.gear.length > 1}
                    title={take.gear.length > 1 ? '请先腾出另一只手' : '让副手贴近握柄'}
                    onClick={() =>
                      change(g.two ? changeGear(take, side, { two: false }) : joinGrip(rig, take, g))
                    }
                  >
                    {g.two ? '解除双手' : '双手持握'}
                  </button>
                  {g.two ? (
                    <small>间距 {(mount(rig, g).gap * 100).toFixed(1)} cm</small>
                  ) : (
                    <button aria-pressed={g.reverse} onClick={() => set({ reverse: !g.reverse })}>
                      反握
                    </button>
                  )}
                </div>
              )}
              {gripProblem(rig, g) && (
                <p className="pr-notice" role="status">
                  {gripProblem(rig, g)}
                </p>
              )}
              {g.two && (
                <>
                  <small>
                    主手是{names[side]}。拖动{names[swap(side)]}
                    可改变道具方向。够不到时，可让双臂移到胸前重新握持。
                  </small>
                  <button className="pr-full" onClick={() => change(centerGrip(rig, take, g))}>
                    调整双臂
                  </button>
                </>
              )}
              <Meter
                name="大小"
                min={50}
                max={180}
                value={g.size * 100}
                unit="%"
                onChange={(n) => set({ size: n / 100 }, 'size')}
              />
              <Meter
                name="宽度"
                min={50}
                max={190}
                value={g.width * 100}
                unit="%"
                onChange={(n) => set({ width: n / 100 }, 'width')}
              />
              <Meter
                name="转面"
                min={-180}
                max={180}
                value={g.roll}
                unit="°"
                onChange={(n) => set({ roll: n }, 'roll')}
              />
              <Meter
                name="握点"
                min={-95}
                max={95}
                value={g.slide * 100}
                unit=" cm"
                onChange={(n) => set({ slide: n / 100 }, 'slide')}
              />
              {g.kind === '双截棍' && (
                <Meter
                  name="副柄"
                  min={0}
                  max={180}
                  value={g.hinge}
                  unit="°"
                  onChange={(n) => set({ hinge: n }, 'hinge')}
                />
              )}
              <div className="pr-row pr-nudge">
                <span>持握方向</span>
                <button aria-label="抬高道具" onClick={() => change(tiltGear(rig, take, g, 8))}>
                  <ArrowUp />
                </button>
                <button aria-label="降低道具" onClick={() => change(tiltGear(rig, take, g, -8))}>
                  <ArrowDown />
                </button>
                <button
                  title="复位尺寸与握点"
                  aria-label="复位道具"
                  onClick={() => set(gear(g.kind, side, g.two))}
                >
                  <RotateCcw />
                </button>
              </div>
            </section>
          )}
        </>
      )}
      <section>
        <Heading>现场支撑</Heading>
        <div className="pr-options pr-props">
          {seatKinds.map((k) => (
            <button
              key={k}
              aria-pressed={s?.kind === k}
              onClick={() => change({ ...take, seat: s?.kind === k ? undefined : seat(k) })}
            >
              <img src={builtinModelThumbnail(propIDs[k])} alt="" loading="lazy" draggable={false} />
              {k}
            </button>
          ))}
        </div>
        {s && (
          <>
            <Meter
              name="高度"
              value={s.height * 100}
              unit=" cm"
              min={10}
              max={130}
              onChange={(n) => change({ ...take, seat: { ...s, height: n / 100 } }, 'seat')}
            />
            <Meter
              name="转向"
              value={s.yaw}
              unit="°"
              min={-180}
              max={180}
              onChange={(n) => change({ ...take, seat: { ...s, yaw: n } }, 'seatYaw')}
            />
            {([0, 2] as const).map((k) => (
              <Meter
                key={k}
                name={k ? '前后' : '左右'}
                value={s.pos[k] * 100}
                min={-150}
                max={150}
                unit=" cm"
                onChange={(n) => {
                  const pos: Vec = [...s.pos]
                  pos[k] = n / 100
                  change({ ...take, seat: { ...s, pos } }, 'seat' + k)
                }}
              />
            ))}
            <button className="pr-full" onClick={() => change({ ...take, seat: undefined })}>
              移除{s.kind}
            </button>
          </>
        )}
      </section>
      <section>
        <small>
          选择道具仅用于预演。实拍前需确认携带、尺寸与场地许可。
          {bindingDemo
            ? '此处的绑定随分镜进入原生 3D 场景。'
            : '转入 3D 后可调整模型与材质，改变动作后请复核握点。'}
        </small>
      </section>
    </>
  )
}

export function Optics({ rig, take, change, lock, tracked }: Edit & { lock?: boolean; tracked?: boolean }) {
  const l = take.lens
  const set = (patch: Partial<Lens>, key?: string) =>
    change(
      {
        ...take,
        lens: { ...l, ...patch, ...(lock && patch.mm ? { distance: (l.distance * patch.mm) / l.mm } : {}) },
      },
      key,
    )
  return (
    <>
      <section>
        <Heading
          action={
            <button className="pr-flat" onClick={() => change(reframe(rig, take))}>
              <Scan />
              全身入画
            </button>
          }
        >
          画幅
        </Heading>
        <div className="pr-options">
          {ratios.map((r) => (
            <button aria-pressed={r === l.aspect} key={r} onClick={() => set({ aspect: r })}>
              {r}
            </button>
          ))}
        </div>
      </section>
      <section>
        <Heading
          action={
            <Choice
              name="传感器"
              value={presetOf(l.sensor ?? fullFrame) ?? ''}
              change={(v) => set({ sensor: sensorPresets.find((p) => p.label === v)?.size })}
              options={[
                ...(!presetOf(l.sensor ?? fullFrame) ? [{ value: '', label: '原场景画幅' }] : []),
                ...sensorPresets.map(({ label }) => ({ value: label, label })),
              ]}
            />
          }
        >
          镜头
        </Heading>
        <div className="pr-options">
          {(lock === undefined ? [24, 35, 50, 65, 85, 105] : [14, 24, 35, 50, 85, 135, 200]).map((mm) => (
            <button aria-pressed={l.mm === mm} key={mm} onClick={() => set({ mm })}>
              {mm}
            </button>
          ))}
        </div>
        <Meter
          name="焦距"
          min={Math.min(14, l.mm)}
          max={Math.max(200, l.mm)}
          value={l.mm}
          unit=" mm"
          onChange={(n) => set({ mm: n }, 'mm')}
        />
        <Meter
          name="视距"
          min={0.35}
          max={Math.max(12, l.distance)}
          step={0.01}
          value={l.distance}
          unit=" m"
          onChange={(n) => set({ distance: n }, 'distance')}
        />
        <small>这里直接调整拍摄机位。想让人物完整入镜，点上方「全身入画」。</small>
      </section>
      <section>
        <Heading>取景方向</Heading>
        <div className="pr-options">
          {['正面', '侧面', '背面'].map((name, i) => (
            <button key={name} onClick={() => set({ yaw: i * 90, elevation: 0, roll: 0 })}>
              {name}
            </button>
          ))}
        </div>
        <Meter
          name="环绕"
          min={-180}
          max={180}
          value={l.yaw}
          unit="°"
          onChange={(n) => set({ yaw: n }, 'yaw')}
        />
        <Meter
          name="俯仰"
          min={-85}
          max={85}
          value={l.elevation}
          unit="°"
          onChange={(n) => set({ elevation: n }, 'elevation')}
        />
        {!tracked&&<Meter
          name="倾斜"
          min={-90}
          max={90}
          value={l.roll}
          unit="°"
          onChange={(n) => set({ roll: n }, 'rollCam')}
        />}
        <Meter
          name="中心高"
          min={-0.5}
          max={2.5}
          step={0.01}
          value={l.target[1]}
          unit=" m"
          onChange={(n) => set({ target: [l.target[0], n, l.target[2]] }, 'target')}
        />
      </section>
    </>
  )
}
function Lighting({ take, change }: Edit) {
  const l = take.light
  const set = (patch: Partial<Light>) =>
    change({ ...take, light: { ...l, ...patch } }, 'light' + Object.keys(patch)[0])
  return (
    <>
      <section>
        <Heading>主光</Heading>
        <Meter
          name="方位"
          value={l.azimuth}
          min={-180}
          max={180}
          unit="°"
          onChange={(azimuth) => set({ azimuth })}
        />
        <Meter
          name="高度"
          value={l.height}
          min={1}
          max={89}
          unit="°"
          onChange={(height) => set({ height })}
        />
        <Meter
          name="强度"
          value={l.intensity}
          min={0}
          max={6}
          step={0.05}
          onChange={(intensity) => set({ intensity })}
        />
      </section>
      <section>
        <Heading>明暗关系</Heading>
        <Meter name="环境光" value={l.fill} min={0} max={3} step={0.05} onChange={(fill) => set({ fill })} />
        <Meter name="轮廓光" value={l.rim} min={0} max={6} step={0.05} onChange={(rim) => set({ rim })} />
        <small>主光与轮廓光保持对向。数值用于白模造型，转入 3D 后可在材质光照下分别调整两盏平行光。</small>
      </section>
    </>
  )
}
export function Inspector(props: InspectorProps) {
  return (
    <aside className="pr-inspector" aria-label="调整分镜">
      <div className="pr-dials">
        {tabs.map(([id, name, Icon]) => (
          <button key={id} onClick={() => props.open(id)} aria-pressed={props.tab === id}>
            <Icon />
            {name}
          </button>
        ))}
      </div>
      <div className="pr-scroll" key={props.tab + '/' + props.active}>
        {props.tab === 'pose' ? (
          <PoseControls {...props} />
        ) : props.tab === 'gear' ? (
          <ItemPanel {...props} />
        ) : props.tab === 'camera' ? (
          <Optics {...props} />
        ) : (
          <Lighting {...props} />
        )}
      </div>
      {props.isTrying && (
        <div className="pr-row pr-confirm pr-review">
          <button onClick={props.cancel}>
            <X />
            {props.tab === 'pose' ? '取消' : '取消试姿'}
          </button>
          <button className="pr-key" disabled={props.noMatch || !props.mix.amount} onClick={props.done}>
            <Check />
            应用姿态
          </button>
        </div>
      )}
    </aside>
  )
}
