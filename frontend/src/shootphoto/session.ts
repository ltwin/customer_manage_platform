import type { ContactSheet } from './ContactSheet.ts'
import { createContext, useContext } from 'react'
import type { Matrix4 } from 'three'
import type { EvaluatedScene, SceneObject } from '../creative-scene/api.ts'
import { lockedIn } from '../creative-scene/objects/shadowBudget.ts'
import { actorType } from './scene.ts'
import type { EditScene, Fixture } from './spatial.ts'
import type { Lens } from '../shootpose/frame.ts'
import type { Edit, Handle } from '../shootpose/adjust.ts'

export type Section = 'pose' | 'gear' | 'light' | 'camera' | 'prop'
export type Tile = { kind: 'model' | 'actor'; id: string } | { kind: 'fixture'; id: Fixture }
export type WorkspaceMemory = {
  orbit?: Lens
  shooting?: boolean
  equipment?: boolean
  grid?: boolean
  measure?: boolean
  composition?: boolean
  histogram?: boolean
  list?: boolean
  tab?: Section
  picked?: string
}
export type Station = EditScene & {
  memory: WorkspaceMemory
  scene: EvaluatedScene
  world: (id: string | null) => Matrix4
  current: SceneObject | undefined
  select: (id: string) => void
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
  if (lockedIn(s.scene.objects)(o.id) || o.bone_links?.length || o.primitive?.builtin === 'ground@1')
    return false
  if (o.id === s.b.actor.id || o.id === s.b.shot.camera_object_id) return true
  return !o.parent_id && (o.kind === 'model_instance' || o.kind === 'light' || o.kind === 'primitive')
}
export const isItem = (o: SceneObject) =>
  !!((o.model && !actorType(o)) || (o.primitive && o.primitive.builtin !== 'ground@1'))
