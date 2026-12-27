import { read, currentAccount } from '../creative-canvas/editor/api.ts'
import { mediaTicket, uploadFile, type MediaCapabilities } from '../creative-canvas/editor/media.ts'
import { add, fetchCanvas } from '../shootexpo/data.ts'
import { post } from '../shootdemo/data.ts'
import { replayResults } from './replay.ts'
import { receive, chosen, type SetDraft, type Picture } from './group.ts'

export async function uploadRows(canvas: string, rows: { files: File[]; title: string }[]) {
  const owner = currentAccount()
  const caps = await read<MediaCapabilities>('/media-capabilities')
  const groups: { id: string; title: string; upload: string }[][] = []
  for (const { files, title } of rows) {
    const group = []
    for (const [n, file] of files.entries()) {
      const upload = await uploadFile(file, { kind: 'staged' }, caps, () => {})
      if (upload.state !== 'ready') throw Error('请检查图片格式')
      group.push({ id: 'cwnode_' + crypto.randomUUID(), title: title + (n + 1), upload: upload.id })
    }
    groups.push(group)
  }
  const c = await fetchCanvas(canvas)
  if (!owner || currentAccount() !== owner) throw Error('账号已切换')
  const x = Math.max(
    80,
    ...c.nodes.filter((n) => !n.parent_id).map((n) => n.metadata.x + n.metadata.width + 80),
  )
  await post('/canvases/' + canvas + '/commands', {
    type: 'batch',
    expected_topology_revision: c.topology_revision,
    read_set: [],
    actions: groups.flatMap((group, i) =>
      group.flatMap(({ id, title, upload }, j) => [
        {
          type: 'add_node',
          type_key: 'core.image',
          node_id: id,
          title: title.slice(0, 76),
          x: x + j * 442,
          y: 80 + i * 626,
        },
        { type: 'fill_from_upload', node_id: id, upload_id: upload },
      ]),
    ),
  })
  const placed = (await fetchCanvas(canvas)).nodes
  return groups.map((group) =>
    group.map((item) => {
      const id = placed.find((n) => n.id === item.id)?.data.content_revision_id
      if (!id) throw Error('请从画布核对已导入的图片')
      return id
    }),
  )
}
export async function restoreSession(canvas: string, g: SetDraft) {
  const receipts = replayResults(g.rows)
  const byRow = g.rows.map((r) => receipts.find((a) => a.id === r.id)!)
  const sources = await uploadRows(
    canvas,
    await Promise.all(
      byRow.map(async (item) => ({
        title: '历史回放 · ' + item.group,
        files: await Promise.all(
          item.urls.map(
            async (url, i) =>
              new File([await (await fetch(url)).blob()], item.group + (i + 1) + '.jpg', {
                type: 'image/jpeg',
              }),
          ),
        ),
      })),
    ),
  )
  let next = { ...g, replay: true }
  for (const task of receipts) {
    const group = sources[byRow.indexOf(task)]
    next = {
      ...receive(
        next,
        task.id,
        task.revision,
        group.map((source, i) => ({
          source,
          revision: task.revision,
          label: task.group + (i + 1),
          origin: '历史回放',
          width: task.pixels[0],
          height: task.pixels[1],
          note: task.group === 'C' ? '胸像偏紧，请核对是否接受。' : '',
        })),
        task.pick - 1,
      ),
      replay: true,
    }
  }
  return next
}

export async function original(p: Picture) {
  const img = new Image()
  img.src = (await mediaTicket(p.source, 'original', 'display')).url
  await img.decode()
  return img
}
export function layout(ratios: number[]) {
  const columns =
    ratios.length === 3 && ratios[0] > 1.6 && ratios[1] < 1
      ? [1, 2]
      : Array.from({ length: Math.ceil(ratios.length / 2) }, (_, i) => Math.min(2, ratios.length - 2 * i))
  let i = 0,
    y = 0
  const boxes = columns.flatMap((n) => {
    const row = ratios.slice(i, i + n)
    const height = (1 - 0.008 * (n - 1)) / row.reduce((a, b) => a + b, 0)
    let x = 0
    const tiles = row.map((r) => {
      const tile = { x, y, w: r * height, h: height }
      x += tile.w + 0.008
      return tile
    })
    i += n
    y += height + 0.008
    return tiles
  })
  return { boxes, height: y - 0.008 }
}
export async function exportSet(g: SetDraft) {
  const images = await Promise.all(g.rows.map((s) => original(chosen(s)!)))
  const { boxes, height } = layout(images.map((i) => i.naturalWidth / i.naturalHeight))
  const canvas = document.createElement('canvas')
  const scale = Math.min(3200, Math.floor(7000 / height))
  canvas.width = scale
  canvas.height = Math.round(height * scale)
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#141618'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  boxes.forEach(({ x, y, w, h }, i) => ctx.drawImage(images[i], x * scale, y * scale, w * scale, h * scale))
  const blob = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, 'image/png'))
  if (!blob) throw Error('导出失败，请重试')
  const link = document.createElement('a')
  link.href = URL.createObjectURL(blob)
  link.download = '组照参考.png'
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 30000)
}

// Creative Agent may read visible nodes, but not an arbitrary old version.
// Give the chosen non-current versions their own non-destructive image nodes.
export async function visibleSelection(canvas: string, g: SetDraft) {
  const c = await fetchCanvas(canvas)
  const ids = g.rows.map((s) => chosen(s)?.source)
  const absent = [
    ...new Set(
      ids.filter((id): id is string => !!id && !c.nodes.some((n) => n.data.content_revision_id === id)),
    ),
  ]
  if (absent.length)
    await add(
      c,
      absent.map((source) => ({
        source,
        type: 'core.image',
        title: '选片 · ' + g.rows[ids.indexOf(source)].title,
      })),
      true,
    )
  const latest = await fetchCanvas(canvas)
  if (ids.some((id) => !id || !latest.nodes.some((n) => n.data.content_revision_id === id)))
    throw Error('找不到选中的图片，请重新选择')
  return latest
}
