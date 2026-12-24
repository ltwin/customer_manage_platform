import { createContext, useContext, type ComponentType } from 'react'
import type { Canvas, CanvasNode } from './api.ts'

export type DocumentEntry = { id: string; nodeID: string; typeKey: string; libraryOpen: boolean }
export type DocumentHost = {
  selection: string[]
  refresh: (ids?: string[]) => void
  focus?: (ids: string[], fit?: boolean) => void
  canvas: Canvas
  active: DocumentEntry | null
  open: (node: CanvasNode, marker?: string) => void
  close: () => void
  agentOpen: boolean
  setAgent: (open: boolean) => void
  agentState?: 'run' | 'wait'
}
type Extension = {
  typeKey: string
  collectSelection?: () => void
  hideGeneration?: boolean
  preferredModel?: string
  ShotAction?: ComponentType<import('../../creative-scene/SceneEditor.tsx').ShotActionProps>
  ModelPicker?: ComponentType<import('../../creative-scene/SceneEditor.tsx').ModelPickerProps>
  Card: ComponentType<{ node: CanvasNode }>
  Panel: ComponentType<DocumentHost>
  request?: { text: string; skill: string; images?: CanvasNode[] }
  consume: () => void
}
// Optional document surface supplied by a separate entry point.
export const DocumentExtension = createContext<Extension | null>(null)
export const useDocumentExtension = () => useContext(DocumentExtension)
