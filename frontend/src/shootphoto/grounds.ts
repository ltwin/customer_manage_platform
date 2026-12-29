import { newObjectID } from '../creative-scene/ids.ts'
import type { SceneDocument, SceneObject } from '../creative-scene/api.ts'
import { cyclorama, studioSizes, venueGeometry } from './sets.mjs'

export function studioFloor(): SceneObject {
  return {
    id: newObjectID(),
    kind: 'primitive',
    name: '地面',
    visible: true,
    locked: false,
    parent_id: null,
    order: 0,
    primitive: { builtin: 'ground@1', params: { size: 40 } },
    transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
  }
}
export function grounds(place: string) {
  if (place === 'empty') return []
  if (['glass', 'hall', 'booth'].includes(place))
    return venueGeometry(place).objects.map((o) => ({ ...o, id: newObjectID() }))
  if (!Object.hasOwn(studioSizes, place)) throw Error('未知场地')
  const objects: SceneObject[] = []
  cyclorama(
    (name, position, width, height, depth, rotation = [0, 0, 0, 1]) =>
      objects.push({
        ...studioFloor(),
        name,
        order: objects.length + 1,
        transform: { position, rotation, scale: [1, 1, 1] },
        primitive: { builtin: 'box@1', params: { width, height, depth } },
      }),
    studioSizes[place],
  )
  return objects
}

export function temporary(): SceneDocument {
  return {
    id: crypto.randomUUID(),
    title: '姿态架',
    type_key: 'scene',
    revision: '1',
    content_revision_id: '',
    unit_revs: {},
    created_at: '',
    updated_at: '',
    trashed_at: null,
    models: {},
    images: {},
    hdris: {},
    scene: {
      objects: [studioFloor()],
      timeline: { markers: [], fps: 24 },
      environment: {
        sky: { kind: 'color', color: '#434d5b' },
        ambient: { intensity: 0.18, color: '#e3efff' },
        fog: null,
      },
      render: {
        mode: 'lit',
        exposure_ev: -0.65,
        engine: 'realtime_gi',
        resolution: '2k',
        transparent_background: false,
        exposure_ev100: 15,
        exposure_mode: 'ambient',
        exposure_compensation: 0,
      },
    },
  }
}
