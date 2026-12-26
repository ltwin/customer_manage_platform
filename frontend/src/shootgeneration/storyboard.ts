import type { Canvas, CanvasNode } from '../creative-canvas/editor/api.ts'
import { readScene } from '../creative-scene/api.ts'
import { atMarker } from '../shootdemo/data.ts'
import { readProof, verifiedProof, type Frame, type Proof } from '../shootdirector/data.ts'
import { fetchCanvas } from '../shootexpo/data.ts'
import type { Choice } from '../shootroom/looks.ts'
import { lightStatus } from '../shootstudio/light.ts'
import { inWardrobe } from '../shootstudio/wardrobe.ts'
import type { Target } from './approval.ts'
import type { Offer } from './parameters.ts'

type Shot = NonNullable<Offer['shot']>

export function targetOn(node: CanvasNode): Shot | undefined {
  const x = node.data.config.shoot_frame
  if (!x || typeof x !== 'object' || !('document' in x) || !('marker' in x) || !('revision' in x)) return
  if (typeof x.document === 'string' && typeof x.marker === 'string' && typeof x.revision === 'string')
    return { document: x.document, marker: x.marker, revision: x.revision }
}

export function sameShot(a: Shot | undefined, b: Shot | undefined) {
  return !!a && !!b && a.document === b.document && a.revision === b.revision && a.marker === b.marker
}

export const frameChoiceKey = (id: string, x: Shot) =>
  ['shoot16-look', id, x.document, x.marker, x.revision].join('/')
export const requestedLook = (id: string, x: Shot) => {
  try {
    return sessionStorage.getItem(frameChoiceKey(id, x)) ?? undefined
  } catch {
    return
  }
}
export function rememberLook(canvas: string, f: Frame, choice: string) {
  const shot = { document: f.doc.id, marker: f.marker.id, revision: f.doc.revision }
  try {
    sessionStorage.setItem(frameChoiceKey(canvas, shot), choice)
  } catch {
    /* Optional preselection. */
  }
}

export function defaultLook(choices: Choice[], changed: boolean) {
  if (changed || new Set(choices.map((x) => x.node.id)).size !== 1) return ''
  return (choices.find((x) => x.view.view === 'turnaround') ?? choices[0])?.key ?? ''
}

export function proofTarget(p: Proof): Shot {
  return { document: p.scene, marker: p.marker, revision: p.revision }
}

export async function loadFrame(canvas: Canvas, target: Shot): Promise<Frame> {
  const node = canvas.nodes.find(
    (n) => n.metadata.type_key === 'core.scene' && n.data.document_id === target.document,
  )
  if (!node) throw Error('原场景已移除，请重新选择分镜。')
  const doc = await readScene(target.document)
  const marker = doc.scene.timeline.markers.find((m) => m.id === target.marker)
  if (doc.revision !== target.revision || !marker) throw Error('原分镜已更新，请在选片台核对新版。')
  return { doc, marker, node }
}

export function assertProof(node: CanvasNode, p: Proof, target?: Shot) {
  const shot = targetOn(node)
  if (
    !verifiedProof(node, p)?.scene ||
    !lightStatus(p.lighting).ready ||
    !p.aspect ||
    (target && !sameShot(target, proofTarget(p))) ||
    (shot && !sameShot(shot, proofTarget(p))) ||
    node.prompt?.parameters.aspect_ratio !== p.aspect
  )
    throw Error('分镜来源、试灯或画幅不一致，请重新固定预演图。')
}

export async function checkShot(t: Target) {
  const { canvas, node, offer } = t
  const [fresh, p] = await Promise.all([fetchCanvas(canvas.id), readProof(canvas.id, node.id)])
  if (!p) throw Error('尚未核对分镜来源。')
  assertProof(node, p, offer.shot)
  const { doc, marker } = await loadFrame(fresh, proofTarget(p))
  if (
    atMarker(doc, p.marker)?.camera.camera?.aspect !== p.aspect ||
    !(await inWardrobe(fresh, marker, p.reference, p.wardrobe))
  )
    throw Error('机位或造型已更新，请重新核对。')
}
