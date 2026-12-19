import { Vector3 } from 'three'
import type { EvaluatedScene } from '../../../creative-scene/api.ts'
import { worldOf } from '../../../creative-scene/state/world.ts'
import { closestNb3AspectRatio, newCanvas } from '../../shotImages.ts'
import { isLit, castsFor, renderables, entryFor, type ElementImage, type Composition } from '../document.ts'
import { sceneLights } from '../light.ts'
import { elementGeometry } from '../geometry.ts'
import { readSilhouette, fitVolume } from './field.ts'
import { alignedNormal, rawPixels } from './normal.ts'
import { verifyTools, type Plan } from './contract.ts'
import type { Scope } from './tools.ts'

const round = (v: number) => +v.toFixed(3)
function preview(image: ElementImage) {
  const { pixels } = image
  const scale = Math.min(1, 640 / Math.max(pixels.width, pixels.height))
  const out = newCanvas(
    Math.max(1, Math.round(scale * pixels.width)),
    Math.max(1, Math.round(scale * pixels.height)),
  )
  const ctx = out.getContext('2d')!
  ctx.fillStyle = '#292d34'
  ctx.fillRect(0, 0, out.width, out.height)
  ctx.drawImage(pixels, 0, 0, out.width, out.height)
  return out.toDataURL('image/jpeg', 0.92)
}

// The UI and the provider must agree on aliases, even with hidden groups.
export function subjectScope(scene: EvaluatedScene, doc: Composition, ids: string[]) {
  const emitters = sceneLights(scene)
  const catchers = renderables(scene.objects).filter(
    (o) => entryFor(doc, o.id).flags.receive && !ids.includes(o.id),
  )
  const scope: Scope = {
    receivers: catchers.map((o, i) => ({ id: o.id, name: o.name, alias: 'r' + (i + 1) })),
    subjects: ids.map((id, i) => {
      const entry = doc.entries[id],
        o = scene.objects.find((o) => o.id === id)
      if (!entry?.image || !o) throw Error('请先选择图像元素')
      return { id, name: o.name, alias: 's' + (i + 1), entry }
    }),
    lights: emitters.map((l, i) => ({ id: l.id, name: l.name, alias: 'l' + (i + 1) })),
  }
  return { scope, emitters, catchers }
}

// No object ids, filenames, untouched plate pixels, reference sheets, masks
// of other subjects or history leave the document. Aliases are request-local.
export function inspectSubjects(scene: EvaluatedScene, doc: Composition, ids: string[]) {
  const { scope, emitters, catchers } = subjectScope(scene, doc, ids)
  const world = worldOf(scene.objects)
  const context = {
    receivers: catchers.map((o, i) => ({
      id: 'r' + (i + 1),
      kind: o.primitive?.builtin ?? o.kind,
      visible: entryFor(doc, o.id).flags.visible,
    })),
    subjects: scope.subjects.map(({ id, alias, entry: e }) => {
      const image = e.image!,
        s = e.subject,
        o = scene.objects.find((o) => o.id === id)!
      const f = readSilhouette(image.pixels),
        m = world(id)
      const card = elementGeometry(o, image)
      card.computeBoundingBox()
      const center = card.boundingBox!.getCenter(new Vector3()).applyMatrix4(m)
      card.dispose()
      const local = m.clone().invert()
      return {
        id: alias,
        placement: image.aligned ? 'plate' : 'free',
        aspect: round(image.pixels.width / image.pixels.height),
        solidRatio: round(f.coverage),
        estimatedDepth: fitVolume(f).depth,
        flags: e.flags,
        shape: s?.shape,
        muted: s?.muted ?? false,
        skipReceivers: scope.receivers?.filter((r) => s?.skipReceivers?.includes(r.id)).map((r) => r.alias),
        shadow: s?.proxyMode ?? 'linked-or-card',
        normal: s?.normal ?? 'flat',
        hasMap: !!s?.map,
        gain: s?.gain ?? 1,
        relief: s?.relief ?? 1,
        flipX: !!s?.flipX,
        flipY: !!s?.flipY,
        lights: emitters.map((l, i) => {
          const axis = l.spec.type === 'directional' ? l.axis.clone() : l.at.clone().sub(center)
          const d = Math.max(0.01, axis.length(), l.size)
          const spec = l.spec
          const cos = axis.clone().normalize().dot(l.axis)
          let energy = spec.intensity
          if (spec.type !== 'directional') {
            energy /= Math.pow(d, spec.decay)
            if (spec.distance > 0) energy *= Math.pow(Math.max(0, 1 - (d / spec.distance) ** 4), 2)
            if (spec.type === 'spot' && cos <= Math.cos(spec.angle)) energy = 0
            if (spec.type === 'area') energy *= Math.max(0, cos) * spec.width * spec.height
          }
          return {
            id: scope.lights[i].alias,
            direction: axis.transformDirection(local).toArray().map(round),
            energy: round(energy),
            lit: isLit(e, l.id),
            cast: castsFor(e, l.id),
            weight: s?.weights?.[l.id] ?? 1,
          }
        }),
      }
    }),
    lights: emitters.map(({ spec }, i) => ({
      id: scope.lights[i].alias,
      type: spec.type,
      color: spec.color,
      intensity: spec.intensity,
      shadows: spec.cast_shadow,
    })),
  }
  return { scope, context, images: scope.subjects.map((s) => preview(s.entry.image!)) }
}

export type SubjectReport = ReturnType<typeof inspectSubjects>
export async function planSubjects(
  { scope, context, images }: SubjectReport,
  request: string,
  signal: AbortSignal,
): Promise<Plan> {
  const r = await fetch('/__cg-demo/subject/plan', {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ images, context, request, confirm: true }),
  })
  const reply = await r.json()
  if (!r.ok) throw Error(typeof reply?.error === 'string' ? reply.error : '助手未返回有效的建议')
  return {
    tools: verifyTools(
      reply.tools,
      scope.subjects.map((s) => s.alias),
      scope.lights.map((l) => l.alias),
      scope.receivers?.map((r) => r.alias),
    ),
    note: typeof reply.note === 'string' ? reply.note : '',
  }
}

// Choose an exact supported ratio. Pad instead of stretching a custom crop.
// Keep the rectangle so 1K provider variants can be resampled back to the UVs.
export function normalRequest(image: ElementImage) {
  const { pixels } = image
  const aspectRatio = closestNb3AspectRatio(pixels.width, pixels.height)
  const [ax, ay] = aspectRatio.split(':').map(Number)
  const factor = Math.floor(1024 / Math.max(ax, ay))
  const w = ax * factor,
    h = ay * factor
  const scale = Math.min((w * 0.955) / pixels.width, (h * 0.955) / pixels.height)
  const width = Math.max(1, Math.round(pixels.width * scale)),
    height = Math.max(1, Math.round(pixels.height * scale))
  const x = Math.floor((w - width) / 2),
    y = Math.floor((h - height) / 2)
  const base = newCanvas(w, h),
    mask = newCanvas(w, h)
  const ctx = base.getContext('2d', { willReadFrequently: true })!
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(pixels, x, y, width, height)
  const data = ctx.getImageData(0, 0, w, h)
  let white = 0
  for (let i = 0; i < data.data.length; i += 4) {
    const v = data.data[i + 3] > 22 ? 255 : 0
    if (v) white++
    data.data[i] = data.data[i + 1] = data.data[i + 2] = v
    data.data[i + 3] = 255
  }
  if (!white) throw Error('蒙版太薄，请检查主体')
  mask.getContext('2d')!.putImageData(data, 0, 0)
  ctx.globalCompositeOperation = 'destination-over'
  ctx.fillStyle = '#8080ff'
  ctx.fillRect(0, 0, w, h)
  return {
    crop: { x: x / w, y: y / h, width: width / w, height: height / h },
    input: {
      modelId: 'nano-banana-3',
      purpose: 'subject-normal',
      requestId: crypto.randomUUID(),
      count: 1,
      resolution: '1k',
      aspectRatio,
      baseImageDataUrl: base.toDataURL(),
      maskImageDataUrl: mask.toDataURL(),
    },
  }
}
export type NormalRequest = ReturnType<typeof normalRequest>

export async function normalCandidate(image: ElementImage, request: NormalRequest, blob: Blob) {
  const source = await rawPixels(blob)
  const { crop, input } = request
  const [ax, ay] = input.aspectRatio.split(':').map(Number)
  if (Math.abs(Math.log((source.width * ay) / (source.height * ax))) > 0.04)
    throw Error('返回的法线画幅不符，未应用到主体')
  const w = Math.max(1, Math.round(source.width * crop.width))
  const h = Math.max(1, Math.round((w * image.pixels.height) / image.pixels.width))
  const raw = newCanvas(w, h)
  const ctx = raw.getContext('2d')!
  ctx.drawImage(
    source,
    source.width * crop.x,
    source.height * crop.y,
    source.width * crop.width,
    source.height * crop.height,
    0,
    0,
    w,
    h,
  )
  // Even if the provider drifts, neither the source alpha nor the on-screen
  // silhouette is taken from a generated image.
  ctx.globalCompositeOperation = 'destination-in'
  ctx.drawImage(image.pixels, 0, 0, w, h)
  return alignedNormal(
    image,
    raw,
    'nb3',
    'NB3 · 1K · ' + (blob.type === 'image/jpeg' ? 'JPEG' : blob.type.split('/')[1].toUpperCase()),
  )
}
