import { useEffect, useMemo, useState } from 'react'
import { Vector3 } from 'three'
import { sensorPosition } from './sensorPosition.ts'
import { incident } from '../creative-scene/fixtures/incident.ts'
import { worldOf } from '../creative-scene/state/world.ts'
import type { EvaluatedScene, SceneObject } from '../creative-scene/api.ts'
import { BodyRig } from '../shootpose/body.ts'
import type { WorkspaceMemory } from './session.ts'
import { lightSet, type LightView } from './lightView.ts'
import { meterStudio } from '../shootbinding/version.ts'

export const targets = {
  head: '面部',
  chest: '胸口',
  knees: '膝部',
  background: '身后 1.5 m',
  custom: '取点',
}
export type MeterSettings = {
  target: keyof typeof targets
  custom?: number[]
  aim?: string
  picking?: boolean
}
export function useMeter(
  scene: EvaluatedScene,
  cameraId: string,
  actor: SceneObject | undefined,
  rig: BodyRig | undefined,
  memory: WorkspaceMemory,
  key: string,
  solo: string,
) {
  const [active, open] = useState(() => meterStudio && !!memory.meter)
  const [savedView, preview] = useState<LightView>(() =>
    memory.meterView?.key === key ? memory.meterView.mode : 'mixed',
  )
  const view =
    scene.objects.find((o) => o.id === cameraId)?.camera?.exposure_mode === 'photo' ? savedView : 'mixed'
  const [settings, change] = useState<MeterSettings>(() =>
    memory.meterView?.key === key ? memory.meterView.target : { target: 'head' },
  )
  useEffect(() => {
    memory.meter = active
    memory.meterView = {
      key,
      mode: view,
      target: settings.picking ? { ...settings, picking: false } : settings,
    }
  }, [active, memory, view, key, settings])
  const sensor = useMemo(() => (active && rig ? new BodyRig(rig.id, rig.template) : undefined), [active, rig])
  const point = useMemo(() => {
    if (!active) return
    const { target, custom } = settings
    if (target === 'custom' && custom) return new Vector3().fromArray(custom)
    if (!sensor || !actor) return
    const world = worldOf(scene.objects)
    sensor.set(actor.pose ?? {})
    const p = sensorPosition(sensor, target === 'custom' ? 'head' : target)
    p.applyMatrix4(world(actor.id))
    if (target === 'background') {
      const away = p
        .clone()
        .sub(new Vector3().setFromMatrixPosition(world(cameraId)))
        .setY(0)
        .normalize()
      p.addScaledVector(away, 1.5)
    }
    return p
  }, [active, settings, scene, actor, sensor, cameraId])
  const reading = useMemo(() => {
    if (!point || !scene.objects.some((o) => o.id === cameraId && o.camera)) return
    return incident(lightSet(scene, view, solo), cameraId, point, settings.aim)
  }, [scene, point, cameraId, settings.aim, solo, view])
  return {
    active,
    view,
    preview,
    open: (next: boolean) => {
      open(next)
      if (!next && settings.picking) change({ ...settings, picking: false })
    },
    settings,
    change,
    point,
    reading,
    hasActor: !!actor,
  }
}
