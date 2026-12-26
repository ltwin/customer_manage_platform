import type { Scene, SceneObject } from '../api.ts'
import { atFrame } from './relations.ts'
type Link = NonNullable<SceneObject['bone_links']>[number]
export type EditScope = 'shot' | 'interval' | 'scene'

export function nextMarker(scene: Scene, frame: number) {
  return scene.timeline?.markers.find((m) => m.frame > frame)?.frame
}

// Keys are step functions. In shot scope, explicitly resume the old
// function at the next marker unless an intervening key already does it.
export function placeLink(
  scene: Scene,
  object: SceneObject,
  key: Link,
  scope: EditScope = 'shot',
  resume?: Link,
) {
  const previous = object.bone_links ?? []
  const keys = previous.filter((k) => k.frame !== key.frame)
  keys.push(key)
  const next = nextMarker(scene, key.frame)
  if (
    scope === 'shot' &&
    next !== undefined &&
    !previous.some((k) => k.frame > key.frame && k.frame <= next)
  ) {
    const old = atFrame(previous, next)
    keys.push(old ? { ...old, frame: next } : (resume ?? { frame: next, mode: 'free' }))
  }
  return keys.sort((a, b) => a.frame - b.frame)
}
