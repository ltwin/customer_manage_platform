import { createContext, useContext, useLayoutEffect, type RefObject } from 'react'
import type { DocumentHost } from '../creative-canvas/editor/documentExtension.ts'
import type { CanvasNode } from '../creative-canvas/editor/api.ts'
import type { Research } from './study.ts'
import type { Frame } from '../shootdirector/data.ts'
import type { TakeAction, Take } from './takes.ts'
import type { Conditions, Task } from '../shootdirector/briefing.ts'

export type Room = {
  host: DocumentHost
  collectImage?: (node: CanvasNode) => void
  projects?: () => void
  camera?: (request: import('../shootcamera/Camera.tsx').CameraRequest) => void
  inspect?: (node: CanvasNode, marker?: string) => void
  conditions?: Conditions
  follow: (text: string, skill: string, submit: boolean, images?: CanvasNode[], conversation?: string) => void
  history: (node: string) => void
  roleReady: (node: CanvasNode, r: Research) => void
  offer: (conditions: Conditions, at: number) => void
  study: (research?: Research, linkedFrom?: string) => void
  useStudy: (research: Research) => void
  choose: (node: string, task: 'compose' | 'idea' | 'scout' | 'render') => void
  work: (action: TakeAction, frame: Frame, take: Take, note: string, script?: string) => void
  brief: (intent?: Task, card?: string, instruction?: string) => void
}
export const RoomContext = createContext<RefObject<Room | null>>({ current: null })
export function useRoomBridge(active: boolean, room: Room) {
  const ref = useContext(RoomContext)
  useLayoutEffect(() => {
    if (!active) return
    ref.current = room
    return () => {
      if (ref.current === room) ref.current = null
    }
  })
}
