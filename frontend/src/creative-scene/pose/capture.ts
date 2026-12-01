import { extractPoseAsset, type PoseAssetSource, type PoseScope, type PoseTarget } from './library.ts'
import type { Pose } from './stored.ts'

export type PoseCapture = {
  name: string
  target: PoseTarget
  selectedBones: readonly string[]
  source: PoseAssetSource
  render(boneKeys?: readonly string[], evaluatedPoseOverride?: Pose): Promise<Blob>
}

export function capturePose(capture: PoseCapture, scope: PoseScope, includeHipsPosition?: boolean) {
  return extractPoseAsset(capture.target, {
    scope, includeHipsPosition, selectedBones: capture.selectedBones, source: capture.source,
  })
}

export function defaultPoseScope(capture: PoseCapture): PoseScope {
  if (capture.selectedBones.length) return 'selected'
  return capturePose(capture, 'modified') ? 'modified' : 'all'
}

export function defaultHips(capture: PoseCapture, scope: PoseScope) {
  if (!capture.target.rig?.prepared) return false
  if (scope === 'all') return true
  const position = capturePose(capture, scope, true)?.bones.hips?.position
  return !!position?.some((component) => component !== 0)
}
