// The object tree in sibling order, flattened for display. No three.js: the
// assistant panel's object picker uses it on the canvas page too.

type TreeObject = { id: string; parent_id?: string | null; order: number }

export type OutlineRow<T> = { object: T; depth: number }

export function outlineRows<T extends TreeObject>(objects: readonly T[]): OutlineRow<T>[] {
  const byParent = new Map<string, T[]>()
  for (const o of objects) {
    const key = o.parent_id ?? ''
    byParent.set(key, [...(byParent.get(key) ?? []), o])
  }
  const out: OutlineRow<T>[] = []
  const walk = (parent: string, depth: number) => {
    for (const o of (byParent.get(parent) ?? []).sort((a, b) => a.order - b.order)) {
      out.push({ object: o, depth })
      walk(o.id, depth + 1)
    }
  }
  walk('', 0)
  return out
}

export function filterOutlineRows<T extends TreeObject & { name?: string | null }>(
  rows: readonly OutlineRow<T>[],
  query: string,
): OutlineRow<T>[] {
  const term = query.trim().toLowerCase()
  if (!term) return [...rows]
  const byID = new Map(rows.map((row) => [row.object.id, row.object]))
  const visible = new Set<string>()
  for (const { object } of rows) {
    if (!(object.name || '未命名').toLowerCase().includes(term)) continue
    let ancestor: T | undefined = object
    while (ancestor && !visible.has(ancestor.id)) {
      visible.add(ancestor.id)
      ancestor = byID.get(ancestor.parent_id ?? '')
    }
  }
  return rows.filter(({ object }) => visible.has(object.id))
}
