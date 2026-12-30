import { useLayoutEffect, useMemo } from 'react'
import { meterStudio } from '../shootbinding/version.ts'
import { BodyRig } from '../shootpose/body.ts'
import { projection } from '../shootroom/geometry.ts'
import { type FramePatch } from '../creative-scene/state/workingFrame.ts'
import { Vector3 } from 'three'
import type { StudioContext } from '../creative-scene/context.ts'
import { setStudioAccess } from '../creative-scene/agentBridge.ts'
import type { SceneDocument } from '../creative-scene/api.ts'
import { worldOf } from '../creative-scene/state/world.ts'
import { shownIn } from '../creative-scene/objects/shadowBudget.ts'
import { atFrame } from '../creative-scene/rig/relations.ts'
import { facing, position } from './spatial.ts'
import type { Station } from './session.ts'
import { drawing } from '../shootdemo/draw.ts'
import { applyBindings } from '../creative-scene/rig/attachmentRuntime.ts'

const vec = (v: Vector3) => v.toArray().map((n) => +n.toFixed(4))

export function useStudioFocus(
  station: Station,
  doc: SceneDocument | undefined,
  publish: ((input: StudioContext) => void) | undefined,
  hand?: FramePatch,
) {
  const { b, current, focus, view, select } = station
  const id = focus.id,
    picked = current?.id
  const rig = useMemo(() => new BodyRig(view.rig.id, view.rig.template), [view.rig])
  const published = useMemo(() => {
    if (!doc || !publish) return
    const frame = b.shot.frame
    const { timeline: _t, ...raw } = doc.scene
    const { objects } = applyBindings(raw, frame)
    const world = worldOf(objects)
    const visible = shownIn(objects)
    const camera = objects.find((o) => o.id === b.shot.camera_object_id)
    if (!camera?.camera) return
    const actor = objects.find((o) => o.id === id && o.model?.builtin === view.rig.id)
    const stored = new Set(b.doc.scene.objects.map((o) => o.id))
    const data: StudioContext = {
      frame,
      draft: !!hand,
      pending_ids: hand
        ? [
            ...new Set([
              ...Object.keys(hand.values),
              ...Object.keys(hand.links),
              ...hand.extra.map((o) => o.id),
            ]),
          ]
            .filter((id) => id.startsWith('sobj_'))
            .slice(0, 32)
        : undefined,
      marker_id: b.hasMarker ? b.shot.id : undefined,
      camera_id: stored.has(camera.id) ? camera.id : undefined,
      selected_id: picked && stored.has(picked) ? picked : undefined,
      actor_id: actor && stored.has(actor.id) ? actor.id : undefined,
      eye: vec(position(world(camera.id))),
      direction: vec(facing(world(camera.id))),
      up: vec(new Vector3(0, 1, 0).transformDirection(world(camera.id))),
      sensor_mm: camera.camera.sensor_mm ?? [36, 24],
      focal_mm: camera.camera.focal_mm ?? 35,
      ...(meterStudio
        ? {
            exposure_mode: camera.camera.exposure_mode ?? 'ambient',
            iso: camera.camera.iso ?? 100,
            f_stop: camera.camera.f_stop ?? 2.8,
            shutter_s: camera.camera.shutter_s ?? 1 / 4000,
          }
        : {}),
      aspect: camera.camera.aspect ?? '4:5',
      lights: objects
        .filter((o) => o.light && visible(o.id) && stored.has(o.id))
        .sort((a, b) => Number(b.id === picked) - Number(a.id === picked))
        .slice(0, 8)
        .map((o) => {
          const kit = o.light?.fixture
          const fixture = kit && {
            head: kit.head,
            flash_thirds: kit.flash_thirds,
            modifier: kit.modifier,
            cloth: kit.cloth,
            grid: kit.grid,
            gel: kit.gel,
          }
          return {
            id: o.id,
            intensity: o.light?.intensity ?? 0,
            position: vec(position(world(o.id))),
            ...(fixture ? { fixture } : {}),
          }
        }),
    }
    if (actor) {
      // Include the actual solved hands and prop tips in the same coordinate
      // frame as the camera. Do not send asset URLs, full pose tracks or meshes.
      const { points } = projection({ ...raw, objects }, camera.id, frame)(rig, actor, 0, true)
      data.joints = Object.fromEntries(
        Object.entries(points)
          .filter(([key]) =>
            /^(head|chest|hips|leftHand|rightHand|leftFoot|rightFoot|crown|prop_(?:low|high)[2-4]?)$/.test(
              key,
            ),
          )
          .map(([key, point]) => [key, vec(point)]),
      )
      data.held = objects
        .flatMap((o) =>
          visible(o.id) && o.model?.builtin && atFrame(o.bone_links, frame)?.actor_id === id
            ? [o.model.builtin]
            : [],
        )
        .slice(0, 4)
    }
    return data
  }, [b, doc, publish, hand, id, picked, view.rig, rig])
  useLayoutEffect(() => {
    if (published) publish?.(published)
  }, [published, publish])
  useLayoutEffect(() => {
    if (!publish || !doc || !published) return
    return setStudioAccess({
      documentID: doc.id,
      frame: published.frame,
      alert: station.message,
      locateUnit: (unit) => {
        if (unit === 'environment' || unit === 'render') station.open('light')
        else if (unit === 'timeline') station.open('camera')
        else station.message('切换到通用模式可查看详细参数。')
      },
      locate: (objectID) => {
        if (station.scene.objects.some((o) => o.id === objectID)) select(objectID)
        else station.message('这个物件已不在现场。')
      },
      image: async () => {
        // Use the confirmed working frame, never a trial, solo lamp or clay placeholder.
        const result = await drawing(
          doc,
          b.shot.id,
          'lit',
          crypto.randomUUID(),
          !!doc.scene.objects.find((o) => o.id === b.shot.camera_object_id)?.camera?.depth_of_field,
        )
        return new File([result.image], '取景 · ' + b.shot.name + '.jpg', { type: 'image/jpeg' })
      },
    })
  })
}
