import * as T from 'three'
import type { SceneObject } from '../../creative-scene/api.ts'
import type { SceneInputs } from './sceneKit.ts'
import { createCompositor, paintFrame, type ViewMode } from '../composition/renderer.ts'
import { type Inspection } from '../composition/proxy/fusion.ts'
import { activeRig, eyeFor, meshGeometry, withPart } from '../composition/proxy/geometry.ts'
import { replacePart } from '../composition/proxy/repair.ts'
import { candidateFor } from '../composition/proxy/requests.ts'
import { newCanvas } from '../shotImages.ts'

// One explicit preview grant can compare four synchronized channels. The
// selected view, solo and diagnostic overlays are never written to a layer.
export async function proof(p: SceneInputs, view: Inspection | 'proof', id: string, signal?: AbortSignal) {
  const { c } = p
  const comp = createCompositor()
  const options = { signal, native: c.native, layeredLight: true, side: view === 'proof' ? 512 : 1024 }
  if (id && !c.objects.some((o) => o.id === id && o.visible)) throw Error('此主体在镜头中已停用')
  try {
    if (view !== 'proof') {
      return comp.render(c.scene!, p.cameraId, c.doc, { ...options, diagnostic: { id, view } }).lines!
    }
    const frame = await comp.resolve(c.scene!, p.cameraId, c.doc, { ...options, models: p.models })
    const { width, height } = frame
    const chart = newCanvas(width * 2, height * 2),
      ctx = chart.getContext('2d')!
    const channel = (mode: ViewMode) => {
      const panel = newCanvas(width, height)
      paintFrame(
        panel.getContext('2d')!,
        frame,
        c.doc.background === 'plate' ? c.plate?.pixels : undefined,
        mode,
      )
      return panel
    }
    ctx.drawImage(channel('composite'), 0, 0)
    ctx.drawImage(
      comp.render(c.scene!, p.cameraId, c.doc, { ...options, diagnostic: { view: 'alignment', id } }).lines!,
      width,
      0,
    )
    ctx.drawImage(channel('lights'), 0, height)
    ctx.drawImage(channel('shadows'), width, height)
    return chart
  } finally {
    comp.dispose()
  }
}

// Fixed orthographic projections of the actual deformed geometry, no AI.
export function angles(p: SceneInputs, object: SceneObject) {
  const { c } = p,
    entry = c.doc.entries[object.id]
  if (!entry?.image) throw Error('请选择图像主体')
  const draft = c.proxies?.drafts[object.id]
  let rig = activeRig(entry)
  if (draft?.candidate) {
    const candidate = candidateFor(draft, entry, draft.candidate)
    const returned = draft.returnPart
    const preview =
      returned === undefined
        ? withPart(entry, candidate, eyeFor(c.objects, object.id, c.frame?.camera), true)
        : replacePart(entry, returned, candidate)
    const next = preview.subject!.rig!
    rig = { ...next, parts: [returned === undefined ? candidate : next.parts[returned]] }
  }
  if (!rig) throw Error('请先选择已启用的几何代理或候选')
  const mesh = meshGeometry(object, entry.image, rig)
  const box = mesh.boundingBox!
  const extent = box.getSize(new T.Vector3()).length() * 0.54
  if (!(extent > 0)) {
    mesh.dispose()
    throw Error('模型没有有效尺寸')
  }
  const out = newCanvas(1024, 1024)
  const renderer = new T.WebGLRenderer({ canvas: out, antialias: true, preserveDrawingBuffer: true })
  const material = new T.MeshNormalMaterial({ side: T.DoubleSide })
  try {
    const scene = new T.Scene(),
      shape = new T.Mesh(mesh, material)
    const ctr = box.getCenter(new T.Vector3())
    const camera = new T.OrthographicCamera(-extent, extent, extent, -extent, 0.0001, extent * 8)
    scene.add(shape)
    renderer.autoClear = false
    renderer.setClearColor(0x21272c)
    renderer.clear()
    for (let i = 0; i < 4; i++) {
      const angle = (-i * Math.PI) / 2
      camera.position
        .set(Math.sin(angle), 0, Math.cos(angle))
        .multiplyScalar(extent * 3)
        .add(ctr)
      camera.lookAt(ctr)
      renderer.setViewport((i % 2) * 512, i < 2 ? 512 : 0, 512, 512)
      renderer.render(scene, camera)
    }
    if (renderer.getContext().isContextLost()) throw Error('模型预览失败')
    const copy = newCanvas(1024, 1024)
    copy.getContext('2d')!.drawImage(out, 0, 0)
    return copy
  } finally {
    mesh.dispose()
    material.dispose()
    renderer.dispose()
    renderer.forceContextLoss()
  }
}
