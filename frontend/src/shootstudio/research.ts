import { purposeOf, type Purpose } from './choices.ts'
import { linkTo } from '../shootroom/study.ts'

export type Sheet = {
  purpose?: Purpose
  search?: string
  run: string
  block: string
  cells: { revision?: string; number: number; available: boolean; title: string; page: string }[]
  crop?: number[] | null
  png?: string | null
}

export type Reference = {
  author?: string
  query?: string
  unseen?: boolean
  revision?: string
  purpose?: Purpose
  use?: string
  selection?: string
  node?: string
  search?: string
  id: string
  key: string
  name: string
  source: string
  page: string
  number: number
  run: string
  block: string
  region?: string
  available: boolean
  image?: string
  position: string
  size: string
}

// Source ordinals survive missing pictures, repeated crops and partial selections.
// A crop and its parent share a key for import but have distinct viewing IDs.
export function pictures(sheets: Sheet[]) {
  const seen = new Map<string, Reference>()
  for (const sheet of sheets) {
    const cells = sheet.cells
    if (!cells?.length || cells.length > 20) continue
    const cols = cells.length > 6 ? 4 : Math.min(3, cells.length),
      rows = Math.ceil(cells.length / cols)
    const image = sheet.png ? 'data:image/png;base64,' + sheet.png : undefined
    cells.forEach((c, i) => {
      const key = sheet.block + '/' + c.number
      const crop = sheet.crop?.join(',')
      const purpose = purposeOf(sheet.purpose)
      const id = key + '/' + (crop || '') + (purpose ? '/' + purpose : '')
      const page = linkTo(c.page)
      const old = seen.get(id)
      if (old?.image && !(image && c.available)) return
      seen.set(id, {
        id,
        key,
        purpose,
        revision: c.revision,
        name: c.title || '外部参考',
        number: c.number,
        run: sheet.run,
        search: sheet.search,
        block: sheet.block,
        page,
        source: page ? new URL(page).hostname.replace(/^www\./, '') : '来源页未提供',
        available: c.available,
        region: crop,
        image: c.available ? image : undefined,
        position:
          ((i % cols) * 100) / Math.max(1, cols - 1) +
          '% ' +
          (Math.floor(i / cols) * 100) / Math.max(1, rows - 1) +
          '%',
        size: cols * 100 + '% ' + rows * 100 + '%',
      })
    })
  }
  return [...seen.values()]
}
export function pickReference(current: Reference[], next: Reference) {
  if (!next.image) return current
  if (current.some((x) => x.key === next.key)) return current.filter((x) => x.key !== next.key)
  if (
    current.length >= 4 ||
    current.some((x) => x.purpose !== next.purpose || (!x.purpose && x.block !== next.block))
  )
    return current
  return [...current, next]
}

// Pass only the server-issued handle, never an untrusted title or URL, to the draft.
export function mention(item?: Reference) {
  if (item?.node && /^cwnode_[a-f0-9-]+$/.test(item.node) && /^ccrv_[a-f0-9-]+$/.test(item.key))
    return '对照当前画布图片 ' + item.node + '（修订 ' + item.key + '），如果已被替换请先确认。'
  if (!item?.search || !/^ccst_[a-f0-9-]+$/.test(item.search)) return ''
  return (
    '我正在对照这组检索的第 ' +
    item.number +
    ' 张（search_id ' +
    item.search +
    (item.region ? '，局部 [' + item.region + ']' : '') +
    '）。'
  )
}
