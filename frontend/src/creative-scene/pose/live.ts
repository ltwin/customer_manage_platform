import { createStore } from 'zustand/vanilla'
import type { SceneObject } from '../api.ts'

// What a bone edit shows while it runs (design「编辑器状态」「实时姿态」): one
// instance's bones at the values the R or G in progress gives them, drawn
// over its pose until the edit is confirmed (one scene edit) or cancelled.

type Pose = NonNullable<SceneObject['pose']>

export type LivePose = { owner: string; objectID: string; pose: Pose }

export const livePose = createStore<LivePose | null>(() => null)

export function setLivePose(owner: string, objectID: string, pose: Pose): void {
  livePose.setState({ owner, objectID, pose }, true)
}

export function clearLivePose(owner: string): void {
  if (livePose.getState()?.owner === owner) livePose.setState(null, true)
}

/** pose with the live values of objectID over it, by bone and field; pose itself when none. */
export function withLive(pose: Pose | undefined, objectID: string | undefined, live: LivePose | null): Pose | undefined {
  if (!live || !objectID || live.objectID !== objectID) return pose
  const out: Pose = { ...pose }
  for (const [key, b] of Object.entries(live.pose)) out[key] = { ...out[key], ...b }
  return out
}
