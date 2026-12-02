import type { components } from '../../api/schema'
import type { BuiltinPose } from '../../creative-scene/pose/builtin.ts'
import type { Asset } from '../editor/api.ts'

type PoseBrief = components['schemas']['CreativePoseBrief']
type Region = PoseBrief['regions'][number]

const regionLabels: Record<Region, string> = {
  torso: '躯干',
  arms: '双臂',
  legs: '双腿',
  head: '头颈',
  fingers: '手指',
}

function regionOf(key: string): Region {
  if (/^(neck|head|leftEye|rightEye|jaw)$/.test(key)) return 'head'
  if (/^(left|right)(Thumb|Index|Middle|Ring|Little)/.test(key)) return 'fingers'
  if (/(Leg|Foot|Toes)$/.test(key)) return 'legs'
  if (/(Shoulder|Arm|Hand)$/.test(key)) return 'arms'
  return 'torso'
}

function briefRows(pose: Omit<PoseBrief, 'has_fingers' | 'source'>): [string, string | number][] {
  const rows: [string, string | number][] = [
    ['骨架种类', pose.rig_kind === 'humanoid' ? '标准人形' : '非人形骨架'],
  ]
  if (pose.skeleton_fingerprint) rows.push(['骨架指纹', pose.skeleton_fingerprint])
  rows.push(
    ['收录骨骼', pose.bone_count],
    ['涉及部位', pose.regions.map((region) => regionLabels[region]).join('、') || '按骨架关节收录'],
    ['骨盆位移', pose.has_hips_position ? '包含' : '未收录'],
  )
  return rows
}

export function assetPoseRows(asset: Asset) {
  if (asset.kind !== 'pose') return []
  const payload = asset.content?.payload
  const pose = payload && 'pose' in payload ? payload.pose : undefined
  const brief = asset.pose ?? (pose && {
    ...pose,
    bone_count: Object.keys(pose.bones).length,
    regions: pose.rig_kind === 'humanoid' ? [...new Set(Object.keys(pose.bones).map(regionOf))] : [],
    has_hips_position: !!pose.bones.hips?.position,
  })
  if (!brief) return []
  const source = brief.source
  const rows = briefRows(brief)
  const model = source?.model_name ?? source?.builtin_model_id ?? source?.model_revision_id
  if (model) rows.push(['来源模型', model])
  if (source?.document_id) rows.push(['来源场景', source.document_id])
  if (source?.object_id) rows.push(['场景物件', source.object_id])
  if (source?.revision !== undefined) rows.push(['场景版本', source.revision])
  if (source?.frame !== undefined) rows.push(['分镜帧', source.frame])
  return rows
}

export function builtinPoseRows(pose: BuiltinPose): [string, string | number][] {
  const keys = Object.keys(pose.bones)
  const regions = new Set(keys.map(regionOf))
  const rows = briefRows({
    rig_kind: pose.rig_kind,
    bone_count: keys.length,
    regions: (Object.keys(regionLabels) as Region[]).filter((region) => regions.has(region)),
    has_hips_position: !!pose.bones.hips?.position,
  })
  rows.push(['作者', pose.source.author], ['许可', pose.source.license])
  if (pose.source.note) rows.push(['说明', pose.source.note])
  return rows
}
