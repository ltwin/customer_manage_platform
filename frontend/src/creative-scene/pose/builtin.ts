import directory from '../builtinPoses.gen.json' with { type: 'json' }
import type { PoseSnapshot } from './library.ts'

export type BuiltinPoseSource = Readonly<{ author: string; license: string; note?: string }>

export type BuiltinPoseMeta = Readonly<{
  id: string
  label: string
  category: string
  tags?: readonly string[]
  source: BuiltinPoseSource
}>

export type BuiltinPose = BuiltinPoseMeta & Pick<PoseSnapshot, 'bones' | 'leg_length_m'> & { readonly rig_kind: 'humanoid' }

export const builtinPoseCategories: readonly Readonly<{ id: string; label: string }>[] = directory.categories

export const builtinPoses: readonly BuiltinPose[] = directory.poses.map((pose) => {
  if (pose.rig_kind !== 'humanoid') throw new Error(`内置姿态 ${pose.id} 必须使用标准人形骨骼`)
  return { ...pose, rig_kind: pose.rig_kind }
})

const byID = new Map(builtinPoses.map((pose) => [pose.id, pose]))
const categoryLabels = new Map(builtinPoseCategories.map(({ id, label }) => [id, label]))

export const builtinPose = (id: string): BuiltinPose | undefined => byID.get(id)

export function filterBuiltinPoses(q: string, category = ''): BuiltinPose[] {
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean)
  return builtinPoses.filter((pose) => {
    if (category && category !== pose.category) return false
    const text = [pose.label, pose.category, categoryLabels.get(pose.category), ...(pose.tags ?? []), pose.source.note].join('\n').toLowerCase()
    return words.every((word) => text.includes(word))
  })
}
