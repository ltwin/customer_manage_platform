import test from 'node:test'
import assert from 'node:assert/strict'
import { exportAlbum } from '../src/creative-scene/shots/export.ts'
const camera = 'sobj_000000000000000000001'
const mk = (suffix, mm) => ({
  id: 'cshot_00000000-0000-4000-8000-00000000000' + suffix,
  generation: 1,
  revision: '2',
  title: '分镜 ' + suffix,
  camera_object_id: camera,
  frame: 0,
  focal_mm: mm,
  aspect: mm === 35 ? '21:9' : '2:3',
})
function stub() {
  const rows = [mk(1, 35), mk(2, 85)]
  const trace = [],
    uploads = [],
    placed = [],
    discarded = []
  let live = 0
  const deps = {
    snapshot: async (id, item, revision) => {
      trace.push(item.id)
      return {
        id,
        revision,
        shot_id: item.id,
        shot_frame: item,
        generation: item.generation,
        models: {},
        scene: {
          timeline: { fps: 24, markers: [] },
          render: { mode: 'clay', resolution: '1k' },
          environment: {
            sky: { kind: 'color', color: '#000000' },
            ambient: { color: '#ffffff', intensity: 0 },
            fog: null,
          },
          objects: [
            {
              id: camera,
              kind: 'camera',
              parent_id: null,
              order: 1,
              name: '同名机位',
              visible: true,
              locked: false,
              camera: { focal_mm: item.focal_mm, aspect: item.aspect },
              transform: { position: [0, 1, 5], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
            },
          ],
        },
      }
    },
    sleep: () => new Promise(() => {}),
    wait: async () => {},
    loadModels: async () => {},
    open: async (d) => {
      assert.equal(live++, 0, '两台渲染器并发')
      return {
        maxTextureSize: 8192,
        world: false,
        shoot: async (f) => {
          trace.push([f.width, f.height])
          return new Blob([d.shot_id])
        },
        setLook: async () => {},
        setScene: async () => {},
        confirm: async () => {},
        close: () => {
          live--
        },
      }
    },
    upload: async (f) => {
      const id = await f.text()
      uploads.push(id)
      return { id }
    },
    discard: async (f) => {
      discarded.push(f.id)
    },
    send: async (op, time, payload) => {
      placed.push({ op, time, payload })
      return { nodes: payload.shots }
    },
  }
  const submit = () =>
    exportAlbum(
      { documentID: 'd', canvasID: 'c', nodeID: 'n', shots: rows, pass: 'clay' },
      deps,
      new AbortController().signal,
      () => {},
    )
  return { deps, rows, trace, uploads, placed, discarded, submit, active: () => live }
}
test('V42 · 同一相机同一帧的两镜正序、逆序导出，按提交前的顺序放置', async () => {
  for (const reverse of [false, true]) {
    const f = stub()
    if (reverse) f.rows.reverse()
    const order = f.rows.map((s) => s.id)
    const sent = f.submit()
    f.rows.reverse()
    await sent
    assert.deepEqual(f.uploads, order)
    assert.equal(f.active(), 0)
    assert.equal(f.placed.length, 1)
    const shots = f.placed[0].payload.shots
    assert.deepEqual(
      shots.map((s) => s.shot.shot_id),
      order,
    )
    assert.deepEqual(
      shots.map((s) => s.images[0].upload_id),
      order,
    )
    const frames = f.trace.filter(Array.isArray)
    assert.equal(frames[0][0] > frames[0][1], !reverse)
    assert.equal(frames[1][0] > frames[1][1], reverse)
    assert.deepEqual(f.discarded, [])
  }
})
test('V42 · 第二镜换代后停止整批放置，释放第一张暂存', async () => {
  const f = stub(),
    snap = f.deps.snapshot
  f.deps.snapshot = async (...args) => {
    const d = await snap(...args)
    if (d.shot_id === f.rows[1].id) d.generation++
    return d
  }
  await assert.rejects(f.submit, /来源已变化/)
  assert.deepEqual(f.discarded, [f.rows[0].id])
  assert.equal(f.active(), 0)
  assert.equal(f.placed.length, 0)
})
test('V42 · 导出回执丢失重用同一个操作，无重复上传', async () => {
  const f = stub(),
    send = f.deps.send
  f.deps.send = async (...args) => {
    const out = await send(...args)
    if (f.placed.length === 1) throw Error('断网')
    return out
  }
  await f.submit()
  assert.equal(f.placed.length, 2)
  assert.deepEqual(f.placed[0], f.placed[1])
  assert.equal(f.uploads.length, 2)
  assert.deepEqual(f.discarded, [])
})
