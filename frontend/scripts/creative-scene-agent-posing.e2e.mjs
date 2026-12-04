// scene-agent-posing Task 5.3 E2E in real Chromium against mocked endpoints:
// 1. Unopened 3D editor workspace host (useSceneHost) cold-loads built-in body_female@1,
//    executes a 4-stage solve_pose job (look_back@1 + semantic joints + grip + head_look_at
//    + parent-group anchor IK with pole_hint) without fetching prop GLBs or staging uploads,
//    and renders a follow-up render_view screenshot cleanly.
// 2. Imported A-pose character (32° arm rest tilt) solves 4-stage pose & IK accurately
//    without A-pose skew and renders cleanly.
// 3. Desktop page with GPU probe disabled (no WebGL2/WebGPU) still claims and executes
//    pure-CPU solve_pose while leaving GPU bake_model jobs untouched in the queue.
//
// Run directly from frontend/:
//   node scripts/creative-scene-agent-posing.e2e.mjs
// Optional env:
//   CREATIVE_SCENE_URL=http://localhost:5179  (reuse an existing Vite server)
//   POSE_REAL_MODELS_DIR=/path/to/scene-models (serve real builtin body_female@1 GLB if present)
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { BoxGeometry, Group, Quaternion, Vector3 } from 'three'
import { createServer } from 'vite'
import { inspect } from '../src/creative-scene/sandbox/inspect.ts'
import { parseModelGLB } from '../src/creative-scene/sandbox/gltf.ts'
import { templateOf } from '../src/creative-scene/rig/template.ts'
import { posableOf, pose, poseFromScene } from '../src/creative-scene/rig/pose.ts'
import { mergePose } from '../src/creative-scene/pose/stored.ts'
import { characters, glbOf, globals, inverses, quat } from './fixtures/rig/glb.ts'

const DOC = 'cwdoc_scene_posing_e2e'
const APOSE_MODEL = 'ccrv_apose_hero'
const SWORD_MODEL = 'ccrv_sword_prop'
const HERO_FEMALE = 'sobj_femaleHero0000000001'
const HERO_APOSE = 'sobj_aposeHero00000000001'
const GROUP_WEAPON = 'sobj_weaponGroup000000001'
const PROP_SWORD = 'sobj_swordProp00000000001'
const CAM_MAIN = 'sobj_mainCamera0000000001'

const builtinModels = JSON.parse(
  readFileSync(new URL('../src/creative-scene/builtinModels.gen.json', import.meta.url), 'utf8'),
).models
const femaleCatalog = builtinModels.find((m) => m.id === 'body_female@1')
assert.ok(femaleCatalog, 'body_female@1 must exist in builtinModels.gen.json')

const builtinPoses = JSON.parse(
  readFileSync(new URL('../src/creative-scene/builtinPoses.gen.json', import.meta.url), 'utf8'),
).poses
const lookBackPose = builtinPoses.find((p) => p.id === 'look_back@1')
assert.ok(lookBackPose, 'look_back@1 must exist in builtinPoses.gen.json')

const rigVectors = JSON.parse(
  readFileSync(new URL('../src/creative-scene/rig/humanoid_rig.gen.json', import.meta.url), 'utf8'),
)
const rigOf = (name) => rigVectors.cases.find((c) => c.name === `${name}: 穿刺①/素体检查的映射`).rig

const identity = () => ({ position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] })

/** Builds a visible skinned humanoid GLB from a node tree and humanoid mapping. */
function skinnedFigureGLB(nodesIn, roots, joints, mapping) {
  const nodes = structuredClone(nodesIn)
  const world = globals(nodes, roots)
  const positions = []
  const normals = []
  const indices = []
  const weights = []
  const jointIndices = []
  const links = [
    ['hips', 'spine', 0.22],
    ['spine', 'chest', 0.25],
    ['chest', 'neck', 0.28],
    ['neck', 'head', 0.11],
    ['head', null, 0.18],
    ...['left', 'right'].flatMap((side) =>
      [
        ['UpperArm', 'LowerArm', 0.08],
        ['LowerArm', 'Hand', 0.065],
        ['Hand', null, 0.09],
        ['UpperLeg', 'LowerLeg', 0.11],
        ['LowerLeg', 'Foot', 0.085],
        ['Foot', 'Toes', 0.08],
      ].map(([a, b, w]) => [side + a, b && side + b, w]),
    ),
  ]
  const center = (key) =>
    key && mapping[key] !== undefined && world[mapping[key]]
      ? new Vector3().setFromMatrixPosition(world[mapping[key]])
      : null
  for (const [key, tail, width] of links) {
    const start = center(key)
    if (!start) continue
    const end = center(tail) ?? start.clone().add(new Vector3(0, width * 0.65, 0))
    const dir = end.clone().sub(start)
    const orient = new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), dir.clone().normalize())
    const geom = new BoxGeometry(width, Math.max(width, dir.length()), width * 0.8)
    const offset = positions.length / 3
    const posAttr = geom.attributes.position
    const normAttr = geom.attributes.normal
    const jIdx = joints.indexOf(mapping[key])
    for (let i = 0; i < posAttr.count; i++) {
      positions.push(...new Vector3().fromBufferAttribute(posAttr, i).applyQuaternion(orient).add(start).addScaledVector(dir, 0.5).toArray())
      normals.push(...new Vector3().fromBufferAttribute(normAttr, i).applyQuaternion(orient).toArray())
      jointIndices.push(jIdx, 0, 0, 0)
      weights.push(1, 0, 0, 0)
    }
    for (const idx of geom.index.array) indices.push(offset + idx)
    geom.dispose()
  }
  const meshNode = nodes.length
  nodes.push({ name: 'BodySkin', mesh: 0, skin: 0 })
  return Buffer.from(
    glbOf(
      {
        scenes: [{ nodes: [...roots, meshNode] }],
        nodes,
        skins: [{ joints, inverseBindMatrices: 4 }],
        meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, JOINTS_0: 2, WEIGHTS_0: 3 }, indices: 5, material: 0 }] }],
        materials: [{ name: 'body', pbrMetallicRoughness: { baseColorFactor: [0.62, 0.52, 0.46, 1], roughnessFactor: 0.65 } }],
      },
      [
        { array: Float32Array.from(positions), type: 'VEC3' },
        { array: Float32Array.from(normals), type: 'VEC3' },
        { array: Uint16Array.from(jointIndices), type: 'VEC4' },
        { array: Float32Array.from(weights), type: 'VEC4' },
        { array: inverses(joints.map((n) => world[n])), type: 'MAT4' },
        { array: Uint16Array.from(indices), type: 'SCALAR' },
      ],
    ),
  )
}

/**
 * Loads real body_female@1 GLB when POSE_REAL_MODELS_DIR is set (throwing if missing
 * rather than silently falling back), or synthesizes a matching skinned GLB when unset.
 */
function bodyFemaleGLB() {
  const dir = process.env.POSE_REAL_MODELS_DIR
  if (dir) {
    const candidates = [
      join(dir, femaleCatalog.glb.name),
      join(dir, 'scene-models', femaleCatalog.glb.name, 'content'),
      join(dir, 'body_female.glb'),
    ]
    const hit = candidates.find((p) => existsSync(p))
    if (!hit) {
      throw new Error(`POSE_REAL_MODELS_DIR=${dir} is set, but body_female@1 GLB was not found (checked: ${candidates.join(', ')})`)
    }
    return readFileSync(hit)
  }
  const src = characters.ubc_female
  const byName = new Map(src.nodes.map((n, i) => [n.name, i]))
  const skeletonJoints = femaleCatalog.manifest.skeleton.joints
  const maxIdx = Math.max(...skeletonJoints.map((j) => j.node))
  const nodes = Array.from({ length: maxIdx + 1 }, (_, i) => ({ name: `pad_${i}` }))
  const childrenByParent = new Map()
  const roots = []
  for (const j of skeletonJoints) {
    const srcNode = src.nodes[byName.get(j.name)]
    nodes[j.node] = {
      name: j.name,
      ...(srcNode.translation ? { translation: [...srcNode.translation] } : {}),
      ...(srcNode.rotation ? { rotation: [...srcNode.rotation] } : {}),
      ...(srcNode.scale ? { scale: [...srcNode.scale] } : {}),
    }
    if (j.parent === null) roots.push(j.node)
    else {
      const list = childrenByParent.get(j.parent) ?? []
      list.push(j.node)
      childrenByParent.set(j.parent, list)
    }
  }
  for (const [parentIdx, kids] of childrenByParent) nodes[parentIdx].children = kids
  const joints = skeletonJoints.map((j) => j.node).sort((a, b) => a - b)
  return skinnedFigureGLB(nodes, roots, joints, femaleCatalog.rig.humanoid)
}

/** Builds an imported A-pose character (xbot with upper arms tilted 32° downward at rest). */
function importedAPoseFixture() {
  const character = structuredClone(characters.xbot)
  const rig = rigOf('xbot')
  const roots = character.scenes[character.scene].nodes
  const world = globals(character.nodes, roots)
  for (const [side, deg] of [
    ['left', -32],
    ['right', 32],
  ]) {
    const idx = rig.humanoid[`${side}UpperArm`]
    const node = character.nodes[idx]
    const local = new Quaternion().fromArray(node.rotation ?? [0, 0, 0, 1])
    const parent = new Quaternion()
    world[idx].decompose(new Vector3(), parent, new Vector3())
    parent.multiply(local.clone().invert())
    node.rotation = parent
      .clone()
      .invert()
      .multiply(new Quaternion().fromArray(quat([0, 0, 1], deg)))
      .multiply(parent)
      .multiply(local)
      .toArray()
  }
  const joints = [...new Set(character.skins.flatMap((s) => s.joints))].sort((a, b) => a - b)
  const glb = skinnedFigureGLB(character.nodes, roots, joints, rig.humanoid)
  return {
    glb,
    summary: {
      content_id: 'ccnt_apose_hero',
      usable: true,
      manifest: inspect(glb),
      generator: { language: 'imported', mount: 'floor' },
      name_hint: '导入 A 姿势角色',
      faces: null,
      rig,
    },
  }
}

const femaleGLB = bodyFemaleGLB()
const apose = importedAPoseFixture()

/** Independently replays a solved pose patch onto the character GLB in Node and asserts wrist world position <= 0.01 m from target. */
async function assertReplayedWristWithin(glbBuffer, rig, skeleton, charWorldPos, mergedPose, endBone, targetWorld, label) {
  const ab = glbBuffer.buffer.slice(glbBuffer.byteOffset, glbBuffer.byteOffset + glbBuffer.byteLength)
  const parsed = await parseModelGLB(ab)
  const template = templateOf(parsed.scene, parsed.nodes, parsed.identities)
  assert.ok(template, `${label}: skeleton template parsed`)
  const p = posableOf(template, rig, skeleton)
  assert.ok(p.prepared, `${label}: humanoid prepared`)
  const holder = new Group()
  holder.position.set(...charWorldPos)
  holder.add(p.instance.root)
  holder.updateMatrixWorld(true)
  pose(p, poseFromScene(mergedPose, p.prepared))
  const wrist = p.mapping[endBone].getWorldPosition(new Vector3())
  const dist = wrist.distanceTo(new Vector3(...targetWorld))
  assert.ok(dist <= 0.01, `${label}: independent replay ${endBone} dist=${dist.toFixed(4)}m > 0.01m (got ${wrist.toArray()}, want ${targetWorld})`)
}

class MockServer {
  constructor() {
    this.doc = this.initialDoc()
    this.queue = []
    this.claims = []
    this.completedMap = new Map()
    this.waiters = new Map()
    this.fetches = []
    this.uploads = []
    this.uploadBodies = new Map()
    this.nextUpload = 0
  }

  initialDoc() {
    return {
      id: DOC,
      title: '助手摆姿 E2E 场景',
      type_key: 'scene',
      content_revision_id: 'ccrv_scene_14',
      revision: '14',
      unit_revs: {},
      trashed_at: null,
      created_at: '2026-12-03T08:00:00Z',
      updated_at: '2026-12-03T08:00:00Z',
      scene: {
        environment: {
          sky: { kind: 'color', color: '#4466aa' },
          ambient: { color: '#ffffff', intensity: 0.45 },
          fog: null,
        },
        render: { mode: 'clay', exposure_ev: 0, engine: 'workbench', resolution: '1k' },
        timeline: { fps: 24, markers: [{ id: 'smk_1', name: '分镜 1', frame: 24, camera_object_id: CAM_MAIN }] },
        objects: [
          {
            id: HERO_FEMALE,
            kind: 'model_instance',
            name: '女素体',
            parent_id: null,
            order: 0,
            transform: identity(),
            visible: true,
            locked: false,
            model: { builtin: 'body_female@1' },
            material_slots: {},
          },
          {
            id: HERO_APOSE,
            kind: 'model_instance',
            name: 'A姿势角色',
            parent_id: null,
            order: 1,
            transform: { ...identity(), position: [1.5, 0, 0] },
            visible: true,
            locked: false,
            model: { content_revision_id: APOSE_MODEL },
            material_slots: {},
          },
          {
            id: GROUP_WEAPON,
            kind: 'group',
            name: '武器组',
            parent_id: null,
            order: 2,
            transform: { ...identity(), position: [-0.22, 0.96, 0.22] },
            visible: true,
            locked: false,
          },
          {
            id: PROP_SWORD,
            kind: 'model_instance',
            name: '长剑',
            parent_id: GROUP_WEAPON,
            order: 3,
            transform: { ...identity(), position: [0, 0.04, 0] },
            visible: true,
            locked: false,
            model: { content_revision_id: SWORD_MODEL },
            material_slots: {},
          },
          {
            id: CAM_MAIN,
            kind: 'camera',
            name: '主摄像机',
            parent_id: null,
            order: 4,
            transform: { ...identity(), position: [0.35, 1.35, 3.2] },
            visible: true,
            locked: false,
            camera: { focal_mm: 45, sensor_mm: [36, 24], aspect: '3:2', near: 0.1, far: 100, label: '' },
          },
        ],
      },
      models: {
        [APOSE_MODEL]: apose.summary,
        [SWORD_MODEL]: {
          content_id: 'ccnt_sword',
          usable: true,
          manifest: {
            bounds: { min: [-0.08, 0, -0.08], max: [0.08, 1.0, 0.08] },
            anchors: [{ id: 'grip', position: [0, 0.12, 0] }],
          },
          generator: null,
          name_hint: '长剑',
          faces: null,
        },
      },
    }
  }

  enqueue(id, kind, request) {
    this.queue.push({
      id,
      document_id: DOC,
      kind,
      request,
      attempt: 0,
      claim_token: `clm_${id}`,
      lease_until: '2100-01-01T00:00:00Z',
      deadline: '2100-01-01T00:00:00Z',
    })
  }

  complete(id, body) {
    this.completedMap.set(id, body)
    const waiter = this.waiters.get(id)
    if (waiter) {
      this.waiters.delete(id)
      waiter(body)
    }
  }

  waitCompleted(id, timeoutMs = 45_000) {
    if (this.completedMap.has(id)) return Promise.resolve(this.completedMap.get(id))
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`timed out waiting for job ${id}`)), timeoutMs)
      this.waiters.set(id, (body) => {
        clearTimeout(t)
        resolve(body)
      })
    })
  }

  applyPose(objectID, patch) {
    this.doc = {
      ...this.doc,
      revision: String(Number(this.doc.revision) + 1),
      scene: {
        ...this.doc.scene,
        objects: this.doc.scene.objects.map((o) =>
          o.id === objectID ? { ...o, pose: mergePose(o.pose, patch) } : o,
        ),
      },
    }
  }
}

async function attachRoutes(context, server, base) {
  await context.route('**/api/v1/creative/**', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const path = url.pathname.replace('/api/v1/creative', '')
    const json = (status, body) => route.fulfill({ status, json: body })

    if (path === `/documents/${DOC}` && req.method() === 'GET') {
      return json(200, server.doc)
    }
    if (path === '/scene-jobs/claim' && req.method() === 'POST') {
      const body = req.postDataJSON()
      const kinds = Array.isArray(body?.kinds) ? body.kinds : []
      server.claims.push({ document_id: body?.document_id, kinds })
      const idx = server.queue.findIndex((j) => kinds.includes(j.kind))
      if (idx < 0) return route.fulfill({ status: 204, body: '' })
      return json(200, { job: server.queue.splice(idx, 1)[0] })
    }
    const leaseMatch = path.match(/^\/scene-jobs\/([^/]+)\/lease$/)
    if (leaseMatch && req.method() === 'POST') {
      return json(200, { lease_until: '2100-01-01T00:00:00Z' })
    }
    const completeMatch = path.match(/^\/scene-jobs\/([^/]+)\/complete$/)
    if (completeMatch && req.method() === 'POST') {
      const jobID = decodeURIComponent(completeMatch[1])
      const body = req.postDataJSON()
      server.complete(jobID, body)
      return json(200, { job_id: jobID, state: body.payload.outcome, result: {} })
    }
    if (path === `/scene-models/${encodeURIComponent(femaleCatalog.glb.name)}`) {
      server.fetches.push('builtin:body_female@1')
      return route.fulfill({ status: 200, contentType: 'model/gltf-binary', body: femaleGLB })
    }
    if (path === '/media-access-tickets' && req.method() === 'POST') {
      const body = req.postDataJSON()
      const rev = body?.content_revision_id ?? ''
      server.fetches.push(`ticket:${rev}`)
      if (rev === APOSE_MODEL) {
        return json(200, {
          url: `${base}/__mock-glb/${encodeURIComponent(rev)}`,
          expires_at: '2100-01-01T00:00:00Z',
          mime: 'model/gltf-binary',
          byte_size: apose.glb.byteLength,
        })
      }
      return json(404, { error: { code: 'not_found', message: `unexpected media ticket ${rev}` } })
    }
    if (path === '/uploads' && req.method() === 'POST') {
      const { payload } = req.postDataJSON()
      const id = `ccup_${++server.nextUpload}`
      const upload = {
        id,
        state: 'uploading',
        io_phase: 'none',
        revision: '1',
        kind: payload.kind,
        mime: payload.mime,
        size: payload.size,
        file_name: payload.file_name,
        part_size: payload.size,
        part_count: 1,
        uploaded_parts: [],
        target_kind: payload.target.kind,
        expires_at: '2100-01-01T00:00:00Z',
        error_code: '',
        publication: null,
        binding: null,
        content_revision_id: null,
        created_at: '2026-12-03T08:00:00Z',
      }
      server.uploads.push(upload)
      return json(201, upload)
    }
    const uploadMatch = path.match(/^\/uploads\/([^/]+)(\/part-authorizations|\/complete)?$/)
    if (uploadMatch) {
      const u = server.uploads.find((x) => x.id === uploadMatch[1])
      if (!u) return json(404, { error: { code: 'not_found', message: 'upload not found' } })
      if (uploadMatch[2] === '/part-authorizations') {
        return json(200, {
          upload_id: u.id,
          parts: [
            {
              part_number: 1,
              method: 'PUT',
              url: `${base}/__mock-put/${u.id}`,
              headers: {},
              expires_at: '2100-01-01T00:00:00Z',
            },
          ],
        })
      }
      if (uploadMatch[2] === '/complete') {
        Object.assign(u, { state: 'ready', publication: { kind: 'candidate', id: `ccuc_${u.id}`, revision: '1' } })
      }
      return json(200, u)
    }
    return json(404, { error: { code: 'not_found', message: `unmocked ${path}` } })
  })
  await context.route('**/__mock-glb/**', (route) => {
    const rev = decodeURIComponent(new URL(route.request().url()).pathname.split('/').pop() ?? '')
    server.fetches.push(`glb:${rev}`)
    if (rev === APOSE_MODEL) {
      return route.fulfill({ status: 200, contentType: 'model/gltf-binary', body: apose.glb })
    }
    return route.fulfill({ status: 404, body: 'prop GLB should not be loaded for solve_pose' })
  })
  await context.route('**/__mock-put/**', (route) => {
    const id = new URL(route.request().url()).pathname.split('/').pop()
    server.uploadBodies.set(id, route.request().postDataBuffer() ?? Buffer.alloc(0))
    return route.fulfill({ status: 200, body: '' })
  })
}

const fixtureName = `.scene-agent-posing-${randomUUID()}-qa.html`
const fixturePath = new URL(`../${fixtureName}`, import.meta.url)
await writeFile(
  fixturePath,
  `<html><body><div id="root"></div><script type="module">
import React from 'react';
import {createRoot} from 'react-dom/client';
import {setAuthenticated} from '/src/auth/session.ts';
import {notifyCanvasInvalidate} from '/src/creative-canvas/editor/canvasEvents.ts';
import {useSceneHost} from '/src/creative-scene/host/launcher.ts';
setAuthenticated({access_token:'local-test',expires_in:3600,token_type:'Bearer'},{id:'qa-account',username:'qa'});
window.__invalidate = notifyCanvasInvalidate;
function Host() {
  const {state} = useSceneHost('qa-account');
  return React.createElement('p', {id: 'host'}, state.holding ? 'holding:' + state.holding.kind : state.capable ? 'idle' : 'cpu-only');
}
createRoot(document.getElementById('root')).render(React.createElement(Host));
window.__ready = true;
</script></body></html>`,
)

const rootDir = fileURLToPath(new URL('..', import.meta.url))
let vite = null
let base = process.env.CREATIVE_SCENE_URL
if (!base) {
  vite = await createServer({ root: rootDir, logLevel: 'error', server: { port: 0 } })
  await vite.listen()
  const addr = vite.httpServer.address()
  base = `http://127.0.0.1:${addr.port}`
}

const browser = await chromium.launch({
  headless: true,
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
})

async function openHostPage(context, opts = {}) {
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', (err) => errors.push(err.message))
  if (opts.disableGPU) {
    await page.addInitScript(() => {
      const orig = HTMLCanvasElement.prototype.getContext
      HTMLCanvasElement.prototype.getContext = function (type, ...args) {
        if (type === 'webgl2' || type === 'webgl' || type === 'webgpu') return null
        return orig.call(this, type, ...args)
      }
      Object.defineProperty(navigator, 'gpu', { value: undefined, configurable: true })
    })
  }
  await page.goto(`${base}/${fixtureName}`)
  await page.waitForFunction(() => window.__ready === true)
  return { page, errors }
}

try {
  // Check 1: Unopened 3D editor cold-loads built-in body_female@1, runs 4-stage solve_pose (zero prop GLB / zero upload), then render_view
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 820 } })
    const server = new MockServer()
    await attachRoutes(context, server, base)
    const { page, errors } = await openHostPage(context)
    await page.locator('#host', { hasText: 'idle' }).waitFor()

    server.enqueue('csj_pose_female', 'solve_pose', {
      object_id: HERO_FEMALE,
      frozen_scene_revision: 14,
      base_pose: { mode: 'asset', builtin_id: 'look_back@1', blend: 0.85, reset_unlisted: true },
      resolved_asset: { bones: lookBackPose.bones, leg_length_m: lookBackPose.leg_length_m },
      joint_mode: 'set',
      joints: { leftUpperArm: { raise: 20, abduct: 15 } },
      hips_position: [0, -0.12, 0],
      right_hand_pose: { preset: 'grip', strength: 0.9 },
      head_look_at: { object_id: CAM_MAIN },
      ik: [{ end: 'rightHand', object_id: PROP_SWORD, anchor: 'grip', pole_hint: 'back' }],
    })
    await page.evaluate(() => window.__invalidate())
    const done = await server.waitCompleted('csj_pose_female')

    assert.equal(done.payload.outcome, 'succeeded', JSON.stringify(done.payload))
    const sp = done.payload.solve_pose
    assert.equal(sp.scene_revision, '14')
    assert.ok(Object.keys(sp.pose).length > 5, 'non-empty pose patch')
    assert.equal(sp.ik_results.length, 1)
    assert.equal(sp.ik_results[0].end, 'rightHand')
    assert.equal(sp.ik_results[0].reached, true, `female IK residual=${sp.ik_results[0].residual_m}`)
    assert.ok(sp.ik_results[0].residual_m <= 0.01)
    assert.equal(sp.head_look_at_result.reached, true)
    assert.ok(sp.landmarks?.hips && sp.landmarks?.head && sp.landmarks?.rightHand)
    assert.deepEqual(server.uploads, [], 'solve_pose produces zero staged uploads')
    assert.ok(server.fetches.includes('builtin:body_female@1'), 'cold-loaded built-in body_female@1')
    assert.ok(!server.fetches.some((f) => f.includes(SWORD_MODEL)), 'prop GLB must NOT be fetched for solve_pose')

    // Apply pose patch to scene, independently replay wrist world position <= 0.01 m, and verify render_view JPEG
    server.applyPose(HERO_FEMALE, sp.pose)
    const femaleObj = server.doc.scene.objects.find((o) => o.id === HERO_FEMALE)
    await assertReplayedWristWithin(
      femaleGLB,
      femaleCatalog.rig,
      femaleCatalog.manifest.skeleton,
      femaleObj.transform.position,
      femaleObj.pose,
      'rightHand',
      [-0.22, 1.12, 0.22],
      'body_female@1',
    )
    server.enqueue('csj_render_female', 'render_view', { camera_object_id: CAM_MAIN, mode: 'clay' })
    await page.evaluate(() => window.__invalidate())
    const shot = await server.waitCompleted('csj_render_female')
    assert.equal(shot.payload.outcome, 'succeeded', JSON.stringify(shot.payload))
    const jpeg = server.uploadBodies.get(shot.payload.render.image_upload_id)
    assert.ok(jpeg && jpeg.length > 2000 && jpeg[0] === 0xff && jpeg[1] === 0xd8, 'valid rendered JPEG')
    assert.deepEqual(errors, [])
    await context.close()
    console.log('✔ E2E 1: built-in body_female@1 cold solve_pose + independent replay + render_view PASS')
  }

  // Check 2: Imported A-pose character solves 4-stage pose + IK accurately without A-pose skew, replays wrist <= 0.01 m, and renders cleanly
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 820 } })
    const server = new MockServer()
    await attachRoutes(context, server, base)
    const { page, errors } = await openHostPage(context)
    await page.locator('#host', { hasText: 'idle' }).waitFor()

    const aposeWristTarget = [1.22, 1.15, 0.25]
    server.enqueue('csj_pose_apose', 'solve_pose', {
      object_id: HERO_APOSE,
      frozen_scene_revision: 14,
      base_pose: { mode: 'keep' },
      joint_mode: 'set',
      joints: { leftUpperArm: { raise: 30, abduct: 0 } },
      head_look_at: { object_id: CAM_MAIN },
      ik: [{ end: 'rightHand', position: aposeWristTarget, pole_hint: 'back' }],
    })
    await page.evaluate(() => window.__invalidate())
    const done = await server.waitCompleted('csj_pose_apose')

    assert.equal(done.payload.outcome, 'succeeded', JSON.stringify(done.payload))
    const sp = done.payload.solve_pose
    assert.ok(sp.pose.leftUpperArm?.rotation, 'leftUpperArm solved')
    assert.ok(sp.pose.rightUpperArm?.rotation && sp.pose.rightLowerArm?.rotation, 'right arm IK solved')
    assert.equal(sp.pose.leftUpperLeg, undefined, 'untouched A-pose legs stay at rest')
    assert.equal(sp.ik_results[0].reached, true, `A-pose IK residual=${sp.ik_results[0].residual_m}`)
    assert.ok(sp.ik_results[0].residual_m <= 0.01)
    assert.equal(sp.head_look_at_result.reached, true)
    assert.ok(server.fetches.includes(`glb:${APOSE_MODEL}`), 'cold-loaded imported A-pose GLB')

    // Independently replay sp.pose via applyPose, verify replayed wrist <= 0.01 m, and render valid JPEG
    server.applyPose(HERO_APOSE, sp.pose)
    const aposeObj = server.doc.scene.objects.find((o) => o.id === HERO_APOSE)
    await assertReplayedWristWithin(
      apose.glb,
      apose.summary.rig,
      apose.summary.manifest.skeleton,
      aposeObj.transform.position,
      aposeObj.pose,
      'rightHand',
      aposeWristTarget,
      'imported A-pose',
    )
    server.enqueue('csj_render_apose', 'render_view', {
      viewpoint: { position: [1.5, 1.35, 3.2], target: [1.5, 1.0, 0], focal_mm: 45 },
      mode: 'clay',
    })
    await page.evaluate(() => window.__invalidate())
    const aposeShot = await server.waitCompleted('csj_render_apose')
    assert.equal(aposeShot.payload.outcome, 'succeeded', JSON.stringify(aposeShot.payload))
    const aposeJpeg = server.uploadBodies.get(aposeShot.payload.render.image_upload_id)
    assert.ok(aposeJpeg && aposeJpeg.length > 2000 && aposeJpeg[0] === 0xff && aposeJpeg[1] === 0xd8, 'valid A-pose rendered JPEG')
    assert.deepEqual(errors, [])
    await context.close()
    console.log('✔ E2E 2: imported A-pose character cold solve_pose + independent replay + render_view PASS')
  }

  // Check 3: Desktop browser with GPU disabled claims ONLY ['solve_pose'], runs solve_pose, skips bake_model
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 820 } })
    const server = new MockServer()
    await attachRoutes(context, server, base)
    const { page, errors } = await openHostPage(context, { disableGPU: true })
    await page.locator('#host', { hasText: 'cpu-only' }).waitFor()

    server.enqueue('csj_gpu_blocked', 'bake_model', { code: '', params: {}, lib_version: 1 })
    server.enqueue('csj_cpu_pose', 'solve_pose', {
      object_id: HERO_FEMALE,
      frozen_scene_revision: 14,
      base_pose: { mode: 'keep' },
      joints: { leftLowerArm: { bend: 45 } },
    })
    await page.evaluate(() => window.__invalidate())
    const done = await server.waitCompleted('csj_cpu_pose')

    assert.equal(done.payload.outcome, 'succeeded', JSON.stringify(done.payload))
    assert.ok(done.payload.solve_pose.pose.leftLowerArm?.rotation)
    assert.ok(server.claims.length > 0 && server.claims.every((c) => c.kinds.length === 1 && c.kinds[0] === 'solve_pose'))
    assert.deepEqual(server.queue.map((j) => j.id), ['csj_gpu_blocked'], 'GPU bake_model left untouched in queue')
    assert.deepEqual(errors, [])
    await context.close()
    console.log('✔ E2E 3: GPU-less page claims and completes pure-CPU solve_pose PASS')
  }
} finally {
  await browser.close()
  if (vite) await vite.close()
  await rm(fixturePath, { force: true })
}
