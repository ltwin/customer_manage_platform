import { authoredObject } from '../creative-scene/rig/tracking.ts'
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
import { fitted, kitFor, optics, type Modifier } from '../creative-scene/fixtures/catalog.ts'
import { unpackAssembly } from '../creative-scene/assembly/plan.ts'
import { assemblyPayloadOf, isFullAssemblyPayload } from '../creative-canvas/viewer/assemblyInfo.ts'
import { placeSite, type SiteChoice } from './sites.ts'
import { applyOps } from '../creative-scene/state/apply.ts'
import { Vector3 } from 'three'
import type { SetChange } from './session.ts'
import type { LibraryAsset } from '../creative-scene/saveModel.ts'
import { dragModel, assetMaterials } from '../creative-scene/library/instances.ts'
import { modelCache } from '../creative-scene/models/cache.ts'
import { summaryOf } from '../creative-scene/models/catalog.ts'
import { slotsOf, type MaterialSlot } from '../creative-scene/materials/slotEdits.ts'
import { newModelInstance } from '../creative-scene/editing.ts'
import { snap, type Hit } from '../creative-scene/placement/snap.ts'
import { sharedStudio } from '../shootbinding/version.ts'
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
import { lightForShot, lightRigForShot } from './shotScope.ts'
import { evaluateChannelsAt } from '../creative-scene/timeline/evaluate.ts'
import { addFixture, placeModel, withObject } from './spatial.ts'

export type AssetChoice =
  | { kind: 'modifier'; id: Exclude<Modifier, 'custom'> }
  | { kind: 'pose'; card: Card }
  | { kind: 'camera'; id: string; lens: Lens }
  | { kind: 'hand'; side: 'left' | 'right'; item: Item }
  | { kind: 'library'; asset: LibraryAsset }
  | { kind: 'finish'; slot: MaterialSlot; key?: string }
  | { kind: 'assembly'; asset: LibraryAsset }
  | SiteChoice
  | Tile
type Entry = { asset: AssetChoice; name: string }
type Options = {
  part?: import('../creative-scene/pose/semantic.ts').PosePart
  both: boolean
  gear: boolean
  localLight?: boolean
}
type Candidate = {
  id: string
  tab: Section
  draft: Draft
  guide?: boolean
  install?: SetChange
  localLight?: boolean
}
type Target = { actor?: string; point?: Vector3; hit?: Hit }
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
    case 'site': {
      const install = placeSite(b, edit, scene, asset, target.actor, point)
      return { id: install.id, tab: 'prop', draft: edit, install }
    }
    case 'camera':
      return {
        id: b.shot.camera_object_id!,
        tab: 'camera',
        draft: { ...edit, take: { ...edit.take, lens: asset.lens } },
      }
    case 'modifier': {
      const item = scene.objects.find((o) => o.id === target.actor)
      if (!item?.light) throw Error('选择一盏摄影灯，或把附件拖到灯头上。')
      if (item.light.type !== 'area') throw Error('请在通用模式先将这盏灯转为面光源。')
      if (lockedIn(scene.objects)(item.id) || item.bone_links?.length) throw Error('灯具已锁定或受绑定约束。')
      const original = fitted(item.light)
      if (original && !(optics[asset.id].heads as string[]).includes(original.head))
        throw Error('附件不匹配，请选择兼容的灯头。')
      const fixture = kitFor(asset.id, original)
      const draft = withObject(edit, { ...authoredObject(item), light: { ...item.light, fixture } })
      return { id: item.id, tab: 'light', draft }
    }
    case 'fixture': {
      const result = addFixture(b, edit, asset.id, point, asset.kit)
      const items = result.draft.lamps.slice(edit.lamps.length)
      // Placing a light must not turn off someone else's existing lights.
      if (sharedStudio) result.draft.lighting = edit.lighting
      const localLight = !!options.localLight && sharedStudio && b.hasMarker
      // A preview has no persistent sibling order. Allocate fresh slots for
      // every committed fixture, including both halves of a lighting pair.
      const nextOrder = 1 + Math.max(-1, ...scene.objects.filter((o) => !o.parent_id).map((o) => o.order))
      const objects = materialize(b, result.draft)
        .objects.filter((o) => items.some((i) => o.id === i.id))
        .map((o, i) => ({
          ...(localLight ? lightForShot(o, b.doc.scene.timeline.markers, b.shot.frame) : o),
          order: nextOrder + i,
        }))
      return {
        ...result,
        tab: 'light',
        localLight,
        install: { ops: [{ op: 'add_objects', objects }], label: localLight ? '放置本镜灯具' : '放置灯具' },
      }
    }
    case 'finish': {
      const o = scene.objects.find((x) => x.id === target.actor)
      if (!o || (!o.model && !o.primitive)) throw Error('请先选择一个模型或将材质拖到物件上。')
      if (lockedIn(scene.objects)(o.id)) throw Error('请先解锁这个物件。')
      const slots = slotsOf(o, summaryOf(b.models, o.model))
      const key = slots.find((s) => s.slot === asset.key)?.slot ?? slots[0]?.slot
      if (!key) throw Error('物件没有可用材质槽。')
      const material_slots = { ...o.material_slots, [key]: structuredClone(asset.slot) }
      return {
        id: o.id,
        tab: 'prop',
        draft: { ...edit, surfaces: { ...edit.surfaces, [o.id]: material_slots } },
        install: {
          ops: [{ op: 'update_objects', updates: [{ object_id: o.id, material_slots }] }],
          label: '替换 ' + o.name + ' · ' + key + ' 材质',
        },
      }
    }
    case 'assembly': {
      const full = await read<LibraryAsset>('/assets/' + encodeURIComponent(asset.asset.id))
      const source = assemblyPayloadOf(full.content)
      if (
        full.unavailable ||
        full.deleted_at ||
        full.content_revision_id !== asset.asset.content_revision_id ||
        !isFullAssemblyPayload(source)
      )
        throw Error('组合已失效或换版，请刷新资产库。')
      const at =
        point ??
        (target.actor
          ? new Vector3().setFromMatrixPosition(worldOf(scene.objects)(target.actor)).setY(0)
          : new Vector3())
      const order = Math.max(-1, ...scene.objects.map((o) => o.order)) + 1
      const unpacked = unpackAssembly(source, full.assembly_models, {
        name: full.title,
        order,
        transform: { position: at.toArray(), rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
      })
      if ('error' in unpacked) throw Error(unpacked.error)
      for (const [key, model] of Object.entries(unpacked.modelsToRemember)) {
        modelCache.remember(key, model)
        b.models[key] = model
      }
      const objects =
        options.localLight && sharedStudio && b.hasMarker
          ? lightRigForShot(unpacked.objects, b.doc.scene.timeline.markers, b.shot.frame)
          : unpacked.objects
      const localLight = objects !== unpacked.objects
      for (const item of objects.filter(actorType)) {
        const body = item.model?.builtin === male ? male : female
        if (!b.rigs.has(body)) {
          const rig = await loadBody(body)
          registerRig('builtin:' + body, rig.fresh())
          b.rigs.set(body, rig)
        }
      }
      return {
        id: unpacked.rootID,
        tab: 'prop',
        draft: edit,
        localLight,
        install: {
          label: (localLight ? '本镜布光 ' : '放置组合 ') + full.title,
          ops: [{ op: 'add_objects', objects }],
        },
      }
    }
    case 'library': {
      const card = await read<LibraryAsset>('/assets/' + encodeURIComponent(asset.asset.id))
      const model = dragModel(card)
      if (!model || card.deleted_at || model.revision !== asset.asset.content_revision_id)
        throw Error('模型不可用或已换版，请刷新资产库。')
      const at =
        point ?? new Vector3(0.95, 0, 0).applyMatrix4(worldOf(scene.objects)(target.actor ?? b.actor.id))
      const placed = snap({
        hits: target.hit ? [target.hit] : [],
        ray: null,
        mount: model.mount,
        bounds: model.bounds,
        fallback: at.toArray(),
      })
      const item = newModelInstance(
        { content_revision_id: model.revision },
        card.title,
        placed,
        scene.objects,
        assetMaterials(card),
      )
      modelCache.remember(model.revision, model.summary)
      await modelCache.load(model.revision, model.summary.faces)
      b.models[model.revision] = model.summary
      return {
        id: item.id,
        tab: 'prop',
        draft: withObject(edit, item),
        install: {
          ops: [{ op: 'add_objects', objects: [item] }],
          label: '放置 ' + card.title,
          asset: card.id,
        },
      }
    }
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
      item.order = Math.max(-1, ...scene.objects.map((x) => x.order)) + 1
      if (actorType(item) && !b.base.actor) {
        const body = item.model?.builtin === male ? male : female
        if (!b.rigs.has(body)) {
          const rig = await loadBody(body)
          registerRig('builtin:' + body, rig.fresh())
          b.rigs.set(body, rig)
        }
      }
      return {
        id: item.id,
        tab: actorType(item) ? 'pose' : 'prop',
        draft: withObject(edit, item),
        install: { ops: [{ op: 'add_objects', objects: [item] }], label: '放置 ' + item.name },
      }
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
      const next = presetTake(rig, take, base, options.both && !!base.guide, options.gear, ref, options.part)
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
  const [options, configure] = useState<Options>({
    both: !!link,
    gear: !!link,
    localLight: sharedStudio && b.hasMarker,
  })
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
      let state = materialize(b, result.draft)
      if (result.install && result.draft === edit) {
        const placed = applyOps(
          { title: b.doc.title, scene: { ...snapshot, timeline: b.doc.scene.timeline } },
          result.install.ops,
        ).scene
        // Evaluate visibility keys before showing a shot-scoped light rig.
        state = evaluateChannelsAt(placed, b.shot.frame)
      }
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
      const prefs = { ...options, ...next }
      configure(prefs)
      if (trial?.asset.kind === 'pose' || trial?.asset.kind === 'fixture' || trial?.asset.kind === 'assembly')
        void choose(trial, trial.target, false, prefs)
    },
    preview(asset: AssetChoice, name: string, actor: string) {
      void choose({ asset, name }, { actor })
    },
    direct(asset: AssetChoice, name: string, actor: string) {
      void choose({ asset, name }, { actor }, true)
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
    forObject() {
      return source.current?.asset.kind === 'finish' || source.current?.asset.kind === 'modifier'
    },
    forLight() {
      return source.current?.asset.kind === 'modifier'
    },
    forModel() {
      return source.current?.asset.kind === 'library'
    },
    forActor() {
      return !!source.current && needsActor(source.current.asset)
    },
    drop(e: DragEvent, target: Target) {
      const from = source.current
      source.current = undefined
      if (!from || e.dataTransfer.getData(dropKey) !== from.token) return
      if (
        !needsActor(from.asset) &&
        from.asset.kind !== 'finish' &&
        from.asset.kind !== 'modifier' &&
        from.asset.kind !== 'camera' &&
        !target.point
      ) {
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
