import type { EvaluatedScene, SceneDocument, SceneObject } from '../creative-scene/api.ts'
import { isFlash } from '../creative-scene/fixtures/flash.ts'
export type LightView = 'mixed' | 'ambient' | 'pulse'

// A luminous panel or sign counts as continuous light too. Leave its
// scattering, colour and shadows intact when viewing the flash alone.
function muteEmission(object: SceneObject) {
  const slots = object.material_slots
  if (!slots) return object
  let muted: typeof slots | undefined
  for (const [key, slot] of Object.entries(slots)) {
    const channel =
      slot.preset === 'emissive@1' ? 'strength' : slot.preset === 'principled@1' ? 'emissive_intensity' : null
    if (!channel || slot.params?.[channel] === 0) continue
    muted ??= { ...slots }
    muted[key] = { ...slot, params: { ...slot.params, [channel]: 0 } }
  }
  return muted ? { ...object, material_slots: muted } : object
}
// A view-only projection. Never write this tree to the scene, thumbnails
// or a render request. The monitor and flat meter use the same selection.
export function lightSet<T extends Pick<EvaluatedScene, 'objects' | 'environment'>>(
  scene: T,
  view: LightView,
  solo = '',
): T {
  if (view === 'mixed' && !solo) return scene
  const pulse = view === 'pulse'
  return {
    ...scene,
    objects: scene.objects.map((o) => {
      if (o.light && ((solo && o.id !== solo) || (view !== 'mixed' && isFlash(o.light.fixture) !== pulse)))
        return { ...o, light: { ...o.light, intensity: 0 } }
      return pulse ? muteEmission(o) : o
    }),
    environment: pulse
      ? {
          ...scene.environment,
          sky: { kind: 'color', color: '#000000' },
          ambient: { intensity: 0, color: '#ffffff' },
        }
      : scene.environment,
  }
}
export function lightView(doc: SceneDocument, view: LightView): SceneDocument {
  if (view === 'mixed') return doc
  return { ...doc, scene: lightSet(doc.scene, view) }
}
