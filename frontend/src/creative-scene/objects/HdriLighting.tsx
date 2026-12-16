import { useLayoutEffect, useRef } from 'react'
import { useThree } from '@react-three/fiber'
import { Color } from 'three'
import type { SceneEnvironment } from '../api.ts'
import { gpuOf } from '../render/gpu.ts'
import { pendingPanoramas, installPanorama } from '../render/panorama.ts'
import { hdriFailure, hdriID, holdPanorama } from '../world/hdri.ts'

type Sky = SceneEnvironment['sky']
export function HdriLighting({ sky, full, onError }: { sky: Sky; full: boolean; onError?: (message: string) => void }) {
  const { gl, scene, invalidate } = useThree()
  const id = hdriID(sky)
  const latest = useRef({ sky, onError })
  const active = useRef<ReturnType<typeof installPanorama> | null>(null)
  useLayoutEffect(() => {
    latest.current = { sky, onError }
    active.current?.update(sky)
    invalidate()
  }, [sky, onError, invalidate])
  useLayoutEffect(() => {
    let live = true
    const placeholder = new Color('#1a1a1a')
    scene.background = placeholder
    const hold = holdPanorama(gpuOf(gl), id, full)
    const ready = hold.ready
      .then((map) => {
        if (!live) return false
        active.current = installPanorama(scene, map)
        active.current.update(latest.current.sky)
        invalidate()
        return true
      })
      .catch((e: unknown) => {
        if (live) {
          console.warn(hdriFailure, e)
          latest.current.onError?.(hdriFailure)
          invalidate()
        }
        return false
      })
    pendingPanoramas.set(scene, ready)
    return () => {
      live = false
      pendingPanoramas.delete(scene)
      active.current?.dispose()
      active.current = null
      if (scene.background === placeholder) scene.background = null
      hold.release()
    }
  }, [gl, id, full, scene, invalidate])
  return null
}
