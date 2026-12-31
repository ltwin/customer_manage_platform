import { createContext, useContext, type ComponentType, type ReactNode } from 'react'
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
export type ResultProps = {
  studio?: boolean
  latest?: boolean
  succeeded?: boolean
  conversation?: string
  blocks: import('./agentBlocks.ts').AgentBlock[]
  canvas: Canvas
  readOnly: boolean
  running?: boolean
  sentAt?: string
  request?: import('../../api/schema').components['schemas']['CreativeAgentMessageBlock'][]
}
type Extension = {
  independentShots?: boolean
  shotPreview?: import('../../creative-scene/shots/useAlbum.ts').ShotPreviewer
  shareWorkingFrame?: boolean
  shareViewport?: boolean
  sceneCommands?: boolean
  tracking?: boolean
  Viewfinder?: ComponentType<import('../../creative-scene/SceneEditor.tsx').ViewfinderProps>
  ViewSession?: ComponentType<{ children: ReactNode }>
  pauseCoveredViewport?: boolean
  studioFixtures?: boolean
  Photography?: ComponentType<import('../../creative-scene/SceneEditor.tsx').PhotographyProps>
  openPose?: () => void
  searchSocial?: () => void
  inspiration?: boolean
  openProjects?:()=>void
  inspectScene?: (node: CanvasNode) => void
  Results?: ComponentType<ResultProps>
  editOnCanvas?: (node: CanvasNode) => void
  ReplyIssue?: ComponentType<{ canvas: string; run: string; code?: string; latest?: boolean }>
  Replies?: ComponentType<import('./replyTarget.ts').ReplyProps>
  Starters?: ComponentType<{ canvas: Canvas }>
  typeKey: string
  addMenu?: {
    label: string
    Icon: ComponentType<{ size?: number }>
    title: (canvas: Canvas) => string
  }
  collectImage?:(node:CanvasNode)=>void
  collectSelection?: () => void
  hideGeneration?: boolean
  DraftPreview?: ComponentType<{ node: CanvasNode }>
  preferredModel?: string
  compactActivity?: boolean
  foldActivity?: (blocks: ResultProps['blocks']) => string | undefined
  replyDetails?: (blocks: ResultProps['blocks']) => string | undefined
  preferredSkill?: string
  /** A review link may select a visible conversation when there is no pending draft. */
  preferredConversation?: string
  ShotAction?: ComponentType<import('../../creative-scene/SceneEditor.tsx').ShotActionProps>
  ModelPicker?: ComponentType<import('../../creative-scene/SceneEditor.tsx').ModelPickerProps>
  Card: ComponentType<{ node: CanvasNode }>
  Panel: ComponentType<DocumentHost>
  request?: {
    text: string
    skill: string
    submit?: boolean
    conversation?: string
    images?: CanvasNode[]
    scene?: import('./promptReferences.ts').SceneRefDraft
  }
  consume: () => void
}
// Optional document surface supplied by a separate entry point.
// Only background cards live in this scope. Full-screen editors and explicit
// preview/export requests must never wait for the canvas to be visible.
export const CanvasCards = createContext<'shown' | 'covered' | null>(null)
export const DocumentExtension = createContext<Extension | null>(null)
export const useDocumentExtension = () => useContext(DocumentExtension)
