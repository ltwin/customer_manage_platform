// Additional direct-edit cases for creative-image-jobs.e2e.mjs. The fixture
// supplies a 640×64 opaque image and an R8 mask filled with 127 across x=512.
import assert from 'node:assert/strict'

export function addEditCases(add, layer) {
  const center = { x: 512.5, y: 32.5 }
  const points = [center]
  const brush = { op: 'brush', id: 'photo', settings: { size: 20, hardness: 100 }, points }
  const erase = { op: 'erase', id: 'photo', settings: { size: 32, hardness: 100 }, points }
  const sample = { op: 'sample', id: 'photo', x: 512, y: 32 }
  const create = { op: 'add_layers', layers: [{ ...layer, id: 'ink', order: 2, mask: undefined,
    manifest_root_id: undefined, pixel_bounds: { x: 0, y: 0, width: 0, height: 0 } }] }
  const edit = (id, operations, ranges, extra = {}) => add(id, 'edit_image_doc', {
    history: [], brush_features: ['fine-v1'], operations,
    ...(ranges.length && { stroke_groups: ranges.map(([first, last]) => ({ first, last })) }), ...extra,
  })

  edit('fine-added', [create, { ...brush, id: 'ink', dynamics: { opacity: [[0, 0.5]] } },
    { ...erase, id: 'ink' }, { op: 'brush', id: 'ink', points }, { ...sample, id: 'ink' }], [[1, 3]], {
    history: [{ op: 'set_context', tool: 'brush', foreground: '#12abef',
      brush: { preset: { id: 'round-hard', version: 2 } } }],
  })
  // A white point followed by a wider eraser must not leave a hidden RGB-only layer.
  edit('fine-cancelled', [create, { ...brush, id: 'ink' }, { ...erase, id: 'ink' }], [[1, 2]])
  edit('fine-cancelled-white', [create, { ...brush, color: '#ffffff', id: 'ink' }, { ...erase, id: 'ink' }], [[1, 2]])
  const white = { ...brush, face: 'mask', color: '#ffffff' }
  const sampleMask = { ...sample, face: 'mask' }
  add('palette', 'edit_image_doc', { history: [], operations: [sample, sampleMask, sample], sample_count: 3 })
  add('palette-legacy', 'edit_image_doc', { history: [], operations: [sample, sampleMask] })
  edit('palette-paint', [sampleMask, white, sampleMask], [], { sample_count: 2 })
  edit('palette-mixed-empty', [erase, sample], [], { sample_count: 1 })
  // An unchanged image still occupies the first slot. Only the second face
  // should produce a staged raster, readable by the very next operation.
  edit('fine-two-faces', [{ ...brush, color: '#204080' }, { ...brush, color: '#204080' },
    white, white, sampleMask], [[0, 1], [2, 3]])
  const selection = { input_id: 'input', layer_id: 'photo', face: 'mask', manifest_root_id: 'mask' }
  edit('fine-mask-limit', [white, white, sampleMask], [[0, 1]],
    { selection: { ...selection, usage: 'limited' } })
  const reference = { reference_selection: { ...selection, usage: 'reference' } }
  edit('fine-mask-passive', [white, white, sampleMask], [[0, 1]], reference)
  edit('fine-mask-active', [{ op: 'select', shape: 'shared', input_id: 'input' },
    white, white, sampleMask], [[1, 2]], reference)
}

export function verifyEditCases(replies, candidates, hashes) {
  const outputs = id => candidates.filter(c => c.id === id).map(c => c.pixel_format)
  assert.deepEqual(replies.palette.result.sample_colors, ['#204080','#7f7f7f','#204080'])
  assert.equal(replies.palette.result.sample, '#204080')
  assert.deepEqual(outputs('palette'), [])
  assert.equal(replies['palette-legacy'].result.sample_colors, undefined)
  assert.equal(replies['palette-legacy'].result.sample, '#7f7f7f')
  assert.deepEqual(replies['palette-paint'].result.sample_colors, ['#7f7f7f','#ffffff'])
  assert.equal(replies['palette-mixed-empty'].error?.code, 'paint_sample_empty')
  assert.equal(replies['palette-mixed-empty'].error.field, 'operations[1]')
  assert.deepEqual(outputs('palette-mixed-empty'), [])
  const added = replies['fine-added'].result
  assert.deepEqual(added.operations.map(op => op.op), ['add_layers', 'set_layer_pixels'])
  assert.equal(added.operations[1].id, 'ink')
  assert.equal(added.sample, '#12abef')
  assert.deepEqual(outputs('fine-added'), ['rgba8'])
  for (const key of ['fine-cancelled', 'fine-cancelled-white']) {
    assert.equal(replies[key].result.operations[1].manifest_root_id, '')
    assert.deepEqual(outputs(key), [])
    assert.ok(!hashes.some(([id]) => id === key))
  }
  const faces = replies['fine-two-faces'].result
  assert.deepEqual(faces.operations.map(op => op.op), ['set_layer_pixels', 'set_mask_pixels'])
  assert.equal(faces.operations[0].manifest_root_id, 'm')
  assert.deepEqual(outputs('fine-two-faces'), ['r8'])
  assert.equal(faces.sample, '#ffffff')
  assert.equal(replies['fine-mask-limit'].result.sample, '#bfbfbf')
  assert.equal(replies['fine-mask-passive'].result.sample, '#ffffff')
  assert.equal(replies['fine-mask-active'].result.sample, '#dfdfdf')
}
