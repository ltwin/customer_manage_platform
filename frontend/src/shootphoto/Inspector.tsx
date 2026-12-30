import { placeEnd, turnBody } from './bodyMotion.ts'
import { twist } from '../shootpose/adjust.ts'
import { v } from '../shootpose/body.ts'
import { PoseFocus } from './PoseFocus.tsx'
import { swivel } from './limbArc.ts'
import { SurfaceGrip } from './SurfaceGrip.tsx'
import { SetTools } from './SiteRack.tsx'
import { useAssets } from './audition.ts'
import { trackSubject } from './trackSubject.ts'
import { TrackingPanel } from '../creative-scene/rig/TrackingPanel.tsx'
import { poseViewport } from '../shootbinding/version.ts'
import { GripCenter } from '../shootbinding/GripCenter.tsx'
import { Choice } from '../shootpose/Choice.tsx'
import {
  Camera,
  Images,
  Lightbulb,
  PersonStanding,
  Swords,
  RotateCcw,
  Save,
  FlipHorizontal2,
  Box,
} from 'lucide-react'
import { Joints, Optics } from '../shootpose/Inspector.tsx'
import { tryPose, whole } from '../shootpose/frame.ts'
import { syncGrip } from '../shootbinding/grip.ts'
import { useServices, useStudio } from './session.ts'
import { Lights, Locator } from './Lights.tsx'
import { CameraTools, PropsPanel } from './Tools.tsx'
import { actorType } from './scene.ts'
import { summaryOf } from '../creative-scene/models/catalog.ts'
import { lockedIn, shownIn } from '../creative-scene/objects/shadowBudget.ts'

const tabs = [
  ['pose', '摆姿', PersonStanding],
  ['gear', '道具', Swords],
  ['camera', '机位', Camera],
  ['light', '布光', Lightbulb],
] as const
export function Inspector({
  lock,
  pin,
  save,
}: {
  lock: boolean
  pin: (v: boolean) => void
  save: () => void
}) {
  const studio = useStudio()
  const {
    tab,
    personTab,
    pins,
    part,
    pickGrip,
    pickingGrip,
    setContact,
    contact,
    open,
    current,
    b,
    edit,
    set,
    view,
    focus,
    showPoses,
    showPeople,
    scene,
    select,
    toggle,
    ready,
    message,
  } = studio
  const person = tab === 'pose' || tab === 'person'
  const tracking = trackSubject(studio)
  const services = useServices()
  const { take, rig, change } = view
  const { showing } = useAssets()
  const primary = focus.id === b.actor.id
  const shown = shownIn(scene.objects),
    disabled = lockedIn(scene.objects)
  const actors = scene.objects.filter((o) => actorType(o) && shown(o.id))
  const imported =
    !!services &&
    !actors.length &&
    scene.objects.some((o) => o.model && shown(o.id) && summaryOf(b.models, o.model)?.rig?.humanoid)
  const locked = !!actors.length && disabled(focus.id)
  const tools = {
    rig: b.rig,
    take: edit.take,
    change: (t: typeof take, k?: string | symbol) => set({ ...edit, take: t }, k),
  }
  return (
    <aside className="pr-inspector ph-tools" aria-label="物件属性" inert={showing}>
      <div className="pr-dials" aria-label="调整对象">
        {tabs.map(([id, t, Icon]) => (
          <button
            key={id}
            aria-pressed={tab === id || (id === 'pose' && person) || (id === 'gear' && tab === 'prop')}
            aria-label={id === 'pose' && personTab === 'person' ? '人物属性' : undefined}
            onClick={() => open(id === 'pose' ? (person ? tab : personTab) : id)}
          >
            <Icon />
            {id === 'pose' && personTab === 'person' ? '人物' : t}
          </button>
        ))}
      </div>
      <div className="pr-scroll" key={tab + (tab === 'prop' || tab === 'light' ? (current?.id ?? '') : '')}>
        {!actors.length && (person || tab === 'gear') && (
          <section className="ph-no-person">
            <strong>{imported ? '当前人物使用自定义骨架' : '场景中还没有人物'}</strong>
            <p>
              {imported
                ? '可以继续布光和取景。要调整这个人物的骨骼，请切换到通用模式。'
                : '从底部「人物」拖入素体，即可摆姿或添加手持道具。'}
            </p>
            <button className="ph-action" onClick={showPeople}>
              选择人物
            </button>
          </section>
        )}
        {person && !!actors.length && (
          <>
            <section className="ph-who">
              <div className="ph-line">
                <div className="ph-icon-tile">
                  <PersonStanding />
                </div>
                {actors.length > 1 ? (
                  <Choice
                    name="目标人物"
                    value={focus.id}
                    change={select}
                    options={actors.map((o, i) => ({
                      value: o.id,
                      label: i + 1 + ' · ' + o.name,
                      disabled: disabled(o.id),
                    }))}
                  />
                ) : (
                  <strong title={focus.name}>{focus.name}</strong>
                )}
                <span className="ph-fill" />
                <button aria-label="另存姿态" title="另存姿态" onClick={save} disabled={!ready}>
                  <Save />
                </button>
              </div>
              {personTab === 'person' && (
                <div className="pr-switch ph-person-mode" role="group" aria-label="人物操作">
                  <button aria-pressed={tab === 'person'} onClick={() => open('person')}>
                    站位
                  </button>
                  <button aria-pressed={tab === 'pose'} disabled={!ready} onClick={() => open('pose')}>
                    摆姿
                  </button>
                </div>
              )}
              {tab === 'pose' && (
                <>
                  <div className="ph-more">
                    <button className="ph-action" disabled={!ready} onClick={showPoses}>
                      <Images />
                      姿态库
                    </button>
                    <button
                      disabled={!ready}
                      onClick={() => change({ ...take, pose: {}, gear: [], seat: undefined })}
                    >
                      T-POSE
                    </button>
                  </div>
                  <div className="ph-more">
                    <button
                      disabled={!ready}
                      onClick={() =>
                        change(
                          syncGrip(
                            rig,
                            tryPose(
                              rig,
                              take,
                              { title: '镜像', description: '', asset: rig.asset(take.pose), guide: take },
                              { ...whole, mirror: true, framing: false },
                            ),
                          ),
                        )
                      }
                    >
                      <FlipHorizontal2 />
                      左右镜像
                    </button>
                    <button
                      disabled={!ready}
                      onClick={() =>
                        change(
                          primary
                            ? { ...b.initial.take, lens: take.lens }
                            : { ...take, pose: b.base.state.objects.find((o) => o.id === focus.id)?.pose ?? {} },
                        )
                      }
                    >
                      <RotateCcw />
                      还原姿态
                    </button>
                  </div>
                </>
              )}
            </section>
            {tab === 'person' ? (
              <Locator key={focus.id} object={focus} />
            ) : ready ? (
              <>
                {poseViewport && <PoseFocus />}
                {personTab === 'person' ? null : poseViewport ? (
                  <details className="pv-group">
                    <summary>站位与朝向</summary>
                    <Locator object={focus} />
                  </details>
                ) : (
                  <Locator object={focus} />
                )}
                <Joints
                  key={poseViewport ? part : undefined}
                  {...view}
                  activePart={poseViewport ? part : undefined}
                  compact={poseViewport}
                  modeSwitch={personTab === 'person'}
                  swivel={poseViewport ? swivel : undefined}
                  toggle={toggle}
                  offset={
                    poseViewport ? (r, t, end, goal) => placeEnd(r, t, pins, end, goal).take : undefined
                  }
                  rotateBy={
                    poseViewport
                      ? (r, t, bone, axis, n) =>
                          bone.endsWith('Hand') || bone.endsWith('Foot')
                            ? twist(r, t, bone, axis, n)
                            : turnBody(r, t, pins, bone, v(axis), n).take
                      : undefined
                  }
                />
              </>
            ) : (
              <p>{locked ? '人物已锁定。可继续布光和取景，摆姿前请在通用模式解锁。' : '正在准备人物…'}</p>
            )}
          </>
        )}
        {tab === 'gear' && !!actors.length && !ready && (
          <p>{locked ? '人物已锁定。持握道具前请在通用模式解锁。' : '正在读取人物骨架…'}</p>
        )}
        {tab === 'gear' && ready && (
          <>
            {actors.length > 1 && (
              <section className="ph-line">
                <label>道具持有人</label>
                <Choice
                  name="切换道具持有人"
                  value={focus.id}
                  change={(v) => {
                    select(v)
                    open('gear')
                  }}
                  options={actors.map((o, i) => ({
                    value: o.id,
                    label: i + 1 + ' · ' + o.name,
                    disabled: disabled(o.id),
                  }))}
                />
              </section>
            )}
            {poseViewport && current && (
              <GripCenter
                object={current}
                frame={b.shot.frame}
                settings={contact}
                change={(v) => {
                  pickGrip()
                  setContact(v)
                }}
                picking={pickingGrip === current.id}
                pick={() => pickGrip(pickingGrip ? undefined : current.id)}
              />
            )}
            <PropsPanel key={focus.id + current?.id} {...view} toggle={toggle} />
          </>
        )}
        {tab === 'prop' && current && (
          <>
            <section className="ph-who">
              <div className="ph-line">
                <div className="ph-icon-tile">
                  <Box />
                </div>
                <strong>{current.name}</strong>
              </div>
            </section>
            {services?.library && current.model?.content_revision_id && (
              <section>
                <button
                  className="pr-full"
                  onClick={() => {
                    const warning = services.library?.save(current.id)
                    if (warning) message(warning)
                  }}
                >
                  <Save />
                  存入资产库
                </button>
              </section>
            )}
            {current.kind === 'group' ? (
              <SetTools object={current} />
            ) : (
              <>
                {poseViewport && <SurfaceGrip object={current} />}
                <Locator object={current} />
                <section>
                  <button className="pr-full" onClick={() => open('gear')}>
                    <Swords />
                    管理人物手持道具
                  </button>
                </section>
              </>
            )}
          </>
        )}
        {tab === 'camera' && (
          <>
            {tracking && <TrackingPanel key={tracking.owner.id} edit={tracking} photo/>}
            <CameraTools
              {...{ edit, set, lock, pin }}
              rig={b.rig}
              scale={b.base.view.world(b.actor.id).getMaxScaleOnAxis()}
            />
            <Optics {...tools} lock={lock} tracked={!!current?.tracking?.mode && !current.tracking.disabled}/>
          </>
        )}
        {tab === 'light' && <Lights />}
      </div>
    </aside>
  )
}
