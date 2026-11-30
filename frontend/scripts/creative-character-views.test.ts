import test from 'node:test'
import assert from 'node:assert/strict'
import {
  characterViews,
  characterViewLabel,
} from '../src/creative-canvas/assets/character.ts'

test('characterViews includes turnaround with 设定图 label', () => {
  const values = characterViews.map((item) => item.value)
  assert.ok(values.includes('turnaround'))
  assert.equal(characterViewLabel('turnaround'), '设定图')
  assert.equal(characterViewLabel('front'), '正面')
  assert.equal(characterViewLabel('other'), '其他')
})
