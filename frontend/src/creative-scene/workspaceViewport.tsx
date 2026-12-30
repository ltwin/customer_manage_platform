import { memo, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useThree, useFrame } from '@react-three/fiber'
import type { PerspectiveCamera, OrthographicCamera } from 'three'
import type { EvaluatedScene } from './api.ts'
import { gpuOf } from './render/gpu.ts'
import { applyViewCamera, type ViewportSession, type StageFrame } from './viewportSession.ts'

// Hidden panels retain scroll and focus state but need no new props on
// every drag. The first visible render always receives the current data.
export const WorkspacePanel = memo(
  function WorkspacePanel({ children }: { covered: boolean; children: ReactNode }) {
    return children
  },
  (_, next) => next.covered,
)

export function ViewportMount({ slot, children }: { slot?: HTMLElement; children: ReactNode }) {
  const home = useRef<HTMLDivElement>(null)
  const [surface] = useState(() => {
    const el = document.createElement('div')
    el.className = 'cc-shared-viewport'
    return el
  })
  useLayoutEffect(() => {
    const target = slot ?? home.current!
    surface.inert = !!slot
    target.appendChild(surface)
    return () => surface.remove()
  }, [surface, slot])
  return (
    <>
      <div ref={home} className="cc-viewport-home" />
      {createPortal(children, surface)}
    </>
  )
}

export function WorkspaceCamera({
  session,
  frame,
  source,
}: {
  session: ViewportSession
  frame: StageFrame | null
  source: EvaluatedScene
}) {
  const { scene, camera, gl, get, invalidate } = useThree()
  useLayoutEffect(() => {
    const device = {
      generation: ++session.generation,
      scene,
      get camera() {
        return get().camera
      },
      gpu: gpuOf(gl),
      redraw: invalidate,
    }
    session.device.setState(device, true)
    return () => {
      if (session.device.getState() === device) session.device.setState(null, true)
    }
  }, [session, gl, scene, get, invalidate])
  const active = !!frame
  useLayoutEffect(() => {
    if (!active) return
    const previous = camera.clone()
    return () => {
      // The orbit controls resume their own target and zoom in ViewKeeper.
      if ('isOrthographicCamera' in camera && 'isOrthographicCamera' in previous) {
        const c = camera as OrthographicCamera,
          cached = previous as OrthographicCamera
        c.left = -gl.domElement.clientWidth / 2
        c.right = -c.left
        c.top = gl.domElement.clientHeight / 2
        c.bottom = -c.top
        c.zoom = cached.zoom
        c.view = cached.view
      } else if ('isPerspectiveCamera' in camera && 'isPerspectiveCamera' in previous) {
        const c = camera as PerspectiveCamera,
          cached = previous as PerspectiveCamera
        c.fov = cached.fov
        c.filmGauge = cached.filmGauge
        c.filmOffset = cached.filmOffset
        c.zoom = cached.zoom
        c.view = cached.view
        c.aspect = gl.domElement.clientWidth / Math.max(1, gl.domElement.clientHeight)
      }
      camera.near = previous.near
      camera.far = previous.far
      camera.updateProjectionMatrix()
      invalidate()
    }
  }, [active, camera, gl, invalidate])
  useLayoutEffect(() => invalidate(), [frame, invalidate])
  useFrame(() => {
    if (frame) applyViewCamera(camera, frame.eye)
  }, -0.1)
  // LookView submits the main viewport at priority 1. Offer the exact
  // mounted scene to a moving camera afterwards, before another pointer
  // event can supersede the snapshot in the next animation frame.
  useFrame(() => session.present(frame?.token ?? source), 2)
  return null
}
