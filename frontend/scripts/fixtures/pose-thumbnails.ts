import { setAuthenticated } from '../../src/auth/session.ts'
import { renderPoseThumbnailCanvas } from '../../src/creative-scene/library/poseThumbnail.ts'
import { modelCache } from '../../src/creative-scene/models/cache.ts'
import { builtinModel } from '../../src/creative-scene/models/catalog.ts'
import { builtinKey } from '../../src/creative-scene/models/key.ts'
import { builtinPose } from '../../src/creative-scene/pose/builtin.ts'
import { computePosePatch } from '../../src/creative-scene/pose/library.ts'
import { mergePose } from '../../src/creative-scene/pose/stored.ts'
import { posableOf } from '../../src/creative-scene/rig/pose.ts'

setAuthenticated({ access_token: 'fixture', token_type: 'Bearer', expires_in: 600 }, {
  id: 'pose-thumbnail-account', email: 'pose-thumbnails@example.invalid', created_at: '2026-01-01T00:00:00Z', timezone: 'Asia/Shanghai',
})

async function renderBuiltinPose(id: string, modelID: string): Promise<string> {
  const pose = builtinPose(id)
  const model = builtinModel(modelID)
  if (!pose || !model) throw new Error('找不到指定的内置姿态或模型')
  const modelKey = builtinKey(modelID)
  const parts = await modelCache.load(modelKey, null)
  if (!parts.skeleton) throw new Error('指定模型没有可用于白模缩略图的骨架')
  const rig = posableOf(parts.skeleton.template, model.rig, model.manifest.skeleton)
  const result = computePosePatch(pose, { rig }, { t: 1 })
  if (result.noEffectReason) throw new Error(result.noEffectReason)
  const canvas = await renderPoseThumbnailCanvas({
    modelKey,
    parts,
    manifest: model.manifest,
    rig: model.rig,
    evaluatedPose: mergePose(undefined, result.patch),
    boneKeys: result.changedBones,
  })
  return canvas.toDataURL('image/webp', 0.9)
}

Object.assign(window, { renderBuiltinPose })
document.body.dataset.ready = '1'
