import { createContext, type ComponentType } from 'react'
import type { SceneRefDraft } from '../creative-canvas/editor/promptReferences.ts'
import type { DocumentHost } from '../creative-canvas/editor/documentExtension.ts'
import type { CanvasNode } from '../creative-canvas/editor/api.ts'
import type { Frame } from './data.ts'
import type { ShotActionProps } from '../creative-scene/SceneEditor.tsx'

export type CollectProps = {
  name: string
  documentID?: string
  revision?: string
  markerID?: string
  shot?:import('../creative-scene/shots/address.ts').ShotRef
  image?: string
  node?: { canvas: string; id: string; revision: string }
  lit?: boolean
  disabled?: boolean
}
export type AdoptProps = { host: DocumentHost; immediate?: () => void } & (
  { frame: Frame; image?: never } | { image: CanvasNode; frame?: never }
)
export type StudioTools = {
  PlanEditor?: ComponentType<DocumentHost>
  Launcher?: ComponentType<DocumentHost>
  Adopt: ComponentType<AdoptProps>
  SceneAction: ComponentType<ShotActionProps>
  Collect: ComponentType<CollectProps>
  Rehearse: ComponentType<{ canvas: string }>
}
export const Ask = createContext<
  (
    text: string,
    images?: CanvasNode[],
    skill?: string,
    scene?: SceneRefDraft,
    submit?: boolean,
    conversation?: string,
  ) => void
>(() => {})
export const Tools = createContext<StudioTools | null>(null)
