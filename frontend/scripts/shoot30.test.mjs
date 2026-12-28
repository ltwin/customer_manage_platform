import test from 'node:test'
import assert from 'node:assert/strict'
import { sets, edge } from './shoot30-fixtures.mjs'
test('V30 anonymous rank replay, two pages with preserved origin and independent labels', () => {
  let same = 0,
    ai = 0,
    replaced = 0,
    first = 0,
    second = 0,
    clean = 0
  for (const { old, batch, filtered } of sets) {
    const a = batch.slice(0, 20),
      b = batch.slice(20, 40)
    assert.deepEqual([a.length, b.length, batch.slice(40).length], [20, 20, 0])
    assert.equal(new Set([...a, ...b].map((x) => x.image_id)).size, 40)
    const direct = (rows) => rows.filter((x) => !x.board_only).length
    assert.equal(direct(old), 0)
    same += a.filter((x, i) => old[i]?.image_id === x.image_id).length
    ai += a.filter((x) => x.ai).length
    replaced += a.filter((x) => x.ai && !filtered.some((y) => x.image_id === y.image_id)).length
    first += direct(a)
    second += direct(b)
    clean += direct(filtered)
  }
  assert.deepEqual(
    { same, ai, replaced, first, second, clean },
    { same: 60, ai: 9, replaced: 8, first: 29, second: 17, clean: 28 },
  )
  assert.equal(sets[1].batch[15].ai, true)
  assert.equal(sets[1].filtered[15].ai, false)
  assert.equal(edge.missing[0].ai, undefined)
  assert.doesNotMatch(JSON.stringify(sets), /https?:|token|author|secret|api_key/i)
})
import { signature, cluster, aiLabel } from '../src/inspiration/similar.ts'
import { packInspiration } from '../../docs/prototypes/creative-workspace/v30/pack.mjs'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
test('V30 similar figures can be unfolded and selected without merging stages', () => {
  const photos = ['A02', 'A07', 'B06', 'B18', 'C02', 'C06', 'C19'].map((id) => ({ id, aspect: 0.67 }))
  const known = new Map(
    photos.map(({ id }, i) => [
      id,
      signature(
        Array.from(
          { length: 576 },
          (_, k) =>
            127 +
            55 * Math.sin(((i < 4 ? Math.floor(i / 2) + 1 : i + 1) * k) / 40) +
            (i % 2 ? 3 * Math.cos(k) : 0),
        ),
      ),
    ]),
  )
  const { covers, groups, hidden } = cluster(photos, known)
  assert.equal(hidden, 2)
  assert.deepEqual(
    covers.map((p) => p.id),
    ['A02', 'B06', 'C02', 'C06', 'C19'],
  )
  assert.equal(groups.get('A02')[1].id, 'A07')
  assert.equal(groups.get('B18')[0].id, 'B06')
  assert.equal(signature(Array(576).fill(0)), undefined)
  assert.deepEqual(
    [sets[1].batch, sets[1].filtered, sets[1].old].map((items) => aiLabel({ number: 16, page: { items } })),
    ['有 AI 标记', '未标记 AI', '来源未提供 AI 标记'],
  )
})
test('V30 all five packed skills retain research ordering, consent and borrowing rules', () => {
  const out = mkdtempSync(join(tmpdir(), 'shoot30-'))
  try {
    packInspiration(out)
    for (const name of [
      'shoot-direction',
      'shoot-set',
      'cosplay-shoot-planning',
      'shoot-previs',
      'visual-research',
    ]) {
      const doc = readFileSync(join(out, name + '.v1/SKILL.md'), 'utf8')
      for (const key of [
        '角色版本 + 拍摄类型',
        '未确认有剑',
        'idol dance pose',
        '只要动作参考',
        '只给关键词',
        '服务故障不换词',
        '离线',
        '两站共用最多三次',
        '允许零推荐',
        '来信',
        '单张备注',
        '画板',
        'AI 标记',
      ])
        assert.ok(doc.includes(key), name + ' ' + key)
    }
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
})
