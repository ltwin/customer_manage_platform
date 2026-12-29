import { createContext } from 'react'
import type { SceneDocument, Marker } from '../creative-scene/api.ts'

// One explicit return to the parent canvas, never persisted as a workflow.
export type ReturnShot = { doc: SceneDocument; marker: Marker; action: 'collect' | 'render' | 'assist' }
export const PhotoReturn = createContext<{
  launchAsset?: (
    id: string,
    key: string,
    host: import('../creative-canvas/editor/documentExtension.ts').DocumentHost,
  ) => void
  value?: ReturnShot
  send: (next?: ReturnShot) => void
}>({ send: () => {} })
