import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { packChildren } from '../../docs/prototypes/creative-workspace/v25/pack.mjs'
import { childReport } from '../src/shootstudio/childReport.ts'

test('V25 由主创 Skill 决定委托，不给主创签发两类审片报告的权限', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'delegation-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  packChildren(root)
  for (const key of ['shoot-audition', 'shoot-direction', 'shoot-previs', 'cosplay-shoot-planning']) {
    const read = (file) => readFileSync(join(root, key + '.v1', file), 'utf8')
    const skill = read('SKILL.md')
    assert.match(skill, /^allowed-tools: .*delegate_task/m)
    assert.match(skill, /visual-reviewer/)
    assert.match(skill, /researcher/)
    assert.match(skill, /跳过时不得派遣/)
    assert.doesNotMatch(skill + read('manifest.json'), /observe_frames|review_frames|即派遣|已附带派遣/)
  }
})
test('审片与本地核对共用工具，旧任务、第二阶段缺失或证据不齐不能被当成审片', () => {
  const review = {
    agent: 'visual-reviewer',
    task_id: 't',
    parent_run_id: 'r',
    stages: 2,
    report: { study: 's', items: [{}], observations: ['a'] },
  }
  assert.equal(childReport(review, 'r')?.kind, 'visual')
  assert.equal(childReport(review, 'old'), undefined)
  assert.equal(childReport({ ...review, stages: 1 }, 'r'), undefined)
  assert.equal(childReport({ ...review, report: { ...review.report, items: [] } }, 'r'), undefined)
  assert.equal(childReport({ ...review, agent: 'general' }, 'r'), undefined)
  const local = {
    ...review,
    agent: 'researcher',
    stages: 1,
    report: { sources: ['ref'], evidence: [], unknown: '道具' },
  }
  assert.equal(childReport(local, 'r')?.kind, 'sources')
})
