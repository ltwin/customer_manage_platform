import { cutoutThumb, polygonMask, separate, type Cutout } from '../composition/instances.ts'
import { predictMask, source } from '../composition/media.ts'
import { bool, choice, keys, point, string, type Args } from './args.ts'
import type { SceneInputs } from './sceneKit.ts'
import { materials } from './references.ts'
import type { Session } from './host.ts'

// Every cutout refers to the same original, never another sibling's crop.
// The native scene receives the whole selection as a single undo step.
export async function batchSubjects(p: SceneInputs, a: Args, session: Session) {
  keys(a, 'source', 'target', 'subjects', 'frontFirst', 'placement')
  const { c } = p
  const from = choice(a, 'source', ['plate', 'reference', 'layer'])
  const placement = choice(a, 'placement', ['free', 'relight', 'block'])
  const frontFirst = a.frontFirst !== undefined && bool(a, 'frontFirst')
  const host = session.host
  async function asset() {
    if (from === 'plate') {
      if (a.target !== undefined || !c.plate) throw Error('原片无需目标编号')
      return c.plate
    }
    const alias = string(a, 'target')
    if (from === 'layer') {
      const layer = c.link?.layers?.find((l) => host.id('i', l.id) === alias)
      if (!layer) throw Error('请核对图层编号')
      return c.readLayer(layer.id, layer.name)
    }
    if (placement !== 'free') throw Error('参考图只能独立摆放')
    const refs = materials(host, p.bridge.workspace)
    const fromReference = refs.native(alias)
    const previous = Object.values(c.doc.entries).find((e) => e.image?.source.fromReference === fromReference)
    return previous?.image?.source ?? { ...source(await refs.image(alias), '素材 ' + alias), fromReference }
  }
  if (!Array.isArray(a.subjects) || !a.subjects.length) throw Error('请为每个要提取的主体提供一个点或多边形')
  const subjects = a.subjects.map((input: unknown) => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('请检查主体参数')
    const item = input as Args
    keys(item, 'name', 'point', 'polygon')
    if ((item.point !== undefined) === (item.polygon !== undefined))
      throw Error('每个主体选点或多边形其中一种')
    const name = string(item, 'name', 48)
    if (item.point !== undefined) return { name, at: point(item.point) }
    if (!Array.isArray(item.polygon) || item.polygon.length < 3) throw Error('多边形至少需要三个顶点')
    return { name, polygon: item.polygon.map(point) }
  })
  const original = await asset()
  const items: Cutout[] = []
  for (const item of subjects) {
    session.check()
    const mask = item.at
      ? await predictMask(original.pixels, item.at, session.signal)
      : polygonMask(original, item.polygon)
    items.push({ name: item.name, mask })
  }
  const images = separate(original, items, frontFirst)
  await session.confirm({
    title: '检查 ' + images.length + ' 个主体',
    detail:
      (frontFirst ? '重叠像素归先选的主体。' : '保留各自的蒙版。') +
      '可在场景里继续修整。这里只在本机提取，不生成模型或贴图。',
    options: ['按这些蒙版添加'],
    images: images.map((image) => ({ src: cutoutThumb(image), label: image.label! })),
  })
  await session.beforeWrite()
  const ids = c.addElement(images, placement !== 'free', placement === 'relight')
  if (!ids?.length) throw Error('未能添加主体')
  return {
    subjects: ids.map((id, i) => ({ subject: host.id('o', id), name: items[i].name })),
    placement,
    frontFirst,
  }
}
