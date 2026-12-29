import {
  createContext,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type DragEvent,
} from 'react'
import { Vector3 } from 'three'
import type { EvaluatedScene } from '../creative-scene/api.ts'
import { lockedIn, shownIn } from '../creative-scene/objects/shadowBudget.ts'
import { worldOf } from '../creative-scene/state/world.ts'
import { registerRig } from '../shootbinding/native.ts'
import { selectItem } from '../shootbinding/grip.ts'
import { getPose } from '../shootpose/assets.ts'
import { read, type Asset } from '../creative-canvas/editor/api.ts'
import { poseCard, readBuiltin, type Card } from '../shootpose/builtin.ts'
import { loadBody, male, female } from '../shootpose/body.ts'
import type { Lens } from '../shootpose/frame.ts'
import type { Item } from '../shootpose/props.ts'
import { performer } from './actor.ts'
import { presetTake } from './presets.ts'
import { actorType, materialize, type Base, type Draft } from './scene.ts'
import { dropKey, type Section, type Tile } from './session.ts'
import { addFixture, placeModel, withObject } from './spatial.ts'

export type AssetChoice =
  | { kind: 'pose'; card: Card }
  | { kind: 'camera'; id: string; lens: Lens }
  | { kind: 'hand'; side: 'left' | 'right'; item: Item }
  | Tile
type Entry = { asset: AssetChoice; name: string }
type Options = { both: boolean; gear: boolean }
type Candidate = {
  id: string
  tab: Section
  draft: Draft
  guide?: boolean
}
type Target = { actor?: string; point?: Vector3 }
const needsActor = (a: AssetChoice) => a.kind === 'pose' || a.kind === 'hand'

// Always build from the last committed draft. A preview is disposable, even
// if its models and camera happen to match those of the previous preview.
async function build(
  b: Base,
  edit: Draft,
  scene: EvaluatedScene,
  asset: AssetChoice,
  target: Target,
  options: Options,
): Promise<Candidate> {
  const { point } = target
  switch (asset.kind) {
    case 'camera':
      return {
        id: b.shot.camera_object_id!,
        tab: 'camera',
        draft: { ...edit, take: { ...edit.take, lens: asset.lens } },
      }
    case 'fixture':
      return { ...addFixture(b, edit, asset.id, point), tab: 'light' }
    case 'actor':
    case 'model': {
      const at =
        point ??
        new Vector3(
          asset.kind === 'actor' && !scene.objects.some(actorType)
            ? 0
            : 1.1 + Object.keys(edit.placed ?? {}).length * 0.32,
          0,
          0,
        ).applyMatrix4(worldOf(scene.objects)(b.actor.id))
      const item = placeModel(edit, asset.id, at)
      if (actorType(item) && !b.base.actor) {
        const body = item.model?.builtin === male ? male : female
        if (!b.rigs.has(body)) {
          const rig = await loadBody(body)
          registerRig('builtin:' + body, rig.fresh())
          b.rigs.set(body, rig)
        }
      }
      return { id: item.id, tab: actorType(item) ? 'pose' : 'prop', draft: withObject(edit, item) }
    }
    case 'pose':
    case 'hand': {
      const visible = shownIn(scene.objects)
      const people = scene.objects.filter((o) => actorType(o) && visible(o.id))
      const actor = target.actor
        ? people.find((o) => o.id === target.actor)
        : people.length === 1
          ? people[0]
          : undefined
      if (!actor) throw Error('请拖到目标人物身上，或顶视图中的人物图标上。')
      if (lockedIn(scene.objects)(actor.id)) throw Error('这个人物已锁定，请先解锁或选择其他人物。')
      const { take, update } = performer(b, edit, scene, actor)
      const rig = take.body === b.rig.id ? b.rig : await loadBody(take.body)
      if (rig !== b.rig) registerRig('builtin:' + rig.id, rig.fresh())
      if (asset.kind === 'hand')
        return {
          id: actor.id,
          tab: 'gear',
          draft: update(selectItem(rig, take, asset.side, asset.item), rig),
        }
      const card = asset.card
      const base = 'builtin' in card ? readBuiltin(card.builtin) : await getPose(card)
      const ref = base.guide && base.guide.body !== rig.id ? await loadBody(base.guide.body) : undefined
      const next = presetTake(rig, take, base, options.both && !!base.guide, options.gear, ref)
      return { id: actor.id, tab: 'pose', draft: update(next, rig), guide: !!base.guide }
    }
  }
}

type Trial = Entry & Candidate & { target: Target; state: EvaluatedScene }
export function useAudition(
  b: Base,
  edit: Draft,
  snapshot: EvaluatedScene | undefined,
  blocked: boolean,
  commit: (next: Candidate) => void,
  message: (text: string) => void,
  link?: string,
) {
  const [trial, show] = useState<Trial>()
  const [loading, wait] = useState(false)
  const [original, compare] = useState(false)
  const [options, configure] = useState<Options>({ both: !!link, gear: !!link })
  const [recent, remember] = useState<Card[]>([])
  const ticket = useRef(0)
  const source = useRef<(Entry & { token: string }) | undefined>(undefined)
  const invalidate = () => {
    ticket.current++
  }
  const dismiss = () => {
    invalidate()
    wait(false)
    compare(false)
    show(undefined)
  }
  useLayoutEffect(() => {
    dismiss()
    return invalidate
  }, [b, edit, blocked])
  const choose = async (entry: Entry, target: Target, direct = false, prefs = options) => {
    if (blocked) return
    if (!snapshot) {
      dismiss()
      message('请先还原无法预览的调整。')
      return
    }
    const request = ++ticket.current
    message('')
    compare(false)
    wait(true)
    try {
      const result = await build(b, edit, snapshot, entry.asset, target, prefs)
      if (request !== ticket.current) return
      const state = materialize(b, result.draft)
      if (entry.asset.kind === 'pose') {
        const card = entry.asset.card
        remember((list) =>
          list.some((c) => c.id === card.id)
            ? list.map((c) => (c.id === card.id ? card : c))
            : [card, ...list].slice(0, 12),
        )
      }
      if (direct) {
        dismiss()
        commit(result)
      } else show({ ...entry, ...result, state, target })
    } catch (e) {
      if (request === ticket.current) {
        dismiss()
        message((e as Error).message)
      }
    } finally {
      if (request === ticket.current) wait(false)
    }
  }
  const fromCatalog = useEffectEvent(async (id: string) => {
    const request = ++ticket.current
    wait(true)
    try {
      const card = poseCard(id) ?? (await read<Asset>('/assets/' + encodeURIComponent(id)))
      if (request === ticket.current)
        void choose({ asset: { kind: 'pose', card }, name: card.title }, { actor: b.actor.id })
    } catch (e) {
      if (request === ticket.current) {
        dismiss()
        message((e as Error).message)
      }
    }
  })
  useEffect(() => {
    if (link) void fromCatalog(link)
  }, [link])
  return {
    trial,
    loading,
    original,
    compare,
    options,
    dismiss,
    recent,
    committed: edit,
    showing: !!trial || loading,
    change(next: Options) {
      configure(next)
      if (trial?.asset.kind === 'pose') void choose(trial, trial.target, false, next)
    },
    preview(asset: AssetChoice, name: string, actor: string) {
      void choose({ asset, name }, { actor })
    },
    accept() {
      if (trial && !loading && !blocked && !original) {
        dismiss()
        commit(trial)
      }
    },
    drag(e: DragEvent, asset: AssetChoice, name: string) {
      const token = crypto.randomUUID()
      source.current = { token, asset, name }
      e.dataTransfer.effectAllowed = 'copy'
      e.dataTransfer.setData(dropKey, token)
    },
    end() {
      source.current = undefined
    },
    dragging(e: DragEvent) {
      return !!source.current && e.dataTransfer.types.includes(dropKey)
    },
    forActor() {
      return !!source.current && needsActor(source.current.asset)
    },
    drop(e: DragEvent, target: Target) {
      const from = source.current
      source.current = undefined
      if (!from || e.dataTransfer.getData(dropKey) !== from.token) return
      if (!needsActor(from.asset) && from.asset.kind !== 'camera' && !target.point) {
        message('请将器材拖到可见地面')
        return
      }
      void choose(from, target, true)
    },
  }
}
export const AuditionContext = createContext<ReturnType<typeof useAudition> | null>(null)
export function useAssets() {
  const a = useContext(AuditionContext)
  if (!a) throw Error('请先打开摄影工作区')
  return a
}
