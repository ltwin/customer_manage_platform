import type { SceneObject } from '../api.ts'
import { poseChannel } from '../timeline/channels.ts'
import { restPosition, restRotation, type PosePatch } from './stored.ts'

// Alt+R and Alt+G in pose mode (design「复制、镜像粘贴与清除」): the selected
// bones' rotation, or the hips' offset, back at rest, as one edit. A bone
// with nothing else goes (null); one that keeps its other field, in the base
// pose or on a channel, writes the cleared field at rest. The edit's routing
// (timeline/keys.ts routeEdit) keys a channel at the frame or keeps it
// changed and not keyed, as any edit.

const has = (o: SceneObject, key: string, position: boolean) => !!(position ? o.pose?.[key]?.position : o.pose?.[key]?.rotation) || !!o.animation?.[poseChannel(key, position)]

/** Alt+R: the selected bones' rotations at rest on o (as stored). */
export function clearRotations(o: SceneObject, selected: readonly string[]): PosePatch | null {
  const out: PosePatch = {}
  for (const key of selected) out[key] = key === 'hips' && has(o, key, true) ? { rotation: [...restRotation] } : null
  return selected.length ? out : null
}

/** Alt+G: the hips' offset at rest on o, when the hips are selected. */
export function clearHipsOffset(o: SceneObject, selected: readonly string[]): PosePatch | null {
  if (!selected.includes('hips')) return null
  return { hips: has(o, 'hips', false) ? { position: [...restPosition] } : null }
}
