import { test } from 'node:test'
import assert from 'node:assert/strict'
import { frameBudget, modes } from '../src/shootphoto/previewBudget.ts'
import { demoRedirect } from '../src/shootdemo/entry.ts'
test('V35 独立入口和响应时间预算', () => {
  assert.equal(demoRedirect('v34', '/v35'), 'http://127.0.0.1:8815/v35.html')
  for (const { value } of modes) {
    const fast = frameBudget(value, 9, 800, 2),
      slow = frameBudget(value, 80, 800, 2)
    assert.ok(slow.active <= fast.active && fast.active <= fast.steady)
    assert.ok(slow.interval >= fast.interval)
    assert.equal(slow.steady, fast.steady)
    assert.ok(frameBudget(value, 12, 3200, 2).steady <= 0.5)
  }
  assert.ok(frameBudget('auto', 52, 400, 2).freezeIndirect)
  assert.ok(frameBudget('quality', 8, 400, 2).steady > frameBudget('fast', 8, 400, 2).steady)
})
