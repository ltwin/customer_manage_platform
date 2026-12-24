// Start Vite in frontend, then run node scripts/creative-scene-pose-library.e2e.mjs.
// Each case mounts the real product in Chromium with its own in-memory API.
// AC-10 assistant and OAuth enforcement belongs to the Go integration suites.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, open, rm } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'
import { fileURLToPath } from 'node:url'
import { crc32, deflateSync, inflateSync } from 'node:zlib'
import { chromium } from 'playwright'
import { BoxGeometry, Quaternion, Vector3 } from 'three'
import { inspect } from '../src/creative-scene/sandbox/inspect.ts'
import { applyOps, applyPatch, contentKeys, objectOfUnit, unitChannels } from '../src/creative-scene/state/apply.ts'
import { changedUnits } from '../src/creative-scene/state/intents.ts'
import { evaluateAt } from '../src/creative-scene/timeline/evaluate.ts'
import { completeSky } from '../src/creative-scene/world/physicalSky.ts'
import { characterGLB, characters, globals, glbOf, inverses, quat } from './fixtures/rig/glb.ts'

const base = process.env.CREATIVE_SCENE_URL || 'http://localhost:5189'
const only = process.env.POSE_LIBRARY_E2E_ONLY
const shotsDir = process.env.POSE_VISUAL_SHOTS_DIR
const realModelsDir = process.env.POSE_REAL_MODELS_DIR
const fixture = new URL(`../.scene-pose-library-${randomUUID()}-qa.html`, import.meta.url)
const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
const docID = 'cwdoc_pose_qa'
const canvasID = 'ccv_pose_qa'
const docPath = `/documents/${docID}`
const canvasPath = `/canvases/${canvasID}`
const title = '姿态验收棚'
const expires_at = '2100-01-01T00:00:00Z'
const oid = (label) => `sobj_${label.padEnd(21, '0')}`
const [hero, target, third, locked, box, robot, robotCopy, robotOther] =
  ['hero', 'target', 'third', 'locked', 'box', 'robot', 'robotcopy', 'robotother'].map(oid)
const arm = 'pose.leftUpperArm.rotation'
const armGoal = quat([0, 0, 1], 53)
const headGoal = quat([0, 1, 0], 27)
const hipsOffset = [0.04, -0.16, 0.02]
const identity = [0, 0, 0, 1]
const builtins = JSON.parse(readFileSync(new URL('../src/creative-scene/builtinPoses.gen.json', import.meta.url),'utf8')).poses.map(p=>p.id)
assert.equal(builtins.length,61)
const canvasRefusal = '姿态只能用到 3D 场景里的带骨骼角色上'
const uploadUnavailable = '上传已失效或已被使用，请重新上传'
const groups = [{ id: 'ccag_pose_qa', name: '棚拍动作', parent_id: null, position: 0, revision: '1' }]
const tags = [{ id: 'cctag_pose_qa', name: '验收标记', color: '#c78b42', category_id: null, revision: '1' }]
const now = () => new Date().toISOString()
const vectors = JSON.parse(readFileSync(new URL('../src/creative-scene/rig/humanoid_rig.gen.json', import.meta.url)))
const rigOf = (name) => vectors.cases.find((entry) => entry.name.startsWith(`${name}: 穿刺`)).rig
const rotation = (axis, degrees) => ({ rotation: quat(axis, degrees) })
const humanoid = (bones, leg_length_m = 0.85) => ({ rig_kind: 'humanoid', bones, leg_length_m })
const armPose = humanoid({ leftUpperArm: { rotation: armGoal } })
const headPose = humanoid({ head: { rotation: headGoal } })
const mixedPose = humanoid({ ...armPose.bones, ...headPose.bones })

// Build figures from repository joint trees. The boxes give picking and PNG checks
// visible skin across the body, including a patch weighted to each forearm and hand.
function figure(character, mapping, triangleCount) {
  const joints = [...new Set(character.skins.flatMap((skin) => skin.joints))].sort((a, b) => a - b)
  const roots = character.scenes[character.scene].nodes
  const nodes = structuredClone(character.nodes)
  const world = globals(nodes, roots)
  const positions = [], normals = [], indices = [], weights = [], jointIndices = []
  const links = [
    ['hips', 'spine', 0.23], ['spine', 'chest', 0.27], ['chest', 'neck', 0.32], ['neck', 'head', 0.11], ['head', null, 0.18],
    ...['left', 'right'].flatMap((side) => [
      ['UpperArm', 'LowerArm', 0.085], ['LowerArm', 'Hand', 0.069], ['Hand', null, 0.095],
      ['UpperLeg', 'LowerLeg', 0.12], ['LowerLeg', 'Foot', 0.09], ['Foot', 'Toes', 0.09],
      ['IndexProximal', 'IndexIntermediate', 0.024], ['IndexIntermediate', 'IndexDistal', 0.02],
    ].map(([a, b, width]) => [side + a, b && side + b, width])),
  ]
  const center = (key) => world[mapping[key]] && new Vector3().setFromMatrixPosition(world[mapping[key]])
  for (const [key, tail, width] of links) {
    const start = center(key)
    if (!start) continue
    const end = center(tail) ?? start.clone().add(new Vector3(0, width * 0.65, 0))
    const direction = end.clone().sub(start)
    const orient = new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), direction.clone().normalize())
    const geometry = new BoxGeometry(width, Math.max(width, direction.length()), width * 0.8)
    const offset = positions.length / 3
    const position = geometry.attributes.position
    const normal = geometry.attributes.normal
    for (let i = 0; i < position.count; i++) {
      positions.push(...new Vector3().fromBufferAttribute(position, i).applyQuaternion(orient).add(start).addScaledVector(direction, 0.5).toArray())
      normals.push(...new Vector3().fromBufferAttribute(normal, i).applyQuaternion(orient).toArray())
      jointIndices.push(joints.indexOf(mapping[key]), 0, 0, 0)
      weights.push(1, 0, 0, 0)
    }
    for (const index of geometry.index.array) indices.push(offset + index)
    geometry.dispose()
  }
  const indexCount = triangleCount ? triangleCount * 3 : indices.length
  assert.ok(indexCount >= indices.length)
  // Extra faces repeat the same skin at its original surface, preserving the
  // silhouette and keeping vertices small while exercising the true index budget.
  const tessellation = Uint16Array.from({ length: indexCount }, (_, i) => indices[i % indices.length])
  return Buffer.from(glbOf({
    scenes: [{ nodes: [...roots, nodes.length] }],
    nodes: [...nodes, { name: 'Fixture skin', mesh: 0, skin: 0 }],
    skins: [{ joints, inverseBindMatrices: 4 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, JOINTS_0: 2, WEIGHTS_0: 3 }, indices: 5, material: 0 }] }],
    materials: [{ name: 'body', pbrMetallicRoughness: { baseColorFactor: [0.56, 0.47, 0.42, 1], roughnessFactor: 0.67 } }],
    ...(character.extensions ? { extensions: character.extensions, extensionsUsed: Object.keys(character.extensions) } : {}),
  }, [
    { array: Float32Array.from(positions), type: 'VEC3' },
    { array: Float32Array.from(normals), type: 'VEC3' },
    { array: Uint16Array.from(jointIndices), type: 'VEC4' },
    { array: Float32Array.from(weights), type: 'VEC4' },
    { array: inverses(joints.map((n) => world[n])), type: 'MAT4' },
    { array: tessellation, type: 'SCALAR' },
  ]))
}

function modelFixture(name, triangleCount, supplied) {
  const rig = rigOf(name)
  const glb = supplied ?? figure(characters[name], rig.humanoid, triangleCount)
  return { glb, rig, manifest: inspect(glb), generator: { language: 'imported', mount: 'floor' }, usable: true }
}

function importedAPose() {
  const character = structuredClone(characters.xbot)
  const rig = rigOf('xbot')
  const world = globals(character.nodes, character.scenes[character.scene].nodes)
  for (const [side, degrees] of [['left', -32], ['right', 32]]) {
    const index = rig.humanoid[`${side}UpperArm`]
    const node = character.nodes[index]
    assert.equal(node.matrix, undefined, 'fixture authors arm rest rotations as TRS')
    const local = new Quaternion().fromArray(node.rotation ?? identity)
    const parent = new Quaternion()
    world[index].decompose(new Vector3(), parent, new Vector3())
    parent.multiply(local.clone().invert())
    node.rotation = parent.clone().invert().multiply(new Quaternion().fromArray(quat([0, 0, 1], degrees)))
      .multiply(parent).multiply(local).toArray()
  }
  const glb = figure(character, rig.humanoid)
  return modelFixture('xbot', undefined, glb)
}

function robotFixture(variant = false) {
  const character = structuredClone(characters.robot_expressive)
  const firstJoint = vectors.skeletons.robot_expressive.joints[0].node
  if (variant) {
    const newJoint = character.nodes.length
    character.nodes.push({ name: 'Fixture extra joint', translation: [0, 0.1, 0] })
    const children = character.nodes[firstJoint].children ??= []
    children.push(newJoint)
    character.skins[0].joints.push(newJoint)
  }
  const glb = Buffer.from(characterGLB(character, firstJoint, 0.4))
  return { glb, manifest: inspect(glb), generator: { language: 'imported', mount: 'floor' }, usable: true }
}

const object = (id, name, kind, order, position = [0, 0, 0], fields = {}) => ({
  id, name, kind, order, parent_id: null, visible: true, locked: false,
  transform: { position, rotation: identity, scale: [1, 1, 1] }, ...fields,
})
const model = (id, name, revision, order, position, fields = {}) =>
  object(id, name, 'model_instance', order, position, { model: { content_revision_id: revision }, material_slots: {}, ...fields })
const markers = [0, 30, 60].map((frame, i) => ({
  id: `shot${i + 1}`, name: `分镜 ${i + 1}`, frame, camera_object_id: oid(`cam${i + 1}`),
}))
const key = (frame, value) => ({ frame, value, interp: 'linear' })
function sceneFixture(objects, { shots = false, gi = false } = {}) {
  return {
    objects: [...objects, ...(shots ? markers.map((m, i) => object(m.camera_object_id, `机位 ${i + 1}`, 'camera', 20 + i,
      [0, 1, 4], { camera: { focal_mm: 38 } })) : [])],
    timeline: { fps: 24, markers: shots ? structuredClone(markers) : [], range: { start: 0, end: 60 } },
    environment: {
      sky: completeSky({ kind: 'procedural', sun_elevation_deg: 35, sun_azimuth_deg: 135, preset: 'clear' }),
      ambient: { color: '#ffffff', intensity: 0.5 }, fog: null,
    },
    render: { mode: gi ? 'lit' : 'clay', engine: gi ? 'realtime_gi' : 'workbench', resolution: '1k',
      transparent_background: false, exposure_ev: 0, exposure_ev100: 15, exposure_mode: 'ambient', exposure_compensation: 0 },
  }
}

const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
function pngChunk(type, data) {
  const bytes = Buffer.alloc(data.length + 12)
  bytes.writeUInt32BE(data.length)
  bytes.write(type, 4)
  data.copy(bytes, 8)
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4)
  return bytes
}

function seedPNG() {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(256)
  header.writeUInt32BE(256, 4)
  header[8] = 8
  header[9] = 2
  const pixels = Buffer.alloc(256 * 769)
  for (let y = 0; y < 256; y++) {
    for (let x = 0; x < 256; x++) {
      const shade = (x - 128) ** 2 + (y - 128) ** 2 < 70 ** 2 ? 185 : 24
      pixels.fill(shade, y * 769 + 1 + x * 3, y * 769 + 4 + x * 3)
    }
  }
  return Buffer.concat([pngSignature, pngChunk('IHDR', header), pngChunk('IDAT', deflateSync(pixels)), pngChunk('IEND', Buffer.alloc(0))])
}

function isPosePNG(bytes) {
  if (!bytes || bytes.length < 45 || !bytes.subarray(0, 8).equals(pngSignature) ||
      bytes.readUInt32BE(8) !== 13 || bytes.toString('ascii', 12, 16) !== 'IHDR' ||
      bytes.readUInt32BE(16) !== 256 || bytes.readUInt32BE(20) !== 256) return false
  const depth = bytes[24]
  const type = bytes[25]
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type]
  const depths = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] }
  if (!depths[type]?.includes(depth) || bytes[26] || bytes[27] || bytes[28] > 1) return false
  const passes = bytes[28] === 0 ? [[0, 0, 1, 1]] :
    [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]]
  const pixels = []
  let palette = false
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(offset)
    const end = offset + 8 + length
    if (end + 4 > bytes.length || bytes.readUInt32BE(end) !== crc32(bytes.subarray(offset + 4, end))) return false
    const type = bytes.toString('ascii', offset + 4, offset + 8)
    if (type === 'PLTE') palette = length >= 3 && length <= 768 && length % 3 === 0
    if (type === 'IDAT') pixels.push(bytes.subarray(offset + 8, end))
    if (type === 'IEND') {
      if (length || end + 4 !== bytes.length || !pixels.length || (bytes[25] === 3 && !palette)) return false
      try {
        const data = inflateSync(Buffer.concat(pixels), { maxOutputLength: 2 ** 20 })
        let at = 0
        for (const [x, y, dx, dy] of passes) {
          const row = 1 + Math.ceil(Math.ceil((256 - x) / dx) * channels * depth / 8)
          for (let scan = y; scan < 256; scan += dy, at += row)
            if (at >= data.length || data[at] > 4) return false
        }
        return at === data.length
      } catch { return false }
    }
    offset = end + 4
  }
  return false
}

const sha = (data) => createHash('sha256').update(data).digest('hex')
const regionOf = (name) => /Index|Thumb|Ring|Middle|Little/.test(name) ? 'fingers' :
  /Arm|Hand|Shoulder/.test(name) ? 'arms' : /Head|head|neck/.test(name) ? 'head' :
    /Leg|Foot|Toes/.test(name) ? 'legs' : 'torso'
const corePose = ({ source: _source, ...core }) => core
const err = (code, message, status) => [status, { error: { code, message } }]

class MemoryAPI {
  models = new Map()
  revisions = new Map()
  assets = new Map()
  blobs = new Map()
  uploads = new Map()
  receipts = new Map()
  sceneReceipts = new Map()
  history = []
  sceneWrites = []
  poseWrites = []
  canvasWrites = []
  lists = []
  contentReads = []
  tickets = []
  errors = []
  libraryRevision = 1
  sceneRevision = '1'
  loseNextCreate = false
  unavailableCreates = 0

  constructor(scene = sceneFixture([])) {
    this.scene = structuredClone(scene)
    this.unitRevs = { meta: '1', environment: '1', render: '1', timeline: '1', objects: '1' }
    this.initializeUnits()
    this.record('初始布置', [])
  }

  initializeUnits() {
    for (const { id } of this.scene.objects) {
      this.unitRevs[`object:${id}`] ??= this.sceneRevision
      this.unitRevs[`object:${id}:content`] ??= this.sceneRevision
    }
  }

  addModel(id, name_hint, { glb, ...model }) {
    const content_id = id.replace('ccrv_', 'ccnt_')
    const blob_id = this.addBlob(glb, 'model/gltf-binary')
    this.models.set(id, { ...model, name_hint, content_id })
    this.revisions.set(id, { id, content_id, sequence: '1', kind: 'model', truncated: false,
      payload: { model: { ...model, name_hint, format: 'glb' } }, media: [this.media(blob_id, 'original')] })
    return id
  }

  addBlob(bytes, mime) {
    const id = `blob-${sha(bytes)}`
    this.blobs.set(id, { bytes, mime })
    return id
  }

  media(blob_id, role) {
    const { bytes, mime } = this.blobs.get(blob_id)
    return { role, blob_id, mime, byte_size: bytes.length,
      width: mime === 'image/png' ? 256 : null, height: mime === 'image/png' ? 256 : null, duration_ms: null }
  }

  seedPose(title, pose, bytes = seedPNG()) {
    const id = `ccas_pose_${this.assets.size + 1}`
    const asset = { id, title, kind: 'pose', description: '', revision: '0', content_id: id.replace('ccas_', 'ccnt_'),
      group_ids: [], tag_ids: [], created_at: now(), deleted_at: null, purge_after: null,
      rating: null, is_favorite: false, palette: [], unavailable: false }
    this.assets.set(id, asset)
    this.advancePose(asset, pose, this.addBlob(bytes, 'image/png'))
    return id
  }

  advancePose(asset, pose, blob) {
    const sequence = String(Number(asset.revision) + 1)
    const id = asset.id.replace('ccas_', 'ccrv_') + '_' + sequence
    const p = structuredClone(pose)
    const boneNames = Object.keys(p.bones)
    this.revisions.set(id, { id, content_id: asset.content_id, sequence, kind: 'pose', truncated: false,
      payload: { pose: p }, media: [this.media(blob, 'thumbnail')] })
    Object.assign(asset, { revision: sequence, content_revision_id: id, pose: {
      rig_kind: p.rig_kind, skeleton_fingerprint: p.skeleton_fingerprint, bone_count: boneNames.length,
      regions: p.rig_kind === 'humanoid' ? [...new Set(boneNames.map(regionOf))] : [],
      has_hips_position: !!p.bones.hips?.position, has_fingers: boneNames.some((bone) => regionOf(bone) === 'fingers'), source: p.source,
    } })
    this.libraryRevision++
  }

  pose(id) {
    return this.revisions.get(this.assets.get(id).content_revision_id).payload.pose
  }

  row(asset, detail = false) {
    const revision = this.revisions.get(asset.content_revision_id)
    return { ...asset, content: detail ? revision : { ...revision, truncated: true, payload: {} } }
  }

  list(query) {
    this.lists.push(new URLSearchParams(query))
    const wanted = query.get('q')?.toLowerCase() ?? ''
    const rows = [...this.assets.values()].reverse().filter((asset) =>
      (query.get('view') === 'trash' ? asset.deleted_at : !asset.deleted_at) &&
      (!query.get('kind') || query.get('kind') === asset.kind) &&
      (!query.get('group_id') || asset.group_ids.includes(query.get('group_id'))) &&
      (!query.has('tag_ids') || query.getAll('tag_ids').flatMap((value) => value.split(',')).some((id) => asset.tag_ids.includes(id))) &&
      [asset.title, asset.description, ...tags.filter(({ id }) => asset.tag_ids.includes(id)).map(({ name }) => name)]
        .some((value) => value.toLowerCase().includes(wanted)))
    const start = Number(query.get('cursor') || 0)
    const end = start + Number(query.get('limit') ?? 60)
    return { items: rows.slice(start, end).map((asset) => this.row(asset)), total_count: rows.length,
      next_cursor: end < rows.length ? String(end) : '', library_revision: String(this.libraryRevision),
      ...(query.get('include_facets') === 'true' && { facets: { kinds: { pose: rows.length }, tags: [] } }) }
  }

  writePose(id, body, idempotencyKey) {
    const entry = { id, body: structuredClone(body) }
    this.poseWrites.push(entry)
    const reply = (status, result) => {
      Object.assign(entry, { status, result: structuredClone(result) })
      return [status, result]
    }
    const fail = (...args) => reply(...err(...args))
    const { operation_id, client_created_at, payload } = body
    assert.match(operation_id, /^[0-9a-f-]{36}$/)
    assert.equal(idempotencyKey, operation_id)
    assert.ok(Number.isFinite(Date.parse(client_created_at)))
    const prior = this.receipts.get(operation_id)
    if (prior) {
      if (id !== prior.id || !isDeepStrictEqual(body, prior.body))
        return fail('idempotency_conflict', '操作已用于另一项修改', 409)
      return reply(prior.status, prior.result)
    }
    let asset = id && this.assets.get(id)
    if (id && asset?.kind !== 'pose') return fail('not_found', '姿态资产不存在', 404)
    if (asset && (asset.deleted_at || payload.expected_revision !== asset.revision))
      return fail('creative_revision_conflict', '内容已被其他窗口修改', 409)
    const uploadID = payload.thumbnail_upload_id
    const upload = this.uploads.get(uploadID)
    if (upload && !id && this.unavailableCreates > 0) {
      this.unavailableCreates--
      upload.session.state = 'expired'
    }
    if (!asset || uploadID) {
      if (!upload || upload.session.state !== 'ready' || upload.consumed)
        return fail('creative_upload_unavailable', uploadUnavailable, 409)
      if (upload.session.mime !== 'image/png' || !isPosePNG(upload.bytes))
        return reply(400, { error: { code: 'validation_failed', message: '请求字段不合法',
          details: { field: 'thumbnail_upload_id', reason: '缩略图须为经过验证的 256 × 256 PNG 图片' } } })
    }
    if (!payload.pose?.bones || !Object.keys(payload.pose.bones).length)
      return fail('validation_failed', '至少保留一根骨骼', 400)
    const reused = !!asset && !uploadID && isDeepStrictEqual(corePose(this.pose(id)), corePose(payload.pose))
    if (!asset) {
      const { title, description, group_ids, tag_ids, is_favorite } = payload.target
      const newID = this.seedPose(title, payload.pose, upload.bytes)
      asset = this.assets.get(newID)
      Object.assign(asset, { description, group_ids, tag_ids, is_favorite })
    } else if (!reused) {
      const blob = uploadID ? this.addBlob(upload.bytes, 'image/png') : this.revisions.get(asset.content_revision_id).media[0].blob_id
      this.advancePose(asset, payload.pose, blob)
    }
    if (uploadID) upload.consumed = true
    const status = id ? 200 : 201
    const result = { asset_id: asset.id, revision: asset.revision, content_revision_id: asset.content_revision_id,
      library_revision: String(this.libraryRevision), tag_mapping: {}, reused }
    this.receipts.set(operation_id, { id, body: entry.body, status, result })
    if (!id && this.loseNextCreate) {
      this.loseNextCreate = false
      entry.lost = true
    }
    return reply(status, result)
  }

  document() {
    return { id: docID, title, type_key: 'scene', content_revision_id: `ccrv_scene_${this.sceneRevision}`,
      revision: this.sceneRevision, unit_revs: this.unitRevs, trashed_at: null, created_at: this.history[0].created_at,
      updated_at: now(), scene: this.scene, models: Object.fromEntries(this.models), images: {} }
  }

  record(label, changed_units) {
    this.history.push({ revision: this.sceneRevision, title: label, changed_units, actor_kind: 'photographer',
      created_at: now(), annotated_units: [], removed_units: [], run_id: null, scene: structuredClone(this.scene) })
  }

  commitScene(body) {
    const { operation_id, payload } = body
    if (this.sceneReceipts.has(operation_id)) return this.sceneReceipts.get(operation_id)
    const { operations, expected = {}, expected_revision } = payload
    this.sceneWrites.push(payload)
    if ((expected_revision && expected_revision !== this.sceneRevision) ||
        Object.entries(expected).some(([unit, rev]) => (this.unitRevs[unit] ?? null) !== rev))
      return [409, { error: { code: 'creative_document_conflict', message: '文档已被修改', details: { conflicts: [] } } }]
    const old = { title, scene: this.scene }
    let changed
    if (operations[0].op === 'restore_units') {
      const op = operations[0]
      const previous = this.history.find(({ revision }) => revision === op.from_revision).scene
      const patch = { put: [], fields: {}, channels: {}, removed: [], sceneChannels: {} }
      for (const unit of op.units) {
        const ref = objectOfUnit(unit)
        assert.ok(ref?.content, `Unexpected restore unit ${unit}`)
        const then = previous.objects.find(({ id }) => id === ref.id)
        patch.fields[ref.id] = Object.fromEntries(contentKeys.map((name) => [name, then[name]]))
        patch.channels[ref.id] = { content: unitChannels(then, true) }
      }
      changed = op.units
      this.scene = applyPatch(old, patch).scene
    } else {
      changed = changedUnits({ ops: operations, id: operation_id }, old)
      this.scene = applyOps(old, operations).scene
    }
    this.scene = JSON.parse(JSON.stringify(this.scene))
    this.sceneRevision = String(Number(this.sceneRevision) + 1)
    for (const unit of changed) this.unitRevs[unit] = this.sceneRevision
    this.initializeUnits()
    this.record(payload.label ?? '修改', changed)
    const reply = [200, { revision: this.sceneRevision, changed_units: changed, annotated_units: [], removed_units: [],
      reset_required: false, models: {}, poses_cleared: [] }]
    this.sceneReceipts.set(operation_id, reply)
    return reply
  }
}

const fixtureHTML = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"></head>
<body style="margin:0"><div id="root"></div><script>window.__sceneTest = true</script>
<script type="module">
import React from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import { setAuthenticated } from '/src/auth/session.ts'
import '/src/index.css'
setAuthenticated({ access_token: 'pose-qa', token_type: 'Bearer', expires_in: 3600 },
  { id: 'pose-qa', email: 'pose@example.invalid', created_at: '2026-01-01T00:00:00Z', timezone: 'Asia/Shanghai' })
localStorage.setItem('creative-scene:first-run-seen', '1')
localStorage.setItem('creative-assets:prefs', JSON.stringify({ layout: 'grid', size: 160, inspector: true }))
const h = React.createElement
const root = document.getElementById('root')
const view = new URLSearchParams(location.search).get('view')
if (view === 'assets' || view === 'canvas') {
  // This branch must never import any of the scene fixture's own 3D probes.
  const { ThemeProvider } = await import('/src/theme/ThemeProvider.tsx')
  const { default: AuthenticatedRoot } = await import('/src/auth/AuthenticatedRoot.tsx')
  const mount = (path, page) => createRoot(root).render(h(ThemeProvider,null,
    h(MemoryRouter, { initialEntries: [path] }, h(Routes,null, h(Route, {element:h(AuthenticatedRoot)}, page)))))
  if (view === 'assets') {
    const [{ default: AssetsPage }, { default: CreativeLayout }] = await Promise.all([
      import('/src/creative-canvas/assets/AssetsPage.tsx'),
      import('/src/creative-canvas/home/CreativeLayout.tsx'),
    ])
    const path = '/creative/library'
    mount(path, h(Route, { element: h(CreativeLayout) }, h(Route, { path, element: h(AssetsPage) })))
  } else {
    const { default: WorkspacePage } = await import('/src/creative-canvas/editor/WorkspacePage.tsx')
    mount('/creative/canvases/${canvasID}', h(Route, { path: '/creative/canvases/:canvasID', element: h(WorkspacePage) }))
  }
} else {
  const [
    { default: SceneEditor }, { SceneRenderer }, { SceneSession }, { sceneAgentBridge },
    { shownPosables }, { livePose }, { Vector3, Quaternion }, { positionToView },
  ] = await Promise.all([
    import('/src/creative-scene/SceneEditor.tsx'), import('/src/creative-scene/render/sceneRenderer.ts'),
    import('/src/creative-scene/state/sync.ts'), import('/src/creative-scene/agentBridge.ts'),
    import('/src/creative-scene/rig/pose.ts'), import('/src/creative-scene/pose/live.ts'),
    import('three'), import('/src/creative-scene/space.ts'),
    import('/src/creative-canvas/editor/workspace.css'),
  ])
  const qa = window.qa = {
    blend: () => livePose.getState(),
    sync: () => sceneAgentBridge.getState()?.revision,
    dragTransitions: [],
    rig(id) {
      const p = shownPosables.getState()[id]
      if (!p) return null
      const root = p.instance.root
      root.updateWorldMatrix(true, true)
      const q = root.getWorldQuaternion(new Quaternion())
      const facing = p.prepared?.facing
      return {
        leg: p.prepared?.legLengthM, fingerprint: p.skeleton.fingerprint,
        basis: facing && q.multiply(facing).toArray(),
        rest: p.prepared && Object.fromEntries([...p.prepared.restQ].map(([bone, q]) => [bone, q.toArray()])),
        joints: Object.fromEntries(Object.entries(p.mapping).map(([key, joint]) => [key, joint.getWorldPosition(new Vector3()).toArray()])),
        nodeQuats: Object.fromEntries(p.skeleton.joints.map(({ node }) => [node, p.instance.nodes.get(node)?.quaternion.toArray()])),
        skin: p.instance.skinned.map(({ mesh }) => ({
          triangles: (mesh.geometry.index?.count ?? mesh.geometry.attributes.position.count) / 3,
          live: mesh.userData.posed?.live,
        })),
      }
    },
  }
  window.addEventListener('pointerdown', (e) => {
    if (e.button === 0) qa.primaryPointer = e.pointerId
  }, true)
  const setDragging = SceneSession.prototype.setDragging
  SceneSession.prototype.setDragging = function(dragging, options) {
    qa.dragTransitions.push(dragging)
    return setDragging.call(this, dragging, options)
  }
  const render = SceneRenderer.prototype.render
  SceneRenderer.prototype.render = function(camera, frame) {
    const drawn = render.call(this, camera, frame)
    if (drawn && this.viewport) {
      qa.draws = (qa.draws || 0) + 1
      qa.ortho = !!camera.isOrthographicCamera
      qa.traceRows = (id) => {
        const trace = this.tracing
        const precision = trace?.reflecting
        const skin = shownPosables.getState()[id]?.instance.skinned
        if (!precision || !skin) return null
        // Inspect the serving layer's instance slots. The cull flag on the
        // source skin alone would not catch a stale, still visible TLAS entry.
        return precision.order.flatMap(({ mesh, segment, visible }, index) =>
          skin.some((part) => part.mesh === mesh)
            ? [{ segment, visible, packedVisible: precision.layer.standIns[index]?.visible }]
            : [])
      }
      qa.project = (p, world) => {
        const v = new Vector3(...(world ? p : positionToView(p))).project(camera)
        const r = document.querySelector('.cc-scene-viewport canvas').getBoundingClientRect()
        return [r.left + (v.x + 1) * r.width / 2, r.top + (1 - v.y) * r.height / 2, v.z]
      }
    }
    return drawn
  }
  root.className = 'cc-workspace'
  root.style.cssText = 'position:relative;width:100vw;height:100vh;overflow:hidden'
  createRoot(root).render(h(SceneEditor, {
    documentID: '${docID}', canvasID: '${canvasID}', sceneNodeID: 'cwnode_pose_qa', onClose: () => {},
  }))
}
</script></body></html>`

async function mountRoutes(context, server) {
  await context.route('**/api/v1/**', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const path = url.pathname.replace(/^\/api\/v1\/creative/, '')
    const method = req.method()
    const json = (body, status = 200) => route.fulfill({ json: body, status })
    const list = (items = []) => json({ items, next_cursor: '', hierarchy_revision: '1', asset_counts: {} })
    const reject = (...args) => {
      const [status, body] = err(...args)
      return json(body, status)
    }
    try {
      if (path === docPath && method === 'GET') return await json(server.document())
      if (path === `${docPath}/commands` && method === 'POST') {
        const [status, body] = server.commitScene(req.postDataJSON())
        return await json(body, status)
      }
      if (path === `${docPath}/revisions`) return await list(server.history
        .filter(({ revision }) => Number(revision) > Number(url.searchParams.get('since') ?? 0))
        .map(({ scene: _scene, ...revision }) => revision).reverse())
      if (path.startsWith(`${docPath}/revisions/`)) {
        const item = server.history.find(({ revision }) => revision === path.split('/').at(-1))
        if (!item) return await reject('not_found', '版本不存在', 404)
        const { scene, ...rev } = item
        return await json({ ...rev, view: { scene, models: Object.fromEntries(server.models), images: {} } })
      }
      const canvas = server.canvas ?? {
        id: canvasID, project_id: 'ccp_pose_qa', project_name: title, project_revision: '1', archived: false,
        revision: '1', topology_revision: '1', nodes: [], edges: [], changes: [], node_inputs: [], object_states: [],
      }
      if (path === canvasPath && method === 'GET') return await json(canvas)
      if (path === `${canvasPath}/commands` && method === 'POST') {
        const body = req.postDataJSON()
        server.canvasWrites.push(body)
        assert.ok(body.payload.actions.some(({ asset }) => server.assets.get(asset?.asset_id)?.kind === 'pose'))
        // Mirrors TestPoseAssetIsRefusedOnTheCanvas. Go owns the real mutation boundary.
        return await json({ error: { code: 'validation_failed', message: '请求字段不合法' } }, 400)
      }
      if (path === `${canvasPath}/events` || path === '/scene-jobs/claim') return await route.fulfill({ status: 204 })
      if (path === '/assets' && method === 'GET') return await json(server.list(url.searchParams))
      const asset = /^\/assets\/([^/]+)$/.exec(path)?.[1]
      if (asset && method === 'GET') {
        const row = server.assets.get(asset)
        return row ? await json(server.row(row, true)) : await reject('not_found', '资产不存在', 404)
      }
      const revisionAsset = /^\/assets\/([^/]+)\/pose-revisions$/.exec(path)?.[1]
      if ((path === '/assets/poses' || revisionAsset) && method === 'POST') {
        const [status, body] = server.writePose(revisionAsset, req.postDataJSON(), req.headers()['idempotency-key'])
        if (server.poseWrites.at(-1).lost) return await route.abort('connectionreset')
        return await json(body, status)
      }
      if (path.startsWith('/content-revisions/') && method === 'GET') {
        const id = path.split('/').at(-1)
        server.contentReads.push(id)
        const row = server.revisions.get(id)
        return row ? await json(row) : await reject('not_found', '内容不存在', 404)
      }
      if (path === '/media-access-tickets' && method === 'POST') {
        const body = req.postDataJSON()
        server.tickets.push(body)
        const binding = server.revisions.get(body.content_revision_id)?.media?.find(({ role }) => role === body.role)
        if (!binding) return await reject('not_found', '媒体不存在', 404)
        return await json({ url: new URL(`/__pose_qa_media/${binding.blob_id}`, base).href,
          expires_at: new Date(Date.now() + 15 * 60_000).toISOString(),
          mime: binding.mime, byte_size: binding.byte_size })
      }
      if (path === '/uploads' && method === 'POST') {
        const { operation_id, payload } = req.postDataJSON()
        assert.equal(req.headers()['idempotency-key'], operation_id)
        assert.equal(payload.target.kind, 'staged')
        assert.equal(payload.kind, 'image')
        const id = `ccup_pose_${server.uploads.size + 1}`
        const { target: _target, ...file } = payload
        const session = { id, ...file, state: 'created', io_phase: 'initializing', revision: '1',
          part_size: payload.size, part_count: 1, uploaded_parts: [], target_kind: 'staged', expires_at,
          error_code: '', publication: null, binding: null, content_revision_id: null, created_at: now() }
        server.uploads.set(id, { session })
        return await json(session, 202)
      }
      const uploadPath = /^\/uploads\/([^/]+)(?:\/(part-authorizations|complete))?$/.exec(path)
      if (uploadPath) {
        const [, id, action] = uploadPath
        const upload = server.uploads.get(id)
        if (!upload) return await reject('not_found', '上传不存在', 404)
        const { session } = upload
        if (action === 'part-authorizations' && method === 'POST') {
          assert.equal(session.state, 'uploading')
          assert.deepEqual(req.postDataJSON().part_numbers, [1])
          upload.authorized = true
          return await json({ upload_id: id, parts: [{ part_number: 1, method: 'PUT', expires_at,
            url: new URL(`/__pose_qa_upload/${id}`, base).href, headers: {} }] })
        }
        if (action === 'complete' && method === 'POST') {
          const { operation_id, payload } = req.postDataJSON()
          assert.equal(req.headers()['idempotency-key'], operation_id)
          assert.equal(payload.expected_revision, session.revision)
          assert.equal(session.state, 'uploading')
          assert.equal(upload.bytes?.length, session.size)
          Object.assign(session, { state: 'verifying', io_phase: 'completing', revision: '3' })
          return await json(session, 202)
        }
        if (!action && method === 'GET') {
          if (session.state === 'created') Object.assign(session, { state: 'uploading', io_phase: 'none', revision: '2' })
          if (session.state === 'verifying') Object.assign(session, { state: 'ready', io_phase: 'none', revision: '4',
            content_revision_id: `ccrv_${id}`, publication: { kind: 'candidate', id: `ccuc_${id}`, revision: '1' } })
          return await json(session)
        }
      }
      if (path === '/asset-groups') return await list(groups)
      if (path === '/tags') return await list(tags)
      if (path === '/tag-categories') return await list()
      if (path === '/library-usage') return await json({ asset_count: server.assets.size, stored_bytes: 0, limit_bytes: 2 ** 30 })
      if (path === '/library-settings') return await json({ retention_days: 30, revision: '1' })
      if (path === '/generation/catalog') return await json({ models: [], disabled_reason: '未配置生成模型' })
      if (path === '/media-capabilities') return await json({ formats: [{ kind: 'image', mime: 'image/png', extensions: ['.png'] }],
        image_max_bytes: 10 ** 6, av_max_bytes: 10 ** 7, batch_limit: 10 })
      if (path === '/api/v1/account/profile') return await json({display_name:'Pose QA',profile_revision:'1',avatar_revision:'0'})
      if (path === '/api/v1/me') return await json({ id: 'pose-qa', email: 'pose@example.invalid', timezone: 'Asia/Shanghai' })
      if (path === '/api/v1/auth/refresh') return await json({ access_token: 'pose-qa', token_type: 'Bearer', expires_in: 3600 })
      if (method === 'GET') return await list()
      throw new Error('unexpected write')
    } catch (error) {
      server.errors.push(`${method} ${path}: ${error.stack ?? error}`)
      await route.abort().catch(() => {})
    }
  })
  await context.route('**/__pose_qa_media/**', async (route) => {
    const id = new URL(route.request().url()).pathname.split('/').at(-1)
    const blob = server.blobs.get(id)
    if (!blob) return route.fulfill({ status: 404 })
    return route.fulfill({ contentType: blob.mime, body: blob.bytes })
  })
  await context.route('**/__pose_qa_upload/**', async (route) => {
    try {
      const id = new URL(route.request().url()).pathname.split('/').at(-1)
      const upload = server.uploads.get(id)
      assert.equal(route.request().method(), 'PUT')
      assert.ok(upload?.authorized)
      const bytes = route.request().postDataBuffer()
      assert.equal(bytes?.length, upload.session.size)
      upload.bytes = bytes
      upload.session.uploaded_parts = [1]
      await route.fulfill({ status: 200, headers: { etag: 'pose-qa' } })
    } catch (error) {
      server.errors.push(error.stack ?? String(error))
      await route.abort().catch(() => {})
    }
  })
}

const checks = []
function check(name, run, options) { checks.push({ name, run, options }) }

async function until(fn, label, timeout = 12_000) {
  const deadline = Date.now() + timeout
  do {
    const value = await fn()
    if (value) return value
    await delay(50)
  } while (Date.now() < deadline)
  throw new Error(`Timed out waiting for ${label}`)
}

const exact = (scope, name) => scope.getByRole('button', { name, exact: true })
const editor = (p) => p.locator('.cc-scene-editor')
const view = (p) => p.locator('.cc-scene-viewport canvas').first()
const shelf = (p) => p.getByRole('region', { name: '姿态架', exact: true })
const card = (p, id) => shelf(p).locator(`[data-pose-card="${id}"]`)
const detail = (p) => shelf(p).locator('.cc-pose-detail')
const row = (p, id) => editor(p).locator(`[data-pose-drop-object-id="${id}"]`)
const poseMode = (p) => p.getByRole('combobox', { name: '模式', exact: true })
const bones = (p) => p.getByRole('region', { name: '选中的骨骼', exact: true })
const saveDialog = (p) => p.getByRole('dialog', { name: '存为姿态', exact: true })
const picker = (p) => p.getByRole('dialog', { name: '套用到角色', exact: true })
const blendHUD = (p) => p.locator('.cc-pose-blend')
const dropHUD = (p) => p.locator('.cc-pose-drop')
const assetTile = (p, id) => p.locator(`.al-tile[data-asset="${id}"]`)
const liveRig = (p, id) => p.evaluate((id) => window.qa.rig(id), id)
const live = (p) => p.evaluate(() => window.qa.blend())
const stored = (s, id = hero) => s.scene.objects.find((o) => o.id === id)
const raf = (p) => p.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
const thumbOf = (s, id) => s.revisions.get(s.assets.get(id).content_revision_id).media[0].blob_id

async function withPage(browser, server, run, { surface = 'scene' } = {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })
  const page = await context.newPage()
  const errors = [], dialogs = [], modules3D = []
  page.setDefaultTimeout(12_000)
  page.on('pageerror', (error) => errors.push(error.stack ?? error.message))
  page.on('dialog', (dialog) => { dialogs.push(dialog.type()); void dialog.dismiss() })
  page.on('request', (req) => {
    const path = decodeURIComponent(new URL(req.url()).pathname)
    if (/(?:^|[/.])three(?:[/.@_-]|$)|@react-three|react-three|(?:SceneEditor|Viewport)\.[jt]sx?|\/creative-scene\/(?:render|rig|preview)\/|\/models\/cache\.ts/i.test(path))
      modules3D.push(path)
  })
  try {
    if (surface === 'canvas') {
      await page.addInitScript((eventsPath) => {
        const original = window.fetch.bind(window)
        window.fetch = async (input, init) => {
          if (!String(input).endsWith(eventsPath)) return original(input, init)
          return new Response(new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('event: invalidate\ndata: {}\n\n'))
              init?.signal?.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError')), { once: true })
            },
          }), { headers: { 'Content-Type': 'text/event-stream' } })
        }
      }, `${canvasPath}/events`)
    }
    await mountRoutes(context, server)
    await page.goto(new URL(`${basename(fixture.pathname)}?view=${surface}`, `${base.replace(/\/$/, '')}/`).href)
    if (surface === 'scene') {
      await view(page).waitFor({ timeout: 35_000 })
      await page.waitForFunction(() => window.qa?.draws && window.qa.sync(), undefined, { timeout: 35_000 })
    }
    await run(page, modules3D)
    assert.deepEqual(dialogs, [], 'the darkroom uses in-page dialogs')
    assert.deepEqual([...errors, ...server.errors], [])
  } catch (error) {
    if (errors.length || server.errors.length)
      throw new Error(`${error.message}\n${[...errors, ...server.errors].join('\n')}`, { cause: error })
    throw error
  } finally {
    await context.close()
  }
}

async function openShelf(p, source = '我的') {
  await p.getByRole('tab', { name: '姿态架', exact: true }).click()
  if (await exact(shelf(p), source).getAttribute('aria-pressed') !== 'true') await exact(shelf(p), source).click()
}

async function choose(p, control, value) {
  await control.click()
  await p.locator(`.cc-scene-select-popup [role="option"][data-value="${value}"]`).click()
}

async function setMode(p, mode) {
  if (await poseMode(p).getAttribute('data-value') !== mode) await choose(p, poseMode(p), mode)
  await until(async () => await poseMode(p).getAttribute('data-value') === mode, `${mode} mode`)
}

async function keyAtEditor(p, shortcut) {
  await editor(p).focus()
  await p.keyboard.press(shortcut)
}

async function enterPose(p, id = hero) {
  if (await poseMode(p).getAttribute('data-value') === 'pose') await setMode(p, 'object')
  await row(p, id).click()
  await until(() => liveRig(p, id), `loaded skeleton ${id}`)
  await setMode(p, 'pose')
  await bones(p).waitFor()
}

async function frame(p, all = false) {
  await keyAtEditor(p, 'Digit1')
  await p.keyboard.press(all ? 'Home' : 'Period')
  await delay(700) // CameraControls uses an animated orbit transition.
  await raf(p)
}

async function selectBone(p, bone, child, add = false) {
  const point = await p.waitForFunction(([name, next]) => {
    const bones = window.__sceneGPU.poseBones?.()
    if (!bones?.[name] || !bones[next]) return null
    const pt = bones[name].screen.map((n, i) => n * 0.55 + bones[next].screen[i] * 0.45)
    return document.elementFromPoint(...pt)?.tagName === 'CANVAS' ? pt : null
  }, [bone, child])
  if (add) await p.keyboard.down('Shift')
  try { await p.mouse.click(...await point.jsonValue()) } finally { if (add) await p.keyboard.up('Shift') }
}

async function selectUpperArm(p) {
  await selectBone(p, 'leftUpperArm', 'leftLowerArm')
  await exact(bones(p), '左上臂').waitFor()
}

function field(p, path, axis = 'X') {
  return bones(p).locator(`[data-path="${path}"]`).getByRole('spinbutton', { name: axis, exact: true })
}
async function setField(input, value) {
  await input.fill(String(value))
  await input.press('Enter')
}

async function command(p, s, action, label) {
  const before = s.sceneWrites.length
  await action()
  await until(() => s.sceneWrites.length > before, label)
  await until(async () => await p.evaluate(() => window.qa.sync()) === s.sceneRevision, `${label} acknowledged`)
  assert.equal(s.sceneWrites.length, before + 1, label)
  return s.sceneWrites[before].operations
}

const undo = (p, s) => command(p, s, () => keyAtEditor(p, `${mod}+KeyZ`), 'single undo')
const redo = (p, s) => command(p, s, () => keyAtEditor(p, `${mod}+Shift+KeyZ`), 'single redo')
const writeCounts = (s) => [s.sceneWrites.length, s.poseWrites.length, s.uploads.size, s.canvasWrites.length]
async function noWrite(p, s, action, label) {
  const before = writeCounts(s)
  const revision = s.sceneRevision
  await action()
  await raf(p)
  await delay(350) // Longer than the canvas and scene write debounce.
  assert.deepEqual(writeCounts(s), before, label)
  assert.equal(s.sceneRevision, revision, label)
}

async function point(locator) {
  await locator.scrollIntoViewIfNeeded()
  const r = await locator.boundingBox()
  assert.ok(r, `Missing bounds for ${locator}`)
  return [r.x + r.width / 2, r.y + r.height / 2]
}
async function startDrag(p, source, destination) {
  const [x, y] = await point(source)
  await p.mouse.move(x, y)
  await p.mouse.down()
  await p.mouse.move(...(typeof destination === 'number' ? [x + destination, y] : destination), { steps: 5 })
}
const blendSlider = (p) => blendHUD(p).getByRole('slider', { name: '混合强度', exact: true })
const applyPreviewBtn = (p) => exact(blendHUD(p), '应用')
const cancelPreviewBtn = (p) => exact(blendHUD(p), '取消')
async function setBlendPercent(p, percent) {
  await blendSlider(p).fill(String(percent))
  await blendHUD(p).locator('output').filter({ hasText: new RegExp(`^${percent}%$`) }).waitFor()
}
async function startBlend(p, id, percent = 60, clickOptions) {
  await card(p, id).click(clickOptions)
  await blendHUD(p).waitFor()
  if (percent !== 100) await setBlendPercent(p, percent)
  const session = await until(() => live(p), 'live blend pose')
  assert.equal(session.objectID, hero)
  assert.match(session.owner, /^pose-shelf-blend:/)
  assert.equal(await p.evaluate(() => window.qa.dragTransitions.at(-1)), true)
  return session
}
async function applyCard(p, id, clickOptions) {
  await card(p, id).click(clickOptions)
  await blendHUD(p).waitFor()
  await applyPreviewBtn(p).click()
  await stopped(p)
}
async function stopped(p) {
  await blendHUD(p).waitFor({ state: 'detached' })
  await until(async () => (await live(p)) === null, 'live pose cleared')
  assert.equal(await p.evaluate(() => window.qa.dragTransitions.at(-1)), false)
}

async function personal(p, s, id) {
  await openShelf(p)
  await card(p, id).waitFor()
  await until(async () => (await card(p, id).getAttribute('title')) !== '姿态正在加载', 'personal pose payload')
  assert.ok(s.contentReads.includes(s.assets.get(id).content_revision_id), 'shelf reads full revision')
}

async function prepareSave(p, titleText) {
  const save = exact(shelf(p), '存为姿态…')
  await until(() => save.isEnabled(), 'pose capture is available')
  await save.click()
  const dialog = saveDialog(p)
  await dialog.getByRole('textbox', { name: '名称', exact: true }).fill(titleText)
  return dialog
}

async function previewPNG(dialog) {
  const image = dialog.getByRole('img', { name: '姿态白模预览' })
  await image.waitFor({ timeout: 30_000 })
  const { bytes, width, height, shadePixels } = await image.evaluate(async (img) => {
    await img.decode()
    const canvas = document.createElement('canvas')
    canvas.width = img.naturalWidth
    canvas.height = img.naturalHeight
    const ctx = canvas.getContext('2d')
    ctx.drawImage(img, 0, 0)
    const rgba = ctx.getImageData(0, 0, canvas.width, canvas.height).data
    // The render has an opaque dark backdrop. Count visibly brighter foreground
    // pixels against the actual corner color instead of checking a PNG byte size.
    let shadePixels = 0
    for (let i = 0; i < rgba.length; i += 4)
      if (rgba[i + 3] > 230 && rgba[i] + rgba[i + 1] + rgba[i + 2] > rgba[0] + rgba[1] + rgba[2] + 45) shadePixels++
    const blob = await (await fetch(img.src)).blob()
    return { bytes: [...new Uint8Array(await blob.arrayBuffer())], width: img.naturalWidth, height: img.naturalHeight, shadePixels }
  })
  assert.deepEqual([width, height], [256, 256])
  assert.ok(isPosePNG(Buffer.from(bytes)), 'preview is a complete 256 × 256 PNG')
  assert.ok(shadePixels > 150, `white model foreground is visible (${shadePixels} pixels)`)
  return sha(Buffer.from(bytes))
}

async function savedPose(p, s, titleText, submit = '保存姿态') {
  await exact(saveDialog(p), submit).click()
  await saveDialog(p).waitFor({ state: 'detached', timeout: 30_000 })
  return until(() => [...s.assets.values()].find((asset) => asset.title === titleText), `saved asset ${titleText}`)
}

async function postCreative(p, path, body) {
  return p.evaluate(async ({ path, body }) => {
    const response = await fetch('/api/v1/creative' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': body.operation_id, Authorization: 'Bearer pose-qa' },
      body: JSON.stringify(body),
    })
    return { status: response.status, body: await response.json() }
  }, { path, body })
}

function assertRotation(actual, expected, message, limit = 1e-3) {
  assert.ok(actual?.length === 4, `${message}: missing quaternion`)
  const a = new Quaternion().fromArray(actual).normalize()
  const b = new Quaternion().fromArray(expected).normalize()
  const angle = 2 * Math.acos(Math.min(1, Math.abs(a.dot(b)))) * 180 / Math.PI
  assert.ok(angle < limit, `${message}: ${angle}° >= ${limit}°`)
}

function assertStandardRotation(rig, bone, local, expected, message) {
  assert.ok(local?.length === 4 && rig.rest[bone], `${message}: missing bone rotation`)
  const standard = new Quaternion().fromArray(rig.rest[bone]).multiply(new Quaternion().fromArray(local))
  assertRotation(standard.toArray(), expected, message)
}

function assertVector(actual, expected, message, eps = 1e-4) {
  assert.ok(actual && actual.length === expected.length &&
    actual.every((n, i) => Math.abs(n - expected[i]) < eps), `${message}: ${actual} != ${expected}`)
}

function singleFigure({ pose, triangleCount, gi = false, shots = false, animation, extra = [] } = {}) {
  const scene = sceneFixture([model(hero, '女素体', 'ccrv_female', 1, [0, 0, 0], { pose, animation }), ...extra], { shots, gi })
  const server = new MemoryAPI(scene)
  server.addModel('ccrv_female', '女素体', modelFixture('ubc_female', triangleCount))
  return server
}

check('AC-1 白模 PNG、局部范围、幂等重试与暂存失效', async (browser) => {
  const far = oid('distant')
  const outside = oid('outside')
  const server = singleFigure({
    pose: { hips: { position: hipsOffset } },
    extra: [
      object(far, '远景相机', 'camera', 8, [0, 1.1, 100], { camera: { focal_mm: 35 } }),
      object(outside, '偏移相机', 'camera', 9, [14, 1.1, 5], { camera: { focal_mm: 35 } }),
    ],
  })
  await withPage(browser, server, async (p) => {
    await openShelf(p)
    await enterPose(p)
    await frame(p)
    await selectUpperArm(p)
    await command(p, server, () => setField(field(p, arm, 'Z'), 49), 'pose the upper arm with the bone controls')
    await selectBone(p, 'leftLowerArm', 'leftHand', true)
    await selectBone(p, 'leftHand', 'leftIndexProximal', true)
    await until(async () => await bones(p).locator('.cc-scene-bones-name').count() === 3, 'three arm bones selected')
    if (await p.evaluate(() => window.qa.ortho)) await keyAtEditor(p, 'Digit5')
    await p.waitForFunction(() => window.qa.ortho === false)
    let dialog = await prepareSave(p, '局部左臂')
    await choose(p, dialog.getByRole('combobox', { name: '分组', exact: true }), groups[0].id)
    const includeHips = () => saveDialog(p).getByRole('checkbox', { name: /包含骨盆位移/ })
    assert.ok(await includeHips().isDisabled())
    assert.equal(await includeHips().isChecked(), false)
    const preview = await previewPNG(dialog)
    server.loseNextCreate = true
    await exact(dialog, '保存姿态').click()
    await dialog.getByRole('alert').filter({ hasText: '保存结果尚未确认' }).waitFor()
    assert.equal(server.assets.size, 1, 'the first request committed before the connection reset')
    const first = server.poseWrites[0]
    assert.equal(first.status, 201)
    assert.equal(first.result.reused, false)
    const upload = server.uploads.get(first.body.payload.thumbnail_upload_id)
    assert.equal(upload.consumed, true)
    assert.equal(sha(upload.bytes), preview, 'the exact rendered preview was uploaded')
    const saved = await savedPose(p, server, '局部左臂', '重试保存')
    assert.equal(server.poseWrites.length, 2)
    assert.deepEqual(server.poseWrites[1].body, first.body, 'replay preserves operation_id, client_created_at and thumbnail_upload_id')
    assert.deepEqual(server.poseWrites[1].result, first.result)
    assert.equal(server.poseWrites[1].status, 201)
    assert.equal(server.uploads.size, 1, 'no second thumbnail upload on replay')
    assert.equal(server.assets.size, 1)
    assert.deepEqual(saved.group_ids, [groups[0].id])
    const local = server.pose(saved.id)
    assert.deepEqual(Object.keys(local.bones).sort(), ['leftHand', 'leftLowerArm', 'leftUpperArm'])
    assert.equal(local.bones.hips, undefined)
    assert.ok(local.leg_length_m > 0)
    for (const { rotation } of Object.values(local.bones)) assert.ok(Math.abs(Math.hypot(...rotation) - 1) < 1e-5)

    await keyAtEditor(p, 'Digit5')
    await p.waitForFunction(() => window.qa.ortho === true)
    dialog = await prepareSave(p, '正交含骨盆位移')
    await choose(p, dialog.getByRole('combobox', { name: '收录范围' }), 'all')
    await includeHips().uncheck()
    await includeHips().check()
    await previewPNG(dialog)
    server.unavailableCreates = 2 // The first explicit 409 is retried automatically once by poseWriteAttempt.
    await exact(dialog, '保存姿态').click()
    await dialog.getByRole('alert').filter({ hasText: uploadUnavailable }).waitFor({ timeout: 30_000 })
    const attempt = server.poseWrites.slice(2)
    assert.deepEqual(attempt.map(({ status, result }) => [status, result.error.code]),
      [[409, 'creative_upload_unavailable'], [409, 'creative_upload_unavailable']])
    const withHips = await savedPose(p, server, '正交含骨盆位移', '重试保存')
    const renewed = server.poseWrites.slice(2)
    assert.deepEqual(renewed.map(({ status }) => status), [409, 409, 201])
    for (const keys of [renewed.map(({ body }) => body.operation_id), renewed.map(({ body }) => body.payload.thumbnail_upload_id)])
      assert.equal(new Set(keys).size, 3, 'every definitively expired upload gets a fresh envelope')
    assert.equal(server.uploads.size, 4)
    assert.deepEqual(server.pose(withHips.id).bones.hips.position, hipsOffset)

    await setMode(p, 'object')
    await row(p, far).click()
    await keyAtEditor(p, 'Digit0')
    await p.locator('.cc-scene-camframe').waitFor()
    await enterPose(p)
    await raf(p)
    const points = await p.evaluate((id) => {
      const joints = window.qa.rig(id).joints
      return ['head', 'leftFoot'].map((key) => window.qa.project(joints[key], true))
    }, hero)
    const bounds = await view(p).boundingBox()
    assert.ok(Math.abs(points[0][1] - points[1][1]) / bounds.height < 0.15, 'the source occupies less than 15% of the viewport')
    dialog = await prepareSave(p, '远景自动居中')
    await choose(p, dialog.getByRole('combobox', { name: '收录范围' }), 'all')
    await includeHips().uncheck()
    await previewPNG(dialog)
    const withoutHips = await savedPose(p, server, '远景自动居中')
    assert.ok(server.pose(withoutHips.id).bones.hips.rotation)
    assert.equal(server.pose(withoutHips.id).bones.hips.position, undefined)

    await setMode(p, 'object')
    await row(p, outside).click()
    await keyAtEditor(p, 'Digit0')
    await enterPose(p)
    const cameraBounds = await view(p).boundingBox()
    await p.waitForFunction(({ id, left, right }) => {
      const { joints } = window.qa.rig(id)
      const points = ['hips', 'head', 'leftHand', 'rightHand'].map((key) => window.qa.project(joints[key], true)[0])
      return points.every((x) => x < left) || points.every((x) => x > right)
    }, { id: hero, left: cameraBounds.x, right: cameraBounds.x + cameraBounds.width })
    dialog = await prepareSave(p, '出框自动居中')
    await previewPNG(dialog)
    await savedPose(p, server, '出框自动居中')
  })
})

check('AC-1 暂存上传契约拒绝尺寸错误或非 PNG 缩略图', async (browser) => {
  const server = singleFigure()
  await withPage(browser, server, async (p) => {
    for (const [size, mime] of [[128, 'image/png'], [256, 'image/jpeg']]) {
      const upload = await p.evaluate(async ({ size, mime }) => {
        const { stagePoseThumbnail } = await import('/src/creative-scene/pose/api.ts')
        const canvas = document.createElement('canvas')
        canvas.width = canvas.height = size
        const bytes = await new Promise((resolve) => canvas.toBlob(resolve, mime))
        return stagePoseThumbnail(bytes)
      }, { size, mime })
      const { status, body } = await postCreative(p, '/assets/poses', {
        operation_id: randomUUID(), client_created_at: now(),
        payload: { pose: armPose, thumbnail_upload_id: upload, target: { title: '无效缩略图' } },
      })
      assert.equal(status, 400)
      assert.equal(body.error.code, 'validation_failed')
      assert.equal(body.error.details.field, 'thumbnail_upload_id')
      assert.equal(server.uploads.get(upload).consumed, undefined)
    }
    assert.equal(server.assets.size, 0)
  })
})

async function revisionAction(p, s, id, name, status = 200) {
  const count = s.poseWrites.length
  const beforeLists = s.lists.length
  await exact(detail(p), name).click()
  const receipt = await until(() => s.poseWrites.length > count && s.poseWrites[count], name)
  assert.equal(receipt.status, status)
  await until(() => s.lists.length > beforeLists, 'shelf reloads after revision response')
  await personal(p, s, id)
  return receipt
}

check('AC-2 续版、缩略图复用、JSON 导出与并发冲突', async (browser) => {
  const server = singleFigure()
  const id = server.seedPose('可续版动作', headPose)
  const one = server.seedPose('单骨骼动作', armPose)
  await withPage(browser, server, async (p) => {
    await openShelf(p)
    await enterPose(p)
    await frame(p)
    await personal(p, server, id)
    // Open the menu in pose mode to select the asset without applying it first.
    await card(p, id).click({ button: 'right' })
    await p.keyboard.press('Escape')
    await p.getByRole('menu').waitFor({ state: 'hidden' })
    const replaced = await revisionAction(p, server, id, '用当前姿态替换')
    assert.equal(replaced.body.payload.expected_revision, '1')
    assert.equal(replaced.result.reused, false)
    assert.ok(replaced.body.payload.thumbnail_upload_id)
    assert.ok(Object.keys(server.pose(id).bones).length > 10)
    const thumb = thumbOf(server, id)
    const uploads = server.uploads.size

    await selectUpperArm(p)
    await command(p, server, () => setField(field(p, arm), 43), 'change one bone before adding it')
    const added = await revisionAction(p, server, id, '加入选中骨骼')
    assert.equal(added.result.reused, false)
    const afterAdd = structuredClone(server.pose(id))
    assert.ok(afterAdd.bones.leftUpperArm)
    assert.equal(afterAdd.leg_length_m, replaced.body.payload.pose.leg_length_m)
    assert.equal(thumbOf(server, id), thumb)
    assert.equal(server.uploads.size, uploads)
    const noChange = await revisionAction(p, server, id, '加入选中骨骼')
    assert.equal(noChange.result.reused, true)
    assert.equal(noChange.result.revision, added.result.revision)
    const removed = await revisionAction(p, server, id, '移除选中骨骼')
    assert.equal(removed.result.reused, false)
    assert.equal(server.pose(id).bones.leftUpperArm, undefined)
    assert.equal(Object.keys(server.pose(id).bones).length, Object.keys(afterAdd.bones).length - 1)
    assert.equal(thumbOf(server, id), thumb)
    const regenerated = await revisionAction(p, server, id, '重新生成缩略图')
    assert.equal(regenerated.result.reused, false, 'a fresh upload advances the revision even when the pose core matches')
    assert.ok(regenerated.body.payload.thumbnail_upload_id)
    assert.equal(server.uploads.size, uploads + 1)
    const replayAgainstAnotherAsset = await postCreative(p, `/assets/${one}/pose-revisions`, regenerated.body)
    assert.equal(replayAgainstAnotherAsset.status, 409)
    assert.equal(replayAgainstAnotherAsset.body.error.code, 'idempotency_conflict')
    const sourceOnly = await postCreative(p, `/assets/${id}/pose-revisions`, {
      operation_id: randomUUID(), client_created_at: now(),
      payload: { expected_revision: regenerated.result.revision, pose: { ...server.pose(id), source: { model_name: '另一来源' } } },
    })
    assert.equal(sourceOnly.status, 200)
    assert.equal(sourceOnly.body.reused, true)
    assert.equal(sourceOnly.body.content_revision_id, regenerated.result.content_revision_id)

    await exact(detail(p), '导出为内置姿态 JSON').click()
    const exportDialog = p.getByRole('dialog', { name: '导出为内置姿态 JSON' })
    await exportDialog.getByRole('textbox', { name: '内置 ID' }).fill('pose_qa@1')
    await exportDialog.getByRole('textbox', { name: '作者' }).fill('Pose QA')
    await exportDialog.getByRole('textbox', { name: '许可' }).fill('CC0')
    const pending = p.waitForEvent('download')
    await exact(exportDialog, '下载 JSON').click()
    const download = await pending
    assert.equal(download.suggestedFilename(), 'pose_qa_1.json')
    const exported = JSON.parse(readFileSync(await download.path(), 'utf8'))
    assert.deepEqual(exported, JSON.parse(await exportDialog.getByRole('textbox', { name: 'JSON 预览' }).inputValue()))
    assert.deepEqual(exported.bones, server.pose(id).bones)
    assert.deepEqual(exported.source, { author: 'Pose QA', license: 'CC0' })
    await p.keyboard.press('Escape')
    await exportDialog.waitFor({ state: 'detached' })

    await personal(p, server, one)
    await card(p, one).click({ button: 'right' })
    await p.keyboard.press('Escape')
    const last = exact(detail(p), '移除选中骨骼')
    assert.ok(await last.isDisabled())
    assert.equal(await last.getAttribute('title'), '至少保留一根骨骼')
    assert.equal(server.assets.get(one).revision, '1')

    await card(p, id).click({ button: 'right' })
    await p.keyboard.press('Escape')
    const asset = server.assets.get(id)
    const localRevision = asset.revision
    server.advancePose(asset, headPose, thumbOf(server, id)) // Another window commits before this client submits.
    const remoteRevision = asset.revision
    const conflict = await revisionAction(p, server, id, '重新生成缩略图', 409)
    await shelf(p).getByRole('alert').filter({ hasText: '内容已被其他窗口修改，本机这次修改未保存' }).waitFor()
    assert.equal(conflict.body.payload.expected_revision, localRevision)
    assert.equal(conflict.result.error.code, 'creative_revision_conflict')
    assert.equal(asset.revision, remoteRevision)
    assert.deepEqual(server.pose(id), headPose)
    await detail(p).getByText('1 根骨骼', { exact: true }).waitFor()
  })
})

const comparePose = {
  hips: { position: hipsOffset },
  leftUpperArm: rotation([0, 0, 1], 53), leftLowerArm: rotation([0, 0, 1], 22),
  rightUpperArm: rotation([0, 0, 1], 38), rightLowerArm: rotation([0, 1, 1], -45),
  leftIndexProximal: rotation([0, 0, 1], 30), leftIndexIntermediate: rotation([0, 0, 1], 34),
  leftUpperLeg: rotation([1, 0, 0], -26), leftLowerLeg: rotation([1, 0, 0], 24),
  rightUpperLeg: rotation([1, 0, 0], 19), rightLowerLeg: rotation([1, 0, 0], 24),
}

async function openPicker(p, action = '套用姿态…') {
  await exact(detail(p), action).click()
  await picker(p).waitFor()
  return picker(p)
}

async function applyTo(p, s, id, name, { enter = true } = {}) {
  const dialog = picker(p)
  const search = dialog.getByRole('searchbox', { name: '搜索目标角色' })
  await search.fill(name)
  const option = dialog.locator(`[data-target="${id}"]`)
  await option.locator('small').getByText(/可套用/).waitFor()
  await command(p, s, () => enter ? search.press('Enter') : exact(dialog, '套用姿态').click(), `apply to ${name}`)
  await dialog.waitFor({ state: 'detached' })
}

function alignedDirection(rig, from, to) {
  return new Vector3().fromArray(rig.joints[to]).sub(new Vector3().fromArray(rig.joints[from]))
    .normalize().applyQuaternion(new Quaternion().fromArray(rig.basis).invert())
}

function crossBodyServer({ actual = false } = {}) {
  const femaleName = '女素体'
  const maleName = '男素体'
  const importedName = '导入 A-pose'
  const objects = [
    model(hero, femaleName, 'ccrv_female', 1, [-1.55, 0, 0], { pose: comparePose }),
    model(target, maleName, 'ccrv_male', 2, [0, 0, 0]),
    model(third, importedName, 'ccrv_apose', 3, [1.55, 0, 0]),
  ]
  if (!actual) objects[2].transform = { ...objects[2].transform, rotation: quat([0, 1, 0], 28), scale: [1.35, 1.35, 1.35] }
  const server = new MemoryAPI(sceneFixture(objects))
  const builtinModels = JSON.parse(readFileSync(new URL('../src/creative-scene/builtinModels.gen.json', import.meta.url), 'utf8')).models
  const realModel = (builtinID, bytes) => {
    const entry = builtinModels.find(({ id }) => id === builtinID)
    return { glb: bytes, rig: entry.rig, manifest: entry.manifest, generator: { language: 'imported', mount: entry.mount }, usable: true }
  }
  const hashes = ['05b627e303819ceb635ead835a31dfd8d5d030aa8394cee79bfd0e93a034732d.glb',
    '406b455290b5efa5d8b0410f17376555691adf39c9fc2fae27e9d3002ba4260e.glb']
  const files = realModelsDir && hashes.map((hash) => join(realModelsDir, hash))
  const bytes = actual && files?.every(existsSync) ? files.map((file) => readFileSync(file)) : []
  server.addModel('ccrv_female', femaleName, bytes[0] ? realModel('body_female@1', bytes[0]) : modelFixture('ubc_female'))
  server.addModel('ccrv_male', maleName, bytes[1] ? realModel('body_male@1', bytes[1]) : modelFixture('ubc_male'))
  server.addModel('ccrv_apose', importedName, importedAPose())
  return { server, names: [femaleName, maleName, importedName], actualModels: bytes.length === 2 }
}

async function captureCrossBody(p, s) {
  await openShelf(p)
  await enterPose(p)
  await frame(p, true)
  const dialog = await prepareSave(p, '跨体型动作')
  await choose(p, dialog.getByRole('combobox', { name: '收录范围' }), 'modified')
  await dialog.getByRole('checkbox', { name: /包含骨盆位移/ }).check()
  await previewPNG(dialog)
  return savedPose(p, s, '跨体型动作')
}

check('AC-3 跨角色人形换算、选区限制与腿长钳位', async (browser) => {
  const { server, names } = crossBodyServer()
  const clamps = [0.05, 5].map((length, i) => server.seedPose(`钳位 ${i + 1}`,
    humanoid({ hips: { position: hipsOffset } }, length)))
  await withPage(browser, server, async (p) => {
    const asset = await captureCrossBody(p, server)
    const saved = server.pose(asset.id)
    const [src, dst, imported] = await Promise.all([hero, target, third].map((id) => until(() => liveRig(p, id), id)))
    assert.equal(saved.leg_length_m, src.leg)
    assert.ok(saved.bones.leftIndexProximal.rotation.length === 4)
    assert.ok(Math.abs(saved.leg_length_m - dst.leg) > 0.001, 'the body proportions differ')
    assert.ok(Math.abs(new Quaternion().fromArray(src.basis).dot(new Quaternion().fromArray(imported.basis))) < 0.99,
      'the imported instance faces a different direction')
    assert.ok(Math.abs(imported.rest.leftUpperArm[3]) < 0.999, 'the imported rig has a non-T rest upper arm')

    await enterPose(p, target)
    await frame(p)
    await selectUpperArm(p)
    await personal(p, server, asset.id)
    await command(p, server, () => applyCard(p, asset.id), 'only the selected upper arm applies')
    assert.deepEqual(Object.keys(stored(server, target).pose), ['leftUpperArm'])
    await undo(p, server)

    await setMode(p, 'object')
    for (const [id, name] of [[target, names[1]], [third, names[2]]]) {
      await card(p, asset.id).click()
      await openPicker(p)
      await applyTo(p, server, id, name)
      const rig = await liveRig(p, id)
      const result = stored(server, id).pose
      assertVector(result.hips.position, hipsOffset.map((n) => n * rig.leg / src.leg), `${name} hips leg ratio`)
      for (const bone of ['leftUpperArm', 'leftLowerArm', 'leftIndexProximal'])
        assertStandardRotation(rig, bone, result[bone].rotation, saved.bones[bone].rotation, `${name} round-trip ${bone}`)
      assert.equal(result.head, undefined, 'unlisted bones are untouched')
      await until(async () => {
        const shown = await liveRig(p, id)
        return [['leftUpperArm', 'leftLowerArm'], ['leftLowerArm', 'leftHand']].every(([from, to]) =>
          alignedDirection(src, from, to).dot(alignedDirection(shown, from, to)) > 0.998)
      }, `${name} posed world limb directions in a common facing basis`)
    }

    // The shorter body exercises the lower clamp and the longer body the upper clamp.
    const shorter = src.leg <= dst.leg ? [hero, names[0], src] : [target, names[1], dst]
    assert.ok(shorter[2].leg / 5 < 0.2 && dst.leg / 0.05 > 5)
    for (const [i, id, name, factor] of [[0, target, names[1], 5], [1, shorter[0], shorter[1], 0.2]]) {
      await personal(p, server, clamps[i])
      await card(p, clamps[i]).click()
      await openPicker(p)
      await applyTo(p, server, id, name)
      assertVector(stored(server, id).pose.hips.position, hipsOffset.map((n) => n * factor), 'clamped hips position')
    }
  })
})

const boneDirection = (p, id = hero) => liveRig(p, id).then((r) => alignedDirection(r, 'leftUpperArm', 'leftLowerArm').toArray())
const moved = (a, b) => a && b && Math.hypot(...a.map((n, i) => n - b[i])) > 0.05
const matches = (a, b) => a && b && Math.hypot(...a.map((n, i) => n - b[i])) < 1e-4
const wheel = (p) => p.getByRole('menu', { name: '模式轮盘' })
const frameSlider = (p) => p.getByRole('slider', { name: '当前帧', exact: true })

check('AC-4 卡片预览、混合强度滑条、原姿态对比、点击空白退出与单步撤销', async (browser) => {
  const server = singleFigure()
  const below = server.seedPose('工作姿态 B', humanoid({ leftUpperArm: rotation([0, 0, 1], -28) }))
  const above = server.seedPose('工作姿态 A', armPose)
  await withPage(browser, server, async (p) => {
    await openShelf(p)
    await enterPose(p)
    await frame(p)
    await personal(p, server, above)
    await personal(p, server, below)
    const basePose = structuredClone(stored(server).pose)
    const rest = await boneDirection(p)

    await noWrite(p, server, async () => {
      await card(p, above).click()
      await blendHUD(p).waitFor()
      assert.match(await blendHUD(p).locator('output').innerText(), /^100%$/)
      await until(async () => moved(await boneDirection(p), rest), 'single click previews without writing')
      await card(p, above).press('ArrowRight')
      assert.equal(await card(p, below).evaluate((el) => document.activeElement === el), true)
      await blendHUD(p).getByText('工作姿态 B', { exact: true }).waitFor()
      await card(p, below).press('ArrowRight')
      assert.equal(await card(p, below).getAttribute('aria-pressed'), 'true')
      await shelf(p).getByRole('searchbox', { name: '搜索姿态' }).press('ArrowLeft')
      assert.equal(await card(p, below).getAttribute('aria-pressed'), 'true')
      // Click blank area in the shelf to exit preview without writing.
      const scrollBox = await shelf(p).locator('.cc-pose-cards-scroll').boundingBox()
      await p.mouse.click(scrollBox.x + scrollBox.width - 12, scrollBox.y + scrollBox.height - 12)
      await stopped(p)
      await until(async () => matches(await boneDirection(p), rest), 'blank shelf click restores original pose')
    }, 'click and arrow browsing preview with zero writes and exit on blank shelf click')

    await noWrite(p, server, async () => {
      await startBlend(p, above, 100)
      await until(async () => moved(await boneDirection(p), rest), 'preview moves arm')
      // Click blank area in 3D viewport (top-left corner away from character) to exit preview.
      const vpBox = await view(p).boundingBox()
      await p.mouse.click(vpBox.x + 24, vpBox.y + 40)
      await stopped(p)
      await until(async () => matches(await boneDirection(p), rest), 'blank viewport click restores original pose')
    }, 'blank viewport click exits preview cleanly')

    await noWrite(p, server, async () => {
      await p.mouse.move(...await point(view(p)))
      await keyAtEditor(p, 'ArrowRight')
    }, 'viewport arrow never previews shelf cards')
    await p.getByRole('tab', { name: '时间线', exact: true }).click()
    assert.equal(await frameSlider(p).getAttribute('aria-valuenow'), '1', 'viewport arrow still advances the playhead')
    await openShelf(p)
    await personal(p, server, above)

    for (const finish of ['button', 'Enter']) {
      await noWrite(p, server, async () => {
        await startBlend(p, above, 60)
        await until(async () => moved(await boneDirection(p), rest), 'live skin moves')
        await p.keyboard.press('Tab')
        await blendHUD(p).getByText('原姿态', { exact: true }).waitFor()
        assert.equal(await wheel(p).count(), 0)
        assert.deepEqual((await live(p)).pose, {})
        await until(async () => matches(await boneDirection(p), rest), 'comparison restores original bones')
        if (finish === 'Enter') await p.keyboard.press('Enter')
        else await applyPreviewBtn(p).click()
        await stopped(p)
        assert.equal(await wheel(p).count(), 0)
      }, `confirming while comparing original by ${finish} writes nothing`)
    }

    for (const cancelWay of ['Escape', 'button']) {
      await noWrite(p, server, async () => {
        const session = await startBlend(p, above, 100)
        assert.match(await blendHUD(p).locator('output').innerText(), /^100%$/)
        await exact(blendHUD(p), '镜像').click()
        await blendHUD(p).getByText('左右镜像', { exact: true }).waitFor()
        const mirrored = await live(p)
        assert.equal(mirrored.owner, session.owner)
        assert.ok(mirrored.pose.rightUpperArm)
        assert.equal(mirrored.pose.leftUpperArm, undefined)
        await exact(blendHUD(p), '外推').click()
        await blendHUD(p).locator('.cc-pose-badges b', { hasText: '外推' }).waitFor()
        await setBlendPercent(p, 135)
        await exact(blendHUD(p), '镜像').click()
        await blendHUD(p).getByText('左右镜像', { exact: true }).waitFor({ state: 'detached' })
        if (cancelWay === 'Escape') await p.keyboard.press('Escape')
        else await cancelPreviewBtn(p).click()
        await stopped(p)
        await until(async () => matches(await boneDirection(p), rest), 'cancel restores the original skin')
        assert.equal(await poseMode(p).getAttribute('data-value'), 'pose')
      }, `mirror toggle, extrapolation slider and ${cancelWay} cancellation`)
    }

    await noWrite(p, server, async () => {
      await startBlend(p, above, 60)
      await setBlendPercent(p, 0)
      await applyPreviewBtn(p).click()
      await stopped(p)
    }, 'zero blend confirms without a command')

    const prospective = await startBlend(p, above, 65)
    await command(p, server, () => applyPreviewBtn(p).click(), 'Apply button commits exactly one edit')
    await stopped(p)
    assertRotation(stored(server).pose.leftUpperArm.rotation, prospective.pose.leftUpperArm.rotation, 'Apply commits the preview')
    await undo(p, server)
    assert.deepEqual(stored(server).pose, basePose)

    const enterPreview = await startBlend(p, above, 55)
    await command(p, server, () => p.keyboard.press('Enter'), 'Enter confirms blended preview once')
    await stopped(p)
    assertRotation(stored(server).pose.leftUpperArm.rotation, enterPreview.pose.leftUpperArm.rotation, 'Enter commits the preview')
    await undo(p, server)
    assert.deepEqual(stored(server).pose, basePose)

    await command(p, server, () => card(p, above).dblclick(), 'double click quick-applies 100% pose')
    await stopped(p)
    assertStandardRotation(await liveRig(p, hero), 'leftUpperArm', stored(server).pose.leftUpperArm.rotation, armGoal, 'double click commits full pose')
  })
})

async function meanPixelDelta(page, one, two) {
  return page.evaluate(async (encoded) => {
    const [a, b] = await Promise.all(encoded.map(async (base64) =>
      createImageBitmap(await (await fetch('data:image/png;base64,' + base64)).blob())))
    const canvas = document.createElement('canvas')
    canvas.width = Math.min(480, a.width)
    canvas.height = Math.round(a.height * canvas.width / a.width)
    const ctx = canvas.getContext('2d')
    const pixels = (image) => {
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
      return ctx.getImageData(0, 0, canvas.width, canvas.height).data
    }
    const lhs = pixels(a), rhs = pixels(b)
    a.close()
    b.close()
    let delta = 0
    for (let i = 0; i < lhs.length; i += 4)
      delta += Math.abs(lhs[i] - rhs[i]) + Math.abs(lhs[i + 1] - rhs[i + 1]) + Math.abs(lhs[i + 2] - rhs[i + 2])
    return delta / (lhs.length / 4 * 3)
  }, [one.toString('base64'), two.toString('base64')])
}

async function traceReady(p, minVersion = -1) {
  return until(() => p.evaluate((min) => {
    const gpu = window.__sceneGPU
    const trace = gpu.traceStats
    const ready = trace?.state === 'ready' && trace.pending === 0 && trace.geometryVersion > min && gpu.compiling === 0
    if (!ready) gpu.invalidateViewport?.()
    return ready ? trace : null
  }, minVersion), 'real-time GI trace pack ready', 90_000)
}

for (const triangles of [60_000, 60_001]) {
  check(`AC-4 追踪层 ${triangles} 三角形的混合、取消与提交恢复`, async (browser) => {
    const floor = object(oid('floor'), '地面', 'primitive', 4, [0, -0.05, 0], {
      primitive: { builtin: 'box@1', params: { width: 5, height: 0.1, depth: 5 } }, material_slots: {},
    })
    const mirror = object(oid('mirror'), '镜墙', 'primitive', 5, [0, 1, -0.7], {
      primitive: { builtin: 'box@1', params: { width: 4, height: 2, depth: 0.07 } },
      material_slots: { main: { preset: 'principled@1', params: { color: '#ffffff', roughness: 0.03, metalness: 1 } } },
    })
    const server = singleFigure({ triangleCount: triangles, gi: true, extra: [floor, mirror] })
    const id = server.seedPose('抬臂混合', armPose)
    assert.equal(server.models.get('ccrv_female').manifest.triangles, triangles)
    await withPage(browser, server, async (p) => {
      await openShelf(p)
      await enterPose(p)
      await frame(p)
      await personal(p, server, id)
      await p.getByRole('group', { name: '显示模式' }).getByRole('button', { name: '最终渲染' }).click()
      const refit = triangles === 60_000
      const rest = await boneDirection(p)
      const baseline = await traceReady(p)
      const traceRows = () => p.evaluate((id) => window.qa.traceRows?.(id), hero)
      const baseRows = await until(async () => {
        const rows = await traceRows()
        return rows?.length && rows.every((row) => row.packedVisible) && rows
      }, 'rest skin is traced')
      assert.equal(await p.evaluate(() => window.__sceneGPU.refitTriangles), null, 'uses the production budget')
      assert.equal((await liveRig(p, hero)).skin.reduce((n, m) => n + m.triangles, 0), triangles)
      const restPng = await view(p).screenshot()
      let cancelledDelta
      for (const cancel of [true, false]) {
        const before = await traceReady(p)
        const statsBefore = await p.evaluate(() => window.__sceneGPU.poseDrag.frames)
        await startBlend(p, id, 100)
        const skin = await until(async () => {
          const { skin } = await liveRig(p, hero)
          return skin.length && skin.every((part) => part.live?.culled === !refit) && skin
        }, refit ? 'skin publishes live refit geometry' : 'skin requests trace culling')
        for (const part of skin) assert.equal(part.live.version > 0, refit)
        const during = await traceReady(p, before.geometryVersion)
        const duringRows = await until(async () => {
          const rows = await traceRows()
          return rows?.length === baseRows.length && rows.every((row) => row.packedVisible === refit) && rows
        }, refit ? 'tlas points exclusively at live refit segments' : 'tlas marks the over-budget skin invisible')
        assert.ok(duringRows.every((row, index) => refit ? row.segment !== baseRows[index].segment :
          row.segment === baseRows[index].segment))
        assert.equal(during.built, before.built, 'no worker rebuild while previewing')
        const refits = await p.evaluate(() => window.__sceneGPU.poseDrag.frames)
        if (refit) assert.ok(refits > statsBefore, 'trace geometry actually refits')
        else assert.equal(refits, statsBefore, 'over-budget skin is not refit')
        await until(async () => moved(await boneDirection(p), rest), 'viewport skin animates during both paths')
        const dragPng = await view(p).screenshot()
        assert.ok(await meanPixelDelta(p, restPng, dragPng) > 0.09, 'live pose changes rendered pixels')
        if (cancel) {
          await noWrite(p, server, async () => {
            await p.keyboard.press('Escape')
            await stopped(p)
          }, 'trace cancellation writes nothing')
          await until(async () => matches(await boneDirection(p), rest), 'cancel restores rest skin')
        } else {
          await command(p, server, () => applyPreviewBtn(p).click(), 'commit the live trace pose')
          await stopped(p)
          assertStandardRotation(await liveRig(p, hero), 'leftUpperArm',
            stored(server).pose.leftUpperArm.rotation, armGoal, 'committed trace pose')
        }
        await until(async () => (await liveRig(p, hero)).skin.every((part) => !part.live), 'skin returns to the regular trace layer')
        const restored = await traceReady(p, during.geometryVersion)
        assert.equal(restored.meshes, baseline.meshes)
        const normalRows = await traceRows()
        assert.equal(normalRows.length, baseRows.length)
        assert.ok(normalRows.every((row) => row.visible && row.packedVisible))
        const afterPng = await view(p).screenshot()
        if (cancel) {
          assert.deepEqual(normalRows, baseRows, 'cancel reattaches the original trace instances')
          cancelledDelta = await meanPixelDelta(p, restPng, afterPng)
        } else {
          const committedDelta = await meanPixelDelta(p, restPng, afterPng)
          assert.ok(committedDelta > cancelledDelta + 0.05, 'cancel restores baseline pixels and commit retains a visible change')
        }
      }
    })
  }, { gi: true })
}

async function project(p, point, world = false) {
  const hit = await p.evaluate(({ point, world }) => window.qa.project(point, world), { point, world })
  assert.equal(await p.evaluate(([x, y]) => document.elementFromPoint(x, y)?.tagName, hit), 'CANVAS', `projected point ${point}`)
  return hit.slice(0, 2)
}

const torso = (rig) => rig.joints.spine.map((n, i) => (n + rig.joints.chest[i]) / 2)

check('AC-5 显性目标、锁定前景、大纲镜像与搜索选框', async (browser) => {
  const hidden = oid('hidden')
  const scene = sceneFixture([
    model(hero, '后方女素体', 'ccrv_female', 1, [-1.35, 0, -0.55]),
    model(locked, '前景锁定女素体', 'ccrv_female', 2, [-1.35, 0, 0.25], { locked: true }),
    model(target, '可套用角色', 'ccrv_female', 3, [0.55, 0, 0]),
    model(third, '可套用替身', 'ccrv_female', 4, [2.12, 0, 0]),
    model(hidden, '隐藏女素体', 'ccrv_female', 5, [0, 0, 0], { visible: false }),
    object(box, '方块', 'primitive', 6, [0, 0.35, 0], { primitive: { builtin: 'box@1', params: { width: 0.5, height: 0.5, depth: 0.5 } }, material_slots: {} }),
    model(robot, '机器人', 'ccrv_robot', 7, [-2.65, 0, 0]),
  ])
  const server = new MemoryAPI(scene)
  server.addModel('ccrv_female', '女素体', modelFixture('ubc_female'))
  server.addModel('ccrv_robot', '机器人', robotFixture())
  const id = server.seedPose('左臂样本', armPose)
  const other = server.seedPose('其他动作', headPose)
  await withPage(browser, server, async (p) => {
    await personal(p, server, id)
    await setMode(p, 'object')
    await noWrite(p, server, () => card(p, id).click(), 'object mode click only selects a card')
    assert.equal(await card(p, id).getAttribute('aria-pressed'), 'true')
    await exact(detail(p), '套用姿态…').waitFor()
    await exact(detail(p), '镜像套用…').waitFor()
    await frame(p, true)
    const [front, behind, valid] = await Promise.all([locked, hero, target].map((id) => until(() => liveRig(p, id), id)))
    // A front orthographic view puts both torsos on the same ray.
    if (!(await p.evaluate(() => window.qa.ortho))) {
      await keyAtEditor(p, 'Digit5')
      await p.waitForFunction(() => window.qa.ortho)
    }
    const blockedPoint = await project(p, torso(front), true)
    assertVector(blockedPoint, await project(p, torso(behind), true), 'front and rear are aligned on the same pick ray', 2)
    const robotManifest = server.models.get('ccrv_robot').manifest
    const robotCenter = robotManifest.bounds.min.map((n, i) => (n + robotManifest.bounds.max[i]) / 2)
    const invalidTargets = [
      [blockedPoint, /前景锁定女素体.*已锁定/],
      [await project(p, [0, 0.6, 0]), /方块.*没有可用骨架/],
      [await project(p, [robotCenter[0] - 2.65, robotCenter[1], robotCenter[2]]), /机器人.*骨架种类不同/],
      [await point(row(p, hidden)), /隐藏女素体.*已隐藏/],
    ]
    for (const [destination, reason] of invalidTargets) {
      await noWrite(p, server, async () => {
        await startDrag(p, card(p, id), destination)
        await dropHUD(p).getByText(reason).waitFor()
        assert.equal(await dropHUD(p).getAttribute('data-compatible'), 'false')
        await p.mouse.up()
        await dropHUD(p).waitFor({ state: 'detached' })
      }, String(reason))
    }
    assert.equal(stored(server, hero).pose, undefined, 'rejected front hits do not reach the rear role')

    await startDrag(p, card(p, id), await project(p, torso(valid), true))
    await dropHUD(p).getByText(/可套用角色.*可套用/).waitFor()
    await command(p, server, () => p.mouse.up(), 'drop on viewport target')
    assertStandardRotation(valid, 'leftUpperArm', stored(server, target).pose.leftUpperArm.rotation, armGoal, 'viewport target only')
    assert.equal(stored(server, third).pose, undefined)
    const viewportSelected = await row(p, target).getAttribute('aria-selected')

    await startDrag(p, card(p, id), await point(row(p, third)))
    await p.keyboard.down('Alt')
    await dropHUD(p).getByText(/· 镜像/).waitFor()
    assert.equal(await row(p, third).getAttribute('data-pose-drop'), 'compatible')
    await command(p, server, () => p.mouse.up(), 'Alt mirror through outliner')
    await p.keyboard.up('Alt')
    assert.equal(await row(p, third).getAttribute('data-pose-drop'), null)
    assert.deepEqual(Object.keys(stored(server, third).pose), ['rightUpperArm'])
    assertStandardRotation(await liveRig(p, third), 'rightUpperArm', stored(server, third).pose.rightUpperArm.rotation,
      quat([0, 0, 1], -53), 'mirrored upper arm target')
    assert.equal(await poseMode(p).getAttribute('data-value'), 'object')
    const rowSelected = await row(p, third).getAttribute('aria-selected')

    await personal(p, server, other)
    await card(p, other).click()
    const dialog = await openPicker(p)
    const search = dialog.getByRole('searchbox', { name: '搜索目标角色' })
    await search.fill('可套用')
    assert.equal(await dialog.locator('[data-target]').count(), 2)
    await search.press('ArrowDown')
    assert.equal(await dialog.locator(`[data-target="${third}"]`).getAttribute('aria-pressed'), 'true')
    await command(p, server, () => search.press('Enter'), 'picker applies the keyboard-selected search result')
    assertRotation(stored(server, third).pose.head.rotation, headGoal, 'search applies to the chosen substitute')
    assert.equal(stored(server, target).pose.head, undefined)

    await enterPose(p, hero)
    await card(p, other).click({ button: 'right' })
    await p.getByRole('menuitem', { name: '套用到其他角色…' }).click()
    await applyTo(p, server, target, '可套用角色', { enter: false })
    assert.equal(await poseMode(p).getAttribute('data-value'), 'pose')
    assert.equal(await row(p, hero).getAttribute('aria-selected'), 'true')
    assert.equal(stored(server, hero).pose, undefined)
    assertRotation(stored(server, target).pose.head.rotation, headGoal, 'pose mode picker changes only the other role')
    assert.deepEqual([viewportSelected, rowSelected], ['true', 'true'], 'an explicit drop selects its target')
  })
})

const draftPill = (p) => p.locator('.cc-scene-draft-pill')
async function timeline(p) {
  await p.getByRole('tab', { name: '时间线', exact: true }).click()
}
async function shot(p, n) {
  await timeline(p)
  const marker = markers[n - 1]
  await p.locator('.cc-scene-timeline-shot').and(exact(p, marker.name)).click()
  await until(async () => Number(await frameSlider(p).getAttribute('aria-valuenow')) === marker.frame, marker.name)
}
async function autoKey(p, checked) {
  await timeline(p)
  await p.getByRole('checkbox', { name: '自动关键帧', exact: true }).setChecked(checked)
  await openShelf(p)
}
const armAnimation = { [arm]: { keys: [0, 60].map((f) => key(f, identity)) } }
const keyWrites = (ops) => ops.flatMap((op) => (op.updates ?? []).flatMap((update) => update.animation?.set ?? []))

check('AC-6 自由关键帧的纯已有通道、纯基础值与耦合一步撤销重做', async (browser) => {
  const server = singleFigure({ shots: true, animation: armAnimation, pose: { hips: { position: hipsOffset } } })
  const keyed = server.seedPose('已有手臂通道', armPose)
  const baseOnly = server.seedPose('无头部通道', headPose)
  const mixed = server.seedPose('手臂加头部', mixedPose)
  await withPage(browser, server, async (p) => {
    await enterPose(p)
    await frame(p)
    await shot(p, 2)
    await autoKey(p, false)
    await keyAtEditor(p, 'Alt+KeyA')
    assert.equal(await bones(p).locator('.cc-scene-bones-name').count(), 0)
    const initial = structuredClone(stored(server))
    const rest = await boneDirection(p)
    await personal(p, server, keyed)
    await noWrite(p, server, async () => {
      await applyCard(p, keyed)
      await draftPill(p).filter({ hasText: /未记录：1 帧 · 1 项/ }).waitFor()
      await until(async () => moved(await boneDirection(p), rest), 'keyed arm moves in local draft')
    }, 'pure keyed application stays local')
    await shot(p, 1)
    await until(async () => matches(await boneDirection(p), rest), 'shot 1 keeps its arm')
    await shot(p, 2)
    await until(async () => moved(await boneDirection(p), rest), 'shot 2 draft survives revisiting the frame')
    await noWrite(p, server, async () => {
      await keyAtEditor(p, `${mod}+KeyZ`)
      await draftPill(p).waitFor({ state: 'detached' })
      await until(async () => matches(await boneDirection(p), rest), 'a single local undo restores the arm')
    }, 'pure draft undo stays local')

    await personal(p, server, baseOnly)
    const baseWrite = await command(p, server, () => applyCard(p, baseOnly), 'pure unkeyed application writes a base edit')
    assert.deepEqual(keyWrites(baseWrite), [])
    assertRotation(stored(server).pose.head.rotation, headGoal, 'base head')
    assert.deepEqual(stored(server).animation, initial.animation)
    await undo(p, server)
    assert.equal(stored(server).pose.head, undefined)

    await personal(p, server, mixed)
    const mixedWrite = await command(p, server, () => applyCard(p, mixed), 'mixed application writes only the base side')
    assert.deepEqual(keyWrites(mixedWrite), [])
    assert.equal(stored(server).pose.leftUpperArm, undefined)
    assertRotation(stored(server).pose.head.rotation, headGoal, 'mixed base head')
    assert.deepEqual(stored(server).animation, initial.animation)
    await draftPill(p).waitFor()
    await until(async () => moved(await boneDirection(p), rest), 'the mixed arm is drawn from its draft')
    await undo(p, server)
    assert.equal(stored(server).pose.head, undefined)
    await draftPill(p).waitFor({ state: 'detached' })
    await until(async () => matches(await boneDirection(p), rest), 'mixed undo restores both sides')
    await redo(p, server)
    assertRotation(stored(server).pose.head.rotation, headGoal, 'mixed redo restores base side')
    await draftPill(p).waitFor()
    await shot(p, 3)
    await until(async () => matches(await boneDirection(p), rest), 'shot 3 never displays the shot 2 draft')
    await shot(p, 2)
    await until(async () => moved(await boneDirection(p), rest), 'mixed redo restores a persistent draft')
    await openShelf(p)
    assert.equal(await bones(p).locator('.cc-scene-bones-name').count(), 0)
    const inserted = await command(p, server, () => keyAtEditor(p, 'KeyI'), 'I with no bones selected')
    assert.deepEqual([...new Set(keyWrites(inserted).map(({ path }) => path))].sort(), [arm, 'pose.head.rotation'].sort(),
      'empty-selection I must key exact pending pose paths (arm draft + head baseline) without touching hips position')
    assert.deepEqual(keyWrites(inserted).filter(({ path }) => path === arm).map(({ frame }) => frame), [30])
    assert.deepEqual(keyWrites(inserted).filter(({ path }) => path === 'pose.head.rotation').map(({ frame }) => frame), [30])
    assert.ok(!keyWrites(inserted).some(({ path }) => path === 'pose.hips.position'))
    assert.equal(stored(server).pose.head, undefined, 'base head restored after keying')
    for (const f of [0, 60]) {
      const evaluated = evaluateAt(server.scene, f).objects[0].pose
      assertRotation(evaluated.leftUpperArm?.rotation ?? identity, identity, `frame ${f} keeps explicit arm key`)
      assertVector(evaluated.hips.position, hipsOffset, `frame ${f} keeps hips offset`)
    }
    await draftPill(p).waitFor({ state: 'detached' })
  })
})

check('AC-6 自动关键帧仅在当前帧打帧，不污染基础姿态与已有关键帧，删同帧分镜不打断姿态预览', async (browser) => {
  const keyedBoth = {
    [arm]: { keys: [0, 60].map((f) => key(f, identity)) },
    'pose.head.rotation': { keys: [0, 60].map((f) => key(f, identity)) },
  }
  const server = singleFigure({ shots: true, animation: keyedBoth, pose: { hips: { position: hipsOffset } } })
  const id = server.seedPose('仅当前帧抬臂转头', mixedPose)
  await withPage(browser, server, async (p) => {
    await enterPose(p)
    await frame(p)
    const samples = new Map()
    for (const n of [1, 3]) {
      await shot(p, n)
      await raf(p)
      samples.set(n, { image: await view(p).screenshot(), bones: await boneDirection(p),
        pose: evaluateAt(server.scene, markers[n - 1].frame).objects[0].pose })
    }
    await shot(p, 2)
    await autoKey(p, true)
    await personal(p, server, id)
    const ops = await command(p, server, () => applyCard(p, id), 'auto-key current frame 30 with arm and head')
    assert.deepEqual([...new Set(keyWrites(ops).map(({ path }) => path))].sort(), [arm, 'pose.head.rotation'].sort())
    assert.deepEqual(keyWrites(ops).map(({ frame }) => frame), [30, 30])
    assert.equal(stored(server).pose.head, undefined, 'base pose stays clean')
    const shot2Pose = evaluateAt(server.scene, 30).objects[0].pose
    const rig = await liveRig(p, hero)
    assertStandardRotation(rig, 'leftUpperArm', shot2Pose.leftUpperArm.rotation, armGoal, 'frame 30 holds applied arm rotation')
    assertStandardRotation(rig, 'head', shot2Pose.head.rotation, headGoal, 'frame 30 holds applied head rotation')
    for (const [n, sample] of samples) {
      await shot(p, n)
      await until(async () => matches(await boneDirection(p), sample.bones), `frame ${markers[n - 1].frame} bones unchanged`)
      assert.deepEqual(evaluateAt(server.scene, markers[n - 1].frame).objects[0].pose, sample.pose)
      await raf(p)
      assert.ok(await meanPixelDelta(p, sample.image, await view(p).screenshot()) < 0.8, `frame ${markers[n - 1].frame} viewport pixels unchanged`)
    }
    // Deleting shot 2 at frame 30 remotely does NOT cancel an active pose preview on frame 30!
    await shot(p, 2)
    await openShelf(p)
    await card(p, id).click()
    await blendHUD(p).waitFor()
    server.scene.timeline.markers = server.scene.timeline.markers.filter((m) => m.id !== 'shot2')
    server.sceneRevision += 1
    server.unitRevs.timeline = String(server.sceneRevision)
    await p.evaluate(async () => {
      const { notifyCanvasInvalidate } = await import('/src/creative-canvas/editor/canvasEvents.ts')
      notifyCanvasInvalidate()
    })
    await until(async () => await p.evaluate(() => window.qa.sync()) === server.sceneRevision, 'shot 2 deletion synced')
    assert.equal(await blendHUD(p).isVisible(), true, 'pose preview survives same-frame shot deletion')
    await p.keyboard.press('Escape')
    await stopped(p)
  })
})

check('AC-7 非人形 GLB 指纹、关节成员校验与镜像禁用', async (browser) => {
  const a = robotFixture()
  const b = robotFixture(true)
  const skeleton = a.manifest.skeleton
  const first = skeleton.joints[0].node
  const node = `node:${first}`
  const localPose = { [node]: rotation([0, 1, 0], 31) }
  assert.match(skeleton.fingerprint, /^s1-[0-9a-f]{16}$/)
  assert.notEqual(skeleton.fingerprint, b.manifest.skeleton.fingerprint)
  const server = new MemoryAPI(sceneFixture([
    model(robot, '采集机器人', 'ccrv_robot', 1, [-1.6, 0, 0], { pose: localPose }),
    model(robotCopy, '同指纹机器人', 'ccrv_robot', 2, [0, 0, 0]),
    model(robotOther, '异指纹机器人', 'ccrv_robot_other', 3, [1.6, 0, 0]),
    model(hero, '人形角色', 'ccrv_female', 4, [3.2, 0, 0]),
  ]))
  server.addModel('ccrv_robot', '采集机器人', a)
  server.addModel('ccrv_robot_other', '异指纹机器人', b)
  server.addModel('ccrv_female', '人形角色', modelFixture('ubc_female'))
  const invalid = server.seedPose('未知关节', { rig_kind: 'skeleton', skeleton_fingerprint: skeleton.fingerprint,
    bones: { 'node:999999': rotation([0, 1, 0], 10) } })
  await withPage(browser, server, async (p) => {
    await openShelf(p)
    await enterPose(p, robot)
    await frame(p)
    const rig = await liveRig(p, robot)
    assert.equal(rig.fingerprint, skeleton.fingerprint, 'renderer loads the GLB-backed skeleton')
    const dialog = await prepareSave(p, '机器人转身')
    assert.equal(await dialog.getByRole('checkbox', { name: /包含骨盆位移/ }).count(), 0)
    await previewPNG(dialog)
    const asset = await savedPose(p, server, '机器人转身')
    const saved = server.pose(asset.id)
    assert.equal(saved.rig_kind, 'skeleton')
    assert.equal(saved.skeleton_fingerprint, skeleton.fingerprint)
    assert.deepEqual(Object.keys(saved.bones), [node])
    assertRotation(saved.bones[node].rotation, localPose[node].rotation, 'the robot is saved in local FK space')

    await setMode(p, 'object')
    await personal(p, server, asset.id)
    await card(p, asset.id).click()
    assert.ok(await exact(detail(p), '镜像套用…').isDisabled())
    const targets = await openPicker(p)
    const search = targets.getByRole('searchbox', { name: '搜索目标角色' })
    assert.ok(await targets.getByRole('checkbox', { name: /左右镜像套用/ }).isDisabled())
    for (const [id, name, why] of [
      [robotOther, '异指纹', '姿态与角色的骨架指纹不同'],
      [hero, '人形', '姿态与角色的骨架种类不同'],
    ]) {
      await noWrite(p, server, async () => {
        await search.fill(name)
        await targets.locator(`[data-target="${id}"]`).getByText(why).waitFor()
        assert.ok(await exact(targets, '套用姿态').isDisabled())
        await search.press('Enter')
      }, why)
    }
    await applyTo(p, server, robotCopy, '同指纹机器人')
    assertRotation(stored(server, robotCopy).pose[node].rotation, localPose[node].rotation, 'same skeleton reuses the local rotation')
    assert.equal(stored(server, robotOther).pose, undefined)
    assert.equal(stored(server, hero).pose, undefined)
    await personal(p, server, invalid)
    await card(p, invalid).click()
    await openPicker(p)
    await picker(p).getByRole('searchbox').fill('同指纹机器人')
    await picker(p).getByText('该姿态包含不属于当前骨架的关节').waitFor()
    assert.ok(await exact(picker(p), '套用姿态').isDisabled())
  })
})

async function decodeThumbnails(tiles) {
  await until(() => tiles.count(), 'thumbnail cards rendered')
  for (const tile of await tiles.all()) {
    await tile.scrollIntoViewIfNeeded()
    const img = tile.locator('img').first()
    await img.waitFor({ state: 'attached' })
    const size = await img.evaluate(async (e) => {
      await e.decode()
      return [e.naturalWidth, e.naturalHeight]
    })
    assert.deepEqual(size, [256, 256])
  }
}

const staticPoseCards = (p) => p.locator('.al-tile[data-builtin][data-kind="pose"]')
const viewer = (p) => p.locator('.viewer[role="dialog"]')
async function assertViewer(p, extraLabels) {
  await viewer(p).locator('.v-pose-still').waitFor()
  assert.deepEqual(await viewer(p).locator('.v-pose-still').evaluate(async (image) => {
    await image.decode()
    return [image.naturalWidth, image.naturalHeight]
  }), [256, 256])
  const info = viewer(p).getByRole('complementary', { name: '素材信息' })
  for (const label of ['骨架种类', '收录骨骼', '涉及部位', '骨盆位移', ...extraLabels])
    await info.getByText(label, { exact: true }).waitFor()
  for (const action of ['放入项目…', '放入画布'])
    assert.equal(await viewer(p).getByRole('button', { name: action, exact: true }).count(), 0)
}

function assetPageServer() {
  const server = new MemoryAPI()
  const poseID = server.seedPose('棚拍抬臂', { ...mixedPose, source: { model_name: '女素体', document_id: docID, object_id: hero, frame: 30 } })
  const noteID = 'ccas_pose_qa_note'
  const revision = { id: 'ccrv_pose_qa_note', content_id: 'ccnt_pose_qa_note', sequence: '1', kind: 'text',
    truncated: false, payload: { body: '非姿态资产' }, media: [] }
  server.revisions.set(revision.id, revision)
  server.assets.set(noteID, { ...server.assets.get(poseID), id: noteID, kind: 'text', title: '非姿态资产', pose: undefined,
    content_id: revision.content_id, content_revision_id: revision.id })
  Object.assign(server.assets.get(poseID), { description: '逆光测试备注', tag_ids: [tags[0].id] })
  return { server, poseID, noteID }
}

check('AC-8/9 资产库类型与来源、内置 WebP、双查看浮窗零 3D', async (browser) => {
  const { server, poseID, noteID } = assetPageServer()
  await withPage(browser, server, async (p, modules3D) => {
    await assetTile(p, noteID).waitFor()
    await p.getByRole('radiogroup', { name: '类型', exact: true }).getByRole('radio', { name: /^姿态/ }).click()
    await assetTile(p, noteID).waitFor({ state: 'detached' })
    await until(() => server.lists.some((q) => q.get('kind') === 'pose' && q.get('include_facets') === 'true'), 'pose filter with facets')
    const tile = assetTile(p, poseID)
    await tile.getByText('姿态', { exact: true }).waitFor()
    const search = p.getByPlaceholder('搜索标题、备注、标签')
    for (const query of ['不会命中的关键字', '逆光测试备注', '验收标记', '棚拍抬臂']) {
      await search.fill(query)
      await until(() => server.lists.at(-1)?.get('q') === query, `library query ${query}`)
      await tile.waitFor({ state: query === '不会命中的关键字' ? 'detached' : 'visible' })
    }
    await search.fill('')
    await tile.click({ button: 'right' })
    const menu = p.getByRole('menu', { name: '素材操作' })
    for (const name of ['评分…', '归入分组…', '打标签…', '加入最爱', '移到回收站'])
      await menu.getByRole('menuitem', { name, exact: true }).waitFor()
    assert.equal(await menu.getByRole('menuitem', { name: '放入项目…', exact: true }).count(), 0)
    await p.keyboard.press('Escape')
    await tile.press('Enter')
    await assertViewer(p, ['来源模型', '来源场景', '场景物件', '分镜帧'])
    await viewer(p).getByRole('textbox', { name: '标题', exact: true }).waitFor()
    assert.ok(server.tickets.some(({ content_revision_id, role, purpose }) =>
      content_revision_id === server.assets.get(poseID).content_revision_id && role === 'thumbnail' && purpose === 'display'))
    await exact(viewer(p), '关闭查看').click()
    await viewer(p).waitFor({ state: 'detached' })
    await exact(p.getByRole('group', { name: '姿态来源' }), '内置').click()
    await p.getByRole('region', { name: '内置姿态', exact: true }).waitFor()
    assert.deepEqual((await staticPoseCards(p).evaluateAll((tiles) => tiles.map((tile) => tile.dataset.builtin))).sort(), [...builtins].sort())
    await decodeThumbnails(staticPoseCards(p))
    const webp = await staticPoseCards(p).locator('img').evaluateAll((images) => Promise.all(images.map(async (img) => {
      const bytes = new Uint8Array(await (await fetch(img.currentSrc)).arrayBuffer())
      const ascii = (start, end) => String.fromCharCode(...bytes.slice(start, end))
      return ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP'
    })))
    assert.deepEqual(webp, Array(builtins.length).fill(true))
    const still = p.locator('[data-builtin="seated_relaxed@1"]')
    await still.press('Enter')
    await assertViewer(p, ['作者', '许可'])
    await exact(viewer(p), '关闭查看').click()
    await viewer(p).waitFor({ state: 'detached' })
    const label = await still.getAttribute('aria-label')
    await p.getByRole('searchbox', { name: '搜索内置姿态' }).fill(label)
    assert.equal(await staticPoseCards(p).count(), 1)
    await exact(p.getByRole('group', { name: '姿态来源' }), '我的').click()
    await tile.waitFor()
    assert.deepEqual(modules3D, [], 'asset browsing and both still viewers make no 3D module requests')
    assert.equal(await p.locator('canvas').count(), 0)
  }, { surface: 'assets' })
})

check('AC-9 真实画布抽屉拒绝姿态拖放与直连命令契约', async (browser) => {
  const { server, poseID } = assetPageServer()
  await withPage(browser, server, async (p, modules3D) => {
    const drawer = p.locator('#creative-library')
    const pane = p.locator('.react-flow__pane')
    await pane.waitFor()
    const baseline3D = modules3D.length
    if (!(await drawer.isVisible())) await exact(p, '资产库').click()
    await drawer.getByRole('group', { name: '类型', exact: true }).getByRole('button', { name: /^姿态/ }).click()
    const tile = drawer.locator(`.al-tile[data-asset="${poseID}"]`)
    await tile.waitFor()
    await tile.click({ button: 'right' })
    const menu = p.getByRole('menu', { name: '素材操作' })
    await menu.waitFor()
    for (const label of ['放入画布', '放入项目…'])
      assert.equal(await menu.getByRole('menuitem', { name: label, exact: true }).count(), 0)
    await p.keyboard.press('Escape')
    const nodes = await p.locator('.react-flow__node').count()
    await noWrite(p, server, async () => {
      const bounds = await pane.boundingBox()
      await tile.dragTo(pane, { targetPosition: { x: Math.round(bounds.width * 0.74), y: Math.round(bounds.height * 0.65) } })
      await p.locator('.cc-save-status').filter({ hasText: canvasRefusal }).waitFor()
      assert.equal(await p.locator('.react-flow__node').count(), nodes)
    }, 'the 2D drawer refuses the drop before a canvas command is sent')
    assert.deepEqual(modules3D.slice(baseline3D), [])

    // Exercise the browser-to-API boundary with the same action shape as the Go integration test.
    const asset = server.assets.get(poseID)
    const ref = { asset_id: asset.id, expected_asset_revision: asset.revision, content_revision_id: asset.content_revision_id }
    const result = await postCreative(p, `${canvasPath}/commands`, {
      operation_id: randomUUID(), client_created_at: now(),
      payload: { type: 'batch', expected_topology_revision: '1', read_set: [],
        actions: [{ type: 'add_node', type_key: 'core.image', node_id: 'cwnode_pose_reject', x: 0, y: 0, asset: ref }] },
    })
    assert.equal(result.status, 400)
    assert.equal(result.body.error.code, 'validation_failed')
    assert.equal(server.canvasWrites.length, 1)
    assert.equal(await p.locator('.react-flow__node').count(), nodes)
  }, { surface: 'canvas' })
})

check('AC-8 场景姿态架内置品类、搜索、只读目录与镜像', async (browser) => {
  const server = singleFigure()
  await withPage(browser, server, async (p) => {
    await enterPose(p)
    await openShelf(p, '内置')
    assert.deepEqual(await shelf(p).locator('[data-pose-card]').evaluateAll((cards) => cards.map((e) => e.dataset.poseCard)), builtins)
    await decodeThumbnails(shelf(p).locator('[data-pose-card]'))
    const categories = shelf(p).getByRole('combobox', { name: '姿态品类' })
    await choose(p, categories, 'hand')
    assert.deepEqual(await shelf(p).locator('[data-pose-card]').evaluateAll((cards) => cards.map((e) => e.dataset.poseCard)), ['fist_right@1'])
    await choose(p, categories, '')
    const search = shelf(p).getByRole('searchbox', { name: '搜索姿态' })
    const label = await card(p, 'hand_on_hip@1').getAttribute('title')
    await search.fill(label)
    assert.equal(await shelf(p).locator('[data-pose-card]').count(), 1)
    await search.fill('')
    await command(p, server, () => applyCard(p, 'fist_right@1', { modifiers: ['Alt'] }), 'mirror a built-in hand pose')
    const keys = Object.keys(stored(server).pose)
    assert.ok(keys.length > 3)
    assert.ok(keys.every((key) => /^left(Thumb|Index|Middle|Ring|Little)/.test(key)), 'built-in fist only rotates the mirrored fingers')
    for (const name of ['用当前姿态替换', '重新生成缩略图', '删除']) assert.equal(await exact(detail(p), name).count(), 0)
    assert.deepEqual([server.poseWrites.length, server.uploads.size], [0, 0])
  })
})

check('AC-11 历史版本预览的姿态架只读与回可编辑态', async (browser) => {
  const server = singleFigure()
  const id = server.seedPose('历史保护样本', armPose)
  await withPage(browser, server, async (p) => {
    await enterPose(p)
    await personal(p, server, id)
    await command(p, server, () => applyCard(p, id), 'working copy edit before opening history')
    assert.ok(await exact(shelf(p), '存为姿态…').isEnabled())
    await exact(p, '历史').click()
    await p.getByRole('button', { name: /第 1 版/ }).click()
    await exact(p, '退出预览').waitFor()
    assert.equal(await poseMode(p).getAttribute('data-value'), 'object')
    await personal(p, server, id)
    await shelf(p).getByText('当前场景只读', { exact: true }).waitFor()
    await noWrite(p, server, async () => {
      await card(p, id).click()
      for (const action of ['套用姿态…', '镜像套用…', '用当前姿态替换', '加入选中骨骼',
        '移除选中骨骼', '重新生成缩略图', '导出为内置姿态 JSON'])
        assert.ok(await exact(detail(p), action).isDisabled(), `${action} is read-only`)
      assert.ok(await exact(shelf(p), '存为姿态…').isDisabled())
      await card(p, id).dblclick()
      await startDrag(p, card(p, id), -90)
      await p.mouse.up()
      assert.equal(await picker(p).count(), 0)
      assert.equal(await saveDialog(p).count(), 0)
      assert.equal(await blendHUD(p).count(), 0)
    }, 'history preview sends no asset, upload or scene writes')
    await exact(p, '退出预览').click()
    await enterPose(p)
    assert.ok(await exact(shelf(p), '存为姿态…').isEnabled())
    assert.equal(await shelf(p).locator('select').count(), 0)
  })
})

async function shotPNG(p, filename) {
  const image = await p.screenshot({ path: join(shotsDir, filename), animations: 'disabled', type: 'png' })
  assert.deepEqual([image.readUInt32BE(16), image.readUInt32BE(20)], [1440, 900])
}

if (shotsDir) {
  check('AC-12 视觉实拍：姿态架、保存、跨体型与混合 HUD', async (browser) => {
    await mkdir(shotsDir, { recursive: true })
    const { server, names, actualModels } = crossBodyServer({ actual: true })
    console.log(`  AC-12 model source: ${actualModels ? 'optional female/male GLBs' : 'repository synthetic skeletons'}`)
    await withPage(browser, server, async (p) => {
      await openShelf(p, '内置')
      await enterPose(p)
      await frame(p, true)
      const cards = shelf(p).locator('[data-pose-card]')
      assert.equal(await cards.count(), builtins.length)
      await decodeThumbnails(cards)
      await cards.first().scrollIntoViewIfNeeded()
      await raf(p)
      await shotPNG(p, '01-pose-shelf-builtin.png')

      const dialog = await prepareSave(p, '抬臂、叉腰与下蹲')
      await choose(p, dialog.getByRole('combobox', { name: '收录范围' }), 'modified')
      await dialog.getByRole('checkbox', { name: /包含骨盆位移/ }).check()
      await previewPNG(dialog)
      await shotPNG(p, '02-save-pose-dialog.png')
      const asset = await savedPose(p, server, '抬臂、叉腰与下蹲')

      await setMode(p, 'object')
      await personal(p, server, asset.id)
      for (const [id, name] of [[target, names[1]], [third, names[2]]]) {
        await card(p, asset.id).click()
        await openPicker(p)
        await applyTo(p, server, id, name)
      }
      await keyAtEditor(p, 'Escape')
      await frame(p, true)
      await raf(p)
      await shotPNG(p, '03-cross-body-compare.png')

      await enterPose(p)
      await openShelf(p, '内置')
      await startBlend(p, 'walk_stride@1', 72)
      await raf(p)
      await shotPNG(p, '04-blend-hud-and-picker.png')
      await p.keyboard.press('Escape')
      await stopped(p)
    })
  })
}

const selected = checks.filter(({ name }) => !only || name.includes(only))
assert.ok(selected.length, `No cases match POSE_LIBRARY_E2E_ONLY=${only ?? ''}`)
let browser
let giBrowser
let fixtureWritten = false
let failures = 0
try {
  const file = await open(fixture, 'wx')
  fixtureWritten = true
  try { await file.writeFile(fixtureHTML) } finally { await file.close() }
  browser = await chromium.launch({ headless: true, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] })
  for (const { name, run, options } of selected) {
    const start = Date.now()
    try {
      if (options?.gi && !giBrowser) {
        const args = process.platform === 'darwin'
          ? ['--use-angle=metal', '--ignore-gpu-blocklist', '--enable-gpu']
          : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist']
        giBrowser = await chromium.launch({ headless: true, args })
      }
      await run(options?.gi ? giBrowser : browser)
      console.log(`ok   ${name} (${Date.now() - start} ms)`)
    } catch (error) {
      failures++
      console.error(`FAIL ${name}\n${error.stack ?? error}`)
    }
  }
} finally {
  try {
    await Promise.all([browser?.close(), giBrowser?.close()])
  } finally {
    if (fixtureWritten) await rm(fileURLToPath(fixture), { force: true })
  }
}
console.log(`${selected.length - failures}/${selected.length} Chromium checks passed`)
if (failures) process.exitCode = 1
