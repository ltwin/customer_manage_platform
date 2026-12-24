import type { LibraryQuery } from './query.ts'
import { builtinPoseCategories, filterBuiltinPoses, builtinPoses, type BuiltinPose } from '../../creative-scene/pose/builtin.ts'
import type { components } from '../../api/schema'
import { materialCatalog, materialEntry, texturedEntries } from '../../creative-scene/materials/catalog.ts'
import { builtinModels, type BuiltinModel } from '../../creative-scene/models/catalog.ts'

// 资产库的「内置」来源（C5c2 data: 内置贴图库「展现」）：材质目录里的内置贴图材质，
// 只读、不分页，前端按名称和品类本地过滤。它们不是账号素材：没有资产 ID、修订和入库时间，
// 用到槽位上时写 {preset: id, params: {}}，与选程序化预设相同。

type Slot = components['schemas']['CreativeSceneMaterialSlot']

export type BuiltinMaterial = {
  tags?: string[]
  id: string
  label: string
  category: string
  categoryLabel: string
  /** 一块贴图对应的真实宽度（米）。 */
  sizeM: number
  /** 离线渲染的材质球，make generate 从后端复制到 ./builtin/。 */
  thumbnail: string
  source: { site: string; asset: string; author: string; license: string }
}

const categoryLabels = new Map(materialCatalog.categories.map((c) => [c.id, c.label]))

/** 缩略图文件名是条目 ID 把 @ 换成 _。 */
export const builtinThumbnail = (id: string) => new URL(`./builtin/${id.replace('@', '_')}.webp`, import.meta.url).href

const everyBuiltin: BuiltinMaterial[] = texturedEntries.map((m) => ({
  id: m.id,
  label: m.label,
  tags: m.tags,
  category: m.category ?? '',
  categoryLabel: categoryLabels.get(m.category ?? '') ?? '',
  sizeM: m.size_m ?? 1,
  thumbnail: builtinThumbnail(m.id),
  source: m.source!,
}))

/** 列出来供挑选的：不含 listed: false 的条目（内置模型自己的贴图，data: 内置贴图库）。 */
export const builtinMaterials: BuiltinMaterial[] = everyBuiltin.filter((m) => materialEntry(m.id)?.listed !== false)

/** 有上架条目的品类，按目录顺序：只装素体贴图的「角色」不列。 */
export const builtinCategories = materialCatalog.categories.filter((c) => builtinMaterials.some((m) => m.category === c.id))

/** 按 ID 查，不上架的也查得到：槽位上用着它时照样显示来源。 */
export const builtinMaterial = (id: string) => everyBuiltin.find((m) => m.id === id)

/** 落到槽位上的写法：只引用预设，参数用它的缺省值。 */
export const builtinSlot = (id: string): Slot => ({ preset: id, params: {} })

/**
 * 按文字筛选：按空白拆成词，每个词（不分大小写）都要出现在名称、品类（ID 或中文名）
 * 、标签或来源资产名里。空文字列出全部，顺序同目录。
 */
export function filterBuiltin(q: string, items: readonly BuiltinMaterial[] = builtinMaterials): BuiltinMaterial[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean)
  return items.filter((m) => {
    const text = [m.label, m.category, m.categoryLabel, m.source.asset, ...(m.tags ?? [])].join('\n').toLowerCase()
    return words.every((w) => text.includes(w))
  })
}

/** 按目录的品类顺序分组，空组不列。 */
export function groupBuiltin(items: readonly BuiltinMaterial[]): { category: string; label: string; items: BuiltinMaterial[] }[] {
  return materialCatalog.categories.flatMap((c) => {
    const inCategory = items.filter((m) => m.category === c.id)
    return inCategory.length ? [{ category: c.id, label: c.label, items: inCategory }] : []
  })
}

// 内置模型（scene-pose-system data: 内置模型库）：平台自带的素体，放进场景写 model: {builtin}
// 和条目的 materials。条目来自 creative-scene/models/catalog.ts，这里只补资产库与资产面板要的展示。

/** 品类顺序也是内置模型的浏览顺序。 */
export const builtinModelCategories: Readonly<Record<string, string>> = {
  humanoid: '人形', weapon: '武器', handheld: '手持道具', support: '场景道具',
}

/** 离线渲染的静止姿势，make generate 从后端复制到 ./builtin/models/。 */
export const builtinModelThumbnail = (id: string) => new URL(`./builtin/models/${id.replace('@', '_')}.webp`, import.meta.url).href

/** 按文字筛选内置模型，规则同 filterBuiltin：名称、品类或来源资产名。 */
export function filterBuiltinModels(q: string, items: readonly BuiltinModel[] = builtinModels): BuiltinModel[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean)
  return items.filter((m) => {
    const text = [m.label, m.category, builtinModelCategories[m.category] ?? '', m.source.asset].join('\n').toLowerCase()
    return words.every((w) => text.includes(w))
  })
}

/** 离线白模缩略图。小于 Vite 内联阈值的图片也输出独立 WebP。 */
export const builtinPoseThumbnail = (id: string) => new URL(`./builtin/poses/${id.replace('@', '_')}.webp?no-inline`, import.meta.url).href

export function groupBuiltinPoses(items: readonly BuiltinPose[]) {
  return builtinPoseCategories.flatMap(({ id, label }) => {
    const poses = items.filter((pose) => pose.category === id)
    return poses.length ? [{ category: id, label, items: poses }] : []
  })
}

// Shared local query for read-only built-ins in the asset browser and rehearsal.
export function browseBuiltinPoses(q: LibraryQuery) {
  const all = filterBuiltinPoses(q.q, q.group)
  const frequency = new Map<string, number>()
  for (const row of all)
    for (const name of row.tags ?? []) frequency.set(name, (frequency.get(name) ?? 0) + 1)
  const tags = [...new Set(builtinPoses.flatMap((a) => a.tags ?? []))].map((name) => ({ id: name, name }))
  const rows = all.filter((a) => {
    const matches = (name: string) => a.tags?.includes(name) ?? false
    return !q.tags.length || (q.mode === 'any' ? q.tags.some(matches) : q.tags.every(matches))
  })
  if (q.sort === 'name') rows.sort((a, b) => a.label.localeCompare(b.label, 'zh-CN'))
  else rows.sort((a, b) => Number(b.category === 'cosplay') - Number(a.category === 'cosplay'))
  return { items: rows, tags, frequency }
}
