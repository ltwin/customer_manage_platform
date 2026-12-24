import { builtinPose, builtinPoses, type BuiltinPose } from '../creative-scene/pose/builtin.ts'
import { builtinModel } from '../creative-scene/models/catalog.ts'
import type { Asset } from '../creative-canvas/editor/api.ts'
import { bindingDemo } from '../shootbinding/version.ts'
import type { Base } from './frame.ts'
import { validTake } from './assets.ts'
import { female, male } from './body.ts'
import { itemKinds, propIDs, seatKinds } from './props.ts'
import guides from './guides.json' with { type: 'json' }

// Keep a real built-in ID instead of manufacturing an account asset or
// content revision. The original six poses have no bundled staging advice.
export const builtinCard = (entry: BuiltinPose) => ({
  builtin: entry,
  id: entry.id,
  title: entry.label,
  description: entry.source.note ?? '',
  unavailable: false,
})
export type Card = Asset | ReturnType<typeof builtinCard>
export const builtinPath = 'kind=pose&source=builtin-poses'
export const modelPath = 'source=builtin-models'
const stages: Readonly<Record<string, unknown>> = guides
export const hasGuide = (id: string) => Object.hasOwn(stages, id)
export function readBuiltin(entry: BuiltinPose): Base {
  const { rig_kind, leg_length_m, bones } = entry
  const guide = stages[entry.id]
  if (guide !== undefined && !validTake(guide)) throw Error('内置姿态的示范机位不可用')
  return {
    title: entry.label,
    description: entry.source.note ?? '',
    asset: {
      rig_kind,
      leg_length_m,
      bones: Object.fromEntries(
        Object.entries(bones).map(([key, b]) => [
          key,
          {
            ...(b?.rotation && { rotation: [...b.rotation] }),
            ...(b?.position && { position: [...b.position] }),
          },
        ]),
      ),
    },
    guide,
  }
}
export const firstPose =
  (bindingDemo && builtinPose('pose_cosplay_guard@1')) || builtinPoses.find((p) => p.category === 'cosplay')
export function poseCard(id: string) {
  const entry = builtinPose(id)
  return entry && builtinCard(entry)
}

export function accessory(id: string) {
  const model = builtinModel(id)
  if (!model) return
  const item = itemKinds.find((k) => propIDs[k] === id)
  if (item) return { type: 'hand' as const, kind: item }
  const support = seatKinds.find((k) => propIDs[k] === id)
  if (support) return { type: 'support' as const, kind: support }
  if (id === female || id === male) return { type: 'body', kind: id } as const
}
