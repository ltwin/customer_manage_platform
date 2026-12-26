import type { SceneObject } from '../api.ts'

type Link = NonNullable<SceneObject['bone_links']>[number]
export const atFrame = (keys: SceneObject['bone_links'], frame: number) =>
  keys?.findLast((k) => k.frame <= frame)

export type Relation = {
  child: SceneObject
  actor: SceneObject
  link: Link
}

/** The object tree is structural. A keyed bone parent is a dependency only
 * for the displayed frame. Never feed the projection back into scene ops. */
export function relationsAt(objects: readonly SceneObject[], frame: number) {
  const byID = new Map(objects.map((o) => [o.id, o]))
  const byChild = new Map<string, Relation>()
  const byActor = new Map<string, Relation[]>()
  for (const child of objects) {
    const link = atFrame(child.bone_links, frame)
    const actor = link?.actor_id && byID.get(link.actor_id)
    if (!actor || !link || link.mode === 'free') continue
    const relation = { child, actor, link }
    byChild.set(child.id, relation)
    const children = byActor.get(actor.id) ?? []
    children.push(relation)
    byActor.set(actor.id, children)
  }
  // An object already in a group stays there. A fixed IK target never
  // becomes the child of the joint that it drives.
  const outline = objects.map((o) => {
    const r = byChild.get(o.id)
    return !o.parent_id && r?.link.driver ? { ...o, parent_id: r.actor.id } : o
  })
  return { byChild, byActor, outline }
}
export type Relations = ReturnType<typeof relationsAt>

/** Prevent even a transient cyclic outline when editing a pending document.
 * Includes links outside this frame, as the object tree lives across cuts. */
export function relationCycle(objects: readonly SceneObject[], childID: string, rigID: string) {
  const map = new Map(objects.map((o) => [o.id, o]))
  for (let p = map.get(rigID); p; p = map.get(p.parent_id ?? '')) {
    if (p.id === childID) return '不能绑定到自己的子物件'
    if (p.bone_links?.length) return '目标骨架或其父级已有骨骼关系，请先解除依赖'
  }
  return undefined
}

export type Edge = { child: string; parent: string; bone?: string; ik?: boolean }

/** Draw direct relationships only, respecting the active bone in pose mode. */
export function relationEdges(relations: Relations, active: string, bone?: string) {
  const edges: Edge[] = []
  for (const object of relations.outline) {
    const r = relations.byChild.get(object.id)
    const parent = r?.child.parent_id ?? (r ? null : object.parent_id)
    if (!bone && parent && (object.id === active || parent === active))
      edges.push({ child: object.id, parent })
    if (!r || (r.actor.id !== active && r.child.id !== active)) continue
    const push = (key: string, ik: boolean) => {
      if (bone && bone !== key) return
      edges.push({ child: object.id, parent: r.actor.id, bone: key, ik })
    }
    if (r.link.driver) push(r.link.driver.bone, false)
    for (const target of r.link.targets ?? []) push(target.bone, true)
  }
  return edges
}

/** A skeleton may be in an ordinary group. That group must not itself
 * be driven by any bone, including at another frame. Check the prospective
 * parent chain before making a cyclic selection vanish from the outliner. */
export function invalidRigHierarchy(
  objects: readonly SceneObject[],
  changes: readonly { object_id: string; parent_id: string | null }[],
  groups: readonly SceneObject[] = [],
  removed: readonly string[] = [],
) {
  const linked = objects.filter((o) => o.bone_links?.length && !removed.includes(o.id))
  if (!linked.length) return false
  const driven = new Set(linked.map((o) => o.id))
  const actors = new Set(
    linked.flatMap((o) => o.bone_links!.flatMap((k) => (k.actor_id ? [k.actor_id] : []))),
  )
  const parents = new Map([...objects, ...groups].map((o) => [o.id, o.parent_id]))
  for (const m of changes) parents.set(m.object_id, m.parent_id)
  for (const id of actors) {
    let p = parents.get(id)
    let remaining = parents.size
    while (p) {
      if (driven.has(p) || !remaining--) return true
      p = parents.get(p)
    }
  }
  return false
}
