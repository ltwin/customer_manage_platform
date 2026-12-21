import type { PassReceipt } from './passGraph.ts'
import type { PreviousPass } from './delivery.ts'
import type { LightGroup } from './lightGroups.ts'
import { shownIn } from '../../creative-scene/objects/shadowBudget.ts'
import type { SceneObject } from '../../creative-scene/api.ts'
import type { Pt } from '../camera/match.ts'
import type { Area } from '../shot.ts'
import { DEMO_SCENE_OBJ } from '../demoIds.ts'
import type { Subject } from './subject/types.ts'

// The native scene is the sole owner of object identity, parentage, transforms,
// geometry, materials and lights. Only this shot knows the image references
// and how its render contributions are routed. Pixels never enter scene ops.
export type Source = {
  id: string
  title: string
  pixels: HTMLCanvasElement
  fromLayer?: string
  fromReference?: string
  layerVersion?: string
}
export type Registration = { local: Float32Array; width: number; height: number }
export type ElementImage = {
  label?: string
  source: Source
  mask?: HTMLCanvasElement
  pixels: HTMLCanvasElement
  bounds: Area
  // Native, object-local vertices of an image aligned to this shot. They follow
  // the object through transforms and reparenting, never a second position.
  registration?: Registration
  fitted?: Registration
  aligned?: boolean
  floating?: boolean
}
export type Flags = { visible: boolean; cast: boolean; receive: boolean; block: boolean }
export type Role = 'geometry' | 'surface' | 'element'
export type Entry = {
  flags: Flags
  role: Role
  image?: ElementImage
  // These channels belong to this instance, not the shared source photograph.
  subject?: Subject
  proxyFor?: string
  // An explicit scene reference keeps its original parent and can be detached.
  beforeLink?: Flags
  priorSource?: Subject['proxyMode']
  // An optional native child can move the fitted mesh independently. The
  // user's shape and source pixels remain on its owner, never on this link.
  fittedProxy?: { width: number; height: number; depth: number }
  // Per-object overrides. Unlisted lights keep their defaults, including new lights.
  geometryWeights?: Record<string, number>
  litBy?: Record<string, boolean>
  castsFor?: Record<string, boolean>
}
export type Stroke = { points: Pt[]; radius: number; erase: boolean; softness?: number; opacity?: number }
export type Split = 'combined' | 'light' | 'object' | 'group'
export type Composition = {
  groups?: LightGroup[]
  split?: Split
  entries: Record<string, Entry>
  strength: number
  tint: string
  protection: Stroke[]
  background: 'plate' | 'sky'
}
export type LayerPass = {
  receipt?: PassReceipt
  layerId?: string
  name: string
  blob: Blob
  shadow: boolean
  illumination?: boolean
  objectId?: string
  lightId?: string
  groupId?: string
  members?: string[]
  key: string
}
export type CompositeResult = {
  reissue?: { id: string; hide: boolean }
  // Optional acknowledgement from the native 2D transaction.
  settled?: (result: { ids: string[] } | { error: unknown }) => void
  sync?: {
    skipped: number
    skippedHidden?: number
    checked: number
    unchanged: { id: string; receipt: PassReceipt }[]
  }
  document: Composition
  layers: LayerPass[]
  replace: string[]
  revision?: string
  hideIds?: string[]
  onlyShadows: boolean
  onlyLights?: boolean
}
export type UpdateComparison = { before: string; after: string; result: CompositeResult }
export type CompositionBridge = {
  document?: Composition
  selection?: HTMLCanvasElement
  size?: { width: number; height: number }
  layers?: { id: string; name: string; version: string; visible: boolean }[]
  captureLayer?: (id: string) => Promise<string>
  focusId?: string
  replace: string[]
  inspect?: (report: import('./passGraph.ts').Inspection) => void
  // All active edges for inspection/sync. Only previous is eligible for re-export.
  tracked?: PreviousPass[]
  previous?: PreviousPass[]
  compare?: (result: CompositeResult) => Promise<UpdateComparison>
  review?: (comparison: UpdateComparison) => void
  refresh?: 'compare' | import('./passGraph.ts').SyncScope
  reissue?: { id: string; hide: boolean; done?: CompositeResult['settled']; signal?: AbortSignal } & (
    | { pass: PreviousPass; model?: never }
    | { pass?: never; model: import('../vfxTypes.ts').GeometrySource; shadow: boolean }
  )
  keepNative?: boolean
  focusPass?: string
  previousShadows?: number
  previousLights?: number
  revision?: string
  preview: boolean
  save: (next: Composition) => void
  commit: (result: CompositeResult) => void
}

export const normal: Flags = { visible: true, cast: true, receive: true, block: true }
export const disabled: Flags = { visible: false, cast: false, receive: false, block: false }
export const catcher: Flags = { ...disabled, receive: true }
export const caster: Flags = { ...disabled, cast: true }
export const blocker: Flags = { ...disabled, block: true }
export const asElement: Flags = { ...normal, receive: false }
export const labels = { visible: '入镜', cast: '投影', receive: '接影', block: '遮挡' } as const
const ordinary: Entry = { flags: normal, role: 'geometry' }
const excluded: Entry = { flags: disabled, role: 'geometry' }
export function createComposition(): Composition {
  return { entries: {}, protection: [], strength: 0.82, tint: '#151725', background: 'plate' }
}
export function entryFor(doc: Composition, id: string): Entry {
  return doc.entries[id] ?? (id === DEMO_SCENE_OBJ.standin ? excluded : ordinary)
}
export function entryName(entry: Entry) {
  const f = entry.flags
  if (!Object.values(f).some(Boolean)) return '停用'
  if (entry.fittedProxy) return '体积代理'
  if (!f.visible)
    return [f.cast ? '投影' : '', f.receive ? '接影' : '', f.block ? '遮挡' : ''].filter(Boolean).join(' · ')
  if (entry.image) return '图像'
  if (entry.role === 'surface') return '布景'
  return ''
}
export function isLit(entry: Entry, lightId: string) {
  return entry.litBy?.[lightId] ?? !entry.image
}
export function castsFor(entry: Entry, lightId: string) {
  return entry.flags.cast && entry.castsFor?.[lightId] !== false
}
export function effectiveObjects(objects: readonly SceneObject[]) {
  const shown = shownIn(objects)
  return objects.filter((o) => shown(o.id))
}
export function renderables(objects: readonly SceneObject[]) {
  return effectiveObjects(objects).filter((o) => o.kind === 'primitive' || o.kind === 'model_instance')
}
// A replacement shadow proxy suppresses its owner's card for that light only.
// Hiding / deleting it or disabling its shadow brings the source back.
export function shadowSet(surfaces: readonly { object: SceneObject; entry: Entry }[], lightId: string) {
  const ids = new Set<string>()
  const replaced = new Set<string>()
  const byId = new Map(surfaces.map((s) => [s.object.id, s.entry]))
  for (const { object: o, entry } of surfaces) {
    if (!castsFor(entry, lightId)) continue
    const s = entry.subject
    if (s?.proxyMode === 'mesh' && s.rig && !s.rig.parts.some((p) => p.enabled && p.cast !== false)) continue
    if (entry.proxyFor) {
      const owner = byId.get(entry.proxyFor)
      const mode = owner?.subject?.proxyMode ?? 'linked'
      if (!owner || !castsFor(owner, lightId) || mode !== (entry.fittedProxy ? 'volume' : 'linked')) continue
      replaced.add(entry.proxyFor)
    }
    ids.add(o.id)
  }
  for (const id of replaced) ids.delete(id)
  return ids
}
export function duplicateEntries(doc: Composition, mapping: Map<string, string>) {
  const entries = { ...doc.entries }
  const copyLinks = <T>(values?: Record<string, T>) => {
    if (!values) return
    const next = { ...values }
    for (const [from, to] of mapping) if (from in values) next[to] = values[from]
    return next
  }
  for (const [from, to] of mapping) {
    const e = doc.entries[from]
    if (!e) continue
    entries[to] = {
      ...e,
      flags: { ...e.flags },
      subject: e.subject
        ? {
            ...e.subject,
            weights: copyLinks(e.subject.weights),
            lampMasks: copyLinks(e.subject.lampMasks),
            skipReceivers: e.subject.skipReceivers?.map((id) => mapping.get(id) ?? id),
          }
        : undefined,
      proxyFor: e.proxyFor ? (mapping.get(e.proxyFor) ?? e.proxyFor) : undefined,
      geometryWeights: copyLinks(e.geometryWeights),
      litBy: copyLinks(e.litBy),
      castsFor: copyLinks(e.castsFor),
    }
  }
  const groups = doc.groups?.map((g) => ({
    ...g,
    lights: [...new Set(g.lights.flatMap((id) => (mapping.has(id) ? [id, mapping.get(id)!] : [id])))],
  }))
  return groups ? { ...doc, groups, entries } : { ...doc, entries }
}
export const appliesToImage = (o: SceneObject) => o.kind === 'primitive' || o.kind === 'model_instance'
export function sceneForGeometry<T extends { objects: SceneObject[] }>(scene: T, doc: Composition): T {
  // A clay/beauty capture may not accidentally draw a reference card as a
  // white rectangle or a depth-only wall as scenery. Keep parent transforms.
  const objects = scene.objects.map((o) => {
    const entry = entryFor(doc, o.id)
    if (!appliesToImage(o) || (!entry.image && !entry.fittedProxy && entry.flags.visible)) return o
    const { primitive: _, model: __, ...rest } = o
    return { ...rest, kind: 'group' as const }
  })
  return { ...scene, objects }
}
