import assert from 'node:assert/strict'
import { test } from 'node:test'
import { executeLease, onlineJobs, pause, type ImageJob, type JobIO } from '../src/creative-image/host/jobs.ts'
import { draftFromInput, selectionSummary } from '../src/creative-image/host/input.ts'
import { applySelection } from '../src/creative-image/state/selection.ts'
import { draftTransform } from '../src/creative-image/engine/renderEdits.ts'
import { applyImageOps, type ImageOperation } from '../src/creative-image/state/apply.ts'
import { layerTransform } from '../src/creative-image/state/placement.ts'
import type { ImageLayer, ImageState } from '../src/creative-image/api.ts'

const job: ImageJob = { id: 'j', document_id: 'doc', revision: '12', kind: 'inspect_image', input: {},
  generation: 7, lease_token: 'opaque', lease_until: '2030-01-01T00:00:00Z', deadline_at: '2030-01-01T00:09:00Z' }
function ports(patch: Partial<JobIO>): JobIO {
  return { claim: async () => ({ job: null }), execute: async () => ({}),
    renew: async () => ({ lease_until: job.lease_until }),
    complete: async id => ({ id, state: 'succeeded', result: {} }),
    transient: () => false, ...patch }
}

test('失租中止当前候选和上传，禁止回包', async () => {
  let published = false
  const io = ports({
    renew: async (_, lease) => {
      assert.deepEqual(lease, { session_id: 'tab', lease_token: 'opaque', generation: 7 })
      throw new Error('lost')
    },
    execute: async (_, signal) => { await pause(500, signal); return {} },
    complete: async () => { published = true; throw new Error('late') },
  })
  await assert.rejects(executeLease(job, 'tab', io, new AbortController().signal, 5), { name: 'AbortError' })
  assert.equal(published, false)
})

test('应答丢失只重发原有回包，未重新渲染', async () => {
  let renders = 0
  const bodies: unknown[] = []
  await executeLease(job, 'session', ports({
    execute: async () => ({ upload_id: String(++renders) }),
    transient: () => true,
    complete: async (id, body) => {
      bodies.push(body)
      if (bodies.length === 1) throw new TypeError('fetch failed')
      return { id, state: 'succeeded', result: {} }
    },
  }), new AbortController().signal)
  assert.equal(renders, 1)
  assert.equal(bodies.length, 2)
  assert.deepEqual(bodies[0], bodies[1])
})

test('认领中多个失效合为一次，空队列停止，关页不再启动', async () => {
  const controller = new AbortController()
  let count = 0
  const wake = onlineJobs(ports({ claim: async claim => {
    count++
    assert.equal(claim.document_id, 'doc')
    assert.equal(claim.image_render, 'paint-v1')
    return { job: count === 2 ? job : null }
  } }), 'canvas', 'doc', 'session', controller.signal)
  await Promise.all([wake(), wake(), wake()])
  assert.equal(count, 3)
  controller.abort()
  await wake()
  assert.equal(count, 3)
})

test('选区摘要保留零覆盖，并按实际像素跨块统计', () => {
  const size = { width: 1030, height: 21 }
  const selected = applySelection(null, size, { type: 'draw', shape: { kind: 'rect',
    points: [{ x: 501, y: 3 }, { x: 1026, y: 20 }] }, feather: 0, op: 'replace' })
  assert.deepEqual(selectionSummary(selected), { empty: false, bounds: { x: 501, y: 3, width: 525, height: 17 } })
  const none = applySelection(applySelection(null, size, { type: 'all' }), size, { type: 'invert' })
  assert.deepEqual(selectionSummary(none), { empty: true })
})

test('助手与手工共用变换源网格，平移冻结采样，重复缩放保持原图', async () => {
  const bounds = { x: 0, y: 0, width: 512, height: 256 }
  const layer: ImageLayer = { id: 'a', name: 'A', kind: 'pixel', pixel_bounds: bounds,
    manifest_root_id: 'root', offset_x: 24, offset_y: -32, blend_mode: 'normal', opacity: 1,
    fill_opacity: 1, parent_id: null, order: 0, visible: true, color_tag: 'none', locked_all: false, locked_position: false }
  let state: ImageState = { schema_version: 1, layers: [layer], canvas: { width: 1024, height: 1024, ppi: 72, color_space: 'srgb8' } }
  const stage = { pixelsForRead: async () => new Map([['root', { tile_edge: 512 as const, bounds, pixel_format: 'rgba8' as const, tiles: [] }]]),
    stageMask: async () => assert.fail(), stagePixels: async () => assert.fail() }
  const gpu = { adoptImportedTile: () => {}, commitMaskTransform: async () => assert.fail() }
  const apply = async (input: Record<string, unknown>) => {
    const ops: ImageOperation[] = []
    const current = state.layers[0]
    await draftTransform(ops, current, draftFromInput(layerTransform(current), input), stage, gpu, await stage.pixelsForRead())
    state = applyImageOps(state, ops)
    return state.layers[0].transform_source
  }
  const original = await apply({ rotation_deg: 15, scale_x: 0.5, scale_y: 0.5 })
  assert.equal(original?.rotation_rad, 15 * Math.PI / 180)
  assert.deepEqual(await apply({ dx: 54, dy: -4 }), original)
  assert.equal((await apply({ scale_x: 2, scale_y: 2 }))?.manifest_root_id, 'root')
  assert.equal(await apply({ rotation_deg: -15 }), undefined)
  const pivot = draftFromInput(layerTransform(layer), { pivot: [0, 0], rotation_deg: 90 })
  assert.equal(Math.round(pivot.tx), -376)
  assert.equal(Math.round(pivot.ty), 184)
})
