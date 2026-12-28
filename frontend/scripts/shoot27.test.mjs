import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { packSocial } from '../../docs/prototypes/creative-workspace/v27/pack.mjs'
import { socialGallery } from '../src/shootstudio/social.ts'
import { pictures, mention } from '../src/shootstudio/research.ts'

test('所有调研入口共用平台规则，单独开放社媒，不强依赖联网', () => {
  const dir = mkdtempSync(join(tmpdir(), 'shoot27-'))
  try {
    packSocial(dir)
    packSocial(dir)
    for (const name of [
      'shoot-set',
      'cosplay-shoot-planning',
      'shoot-direction',
      'shoot-previs',
      'visual-research',
    ]) {
      const file = (key) => readFileSync(join(dir, name + '.v1', key), 'utf8')
      const skill = file('SKILL.md')
      assert.match(skill, /^allowed-tools: .*search_social.*preview_web_images.*select_references/m)
      assert.doesNotMatch(skill, /site:xiaohongshu.com/)
      for (const s of [
        '只获准特定平台',
        '不能当作人体动作依据',
        '实际借鉴',
        '暗调场照',
        '只引用',
        '实际收到图',
        '原编号',
        'next_cursor',
      ])
        assert.ok(skill.includes(s), name + s)
      assert.equal(skill.includes('social-after: production'), name !== 'visual-research')
      if (name !== 'visual-research') {
        assert.match(skill, /不发站外请求/)
        assert.match(skill, /仅第一行/)
        assert.match(skill, /propose_shots 每镜/)
      }
      assert.ok(!JSON.parse(file('manifest.json')).required_tools.some((s) => s.startsWith('search_social')))
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('社媒总览保留 20 张编号及空位，引用只带受信编号', () => {
  const items = pictures([
    {
      search: 'ccst_abc',
      purpose: 'pose',
      run: 'run',
      block: 'block',
      png: 'a',
      cells: Array.from({ length: 20 }, (_, i) => ({
        number: i + 1,
        available: i !== 8,
        title: 'unsafe',
        page: 'https://www.xiaohongshu.com/explore/note',
      })),
    },
  ])
  assert.equal(items.length, 20)
  assert.equal(items[8].image, undefined)
  assert.equal(items[19].size, '400% 500%')
  assert.equal(items[19].position, '100% 100%')
  assert.match(mention(items[19]), /20 张.*ccst_abc/)
  assert.doesNotMatch(mention(items[19]), /unsafe|xiaohongshu/)
})

test('同图多用途只占一个位置，跨检索同号、未看图与缺图仍能区分', () => {
  const page = {
    run: 'r',
    block: 'a',
    platform: 'xiaohongshu',
    search_id: 'ccst_abc',
    query: '近卫阿米娅 cos',
    items: [1, 2, 3].map((number) => ({ number, post_id: 'same', image_id: String(number), title: '标题' })),
  }
  const one = {
    run: 'r',
    block: 'a',
    search: page.search_id,
    png: 'data',
    cells: [
      { number: 1, title: 'a', page: '', available: true },
      { number: 2, title: 'b', page: '', available: false },
    ],
  }
  const seen = pictures([
    { ...one, purpose: 'pose' },
    { ...one, purpose: 'composition' },
    { ...one, block: 'b', search: 'ccst_def' },
  ])
  const picks = ['pose', 'composition'].map((purpose) => ({
    selection_id: purpose,
    purpose,
    items: [{ run: 'r', block: 'a', number: 1, use: purpose }],
  }))
  const [first, gap, unseen] = socialGallery(page, seen, picks)
  assert.equal(first.use, 'pose · composition')
  assert.equal(gap.available, false)
  assert.equal(gap.unseen, false)
  assert.equal(unseen.unseen, true)
  assert.equal(unseen.page, 'https://www.xiaohongshu.com/explore/same')
  assert.equal(unseen.image, undefined)
})
