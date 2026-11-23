import { useEffect, useMemo } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { useStore } from 'zustand'
import { BufferAttribute, BufferGeometry, Color, LineBasicMaterial, LineSegments, Vector3 } from 'three'
import { shownPosables } from '../rig/pose.ts'
import { boneSegments, bonesOf } from './pick.ts'

// Pose mode's bones (design「姿态模式：骨骼的显示与拾取」): Blender's octahedral
// bones in wireframe, over everything so the character does not hide them.
// Grey, light blue when selected, white when active; a keyed bone gets a
// second outline, green, yellow where the frame is a key, as the properties
// colour them.

export type BoneKeyState = 'key' | 'animated' | undefined

const colors = {
  bone: new Color('#9a9a9a'),
  selected: new Color('#7fb8ff'),
  active: new Color('#ffffff'),
  animated: new Color('#5b9a4a'),
  key: new Color('#d6b43c'),
}

// An octahedron: head to the four corners of its waist, round the waist, the waist to the tail.
const edgesPerBone = 12
const vertsPerBone = edgesPerBone * 2

const u = new Vector3()
const v = new Vector3()
const d = new Vector3()
const ring = [new Vector3(), new Vector3(), new Vector3(), new Vector3()]

/** One bone's octahedron into out at offset (vertices), scaled about its middle by grow. */
function octahedron(out: Float32Array, at: number, head: Vector3, tail: Vector3, grow: number) {
  d.subVectors(tail, head)
  const length = d.length()
  if (length < 1e-9) {
    for (let i = 0; i < vertsPerBone; i++) out.set([head.x, head.y, head.z], (at + i) * 3)
    return
  }
  d.divideScalar(length)
  u.set(Math.abs(d.y) < 0.99 ? 0 : 1, Math.abs(d.y) < 0.99 ? 1 : 0, 0).cross(d).normalize()
  v.crossVectors(d, u)
  const mid = head.clone().addScaledVector(d, length / 2)
  const h = mid.clone().addScaledVector(d, -grow * length / 2)
  const t = mid.clone().addScaledVector(d, grow * length / 2)
  const waist = mid.clone().addScaledVector(d, -grow * length * 0.4)
  const w = grow * length * 0.1
  ring[0].copy(waist).addScaledVector(u, w)
  ring[1].copy(waist).addScaledVector(v, w)
  ring[2].copy(waist).addScaledVector(u, -w)
  ring[3].copy(waist).addScaledVector(v, -w)
  let k = at * 3
  const put = (p: Vector3) => {
    out[k++] = p.x
    out[k++] = p.y
    out[k++] = p.z
  }
  for (let i = 0; i < 4; i++) {
    put(h)
    put(ring[i])
    put(ring[i])
    put(ring[(i + 1) % 4])
    put(ring[i])
    put(t)
  }
}

export function BoneOverlay({ objectID, selected, keyState }: { objectID: string; selected: readonly string[]; keyState: (key: string) => BoneKeyState }) {
  const p = useStore(shownPosables, (s) => s[objectID])
  const invalidate = useThree((s) => s.invalidate)
  const bones = useMemo(() => (p ? bonesOf(p) : []), [p])
  const lines = useMemo(() => {
    const geometry = new BufferGeometry()
    // Each bone twice: itself and its key outline.
    const count = bones.length * vertsPerBone * 2
    geometry.setAttribute('position', new BufferAttribute(new Float32Array(count * 3), 3))
    geometry.setAttribute('color', new BufferAttribute(new Float32Array(count * 3), 3))
    const material = new LineBasicMaterial({ vertexColors: true, depthTest: false, depthWrite: false, transparent: true })
    const l = new LineSegments(geometry, material)
    l.renderOrder = 1000
    l.frustumCulled = false
    l.raycast = () => {}
    return l
  }, [bones])
  useEffect(
    () => () => {
      lines.geometry.dispose()
      ;(lines.material as LineBasicMaterial).dispose()
    },
    [lines],
  )
  // Colours change with the selection and the keys; positions with every frame drawn.
  useEffect(() => {
    const color = lines.geometry.getAttribute('color') as BufferAttribute
    const active = selected.at(-1)
    bones.forEach((b, i) => {
      const c = b.key === active ? colors.active : selected.includes(b.key) ? colors.selected : colors.bone
      const state = keyState(b.key)
      const outline = state === 'key' ? colors.key : state === 'animated' ? colors.animated : c
      for (let k = 0; k < vertsPerBone; k++) {
        color.setXYZ(i * vertsPerBone * 2 + k, c.r, c.g, c.b)
        color.setXYZ(i * vertsPerBone * 2 + vertsPerBone + k, outline.r, outline.g, outline.b)
      }
    })
    color.needsUpdate = true
    invalidate()
  })
  useFrame(() => {
    if (!p) return
    p.instance.root.updateWorldMatrix(true, true)
    const position = lines.geometry.getAttribute('position') as BufferAttribute
    const out = position.array as Float32Array
    boneSegments(bones).forEach((s, i) => {
      octahedron(out, i * vertsPerBone * 2, s.head, s.tail, 1)
      // Unkeyed, the outline folds onto the bone.
      octahedron(out, i * vertsPerBone * 2 + vertsPerBone, s.head, s.tail, keyState(s.key) ? 1.25 : 1)
    })
    position.needsUpdate = true
  })
  return p ? <primitive object={lines} /> : null
}
