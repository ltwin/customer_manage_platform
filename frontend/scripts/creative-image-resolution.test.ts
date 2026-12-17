import assert from 'node:assert/strict'
import test from 'node:test'
import { ReviewMask, visibleConflict, type PixelReviewPlan } from '../src/creative-image/state/pixelReview.ts'
import { applySelection, coverageAt } from '../src/creative-image/state/selection.ts'
import { resolvePixels } from '../src/creative-image/workers/pixelResolution.ts'

const size = { width: 512, height: 192 }
const plan: PixelReviewPlan = {
  format: 'r8', default: 0, base: 'b', head: 'h', proposal: 'p', historyComplete: true,
  intermediate: [], protections: [], offset_x: 15, offset_y: -8,
}
const cells = [0, 1].map(tx => ({
  tx, ty: 0, x: tx * 256 - plan.offset_x, y: -plan.offset_y, width: 256, height: 192, format: plan.format,
}))

test('30px 羽化发丝局部代办跨块保留手修眼部，重涂不会扩大选区或重复羽化', () => {
  const selection = applySelection(null, size, { type: 'draw', feather: 30, op: 'replace',
    shape: { kind: 'ellipse', points: [{ x: 60, y: 10 }, { x: 452, y: 170 }] } })
  const review = new ReviewMask(selection)
  for (const cell of cells) {
    const overlap = new Uint8Array(cell.width * cell.height).fill(255)
    // An independent change on this row must not be auto-applied by a delegate.
    overlap.fill(0, 0, cell.width)
    review.add(cell, visibleConflict(cell, overlap, plan, size)!)
  }
  const before = structuredClone(review.selected())
  review.begin({ x: 185, y: 90 }, 60, true)
  review.move({ x: 327, y: 90 })
  assert.ok(review.end())
  const eyesExcluded = structuredClone(review.selected())
  review.history(false)
  assert.deepEqual(review.selected(), before)
  review.history(true)
  assert.deepEqual(review.selected(), eyesExcluded)
  review.begin({ x: 60, y: 90 }, 52, false)
  assert.equal(review.end(), false)
  const frozen = applySelection(null, size, { type: 'mask', background: 0, op: 'replace', tiles: review.selected() })
  let transition = 0, unchanged = 0
  for (const cell of cells) {
    const count = cell.width * cell.height
    const region = review.region(cell)!
    const head = new Uint8Array(count).fill(245)
    head.fill(100, 0, cell.width)
    const result = resolvePixels({ ...cell, head, base: new Uint8Array(count).fill(100),
      proposal: new Uint8Array(count).fill(5), protectedMask: new Uint8Array(count).fill(255), region })
    for (let i = 0; i < count; i++) {
      const x = (i % cell.width) + cell.tx * cell.width
      const y = Math.floor(i / cell.width)
      const r = coverageAt(frozen, x, y)
      assert.equal(r, region[i])
      assert.ok(r <= coverageAt(selection, x, y))
      if (y === 0 || (x >= 185 && x <= 327 && y >= 70 && y <= 110)) {
        assert.equal(r, 0)
        assert.equal(result.pixels[i], head[i])
        unchanged++
      }
      if (y === 90 && x < 100 && r > 0 && r < 255) {
        assert.equal(r, coverageAt(selection, x, y))
        transition++
      }
      assert.equal(result.pixels[i], Math.round((head[i]! * (255 - r) + 5 * r) / 255))
    }
  }
  assert.equal(unchanged, 512 + 143 * 41)
  assert.ok(transition > 30)
})
