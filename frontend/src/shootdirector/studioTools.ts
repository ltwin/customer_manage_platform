import { createContext, type ComponentType } from 'react'
import type { DocumentHost } from '../creative-canvas/editor/documentExtension.ts'
import type { CanvasNode } from '../creative-canvas/editor/api.ts'
import type { Frame } from './data.ts'
import type { ShotActionProps } from '../creative-scene/SceneEditor.tsx'

export type CollectProps = {
  name: string
  documentID?: string
  revision?: string
  markerID?: string
  image?: string
  node?: { canvas: string; id: string; revision: string }
  lit?: boolean
  disabled?: boolean
}
export type AdoptProps = { host: DocumentHost; immediate?: () => void } & (
  { frame: Frame; image?: never } | { image: CanvasNode; frame?: never }
)
export type StudioTools = {
  Adopt: ComponentType<AdoptProps>
  SceneAction: ComponentType<ShotActionProps>
  Collect: ComponentType<CollectProps>
  Rehearse: ComponentType<{ canvas: string }>
}
export const Tools = createContext<StudioTools | null>(null)
