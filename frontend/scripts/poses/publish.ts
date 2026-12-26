// Bake the original pose studies and the same geometry used by the
// rehearsal renderer into the native, account-independent catalogs.
import {
  Box3,
  Group,
  Mesh,
  MeshStandardMaterial,
  Vector3,
  Object3D,
  DirectionalLight,
  HemisphereLight,
  OrthographicCamera,
  Scene,
  WebGLRenderer,
  ACESFilmicToneMapping,
} from 'three'
import { primitiveGeometry } from '../../src/creative-scene/builtins/geometry.ts'
import { writeGLB } from '../../src/creative-scene/import/write.ts'
import { canonicalQuaternion, roundedKey } from '../../src/creative-scene/pose/stored.ts'
import { loadBody, female, rad } from '../../src/shootpose/body.ts'
import { Studio, prepareStudio } from '../../src/shootpose/studio.ts'
import {
  propTemplate,
  propIDs,
  itemKinds,
  seatKinds,
  finishIndex,
  materialInk,
  supports,
  gripRange,
  type Item,
  type Support,
} from '../../src/shootpose/props.ts'
import { contacts } from '../../src/shootpose/retarget.ts'
import { studies } from './studies.ts'
import { make, validSupport } from './compose.ts'

const source = { author: 'Platform', license: '平台自制' }
const size = 256
function preview(canvas: HTMLCanvasElement) {
  const c = document.createElement('canvas')
  c.width = c.height = size
  const ctx = c.getContext('2d')!
  const bg = ctx.createLinearGradient(0, 0, 0, size)
  bg.addColorStop(0, '#bcc7cd')
  bg.addColorStop(1, '#ebe8df')
  ctx.fillStyle = bg
  ctx.fillRect(0, 0, size, size)
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(canvas, 0, 0, size, size)
  return c.toDataURL('image/webp', 0.95).split(',')[1]
}

function bytes(raw: ArrayBuffer) {
  const b = new Uint8Array(raw)
  let data = ''
  for (let i = 0; i < b.length; i += 8192) data += String.fromCharCode(...b.subarray(i, i + 8192))
  return btoa(data)
}

const slot = ['handle', 'accent', 'body', 'wood', 'fabric', 'surface']
function template(kind: Item | Support) {
  const model = new Group()
  const finish = new Map<number, MeshStandardMaterial>()
  for (const o of propTemplate(kind)) {
    if (!o.primitive) continue
    const geometry = primitiveGeometry(o.primitive.builtin, o.primitive.params)
    if (!geometry) throw Error('缺少道具几何体 ' + o.name)
    const index = finishIndex(o.name)
    let material = finish.get(index)
    if (!material) {
      material = new MeshStandardMaterial({ color: materialInk[index], roughness: 0.54, metalness: 0.2 })
      material.name = 'slot:' + slot[index]
      finish.set(index, material)
    }
    const mesh = new Mesh(geometry, material)
    mesh.name = o.name
    mesh.position.fromArray(o.transform.position)
    mesh.quaternion.fromArray(o.transform.rotation)
    mesh.scale.fromArray(o.transform.scale)
    model.add(mesh)
  }
  // Native placement is bottom-centred. Keep the original grip or support
  // as a GLB anchor so any scene can also snap it back to the actor.
  const bounds = new Box3().setFromObject(model)
  const origin = bounds.getCenter(new Vector3())
  origin.y = bounds.min.y
  for (const part of model.children) part.position.sub(origin)
  function anchor(id: string, y = 0) {
    const n = new Object3D()
    n.name = 'anchor:' + id
    n.position.set(0, y, 0).sub(origin)
    model.add(n)
  }
  if (kind in supports) {
    anchor('base')
    anchor('support', supports[kind as Support])
  } else {
    const [low, high] = gripRange(kind as Item)
    anchor('grip')
    anchor('grip_low', low)
    anchor('grip_high', high)
  }
  const materials = Object.fromEntries(
    [...finish].map(([i, mat]) => [
      slot[i],
      {
        preset: 'principled@1',
        params: { color: materialInk[i], roughness: mat.roughness, metalness: mat.metalness },
      },
    ]),
  )
  return {
    model,
    materials,
    dispose: () => {
      model.children.forEach((o) => {
        if (o instanceof Mesh) o.geometry.dispose()
      })
      finish.forEach((m) => m.dispose())
    },
  }
}

function renderModel(renderer: WebGLRenderer, model: Group, kind: Item | Support) {
  const scene = new Scene()
  const key = new DirectionalLight(0xfff0d4, 2.9)
  key.position.set(-2, 4, 3)
  const rim = new DirectionalLight(0xd0eaff, 2.1)
  rim.position.set(2, 1, -1)
  scene.add(model, key, rim, new HemisphereLight(0xf6faff, 0xe4d8cd, 1.45))
  const cam = new OrthographicCamera(-1, 1, 1, -1, 0.01, 100)
  const wide = kind in supports
  const long = [
    '武士刀',
    '大剑',
    '中世纪双手剑',
    '直剑',
    '西洋刺剑',
    '大锤',
    '单手斧',
    '双手斧',
    '长棍',
    '长枪',
    '法杖',
    '握柄',
  ].includes(kind)
  const yaw = wide || kind === '手提包' ? 34 : kind === '伞' ? 18 : 19
  cam.rotation.set(
    rad(wide ? -23 : kind === '伞' ? -17 : -10),
    rad(yaw),
    rad(long ? 36 : wide ? 0 : kind === '双截棍' ? -19 : 6),
    'YXZ',
  )
  const inv = cam.quaternion.clone().invert()
  model.updateMatrixWorld(true)
  const box = new Box3()
  const p = new Vector3()
  for (const m of model.children)
    if (m instanceof Mesh) {
      const pos = m.geometry.getAttribute('position')
      for (let i = 0; i < pos.count; i++)
        box.expandByPoint(p.fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld).applyQuaternion(inv))
    }
  const scale = box.getSize(new Vector3())
  cam.zoom = 1.76 / Math.max(scale.x, scale.y)
  cam.position.copy(
    box
      .getCenter(new Vector3())
      .add(new Vector3(0, 0, 6))
      .applyQuaternion(cam.quaternion),
  )
  cam.updateProjectionMatrix()
  renderer.render(scene, cam)
  const thumb = preview(renderer.domElement)
  scene.remove(model)
  return thumb
}

export async function models() {
  const renderer = new WebGLRenderer({ antialias: true, preserveDrawingBuffer: true, alpha: true })
  renderer.toneMapping = ACESFilmicToneMapping
  renderer.setSize(768, 768)
  const results = []
  try {
    for (const kind of [...itemKinds, ...seatKinds]) {
      const { model, materials, dispose } = template(kind)
      try {
        const { glb, manifest } = await writeGLB(model)
        const category =
          kind in supports
            ? 'support'
            : ['书', '折扇', '伞', '手提包', '玩偶', '握柄'].includes(kind)
              ? 'handheld'
              : 'weapon'
        const entry = {
          id: propIDs[kind],
          label: kind,
          category,
          mount: 'floor',
          manifest,
          materials,
          source: { ...source, site: 'platform', asset: '分镜预演 · ' + kind, url: '' },
        }
        results.push({ entry, blob: bytes(glb), thumbnail: renderModel(renderer, model, kind) })
      } finally {
        dispose()
      }
    }
  } finally {
    renderer.dispose()
  }
  return results
}

// Go projects stored quaternions to a stable rounded unit rotation.
function fixed(q: number[]) {
  for (let i = 0; i < 16; i++) {
    const next = canonicalQuaternion(q)
    if (next.every((v, j) => v === q[j])) return next
    q = next
  }
  throw Error('骨骼旋转规范化未收敛')
}
export async function poses() {
  const rig = await loadBody(female)
  await prepareStudio()
  const stage = new Studio(document.createElement('canvas'))
  const results = []
  // Retain the curated first screen, independent of account insertion dates.
  const front = [49, 50, 54, 51, 52, 55, 53, 33, 9, 18, 45, 27, 16, 43, 35, 21, 29, 37, 15]
  const ordered = [...front.map((i) => studies[i - 1]), ...studies.filter((_, i) => !front.includes(i + 1))]
  try {
    for (const study of ordered) {
      const { take, pose, errors, description, title, tags } = make(rig, study)
      if (errors.length || !validSupport(study, contacts(rig).min))
        throw Error(title + ' ' + errors.join(' '))
      for (const b of Object.values(pose.bones)) if (b.rotation) b.rotation = fixed(b.rotation)
      const entry = {
        id: study.id,
        label: title,
        category: 'cosplay',
        tags: [
          ...new Set([...tags, ...take.gear.map((g) => g.kind), ...(take.seat ? [take.seat.kind] : [])]),
        ],
        rig_kind: pose.rig_kind,
        leg_length_m: roundedKey([pose.leg_length_m!], true)[0],
        bones: pose.bones,
        source: { ...source, note: description },
      }
      await stage.capture(rig, take, true)
      results.push({ entry, guide: { ...take, pose: {} }, thumbnail: preview(stage.canvas) })
    }
  } finally {
    stage.dispose()
  }
  return results
}
