import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { storyboardPrompt, draftNote } from '../src/shootset/mjDraft.ts'
import { changeRow, fromProposal } from '../src/shootset/group.ts'
import { packInspiration } from '../../docs/prototypes/creative-workspace/v31/pack.mjs'

const wide = {
  id: 'a',
  title: '起跳',
  method: 'CG 全合成',
  framing: '大景全身',
  aspect: '21:9',
  viewpoint: '低机位',
  tilt: '荷兰角',
  focal_mm: 28,
  beat: '右膝提起，左腿后伸',
  practical: '坐姿支撑',
  post: '移除支撑',
  inspiration: '借俯视画稿肩髋关系',
  light: '拍摄灯位',
  mood: '轻快',
  projection: 'Sky visible around the entire silhouette. Underside of distant girders at frame left.',
  prompt: 'An airborne dancer glides diagonally, back leg long, front knee folded.',
}

test('V31 only the target view and visible subject reach MJ, without reference camera, rigging or staging notes', () => {
  const full = storyboardPrompt(wide)
  assert.match(full, /^Low-angle shot from below, camera looking up, 28mm lens, Dutch angle, wide shot/)
  assert.ok(full.includes('below both feet'))
  assert.ok(full.indexOf(wide.projection) < full.indexOf('An airborne dancer'))
  assert.doesNotMatch(full, /21:9|支撑|灯位|俯视/)
  assert.equal(draftNote(wide, full), '')
  assert.match(
    storyboardPrompt({ ...wide, viewpoint: '高机位', tilt: '保持水平', framing: '近景，裁到胸上' }),
    /looking down, 28mm lens, level horizon, chest-up portrait/,
  )
  assert.ok(
    [
      ...storyboardPrompt({
        ...wide,
        focal_mm: 800,
        viewpoint: '高机位',
        tilt: '保持水平',
        projection: 'p'.repeat(220),
        prompt: 'x'.repeat(620),
      }),
    ].length <= 1024,
  )
})

test('V31 previous high-risk combinations are reviewable without disallowing an airborne pose', () => {
  assert.match(draftNote(wide, 'Leaping above a distant city, reflected highlights.'), /俯视/)
  assert.match(draftNote(wide, 'A gloved hand thrust towards the lens.'), /裁掉/)
  assert.match(draftNote(wide, 'Camera looking down onto the plaza.'), /冲突/)
  assert.equal(draftNote(wide, 'She is looking down from the ledge, sky behind her.'), '')
  assert.equal(draftNote({ ...wide, framing: '近景' }, 'A palm toward the lens.'), '')
})

test('V31 changing a shot invalidates its old view, retaining unaffected prompts and references', () => {
  const g = fromProposal({
    subject: 'demo',
    shots: [
      { ...wide, pick_revisions: ['r'] },
      { ...wide, id: 'b' },
    ],
  })
  for (const edit of [
    { viewpoint: '高机位' },
    { tilt: '保持水平' },
    { beat: '回头' },
    { framing: '半身' },
    { aspect: '2:3' },
  ]) {
    const next = changeRow(g, 'a', edit, true)
    assert.equal(next.rows[1], g.rows[1])
    const s = next.rows[0]
    assert.deepEqual(s.pick_revisions, ['r'])
    assert.equal(s.prompt, undefined)
    assert.equal(s.projection, undefined)
    assert.doesNotMatch(storyboardPrompt(s), /girders|glides|灯位|支撑/)
    assert.match(draftNote(s, storyboardPrompt(s)), /原英文提示已停用/)
  }
  assert.equal(changeRow(g, 'a', { title: '另一个标题' }, true).rows[0].prompt, wide.prompt)
  assert.equal(changeRow(g, 'a', { viewpoint: '高机位' }).rows[0].prompt, wide.prompt)
})

test('V31 packed planning skills agree on view, crop, proof and handoff, research stays separate', () => {
  const dir = mkdtempSync(join(tmpdir(), 'shot-design-'))
  try {
    packInspiration(dir)
    const skill = (name) => readFileSync(join(dir, name + '.v1', 'SKILL.md'), 'utf8')
    for (const name of ['shoot-set', 'shoot-direction', 'shoot-previs', 'cosplay-shoot-planning']) {
      const text = skill(name)
      assert.equal(text.split('## 从参考到分镜脚本').length, 2)
      assert.ok(text.indexOf('## 灵感搜索') < text.indexOf('## 从参考到分镜脚本'))
      for (const part of [
        'projection',
        'pick_numbers',
        '低机位可以远拍',
        '可见面',
        '只给关键词',
        '离线',
        '不外发原图',
        '人物底片',
        '真人底片',
        '脚下城市全貌',
      ])
        assert.ok(text.includes(part), name + ' ' + part)
      assert.doesNotMatch(text, /组照的三个时点|直接 propose_shots|自动前置焦距/)
    }
    assert.match(skill('cosplay-shoot-planning'), /设定图参考/)
    assert.doesNotMatch(skill('visual-research'), /propose_shots|英文成图正文/)
    assert.match(skill('shoot-audition'), /保留已确认视角/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
