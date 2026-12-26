import test from 'node:test'
import assert from 'node:assert/strict'
import { directionIssue, restyle, coverage, inspectionOf } from '../src/shootgeneration/artDirection.ts'
import { fromOffer, promptStyle } from '../src/shootgeneration/parameters.ts'
import { studyFrom } from '../src/shootroom/study.ts'
const v = {
  status: 'awaiting_confirmation',
  purpose: 'character_sheet',
  node_id: 'cwnode_1',
  art_cel: '设定图画风：2D 赛璐璐\n硬边平涂',
  art_cg: '设定图画风：半写实 CG\n连续明暗，织物厚度',
  art_realistic: '设定图画风：写实摄影\n真实皮肤纹理',
}
test('画风随确认卡一起恢复，整段替换、手改保留，实际正文冲突被拦截', () => {
  const { art } = fromOffer(v, 'run', 'block')
  let p = {
    text: v.art_cel + '\n等高正侧背全身。\n手改 左袖多留两厘米。',
    references: [{ content_revision_id: 'ccrv_a' }],
    model_key: 'g',
  }
  for (const style of ['cg', 'realistic', 'cel', 'cg']) {
    p = restyle(p, style, art)
    assert.equal(promptStyle(p.text, 'cel'), style)
    assert.equal(p.text, art[style] + '\n等高正侧背全身。\n手改 左袖多留两厘米。')
    assert.equal(directionIssue(p.text, style), '')
    assert.equal(p.references[0].content_revision_id, 'ccrv_a')
  }
  for (const note of ['精细干净的赛璐璐上色', '精细的 2D 赛璐璐角色设定图', 'cel-shaded', 'photorealistic']) {
    const q = restyle({ ...p, text: p.text + '\n' + note }, 'cg', art)
    assert.ok(q.text.includes(note))
    assert.ok(directionIssue(q.text, 'cg'))
  }
})
test('助手只对实际通过的修订展示核验，手换图、删除、换序时失效', () => {
  const items = ['a', 'b'].map((revision, i) => ({
    revision,
    status: 'match',
    seen: '衣领',
    view: i ? 'partial' : 'front',
  }))
  const check = inspectionOf({ items, gaps: ['侧面', '背面'], supplement: '已查侧后' })
  assert.equal(coverage(check, ['a', 'b']).gaps.length, 2)
  for (const ids of [['a'], ['a', 'c'], ['b', 'a']]) assert.equal(coverage(check, ids), undefined)
  assert.equal(inspectionOf({ items: [{ ...items[0], status: 'wrong_person' }] }), undefined)
  assert.ok(studyFrom([]))
})

import { parseCheck, checkNames } from '../src/shootgeneration/review.ts'
test('缺项和重复项不能签发，错位与推演不能被总评通过掩盖', () => {
  const checks = Object.keys(checkNames).map((key) => ({ key, result: 'pass', evidence: '三面一致' }))
  const v = {
    checks,
    verdict: 'pass',
    note: '初步核验',
    output: 'cwnode_1',
    picture: 'ccrv_1',
    execution: 'cwexec_1',
  }
  assert.equal(parseCheck(v).verdict, 'pass')
  checks[4].result = 'unsure'
  assert.equal(parseCheck(v).verdict, 'unsure')
  checks[2].result = 'revise'
  assert.equal(parseCheck(v).verdict, 'revise')
  checks[0].key = 'style'
  assert.equal(parseCheck(v), undefined)
})

import { packOutfit } from '../../docs/prototypes/creative-workspace/v22/pack.mjs'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
test('四个入口共享多视角和画风规则，核验能力在重复安装后仍然唯一', () => {
  const dir = mkdtempSync(join(tmpdir(), 'shoot22-'))
  try {
    packOutfit(dir)
    packOutfit(dir)
    for (const slug of ['character-card', 'character-sheet', 'cosplay-shoot-planning', 'shoot-direction']) {
      const folder = join(dir, slug + '.v1')
      const body = readFileSync(join(folder, 'SKILL.md'), 'utf8')
      assert.match(body, /再按缺口换语言/)
      assert.match(body, /不增加视角/)
      assert.match(body, /独立复核/)
      assert.match(body, /艺术方向/)
      assert.doesNotMatch(body, /有图且造型明确，直接继续/)
      const tools = JSON.parse(readFileSync(join(folder, 'manifest.json'), 'utf8')).required_tools
      for (const name of ['inspect_outfit@1', 'verify_outfit@1'])
        assert.equal(tools.filter((t) => t === name).length, 1)
    }
    assert.match(readFileSync(join(dir, 'generation-review.v1/SKILL.md'), 'utf8'), /inference/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
test('生成选项返回后，相同运行中迟到的角色提案不能替换原始资料', () => {
  const event = (tool, payload) => ({
    tool,
    detail: { result: JSON.stringify(payload) },
    run: 'a',
    block: 'b',
  })
  const result = studyFrom([
    event('propose_character', { name: '旅人', appearance: '右肩甲' }),
    event('propose_generation', v),
    event('propose_character', { name: '错误', appearance: '左肩甲' }),
  ])
  assert.equal(result.research.appearance, '右肩甲')
  assert.equal(result.offer.art.cg, v.art_cg)
})
