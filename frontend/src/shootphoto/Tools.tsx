import { photoMode } from '../creative-scene/fixtures/flash.ts'
import { fStopThirds } from '../creative-scene/cameraOptics.ts'
import { constraintStudio, meterStudio, poseViewport } from '../shootbinding/version.ts'
import { contactsOf } from '../shootbinding/native.ts'
import { hasHand } from '../shootbinding/grip.ts'
import { useStudio } from './session.ts'
import { useAssets } from './audition.ts'
import { Choice } from '../shootpose/Choice.tsx'
import { useLayoutEffect, useState } from 'react'
import { X } from 'lucide-react'
import type { HandSide } from '../creative-scene/pose/semantic.ts'
import { isoThirds, shutterLabel, shutterThirds } from '../creative-scene/world/exposure.ts'
import { cameraDefaults } from '../creative-scene/state/cameraDefaults.ts'
import { Library } from '../shootpose/Library.tsx'
import { fit, camera } from '../shootpose/frame.ts'
import type { BodyRig } from '../shootpose/body.ts'
import { gearSource } from '../shootpose/props.ts'
import { Controls } from '../shootbinding/Controls.tsx'
import type { Draft } from './scene.ts'
import type { EditKey } from '../shootpose/history.ts'
import type { ComponentProps } from 'react'

type SetDraft = { edit: Draft; set: (d: Draft, key?: EditKey) => void }
export function CameraTools({
  edit,
  set,
  lock,
  pin,
  rig,
  scale,
}: { scale: number; rig: BodyRig; lock: boolean; pin: (v: boolean) => void } & SetDraft) {
  const { ready, scene } = useStudio()
  const { take, optics } = edit
  const exposure = photoMode(optics, scene.environment.sky.kind === 'physical')
  const l = take.lens
  return (
    <section>
      <label className="ph-line">
        <input type="checkbox" checked={lock} onChange={(e) => pin(e.target.checked)} />
        换焦时保持主体大小
      </label>
      <div className="pr-options">
        {(['全身', '半身', '特写'] as const).map((s, i) => (
          <button
            key={s}
            disabled={!ready}
            onClick={() => {
              if (i === 0) {
                set({ ...edit, take: { ...take, lens: fit(rig, take) } })
                return
              }
              rig.set(take.pose)
              const skull = rig.point('head'),
                hip = rig.point('hips')
              const target = i === 2 ? skull : skull.clone().lerp(hip, i === 1 ? 0.46 : 1)
              const height = i === 2 ? 0.48 : Math.abs(skull.y - hip.y) + 0.56
              const lens = {
                ...l,
                target: target.toArray() as [number, number, number],
                distance: height / (2 * Math.tan((camera(l).fov * Math.PI) / 360)),
              }
              set({ ...edit, take: { ...take, lens } })
            }}
          >
            {s}
          </button>
        ))}
      </div>
      <details>
        <summary>曝光与对焦</summary>
        {meterStudio ? (
          <button
            type="button"
            aria-pressed={optics.exposure_mode === 'photo'}
            onClick={() =>
              set({
                ...edit,
                optics: {
                  ...optics,
                  ...(optics.exposure_mode === 'photo' ? { exposure_mode: 'ambient' } : exposure),
                },
              })
            }
          >
            {optics.exposure_mode === 'photo' ? '摄影曝光' : '启用摄影曝光'}
          </button>
        ) : (
          <p>现场参数。手动曝光用于物理天空，棚内预览请调曝光补偿。</p>
        )}
        <div className="ph-line">
          {(['f_stop', 'shutter_s', 'iso'] as const).map((key, i) => (
            <label key={key}>
              {['光圈', '快门', 'ISO'][i]}
              <Choice
                name={['光圈', '快门', 'ISO'][i]}
                value={String(optics[key] ?? cameraDefaults[key])}
                change={(v) =>
                  set({
                    ...edit,
                    optics: {
                      ...optics,
                      ...(meterStudio || optics.exposure_mode === 'photo'
                        ? exposure
                        : { exposure_mode: 'manual' }),
                      [key]: Number(v),
                    },
                  })
                }
                options={Array.from(
                  new Set([
                    optics[key] ?? cameraDefaults[key],
                    ...[
                      meterStudio ? fStopThirds : [1.4, 1.8, 2, 2.8, 4, 5.6, 8, 11, 16],
                      shutterThirds,
                      isoThirds,
                    ][i],
                  ]),
                )
                  .sort((a, b) => a - b)
                  .map((n) => ({ value: String(n), label: i === 1 ? shutterLabel(n) : String(n) }))}
              />
            </label>
          ))}
        </div>
        {constraintStudio ? (
          <label className="ph-line">
            <input type="checkbox" checked={!!optics.depth_of_field}
              onChange={e=>set({...edit,optics:{...optics,depth_of_field:e.target.checked}})}/>
            景深预览
          </label>
        ) : <button
          disabled={!ready}
          aria-pressed={!!optics.depth_of_field}
          onClick={() => {
            rig.set(take.pose)
            const cam = camera(l),
              head = rig.point('head')
            const focus = -head.applyMatrix4(cam.matrixWorldInverse).z
            set({
              ...edit,
              optics: {
                ...optics,
                depth_of_field: !optics.depth_of_field,
                focus_object_id: '',
                focus: Math.max(0.1, focus * scale),
              },
            })
          }}
        >
          对焦头部
        </button>}
      </details>
    </section>
  )
}
export function PropsPanel(props: Omit<ComponentProps<typeof Controls>, 'models' | 'pickSide' | 'side'>) {
  const { current, scene, select } = useStudio()
  const [side, pickSide] = useState<HandSide>(
    () =>
      props.take.gear.find((g) => g[gearSource] === current?.id)?.side ?? props.take.gear[0]?.side ?? 'right',
  )
  // A second hand can receive its own item after the empty side was
  // selected. Keep the transform pivot on that item, not on the first one.
  const { showing } = useAssets()
  const active = props.take.gear.find((g) => g.side === side) ?? props.take.gear.find((g) => hasHand(g, side))
  const target = active?.[gearSource]
  useLayoutEffect(() => {
    if (
      poseViewport &&
      !showing &&
      target &&
      target !== current?.id &&
      scene.objects.some((o) => o.id === target)
    )
      select(target)
  }, [showing, target, current?.id, select, scene])
  return (
    <Controls
      {...props}
      side={side}
      pickSide={pickSide}
      measurements={
        poseViewport
          ? (g) => {
              const id = g[gearSource] ?? current?.id
              return id ? contactsOf(scene, id) : undefined
            }
          : undefined
      }
    />
  )
}
export function Poses({ close }: { close: () => void }) {
  const s = useStudio()
  const a = useAssets()
  const [inside, source] = useState(true)
  const [revision, refresh] = useState(0)
  const watched = a.trial?.asset
  return (
    <div className="ph-tools ph-drawer">
      <div className="ph-line">
        <b>姿态库</b>
        <span className="ph-fill" />
        <button aria-label="关闭姿态库" onClick={close}>
          <X />
        </button>
      </div>
      <Library
        hidden={false}
        builtin={inside}
        active={watched?.kind === 'pose' ? watched.card.id : undefined}
        showBuiltin={source}
        choose={(card) => a.preview({ kind: 'pose', card }, card.title, s.focus.id)}
        dragCard={(e, card) => a.drag(e, { kind: 'pose', card }, card.title)}
        endDrag={a.end}
        error={s.message}
        openAssets={() => {}}
        revision={revision}
        refresh={() => refresh((n) => n + 1)}
        importImage={() => {}}
        showImages={false}
        changeTab={() => {}}
        busy={!s.ready}
      />
    </div>
  )
}
