import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { packPicker } from '../../docs/prototypes/creative-workspace/v28/pack.mjs'
import { chosen, collect, locator, message, sorted } from '../src/shootsearch/picker.ts'
import { readChoices } from '../src/shootset/choices.ts'

test('手动搜索只排本地结果，跨组去重，发给助手的编号与选择顺序相同', () => {
  const pages = ['a', 'b'].map((id, i) => ({
    platform: 'xiaohongshu',
    search_id: id,
    query: id,
    items: [
      { number: 1, image_id: 's', post_id: '123456', title: '同帖', likes: 18, width: 1, height: 1 },
      {
        number: 2,
        image_id: id,
        title: '同帖',
        post_id: '123456',
        width: 3,
        height: 2,
        likes: i ? 100 : undefined,
      },
    ],
  }))
  const pool = collect(pages, [], [])
  assert.equal(pool.length, 3)
  assert.deepEqual(
    sorted(pool, 'likes', 'any').map((x) => x.id),
    ['b', 's', 'a'],
  )
  assert.deepEqual(
    sorted(pool, 'default', 'wide').map((x) => x.id),
    ['a', 'b'],
  )
  const draft = { ids: ['b', 'a'], notes: { a: '只借光' }, note: '注意持剑手' }
  const picks = chosen(pool, draft.ids)
  assert.equal(locator(picks[0]).search_id, 'b')
  assert.equal(locator(picks[0]).number, 2)
  assert.match(message(picks, draft), /图片 2 · 只借光\n注意持剑手/)
})
test('选择单允许八镜并明确本次调研授权', () => {
  for (const s of ['允许小红书公开搜图与看图，先交我选图', '本次离线']) {
    const text = [
      '开始规划 · 逐镜制作方式',
      ...Array.from({ length: 8 }, (_, i) => '0' + (i + 1) + ' · 实拍'),
      '视觉调研 · ' + s,
      '选择单 ccrn_123',
    ].join('\n')
    assert.equal(readChoices(text).values.length, 8)
    assert.equal(readChoices(text.replace(s, '自行决定')), undefined)
  }
})
test('组照授权、先选后提案和独立搜索各自有明确规则', () => {
  const dir = mkdtempSync(join(tmpdir(), 'shoot28-'))
  try {
    packPicker(dir)
    packPicker(dir)
    for (const name of [
      'shoot-set',
      'cosplay-shoot-planning',
      'shoot-previs',
      'shoot-direction',
      'visual-research',
    ]) {
      const src = readFileSync(join(dir, name + '.v1/SKILL.md'), 'utf8')
      assert.match(src, /allowed-tools: present_search_results search_social/)
      assert.match(src, /先核对本轮授权/)
      if (name === 'visual-research') {
        assert.doesNotMatch(src, /social-after: production/)
        continue
      }
      assert.match(src, /social-after: production/)
      assert.match(src, /本次离线/)
      assert.match(src, /pick_numbers/)
      assert.match(src, /未收到选图前不写整组方向/)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
