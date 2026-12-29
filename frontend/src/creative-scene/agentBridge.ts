import { createStore } from 'zustand/vanilla'

export type BridgeMarker = { id: string; name: string; frame: number; cameraID: string }

export type LocateChangeRequest = {
  documentID: string
  target: { kind: 'object'; objectID: string } | { kind: 'unit'; unit: string }
  level: 'L1' | 'L2' | 'L3'
  frame: number | null
  shotID?: string | null
  paths: readonly string[]
  bones: readonly string[]
  touchedMaterial?: boolean
  touchedData?: boolean
}

export type CompareRunRequest = { documentID: string; runID: string; beforeRevision: string }
export type AfterRestoreRequest = { documentID: string; runID: string; writtenRevisions: readonly string[] }

export type OpenSceneBridge = {
  instanceID: string
  documentID: string
  revision: string
  markers: readonly BridgeMarker[]
  compare: { runID: string; revision: string } | null
  compareLoading: string | null
  locate(req: LocateChangeRequest): void
  toggleCompare(req: CompareRunRequest): Promise<void> | void
  restoreWarning?: (units: readonly string[]) => string
  afterRestore(req: AfterRestoreRequest): void
}

export const sceneAgentBridge = createStore<OpenSceneBridge | null>(() => null)

export function setSceneAgentBridge(bridge: OpenSceneBridge): void {
  sceneAgentBridge.setState(bridge, true)
}

export function clearSceneAgentBridge(documentID: string, instanceID: string): void {
  const current = sceneAgentBridge.getState()
  if (current?.documentID === documentID && current.instanceID === instanceID)
    sceneAgentBridge.setState(null, true)
}

type StudioAccess = {
  documentID: string
  frame: number
  image: () => Promise<File>
  locate: (id: string) => void
  locateUnit: (unit: string) => void
  alert: (message: string) => void
}
let studio: StudioAccess | undefined
export function setStudioAccess(access: StudioAccess) {
  studio = access
  return () => {
    if (studio === access) studio = undefined
  }
}
export function studioFor(id: string) {
  return studio?.documentID === id ? studio : undefined
}
