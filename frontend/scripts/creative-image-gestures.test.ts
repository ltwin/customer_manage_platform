import assert from 'node:assert/strict'
import test from 'node:test'
import {
  constrainedMove, direction, drawCrop, fitCrop, handles, resizeCrop, resizeCursor, resizeTransform, rotateDraft, rotationCursor,
  snapCropEdges,
} from '../src/creative-image/state/boxGestures.ts'
import { cropAspect, cropConstraint, cropGuides, freeCrop, nextGuide, swapCrop } from '../src/creative-image/state/crop.ts'
import { placementRect, placementTransform } from '../src/creative-image/state/placement.ts'

const image = { width: 801, height: 401 }
const initial = { ...placementTransform(image, image), tx: 34, ty: -27 }

test('every handle anchors the opposite point after rotation, translation and pixel rounding', () => {
  for (const rotationRad of [0, Math.PI / 2, -0.3, 2.37]) {
    const start = { ...initial, rotationRad, scaleX: 0.6, scaleY: 0.7 }
    for (const handle of handles) {
      const { x, y } = direction(handle)
      const anchor = (t: typeof start) => {
        const r = placementRect(image, t)
        return [
          r.x + r.width / 2 - (x * r.width * Math.cos(rotationRad) - y * r.height * Math.sin(rotationRad)) / 2,
          r.y + r.height / 2 - (y * r.height * Math.cos(rotationRad) + x * r.width * Math.sin(rotationRad)) / 2,
        ]
      }
      for (const linked of [false, true]) {
        const next = resizeTransform(start, image, handle, 62, -41, linked, false)
        const expected = anchor(start)
        anchor(next).forEach((n, i) => assert.ok(Math.abs(n - expected[i]) < 0.501, handle))
        if (linked) assert.ok(Math.abs(next.scaleX / next.scaleY - 6 / 7) < 1e-10)
        if (!linked && !x) assert.equal(next.scaleX, start.scaleX)
        if (!linked && !y) assert.equal(next.scaleY, start.scaleY)
      }
    }
  }
})

test('unlinked sides, centre resize, rotated cursor and minimum dimensions', () => {
  const size = { width: 800, height: 400 }
  const t = placementTransform(size, size)
  assert.deepEqual(placementRect(size, resizeTransform(t, size, 'w', 80, -5, false, false)),
    { x: 80, y: 0, width: 720, height: 400 })
  assert.deepEqual(placementRect(size, resizeTransform(t, size, 'e', 80, -5, true, true)),
    { x: -80, y: -40, width: 960, height: 480 })
  assert.equal(placementRect(size, resizeTransform(t, size, 's', 0, -600, false, false)).height, 1)
  assert.equal(resizeCursor('n', Math.PI / 2), 'ew-resize')
  assert.equal(resizeCursor('ne', -Math.PI / 4), 'ns-resize')
})

test('rotation cursor faces away from the layer with a fixed hotspot across the angle seam', () => {
  for (const angle of [0, 15, 45, 90, 135, 180, 225, 270, 315, 355]) {
    const rad = angle * Math.PI / 180
    const cursor = rotationCursor(90 * Math.sin(rad), -90 * Math.cos(rad))
    assert.ok(decodeURIComponent(cursor).includes(`rotate(${angle} 14 14)`))
    assert.ok(cursor.endsWith(' 14 14, crosshair'))
  }
  assert.equal(rotationCursor(-1, -100), rotationCursor(1, -100))
  assert.equal(rotationCursor(0, 0), rotationCursor(0, -1))
})

test('rotation tracks the angle around the centre through the wrap point and snaps to 15°', () => {
  const angle = (x: number, y: number) => rotateDraft(initial, { x: 100, y: 0 }, { x, y }, true).rotationRad
  assert.equal(angle(0, -100), -Math.PI / 2)
  assert.ok(Math.abs(angle(100, 50) - Math.PI / 6) < 1e-12)
  assert.ok(Math.abs(rotateDraft(initial, { x: -100, y: 1 }, { x: -100, y: -1 }, false).rotationRad - 0.02) < 0.001)
  assert.deepEqual(constrainedMove(34, -3, true), { x: 34, y: 0 })
})

test('crop drawing works in all directions, from the centre and beyond the canvas', () => {
  const origin = { x: 30, y: 40 }
  assert.deepEqual(drawCrop(origin, -90, -50, null, false), { x: -60, y: -10, width: 90, height: 50 })
  assert.deepEqual(drawCrop(origin, -50, 90, 1, true), { x: -60, y: -50, width: 180, height: 180 })
  assert.deepEqual(drawCrop(origin, 32, -20, 2, false), { x: 30, y: 20, width: 40, height: 20 })
  assert.deepEqual(drawCrop(origin, 30, 40, null, false), { ...origin, width: 30, height: 40 })
})

test('crop presets centre the frame, constrain side handles and respect the edge limit', () => {
  const rect = { x: 20, y: 10, width: 800, height: 600 }
  assert.deepEqual(fitCrop(rect, 16 / 9), { x: 20, y: 85, width: 800, height: 450 })
  assert.deepEqual(resizeCrop(rect, 'se', 30, -40, 4 / 3, false), rect, 'tangential motion does not resize')
  assert.deepEqual(resizeCrop(rect, 'n', 40, 120, 4 / 3, false), { x: 100, y: 130, width: 640, height: 480 })
  assert.deepEqual(resizeCrop(rect, 'sw', 20, 80, null, true), { x: 40, y: -70, width: 760, height: 760 })
  assert.deepEqual(resizeCrop(rect, 'e', 40000, 0, 2, false), { x: 20, y: -4690, width: 20000, height: 10000 })
  assert.equal(resizeCrop(rect, 'ne', -900, 0, null, false).width, 1)
})

test('snap only the sides being restored, including retained pixels at negative offsets', () => {
  const full = { x: -1190, y: -155, width: 10109, height: 4542 }
  const near = { x: -1186, y: -154, width: 10101, height: 4540 }
  assert.deepEqual(snapCropEdges(near, 'w', full, 6), { ...near, x: -1190, width: 10105 })
  const topLeft = snapCropEdges(near, 'nw', full, 6)
  assert.deepEqual(snapCropEdges(topLeft, 'se', full, 6), full)
  assert.deepEqual(snapCropEdges(near, 'w', full, 3), near)
})

test('crop modes keep pixel dimensions independent from presets, and preserve odd centres across swaps', () => {
  assert.equal(cropAspect(freeCrop), null)
  assert.equal(cropAspect({ ...freeCrop, width: '16' }), null)
  assert.equal(cropAspect(cropConstraint('pixels', image)), null)
  assert.equal(cropAspect(cropConstraint('16:9', image)), 16 / 9)
  assert.deepEqual(cropConstraint('original', { width: 6000, height: 4000 }),
    { preset: 'original', width: '3', height: '2' })
  assert.equal(cropAspect({ ...freeCrop, width: '2.35', height: '1' }), 2.35)
  const r = { x: -317, y: 62, width: 321, height: 162 }
  assert.deepEqual(swapCrop(swapCrop(r)), r)
  for (const { value } of cropGuides) {
    assert.equal(cropGuides.reduce((g) => nextGuide(g), value), value)
  }
})
