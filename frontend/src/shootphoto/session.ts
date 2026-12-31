import type { Kit } from '../creative-scene/fixtures/catalog.ts'
import type { ContactSheet } from './ContactSheet.ts'
import { createContext, useContext } from 'react'
import { atFrame } from '../creative-scene/rig/relations.ts'
import { poseViewport, sharedStudio, commandStudio } from '../shootbinding/version.ts'
import { Vector3, type Matrix4 } from 'three'
import type { EvaluatedScene, SceneObject } from '../creative-scene/api.ts'
import { lockedIn } from '../creative-scene/objects/shadowBudget.ts'
import { actorType } from './scene.ts'
import type { EditScene, Fixture } from './spatial.ts'
import type { Lens, Take } from '../shootpose/frame.ts'
import type { Edit, Handle } from '../shootpose/adjust.ts'

import type { PhotographyProps } from '../creative-scene/SceneEditor.tsx'
import type { SceneOperation } from '../creative-scene/api.ts'
export type SetChange = { ops: SceneOperation[]; label: string; id?: string; tab?: Section; asset?: string }
export type Services = {
  commands?: PhotographyProps['commands']
  shelf: (tab: 'sets' | 'items' | 'materials' | 'modifiers') => void
  savePose: () => void
  shot: (copy: boolean) => void
  copyEquipment?: (o: SceneObject) => void
  library?: PhotographyProps['library']
  write: (change: SetChange) => void
}
export const ServiceContext = createContext<Services | null>(null)
export const useServices = () => useContext(ServiceContext)

export type Section = 'person' | 'pose' | 'gear' | 'light' | 'camera' | 'prop'
export type Tile = { kind: 'model' | 'actor'; id: string } | { kind: 'fixture'; id: Fixture; kit?: Kit }
export type WorkspaceMemory = {
  meter?: boolean
  meterView?: {
    key: string
    mode: import('./lightView.ts').LightView
    target: import('./useMeter.ts').MeterSettings
  }
  shelf?: import('./Shelf.tsx').ShelfName
  filters?: Record<string, { source: string; text: string; group: string; tag: string }>
  orbit?: Lens
  shooting?: boolean
  equipment?: boolean
  grid?: boolean
  measure?: boolean
  composition?: boolean
  histogram?: boolean
  list?: boolean
  tab?: Section
  depth?: boolean
  showRig?: boolean
  flipDepth?: boolean
  part?: string
  pins?: Record<string, import('./limbArc.ts').Pins>
  selection?: import('../creative-scene/input/selection.ts').Selection
  objectTool?: import('../creative-scene/state/sceneStore.ts').Tool
  viewport?: PhotographyProps['viewport']
  ortho?: boolean
  handle?: Handle
  character?: string
  picked?: string
}
export type Station = EditScene & {
  meter: ReturnType<typeof import('./useMeter.ts').useMeter>
  memory: WorkspaceMemory
  scene: EvaluatedScene
  world: (id: string | null) => Matrix4
  current: SceneObject | undefined
  select: (id: string, add?: boolean) => void
  part: string
  setPart: (bone: string) => void
  pins: import('./limbArc.ts').Pins
  pin: (end: import('./limbArc.ts').End, active: boolean) => void
  contact?: import('../creative-scene/rig/contactTransform.ts').ContactSettings
  pickingGrip?: string
  pickGrip: (id?: string) => void
  setContact: (v?: import('../creative-scene/rig/contactTransform.ts').ContactSettings) => void
  chooseSelection: (selection: import('../creative-scene/input/selection.ts').Selection) => void
  selection: import('../creative-scene/input/selection.ts').Selection
  poseDraft: (take: Take) => import('./scene.ts').Draft
  preview: (draft?: import('./scene.ts').Draft) => void
  confirm: (draft: import('./scene.ts').Draft, key: symbol) => void
  personTab: 'person' | 'pose'
  tab: Section
  open: (tab: Section) => void
  inspect: (id: string, tab: Section) => void
  solo: string
  isolate: (id: string) => void
  follow: boolean
  track: (state: boolean) => void
  message: (s: string) => void
  showLights: () => void
  showPeople: () => void
  remove: (o: SceneObject) => void
  focus: SceneObject
  view: Edit & { handle: Handle; setHandle: (h: Handle) => void; editJoints: boolean }
  toggle: () => void
  showPoses: () => void
  ready: boolean
  lockSize: boolean
  proof: ContactSheet
  fast: React.RefObject<HTMLCanvasElement | null>
}
export const StudioContext = createContext<Station | null>(null)
export function useStudio() {
  const studio = useContext(StudioContext)
  if (!studio) throw Error('请先打开摄影工作区')
  return studio
}
export const dropKey = 'application/x-studio-object'
export function canMove(s: Station, o: SceneObject) {
  const locked = lockedIn(s.scene.objects)
  if (locked(o.id) || o.primitive?.builtin === 'ground@1') return false
  const link = atFrame(o.bone_links, s.b.shot.frame)
  if (link && link.mode !== 'free' && (!poseViewport || (link.actor_id && locked(link.actor_id))))
    return false
  if (o.id === s.b.actor.id || o.id === s.b.shot.camera_object_id) return true
  if (commandStudio && (o.camera || o.kind==='volume')) return true
  if (poseViewport && o.parent_id) return true
  if (sharedStudio && o.light && o.parent_id) {
    // The local orientation of a light can be recovered unambiguously under
    // a rotated and uniformly scaled assembly. Leave sheared rigs to the DCC.
    const scale = new Vector3().setFromMatrixScale(s.world(o.parent_id))
    return Math.max(...scale.toArray()) - Math.min(...scale.toArray()) < 0.00001
  }
  return (
    !o.parent_id &&
    (o.kind === 'group' || o.kind === 'model_instance' || o.kind === 'light' || o.kind === 'primitive')
  )
}
export const isItem = (o: SceneObject) =>
  !!((o.model && !actorType(o)) || (o.primitive && o.primitive.builtin !== 'ground@1'))
