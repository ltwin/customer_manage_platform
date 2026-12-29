import { chosen, type Picture, type Row, type SetDraft } from './group.ts'

// Script references remain separate from generated alternatives. Borrowing a
// reference is explicit, and a changed script must be checked again.
export function optionsFor(row: Row, canvasImages: Set<string>) {
  const generated = row.pictures.filter((p) => p.origin !== '画布参考' && p.revision === row.revision)
  const linked = (row.pick_revisions ?? []).flatMap((source, i): Picture[] =>
    canvasImages.has(source)
      ? [
          {
            source,
            label: '参考 ' + (row.pick_numbers?.[i] ?? i + 1),
            origin: '画布参考',
            revision: row.revision,
            note: row.inspiration,
          },
        ]
      : [],
  )
  return [
    ...generated,
    ...linked,
    ...row.pictures.filter(
      (p) =>
        p.origin === '画布参考' &&
        canvasImages.has(p.source) &&
        p.revision === row.revision &&
        !row.pick_revisions?.includes(p.source),
    ),
  ]
}

export function activePicture(row: Row, available: Set<string>) {
  const options = optionsFor(row, available)
  const match = options.find((o) => o.source === row.chosen)
  // If a selected image disappeared, never silently send or file a substitute.
  if (row.chosen && !match && chosen(row)?.revision === row.revision) return undefined
  return match ?? options[0]
}

export function selectFor(row: Row, picture: Picture) {
  const existing = row.pictures.some((p) => p.source === picture.source)
  return {
    ...row,
    chosen: picture.source,
    pictures: existing
      ? row.pictures.map((p) => (p.source === picture.source ? picture : p))
      : [...row.pictures, picture],
  }
}

export function currentRows(g: SetDraft, ids: string[], available: Set<string>) {
  const rows = g.rows
    .filter((r) => ids.includes(r.id))
    .map((r) => {
      const picture = activePicture(r, available)
      if (!picture) throw Error('第「' + r.title + '」镜缺图，请选画布参考或初稿。')
      return selectFor(r, picture)
    })
  if (!rows.length || rows.length !== ids.length) throw Error('请重新勾选要处理的镜头。')
  return { ...g, rows }
}

// A partial file operation only writes selected shots. Preserve edits, order
// and references on every other row, including previously filed rows.
export function mergeFiled(original: SetDraft, subset: SetDraft): SetDraft {
  const filedIds = original.rows.filter((r) => subset.filed?.[r.id]).map((r) => r.id)
  return {
    ...original,
    plan: subset.plan,
    filed: subset.filed,
    filedOrder: filedIds,
    rows: original.rows.map((r) => subset.rows.find((s) => s.id === r.id) ?? r),
  }
}

export function inPlan(g: SetDraft, r: Row) {
  const entry = g.filed?.[r.id]
  return (
    !!entry &&
    entry.revision === r.revision &&
    entry.source === chosen(r)?.source &&
    entry.borrow === r.borrow
  )
}
