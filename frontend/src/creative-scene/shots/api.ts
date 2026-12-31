import type { components } from '../../api/schema'
import { currentAccount, read, send } from '../../creative-canvas/editor/api.ts'
import { getAuthSnapshot } from '../../auth/session.ts'
import type { SceneDocument } from '../api.ts'
import { address, sceneKey, type Catalog, type ShotChange, type ShotResult, type Target } from './address.ts'

export function listShots(id: string, signal?: AbortSignal) {
  return read<Catalog>(address(sceneKey(id)).path + '/scene-shots', signal)
}
export async function shotVersion(id: string, shot: Target, revision: string, signal?: AbortSignal) {
  const key = sceneKey(id, shot)
  const d = await read<SceneDocument>(address(key).path + '?revision=' + encodeURIComponent(revision), signal)
  if (d.id !== id || d.shot_id !== shot.id || d.revision !== revision) throw Error('取景版本已经失效')
  return d
}
export async function shotPreview(id: string, shot: Target, revision: string, signal?: AbortSignal) {
  return (
    await read<components['schemas']['CreativeSceneShotPreview']>(
      address(sceneKey(id, shot)).path + '/revisions/' + encodeURIComponent(revision) + '/preview',
      signal,
    )
  ).preview
}

// A retry repeats exactly the same receipt identity, even after a lost reply.
export function shotOperation(id: string, payload: ShotChange) {
  const op = crypto.randomUUID()
  const account = currentAccount()
  const epoch = getAuthSnapshot().sessionEpoch
  const path = address(sceneKey(id)).path + '/scene-shots'
  const body = JSON.stringify({ operation_id: op, client_created_at: new Date().toISOString(), payload })
  return (signal?: AbortSignal) => {
    if (!account || epoch !== getAuthSnapshot().sessionEpoch) throw Error('登录已变化，请重新打开场景')
    return send<ShotResult>(account, path, body, op, signal)
  }
}
