import type { components } from '../../api/schema'

export type Shot = components['schemas']['CreativeSceneShot']
export type ShotRef = components['schemas']['CreativeSceneShotRef']
export type Catalog = components['schemas']['CreativeSceneCatalog']
export type ShotChange = components['schemas']['CreativeSceneShotPayload']
export type ShotResult = components['schemas']['CreativeSceneShotResult']
export type Frame = components['schemas']['CreativeSceneShotFrame']
export type ViewCamera = NonNullable<ShotChange['view_camera']>
export type Target = { id: string; generation: number }

const validShot = /^cshot_[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/

// This key only addresses a local transport and view. The document sent to
// the canvas and the assistant retains its original stable ID.
export function sceneKey(id: string, shot?: Target) {
  if (!id || id.includes('~')) throw Error('无效场景')
  if (!shot) return id
  if (!validShot.test(shot.id) || !Number.isSafeInteger(shot.generation) || shot.generation < 1)
    throw Error('分镜已失效，请刷新目录')
  return `${id}~${shot.id}~${shot.generation}`
}
export function address(key: string) {
  const [id, shot, epoch, ...rest] = key.split('~')
  const target = shot !== undefined ? { id: shot, generation: Number(epoch) } : undefined
  if (rest.length || sceneKey(id, target) !== key) throw Error('无法确认当前分镜')
  const root = '/documents/' + encodeURIComponent(id)
  const path = target ? root + '/scene-shots/' + target.id : root
  return {
    id,
    target,
    path,
    command: path + '/commands' + (target ? '?generation=' + target.generation : ''),
  }
}
export const refOf = (s: Shot): ShotRef => ({ shot_id: s.id, revision: s.revision, generation: s.generation })
export function fromDocument(d: components['schemas']['CreativeSceneDocument']): ShotRef {
  if (d.shot_id === undefined && d.generation === undefined) return { shot_id: 'main', revision: d.revision }
  sceneKey(d.id, { id: d.shot_id ?? '', generation: d.generation ?? 0 })
  return { shot_id: d.shot_id!, revision: d.revision, generation: d.generation }
}

export function assertTarget(key: string, d: components['schemas']['CreativeSceneDocument']) {
  const { id, target } = address(key)
  if (id !== d.id || d.shot_id !== target?.id || d.generation !== target?.generation)
    throw Error('当前编辑对象已变化，请重新打开分镜')
}
