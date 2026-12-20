import { fileSource } from '../composition/media.ts'
import { binding } from '../shot.ts'
import { addReferences, asCanvas } from '../shotImages.ts'
import { INTENT_OPTIONS, REFERENCE_VIEWS, type ShotWorkspace, type Target } from '../vfxTypes.ts'
import { bool, choice, keys, string, type Args } from './args.ts'
import type { EditorHost } from './host.ts'

export function materials(host: EditorHost, workspace: ShotWorkspace) {
  const all = Object.values(workspace.bindings)
  const refs = new Map(all.flatMap((b) => b.refs.map((r) => [host.id('r', r.id), r] as const)))
  const get = (id?: string) => {
    const r = id && refs.get(id)
    if (!r) throw Error('找不到对应参考，请重新读取')
    return r
  }
  return {
    count: refs.size,
    stamp: (id?: string) => {
      const ref = id && refs.get(id)
      return ref ? String(host.token(ref.original ?? ref)) : undefined
    },
    title: (alias: string) => refs.get(alias)?.name ?? all.find((b) => host.id('o', b.id) === alias)?.name,
    describe: () => ({
      target: host.id('o', workspace.current),
      references: Array.from(refs, ([id, r]) => ({ id, kind: r.kind ?? 'image' })),
      bindings: all
        .filter((b) => b.refs.length || b.region)
        .map((b) => ({
          id: host.id('o', b.id),
          region: !!b.region,
          guide: !!b.guide,
          refs: b.refs.map((r) => ({ id: host.id('r', r.id), view: r.view, intent: r.intent, enabled: r.egress })),
        })),
    }),
    file: (id: string) => get(id).original,
    native: (id: string) => get(id).id,
    image: async (id?: string) => {
      const r = get(id)
      return r.original ? (await fileSource(r.original)).pixels : asCanvas(r.thumb)
    },
    async add(files: File[]) {
      const original = workspace.bindings.free
      if (!original) throw Error('当前工程已关闭')
      const next = await addReferences(original, files)
      // Input images are local source material until explicitly bound.
      for (const ref of next.refs.slice(original.refs.length)) ref.egress = false
      workspace.change(next)
      return next.refs.slice(original.refs.length).map((r) => host.id('r', r.id))
    },
    bind(a: Args, objects: Target[] = []) {
      keys(a, 'target', 'reference', 'remove', 'view', 'intent')
      const r = get(string(a, 'reference'))
      const target = string(a, 'target')
      const item =
        objects.find((o) => host.id('o', o.id) === target) ?? all.find((b) => host.id('o', b.id) === target)
      if (!item) throw Error('未找到关联目标。关联物件前请先读取场景')
      const old = workspace.bindings[item.id] ?? binding(item)
      const remove = a.remove !== undefined && bool(a, 'remove')
      if (remove && (a.view !== undefined || a.intent !== undefined)) throw Error('解除关联时无需指定视角与用途')
      const existing = old.refs.find((v) => v.id === r.id)
      const view =
        a.view === undefined
          ? (existing?.view ?? (!old.refs.length ? '主视图' : r.view))
          : choice(a, 'view', REFERENCE_VIEWS)
      const intent =
        a.intent === undefined
          ? (existing?.intent ?? r.intent)
          : choice(
              a,
              'intent',
              INTENT_OPTIONS.map((o) => o.value),
            )
      const refs = old.refs.filter((v) => v.id !== r.id)
      if (!remove) refs.push({ ...r, view, intent, egress: true })
      if (refs.length > 6) throw Error('此目标的参考已满')
      if (remove && old.refs.length === refs.length) throw Error('该目标尚未关联此参考')
      workspace.change({ ...old, version: old.version + 1, refs })
      return { target, reference: a.reference, linked: !remove, ...(!remove ? { viewName: view, intent } : {}) }
    },
  }
}
