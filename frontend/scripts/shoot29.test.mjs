import test from 'node:test'
import assert from 'node:assert/strict'
import { layout, inView, rankOf, stream, pageQuery, gallery } from '../src/inspiration/session.ts'
import { packInspiration } from '../../docs/prototypes/creative-workspace/v29/pack.mjs'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
test('V29 large collection keeps natural aspect ratio and a bounded viewport', () => {
  const photos = Array.from({ length: 1000 }, (_, i) => ({ aspect: [0.666, 1, 1.78, 2.33][i % 4] }))
  for (const w of [365, 1040, 1440]) {
    const { tiles, height } = layout(photos, w)
    const bottom = new Map()
    for (const t of tiles) {
      assert.ok(t.y >= (bottom.get(t.x) ?? 0))
      assert.ok(Math.abs(t.height - t.w / t.photo.aspect) <= 0.51)
      bottom.set(t.x, t.y + t.height)
    }
    for (const top of [0, height / 2, height - 800]) {
      const n = tiles.filter((x) => inView(x, top, 800)).length
      assert.ok(n > 0 && n < 70)
    }
  }
})
test('V29 server order, same post siblings, cross channel selection', () => {
  const page = {
    kind: 'note',
    sort: 'collect_count_descending',
    platform: 'xiaohongshu',
    items: ['b', 'a', 'b'].map((image_id, i) => ({
      image_id,
      post_id: 'abcdef',
      number: i + 1,
      width: 300,
      height: 200,
      likes: i * 20,
    })),
  }
  const pool = gallery([page, page], [])
  assert.deepEqual(
    stream([page], pool, 'wide').map((x) => x.id),
    ['b', 'a'],
  )
  assert.equal(stream([page], pool, 'tall').length, 0)
  assert.equal(pageQuery('a', rankOf(page)).sort, page.sort)
  assert.equal(pageQuery('b', 'image').type, 'image')
})
test('V29 skills distinguish human browsing, model curation and submitted references', () => {
  const dir = mkdtempSync(join(tmpdir(), 'inspiration29-'))
  try {
    packInspiration(dir)
    for (const skill of [
      'shoot-set',
      'cosplay-shoot-planning',
      'shoot-direction',
      'shoot-previs',
      'visual-research',
    ]) {
      const text = readFileSync(join(dir, skill + '.v1/SKILL.md'), 'utf8')
      assert.match(text, /## 灵感搜索/)
      assert.match(text, /只给关键词/)
      assert.match(text, /最多三次/)
      assert.match(text, /角色版本 \+ 拍摄类型/)
      assert.match(text, /阿米娅 漫展场照/)
      assert.match(text, /Pinterest 优先补动作和构图/)
      assert.match(text, /省略新增频道/)
      assert.doesNotMatch(text, /提供 2–4 个未检索|提供 3–6 个互补|将题材与画面难点分开/)
      assert.match(text, /我选择了以下搜索结果/)
      assert.doesNotMatch(text, /一般一至两次/)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('V29 dual source proposal receipts preserve explicit permission and keywords', async () => {
  const { readChoices, researchLines } = await import('../src/shootset/choices.ts')
  const { batchKey } = await import('../src/inspiration/session.ts')
  for (const line of Object.values(researchLines)) {
    const value = readChoices(['开始规划 · 逐镜制作方式', '01 · 实拍', line, '选择单 ccrn_demo'].join('\n'))
    assert.deepEqual(value?.values, ['实拍'])
  }
  assert.notEqual(batchKey('持剑', 'image', 'pinterest'), batchKey('持剑', 'image', 'xiaohongshu'))
  assert.deepEqual(pageQuery('female sword lunge', 'general', 'pinterest'), {
    query: 'female sword lunge',
    platform: 'pinterest',
    type: 'image',
    sort: '',
  })
})
