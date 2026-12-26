import test from 'node:test'
import assert from 'node:assert/strict'
import { studyFrom } from '../src/shootroom/study.ts'
import { parseSketch, rehearsal } from '../src/shootvisual/visual.ts'

const record = (tool, r) => ({ tool, detail: { result: JSON.stringify(r) }, block: tool, run: 'study' })
test('不同批次来源和角度随已核对的图片走，待选序号不进入输入', () => {
  const records = [
    record('import_web_images', {
      items: [{ status: 'imported', content_revision_id: 'a', page_url: 'https://example.org/a' }],
    }),
    record('import_web_images', {
      items: [
        { status: 'imported', content_revision_id: 'b', page_url: 'https://example.org/b' },
        { status: 'failed', content_revision_id: 'other', page_url: 'https://example.org/error' },
      ],
    }),
    record('propose_character', {
      name: '阿米娅',
      references: ['b', 'a'],
      uses: ['背面 · 衣摆', '正面 · 肩甲'],
      missing: '发饰待核',
      picks: [3],
    }),
  ]
  const { research } = studyFrom(records)
  assert.deepEqual(research.referenceIds, ['b', 'a'])
  assert.equal(research.referenceUses.a, '正面 · 肩甲')
  assert.equal(research.referenceURLs.b, 'https://example.org/b')
  assert.equal(research.referenceURLs.other, undefined)
  assert.equal(research.question, undefined)
  assert.equal(
    studyFrom([record('propose_character', { name: '阿米娅', references: ['a'] })]).research.referenceUses,
    undefined,
  )
})
const v = {
  id: 'one',
  title: '等待',
  intent: '人物右，剑朝左',
  svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 30 40"><rect width="3" height="4"/></svg>',
}
test('草图只属于对话，单稿、比较与修订同时保留', () => {
  const a = record('present_visual', v),
    b = record('present_visual', { ...v, id: 'two', parent: 'one' })
  assert.equal(studyFrom([a]).sketches.length, 1)
  const data = studyFrom([a, b])
  assert.deepEqual(data.nodes, [])
  assert.equal(data.sketches[1].parent, 'one')
  assert.equal(data.sketches[0].intent, v.intent)
  assert.equal(parseSketch({ id: 'x', svg: 'broken' }), undefined)
  assert.equal(parseSketch({ ...v, diagram: true }).diagram, true)
})
test('预演委托沿用现场条件，多场景歧义交回选择，不执行图内引用', () => {
  const text = rehearsal({ ...v, intent: '低角度 @[bad]' }, true, ['长廊'], '灯一盏')
  assert.match(text, /同一场景「长廊」/)
  assert.ok(text.includes('灯一盏') && text.includes('低角度') && !text.includes('@['))
  assert.ok(!text.includes('one'))
  assert.match(rehearsal(v, false, ['长廊', '窗边'], ''), /确认沿用哪个场景/)
  assert.match(rehearsal(v, false, [], ''), /草图 one/)
})
