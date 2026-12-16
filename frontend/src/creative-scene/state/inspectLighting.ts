import { useEffect, useState } from 'react'
import type { EvaluatedScene } from '../api.ts'

// A render input only. In particular, never send the overlay through edit(),
// the undo stack or the scene read by the export host.
export function inspectLighting(scene: EvaluatedScene, rotation: number | null): EvaluatedScene {
  if (rotation === null) return scene
  return {
    ...scene,
    render: { ...scene.render, exposure_ev: 0, transparent_background: false },
    environment: {
      sky: { kind: 'hdri', hdri: 'studio_softbox@1', rotation_deg: rotation },
      ambient: { color: '#ffffff', intensity: 0 },
      fog: null,
    },
    objects: scene.objects.map((o) => {
      if (o.light) return { ...o, light: { ...o.light, intensity: 0, cast_shadow: false } }
      if (o.camera) return { ...o, camera: { ...o.camera, depth_of_field: false } }
      return o
    }),
  }
}

// Bind inspection to its document. A new document never paints even a
// single inspected frame belonging to the previous view.
export function useInspection(documentID: string) {
  const [active, setActive] = useState<{ documentID: string; rotation: number } | null>(null)
  const inspecting = active?.documentID === documentID
  useEffect(() => {
    if (!inspecting) return
    const cancel = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      setActive(null)
    }
    window.addEventListener('keydown', cancel, true)
    return () => window.removeEventListener('keydown', cancel, true)
  }, [inspecting])
  useEffect(() => {
    setActive((previous) => (previous?.documentID === documentID ? previous : null))
  }, [documentID])
  const change = (rotation: number | null) => setActive(rotation === null ? null : { documentID, rotation })
  return [inspecting ? active.rotation : null, change] as const
}
