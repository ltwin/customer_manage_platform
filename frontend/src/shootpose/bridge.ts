import { MathUtils, Vector3 } from 'three'
import { currentAccount, type CanvasNode, type Asset } from '../creative-canvas/editor/api.ts'
import { commandScene, readScene } from '../creative-scene/api.ts'
import { evaluateAt } from '../creative-scene/timeline/evaluate.ts'
import { snapshot } from '../shootdemo/data.ts'
import { add, fetchCanvas, prepareAdd } from '../shootexpo/data.ts'
import { type Origin } from './assets.ts'
import { worldOf } from '../creative-scene/state/world.ts'
import { bindingProblem } from '../creative-scene/rig/attachmentRuntime.ts'
import { shownIn } from '../creative-scene/objects/shadowBudget.ts'
import { female, male } from './body.ts'
import { blankTake, relativeLens, lensOf } from './frame.ts'
import { label, placement, type Layout } from './layout.ts'
export { nativeLayout, studioObjects, label } from './layout.ts'

export const canvasPath = (id: string) => '/creative/canvases/' + id
export const posePath = (id: string) => canvasPath(id) + '/rehearse'
export const recent = () => localStorage.getItem('director.recent') ?? ''
const focus = (canvas: string, node: CanvasNode) => sessionStorage.setItem('v11.focus.' + canvas, node.id)

export async function toCanvas(canvas: string, a: Asset) {
  const [node] = await add(
    await fetchCanvas(canvas),
    [{ type: 'core.image', title: label(a.title), source: a.content_revision_id }],
    true,
  )
  focus(canvas, node)
}

export async function nativeFrame(source: Origin) {
  const d = await snapshot(source.document, source.revision, source.marker)
  if (d.revision !== source.revision) throw Error('原版场景不可用')
  const marker = d.scene.timeline.markers.find((m) => m.id === source.marker)
  if (!marker?.camera_object_id) throw Error('原版分镜无法定位')
  const frame = evaluateAt(d.scene, marker.frame)
  const problem = bindingProblem(frame)
  if (problem) throw Error(problem)
  const visible = shownIn(frame.objects)
  const cam = frame.objects.find((o) => o.id === marker.camera_object_id)
  if (!cam?.camera) throw Error('原版机位不可用')
  const actors = frame.objects.filter(
    (o) =>
      visible(o.id) &&
      o.kind === 'model_instance' &&
      (o.model?.builtin === female || o.model?.builtin === male),
  )
  const actor = actors.length === 1 ? actors[0] : undefined
  const preview = blankTake()
  if (actor?.model?.builtin === male) preview.body = male
  preview.pose = actor?.pose ?? {}
  const borrowed = relativeLens(frame.objects, cam, actor)
  preview.lens = borrowed ?? lensOf(cam)
  const lamps = frame.objects.filter((o) => visible(o.id) && o.light)
  const [key, rim] = lamps
  const world = worldOf(frame.objects)
  const directionOf = (id: string) => new Vector3(0, 0, 1).transformDirection(world(id))
  let studioLights = false
  if (lamps.length === 2 && key.light?.type === 'directional' && rim.light?.type === 'directional') {
    const direction = directionOf(key.id)
    const secondary = directionOf(rim.id)
    const delta = Math.atan2(direction.x, direction.z) + MathUtils.degToRad(178)
    studioLights =
      Math.abs(secondary.y - Math.sin(MathUtils.degToRad(25))) < 0.001 &&
      Math.cos(Math.atan2(secondary.x, secondary.z) - delta) > 0.999
    preview.light = {
      azimuth: MathUtils.radToDeg(Math.atan2(direction.x, direction.z)),
      height: MathUtils.radToDeg(Math.asin(direction.y)),
      intensity: key.light?.intensity ?? 0,
      fill: frame.environment.ambient.intensity,
      rim: rim.light?.intensity ?? 0,
    }
  }
  return {
    d,
    frame,
    frameNumber: marker.frame,
    cam,
    actor,
    preview,
    canBorrowLens: !!borrowed,
    studioLights,
  }
}
export type SourceFrame = Awaited<ReturnType<typeof nativeFrame>>

export function createScene(canvasID: string, name: string, layout: Layout) {
  // Keep the new node and command identity for an explicit retry; after a
  // timeout the server can replay the same request without a second take.
  let create: ReturnType<typeof prepareAdd> | undefined
  let node: CanvasNode | undefined
  let payload: ReturnType<typeof placement> | undefined
  const account = currentAccount(),
    op = crypto.randomUUID(),
    time = new Date().toISOString()
  return async () => {
    if (!account || account !== currentAccount()) throw Error('请重新打开演示')
    if (!node) {
      create ??= prepareAdd(
        await fetchCanvas(canvasID),
        [{ type: 'core.scene', title: label(name) }],
        'series',
      )
      ;[node] = await create()
    }
    const id = node.data.document_id!
    if (!payload) payload = placement(await readScene(id), name, layout)
    await commandScene(account, id, op, time, payload)
    focus(canvasID, node)
    return node
  }
}
