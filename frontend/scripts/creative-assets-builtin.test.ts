import { blank } from '../src/creative-canvas/assets/query.ts'
import { builtinPoses, filterBuiltinPoses } from '../src/creative-scene/pose/builtin.ts'
import test from 'node:test'
import { materialCatalog } from '../src/creative-scene/materials/catalog.ts'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { browseBuiltinPoses, builtinCategories, builtinMaterial, builtinMaterials, builtinSlot, filterBuiltin, groupBuiltin, builtinPoseThumbnail, groupBuiltinPoses } from '../src/creative-canvas/assets/builtin.ts'

const ids = (items: readonly { id: string }[]) => items.map((m) => m.id)

test('every built-in material is listed with its category, size and thumbnail', () => {
  assert.equal(builtinMaterials.length, 46)
  const brick = builtinMaterial('red_brick@1')!
  assert.equal(brick.label, '红砖')
  assert.equal(brick.category, 'brick')
  assert.equal(brick.categoryLabel, '砖墙')
  assert.ok(brick.sizeM > 0)
  assert.equal(brick.source.license, 'CC0')
  for (const m of builtinMaterials) assert.ok(existsSync(fileURLToPath(m.thumbnail)), `${m.id} has no thumbnail`)
  assert.deepEqual(builtinSlot('red_brick@1'), { preset: 'red_brick@1', params: {} })
  // A built-in model's own textures are not offered, but are there for the slots that use them.
  assert.ok(!builtinMaterials.some((m) => m.id === 'ubc_female_body@1'))
  assert.equal(builtinMaterial('ubc_female_body@1')?.label, '女素体皮肤')
  assert.ok(!builtinCategories.some((c) => c.id === 'character'), 'no empty 角色 button')
  assert.equal(builtinCategories.length, 14)
})

test('the filter matches name, category and source asset, case aside, every word', () => {
  assert.deepEqual(ids(filterBuiltin('BRICK')), ['red_brick@1', 'brick_wall_001@1', 'medieval_blocks_03@1'])
  assert.deepEqual(ids(filterBuiltin('砖墙')), ['red_brick@1', 'brick_wall_001@1', 'medieval_blocks_03@1'])
  assert.deepEqual(ids(filterBuiltin('木地板')), ['wood_floor@1'])
  assert.deepEqual(ids(filterBuiltin('  metal   rust ')), ['rusty_metal_02@1'])
  assert.deepEqual(filterBuiltin('玻璃'), [])
  assert.equal(filterBuiltin('').length, 46)
})

test('groups follow the catalog’s category order and skip empty ones', () => {
  const groups = groupBuiltin(filterBuiltin('砖'))
  assert.deepEqual(
    groups.map((g) => [g.label, ids(g.items)]),
    [
      ['砖墙', ['red_brick@1', 'brick_wall_001@1', 'medieval_blocks_03@1']],
      ['瓷砖', ['floor_tiles_06@1', 'terrazzo_tiles@1']],
    ],
  )
  assert.deepEqual(groupBuiltin(builtinMaterials).map((g) => g.category), ['wood', 'stone', 'brick', 'concrete', 'metal', 'fabric', 'ground', 'tiles', 'roofing', 'leather', 'paint', 'plastic', 'rubber', 'composite'])
})

test('built-in poses group in category order and resolve all 109 static thumbnails', () => {
  assert.deepEqual(groupBuiltinPoses(filterBuiltinPoses('')).map((group) => [group.label, group.items.length]), [
    ['站姿', 1], ['坐姿', 1], ['动作', 1], ['手势', 1], ['人像', 2], ['Cosplay', 103],
  ])
  const groups = groupBuiltinPoses(filterBuiltinPoses('回眸', 'portrait'))
  assert.deepEqual(groups.map((group) => ids(group.items)), [['look_back@1']])
  for (const pose of builtinPoses) {
    const path = fileURLToPath(builtinPoseThumbnail(pose.id))
    assert.ok(path.endsWith(`/builtin/poses/${pose.id.replace('@', '_')}.webp`))
    assert.ok(existsSync(path))
  }
})

test('built-in poses use the same category, tag and description filters in the library and preview', () => {
  const all = browseBuiltinPoses(blank())
  assert.equal(all.items.length, 109)
  assert.equal(all.items[0]?.category, 'cosplay')
  assert.equal(all.frequency.get('Cosplay'), 103)
  const filter = { ...blank(), group: 'cosplay', tags: ['战斗', '双手'] }
  const both = browseBuiltinPoses(filter).items
  assert.ok(ids(both).includes('pose_cosplay_breakthrough@1'))
  assert.ok(both.every((p) => filter.tags.every((t) => p.tags?.includes(t))))
  const either = browseBuiltinPoses({ ...filter, mode: 'any' }).items
  assert.ok(either.length > both.length)
  assert.ok(either.every((p) => filter.tags.some((t) => p.tags?.includes(t))))
  assert.equal(browseBuiltinPoses({ ...filter, group: 'stand' }).items.length, 0)
  const byNote = browseBuiltinPoses({ ...blank(), q: '来势' }).items
  assert.ok(ids(byNote).includes('pose_cosplay_guard@1'))
  const byName = browseBuiltinPoses({ ...filter, sort: 'name' }).items
  assert.deepEqual(byName, [...both].sort((a, b) => a.label.localeCompare(b.label, 'zh-CN')))
})

test('industrial categories are registered and mixed Chinese and English tags are searchable', () => {
  assert.deepEqual(materialCatalog.categories.slice(-4).map((c) => c.id), ['paint','plastic','rubber','composite'])
  assert.deepEqual(ids(filterBuiltin('brushed 拉丝')), ['brushed_aluminium@1', 'brushed_stainless@1'])
  assert.deepEqual(ids(filterBuiltin('阳极氧化 anodized')), ['anodized_silver@1', 'anodized_blue@1', 'anodized_black@1'])
  assert.deepEqual(ids(filterBuiltin('复合材料')), ['carbon_twill@1', 'kevlar_weave@1'])
  for (const category of ['paint', 'plastic', 'rubber', 'composite']) {
    assert.ok(builtinMaterials.filter((m) => m.category === category).length >= 2)
  }
  const tagged = { ...builtinMaterials[0]!, tags: ['brushed', '阳极氧化'] }
  assert.deepEqual(filterBuiltin('BRUSHED 阳极', [tagged]), [tagged])
  assert.deepEqual(filterBuiltin('brushed 橡胶', [tagged]), [])
})
