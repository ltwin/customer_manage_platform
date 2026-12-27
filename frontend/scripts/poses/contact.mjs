// Software contact proof for a model turn. Uses the editor's posed skins,
// final transforms and lens. Optional basic set geometry, no network, materials or GI.
import { readFileSync } from 'node:fs'
import { deflateSync, crc32 } from 'node:zlib'
import { Vector3, PerspectiveCamera, BoxGeometry, CylinderGeometry } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { builtinModel } from '../../src/creative-scene/models/catalog.ts'
import { builtinPose } from '../../src/creative-scene/pose/builtin.ts'
import { BodyRig, female, male } from '../../src/shootpose/body.ts'
import { nativeEquipment } from '../../src/shootpose/layout.ts'
import { camera, fit, blankTake } from '../../src/shootpose/frame.ts'
import { worldOf } from '../../src/creative-scene/state/world.ts'
import { evaluateChannelsAt } from '../../src/creative-scene/timeline/evaluate.ts'
import { shownIn } from '../../src/creative-scene/objects/shadowBudget.ts'
import { aspectOf, verticalFov, fullFrame } from '../../src/creative-scene/cameraOptics.ts'
import { skeleton } from '../direct-frame.mjs'
import { resolveFrame } from '../scene-grip.mjs'
import guides from '../../src/shootpose/guides.json' with { type: 'json' }

function u32(n) {
  const b = Buffer.alloc(4)
  b.writeUInt32BE(n)
  return b
}
function chunk(type, bytes = Buffer.alloc(0)) {
  const data = Buffer.concat([Buffer.from(type), bytes])
  return Buffer.concat([u32(bytes.length), data, u32(crc32(data))])
}
function sheet(n, col, side) {
  const w = col * side,
    h = Math.ceil(n / col) * side
  const pixels = Buffer.alloc((w + 1) * h, 234),
    mask = Buffer.alloc(pixels.length, 234)
  const digits = ['75557', '26227', '71747', '71717', '55711', '74717', '74757', '71111', '75757', '75717']
  const put = (x, y, g, ink = g) => {
    const k = y * (w + 1) + x + 1
    pixels[k] = g
    mask[k] = ink
  }
  return {
    draw(i, frame, width, height, shape = frame) {
      const x = (i % col) * side,
        y = Math.floor(i / col) * side
      for (let a = 0; a < side; a++)
        for (let b = 0; b < side; b++) put(x + a, y + b, a < 2 || b < 2 ? 255 : 201)
      for (let j = 0; j < height; j++)
        for (let k = 0; k < width; k++)
          put(
            x + Math.floor((side - width) / 2) + k,
            y + Math.floor((side - height) / 2) + j,
            frame[j * width + k],
            shape[j * width + k] === 239 ? 239 : 24,
          )
      for (let a = 4; a < 33; a++) for (let b = 4; b < 25; b++) put(x + a, y + b, 28)
      for (const [j, d] of [...String(i + 1)].entries())
        for (let a = 0; a < 3; a++)
          for (let b = 0; b < 5; b++) {
            if (Number(digits[+d][b]) & (4 >> a))
              for (let k = 0; k < 9; k++)
                put(x + 8 + 12 * j + a * 3 + (k % 3), y + 7 + 3 * b + Math.floor(k / 3), 255)
          }
    },
    silhouette() {
      return this.png(mask)
    },
    png(source = pixels) {
      for (let y = 0; y < h; y++) source[y * (w + 1)] = 0
      return Buffer.concat([
        Buffer.from('89504e470d0a1a0a', 'hex'),
        chunk('IHDR', Buffer.concat([u32(w), u32(h), Buffer.from([8, 0, 0, 0, 0])])),
        chunk('IDAT', deflateSync(source)),
        chunk('IEND'),
      ])
    },
  }
}
function triangle(frame, depth, w, h, a, b, c, color) {
  const dx = b.x - a.x,
    dy = b.y - a.y,
    ex = c.x - a.x,
    ey = c.y - a.y,
    det = dx * ey - ex * dy
  if (Math.abs(det) < 1e-6 || a.z < -1 || b.z < -1 || c.z < -1) return
  const xmin = Math.max(0, Math.floor(Math.min(a.x, b.x, c.x))),
    xmax = Math.min(w - 1, Math.ceil(Math.max(a.x, b.x, c.x)))
  const ymin = Math.max(0, Math.floor(Math.min(a.y, b.y, c.y))),
    ymax = Math.min(h - 1, Math.ceil(Math.max(a.y, b.y, c.y)))
  for (let y = ymin; y <= ymax; y++)
    for (let x = xmin; x <= xmax; x++) {
      const u = ((x - a.x) * ey - (y - a.y) * ex) / det,
        v = ((y - a.y) * dx - (x - a.x) * dy) / det
      if (u < 0 || v < 0 || u + v > 1) continue
      const z = a.z + (b.z - a.z) * u + (c.z - a.z) * v,
        k = y * w + x
      if (z < depth[k]) {
        depth[k] = z
        frame[k] = color
      }
    }
}
function meshFrame(mesh, matrix, cam, ink, frame, depth, w, h) {
  const geo = mesh.geometry
  const view = cam.matrixWorldInverse.clone().multiply(matrix).multiply(mesh.matrixWorld)
  const verts = Array.from({ length: geo.attributes.position.count }, (_, i) =>
    mesh.getVertexPosition(i, new Vector3()).applyMatrix4(view),
  )
  const projected = verts.map((p) => {
    const v = p.clone().applyMatrix4(cam.projectionMatrix)
    return v.set(((1 + v.x) * w) / 2, ((1 - v.y) * h) / 2, v.z)
  })
  const order = geo.index?.array,
    light = new Vector3(-0.52, 0.74, 0.43).normalize()
  const normal = new Vector3(),
    edge = new Vector3()
  for (let j = 0; j < (order?.length ?? verts.length); j += 3) {
    const i = order?.[j] ?? j,
      k = order?.[j + 1] ?? j + 1,
      l = order?.[j + 2] ?? j + 2
    normal.subVectors(verts[k], verts[i]).cross(edge.subVectors(verts[l], verts[i])).normalize()
    const shade = Math.floor((mesh.isSkinnedMesh ? 119 : 72) + Math.max(-0.68, normal.dot(light)) * 85)
    triangle(frame, depth, w, h, projected[i], projected[k], projected[l], ink ? 24 : shade)
  }
}
const body = (id) => id === female || id === male
async function load(id) {
  const model = builtinModel(id)
  if (!model || !/^[a-f0-9]{64}\.glb$/.test(model.glb.name)) throw Error('无效模型')
  const root = body(id)
    ? '../../../var/v9/builtin/models/'
    : '../../../backend/internal/creativescene/builtin_props/'
  const buf = readFileSync(new URL(root + model.glb.name, import.meta.url))
  const loader = new GLTFLoader()
  const gltf = await loader.parseAsync(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length), '')
  const rig = body(id) ? new BodyRig(id, skeleton(model)) : null
  const nodes = rig ? await gltf.parser.getDependencies('node') : []
  return { rig, nodes, scene: gltf.scene }
}
// Clip the basic set at the near plane before projection. A wall may
// straddle the camera, and clipping whole triangles leaves diagonal holes.
function setFrame(objects, visible, world, cam, pixels, depth, w, h) {
  const project = (v) => {
    const p = v.clone().applyMatrix4(cam.projectionMatrix)
    return p.set(((1 + p.x) * w) / 2, ((1 - p.y) * h) / 2, p.z)
  }
  for (const o of objects) {
    if (!o.primitive || !visible(o.id)) continue
    const { builtin, params: p } = o.primitive
    if (!p || !['box@1', 'cylinder@1'].includes(builtin)) continue
    const geo =
      builtin === 'box@1'
        ? new BoxGeometry(p.width, p.height, p.depth)
        : new CylinderGeometry(p.radius_top, p.radius_bottom, p.height, 20)
    geo.translate(0, p.height / 2, 0)
    const view = cam.matrixWorldInverse.clone().multiply(world(o.id))
    const points = Array.from({ length: geo.attributes.position.count }, (_, k) =>
      new Vector3().fromBufferAttribute(geo.attributes.position, k).applyMatrix4(view),
    )
    const ids = geo.index.array
    for (let k = 0; k < ids.length; k += 3) {
      const face = [points[ids[k]], points[ids[k + 1]], points[ids[k + 2]]]
      const clipped = []
      for (const [idx, a] of face.entries()) {
        const b = face[(idx + 1) % 3]
        const inside = a.z <= -cam.near
        if (inside) clipped.push(project(a))
        if (inside !== b.z <= -cam.near) {
          const intersection = a.clone().lerp(b, (-cam.near - a.z) / (b.z - a.z))
          clipped.push(project(intersection.setZ(-cam.near - 1e-7)))
        }
      }
      const normal = face[1].clone().sub(face[0]).cross(face[2].clone().sub(face[0])).normalize()
      const shade = Math.round(197 + 19 * normal.y - 13 * normal.x + 5 * normal.z)
      for (let j = 1; j < clipped.length - 1; j++)
        triangle(pixels, depth, w, h, clipped[0], clipped[j], clipped[j + 1], shade)
    }
    geo.dispose()
  }
}
async function drawCell(cache, canvas, i, cam, objects, ink, side, marks = [], stage = false) {
  const w = Math.round((side - 6) * Math.min(1, cam.aspect)),
    h = Math.round((side - 6) * Math.min(1, 1 / cam.aspect))
  const pixels = new Uint8Array(w * h).fill(239),
    depth = new Float64Array(w * h).fill(1)
  const world = worldOf(objects),
    visible = shownIn(objects)
  for (const o of objects) {
    const id = o.model?.builtin
    if (!id || !visible(o.id) || (!body(id) && !o.bone_links && !o.sampleProp)) continue
    if (!cache.has(id)) cache.set(id, await load(id))
    const { rig, nodes, scene } = cache.get(id)
    if (rig) {
      rig.set(o.pose ?? {})
      for (const [k, n] of rig.rig.instance.nodes) {
        nodes[k].position.copy(n.position)
        nodes[k].quaternion.copy(n.quaternion)
        nodes[k].updateMatrix()
      }
    }
    scene.updateMatrixWorld(true)
    scene.traverse((m) => {
      if (m.isMesh) meshFrame(m, world(o.id), cam, ink, pixels, depth, w, h)
    })
  }
  // A foot or finger can be cut even when its joint is within the frame.
  // Check the raster before adding any compositor guides.
  const touches = []
  if (depth.subarray(0, w).some((z) => z < 1)) touches.push('上')
  if (depth.subarray(-w).some((z) => z < 1)) touches.push('下')
  for (const x of [0, w - 1]) {
    for (let row = 0; row < h; row++)
      if (depth[row * w + x] < 1) {
        touches.push(x === 0 ? '左' : '右')
        break
      }
  }
  const shape = stage ? Buffer.from(pixels) : undefined
  if (stage) setFrame(objects, visible, world, cam, pixels, depth, w, h)
  for (const [a, b] of marks) {
    const dx = ((b[0] - a[0]) * w) / 100,
      dy = ((b[1] - a[1]) * h) / 100
    const length = Math.hypot(dx, dy)
    // Trace backwards from the in-frame end. Cap work for off-screen joints.
    for (let t = 0; t <= Math.min(length, 2 * side); t++) {
      if (t % 10 > 5) continue
      const x = Math.round((b[0] * w) / 100 - (dx * t) / (length || 1)),
        y = Math.round((b[1] * h) / 100 - (dy * t) / (length || 1))
      if (x >= 1 && x < w && y >= 1 && y < h)
        pixels[y * w + x] = pixels[(y - 1) * w + x] = pixels[y * w + x - 1] = 65
    }
  }
  canvas.draw(i, pixels, w, h, shape)
  return touches
}
export async function referenceSheet(ids) {
  const rig = new BodyRig(female, skeleton(builtinModel(female)))
  const detail = ids.length === 1,
    side = detail ? 384 : 300,
    n = detail ? 4 : ids.length
  const canvas = sheet(n, n <= 4 ? 2 : 3, side),
    cache = new Map()
  for (let i = 0; i < n; i++) {
    const id = ids[detail ? 0 : i],
      asset = builtinPose(id)
    if (!asset) throw Error('未知姿态')
    const take = { ...blankTake(), ...guides[id], pose: rig.apply({}, asset) }
    const cam = structuredClone(take.lens)
    if (detail && i === 1) {
      cam.yaw = 0
      cam.roll = 0
      cam.elevation = 0
    }
    if (detail && i === 2) {
      cam.yaw = 90
      cam.roll = 0
      cam.elevation = 0
    }
    take.lens = fit(rig, { ...take, lens: { ...cam, aspect: '1:1' } })
    const props = nativeEquipment(take, rig).map((o) => ({ ...o, sampleProp: true }))
    await drawCell(
      cache,
      canvas,
      i,
      camera(take.lens),
      [rig.actor(take.pose), ...props],
      detail && i === 3,
      side,
    )
  }
  return canvas.png()
}
export async function trialSheet(scene, markers, guides = [], stage = false) {
  const side = markers.length > 8 ? 224 : markers.length > 4 ? 320 : 440
  const canvas = sheet(
      markers.length,
      markers.length > 8 ? 4 : markers.length > 4 ? 3 : Math.min(2, markers.length),
      side,
    ),
    cache = new Map()
  const edges = []
  for (const [i, m] of markers.entries()) {
    const source = evaluateChannelsAt(scene, m.frame)
    const byID = new Map(resolveFrame({ source: scene, resolve_frame: m.frame }).solved.map((x) => [x.id, x]))
    const objects = source.objects.map((o) => ({ ...o, ...byID.get(o.id) }))
    const lens = objects.find((o) => o.id === m.camera_object_id).camera
    const a = aspectOf(lens.aspect),
      cam = new PerspectiveCamera(verticalFov(lens.focal_mm, lens.sensor_mm ?? fullFrame, a), a, 0.025, 200)
    worldOf(objects)(m.camera_object_id).decompose(cam.position, cam.quaternion, new Vector3())
    cam.updateMatrixWorld()
    edges.push(await drawCell(cache, canvas, i, cam, objects, false, side, guides[i], stage))
  }
  return { ...canvas, edges }
}
if (import.meta.main) {
  const ids = JSON.parse(readFileSync(0, 'utf8')).ids
  const image = await referenceSheet(ids)
  const viewpoints = ids.map((id) => {
    const l = guides[id]?.lens
    return l ? { yaw: l.yaw, elevation: l.elevation, mm: l.mm, roll: l.roll, aspect: l.aspect } : null
  })
  process.stdout.write(JSON.stringify({ report: { viewpoints }, image: image.toString('base64') }))
}
