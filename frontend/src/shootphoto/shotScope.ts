import type { Marker, SceneObject } from '../creative-scene/api.ts'

// The timeline is shared. Multiple cameras on the same frame share their
// stage. Each distinct existing mark is pinned with constant interpolation.
export function lightForShot(object: SceneObject, markers: readonly Marker[], frame: number): SceneObject {
  if (!object.light || !markers.some((m) => m.frame === frame)) throw Error('找不到要布光的分镜。')
  const frames = [...new Set([0, ...markers.map((m) => m.frame)])].sort((a, b) => a - b)
  return {
    ...object,
    visible: false,
    animation: {
      ...object.animation,
      visible: { keys: frames.map((at) => ({ frame: at, value: at === frame, interp: 'constant' })) },
    },
  }
}

// Only a set made entirely of lights and grouping nodes can follow the
// fixture selector. A mixed set must keep its non-light pieces and mounts.
export function lightRigCounts(counts?: Readonly<Record<string, number>>) {
  return (
    !!counts?.light && Object.entries(counts).every(([kind, n]) => !n || kind === 'light' || kind === 'group')
  )
}
export function lightRigForShot(objects: SceneObject[], markers: readonly Marker[], frame: number) {
  if (!objects.some((o) => o.light) || objects.some((o) => !o.light && o.kind !== 'group')) return objects
  return objects.map((o) => (o.light && o.visible ? lightForShot(o, markers, frame) : o))
}
