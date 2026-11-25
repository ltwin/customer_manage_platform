import test from 'node:test'
import assert from 'node:assert/strict'
import {
  BoxGeometry, BufferGeometry, EdgesGeometry, Float32BufferAttribute, Group, Line,
  LineBasicMaterial, LineSegments, Mesh, MeshBasicMaterial, OrthographicCamera, PerspectiveCamera, Raycaster, SkinnedMesh,
  SphereGeometry, Vector2, Vector3, type Intersection, type Object3D,
} from 'three'
import { SelectionBox } from 'three/addons/interactive/SelectionBox.js'
import { aimRaycaster, firstPickableObject, isSurfaceQuery, pickLineSegments, pickLinesRaycast, setRaycasterContext, surfaceOnlyRaycast } from '../src/creative-scene/objects/pickLines.ts'
import { edgesOf, hiddenMaterial, liveEdgesOf, spotConeGeometry } from '../src/creative-scene/objects/wireframe.ts'
import { accelerateModels, raycastPieces, raycastPosed } from '../src/creative-scene/placement/raycast.ts'
import { snap } from '../src/creative-scene/placement/snap.ts'
import { ASIDE_LAYER } from '../src/creative-scene/render/sceneRenderer.ts'

const viewport = { width: 800, height: 600 }
const perspective = (near = 0.1, far = 100) => new PerspectiveCamera(90, viewport.width / viewport.height, near, far)
const orthographic = (near = 0.1, far = 100) => new OrthographicCamera(-2, 2, 1.5, -1.5, near, far)

function scene(camera: PerspectiveCamera | OrthographicCamera = perspective()) {
  const root = new Group()
  const raycaster = new Raycaster()
  raycaster.layers.enable(ASIDE_LAYER)
  const aim = (x: number, y: number, surfaceOnly = false) => {
    const ndc = new Vector2(2 * x / viewport.width, 2 * y / viewport.height)
    camera.updateMatrixWorld()
    root.updateMatrixWorld(true)
    aimRaycaster(raycaster, camera, ndc, viewport, surfaceOnly)
    return raycaster
  }
  const hits = (x: number, y: number, surfaceOnly = false) => aim(x, y, surfaceOnly).intersectObject(root)
  return { root, raycaster, aim, hits, pick: (x: number, y: number) => hits(x, y)[0]?.object }
}

function geometryOf(positions: number[] | Float32Array) {
  return new BufferGeometry().setAttribute('position', new Float32BufferAttribute(positions, 3))
}

function pickableLines(geometry: BufferGeometry, aside = false) {
  const lines = new LineSegments(geometry)
  lines.raycast = pickLinesRaycast
  if (aside) lines.layers.set(ASIDE_LAYER)
  return lines
}

function box(x: number, z: number) {
  const mesh = new Mesh(new BoxGeometry(2, 2, 1))
  mesh.position.set(x, 0, z)
  return mesh
}

function wireBox(x: number, z: number) {
  const mesh = box(x, z)
  mesh.material = hiddenMaterial
  mesh.raycast = surfaceOnlyRaycast(raycastPieces)
  const edges = pickableLines(edgesOf(mesh.geometry))
  mesh.add(edges)
  return { mesh, edges }
}

function assertNear(actual: number, expected: number, epsilon = 1e-6) {
  assert.ok(Math.abs(actual - expected) < epsilon, `expected ${expected}, got ${actual}`)
}

test('wireframe boxes pick a rear edge through the front face and leave overlapping holes unselected', () => {
  const { root, pick } = scene()
  const front = wireBox(0, -4)
  const back = wireBox(1, -8)
  root.add(front.mesh, back.mesh)
  assert.equal(pick(0, 0), back.edges)
  back.mesh.position.x = 0
  assert.equal(pick(0, 0), undefined)
})

test('nearby clicks on overlapping projected edges select the nearer box', () => {
  const { root, hits } = scene(orthographic())
  const front = wireBox(0, -4)
  const back = wireBox(0, -8)
  root.add(back.mesh, front.mesh)
  assert.deepEqual(hits(198, 0).map((hit) => hit.object), [front.edges, back.edges])
})

test('camera frustum interior passes through to the solid, while its rim is selectable and narrow box-select keeps its proxy center', () => {
  const camera = orthographic()
  const { root, pick } = scene(camera)
  const back = box(0, -5)
  const corners = [[-0.3, -0.2, -0.6], [0.3, -0.2, -0.6], [0.3, 0.2, -0.6], [-0.3, 0.2, -0.6]]
  const positions = corners.flatMap((p, i) => [0, 0, 0, ...p, ...p, ...corners[(i + 1) % corners.length]])
  positions.push(-0.12, 0.22, -0.6, 0, 0.3, -0.6, 0, 0.3, -0.6, 0.12, 0.22, -0.6)
  const camGroup = new Group()
  camGroup.position.z = -3
  const frustum = pickableLines(geometryOf(positions), true)
  const proxy = new Mesh(new BoxGeometry(0.3, 0.3, 0.6), new MeshBasicMaterial({ visible: false }))
  proxy.position.set(0, 0, -0.3)
  proxy.layers.set(ASIDE_LAYER)
  proxy.raycast = () => {}
  camGroup.add(frustum, proxy)
  root.add(back, camGroup)
  assert.equal(pick(0, 20), back)
  assert.equal(pick(0, 45.9), frustum)
  assert.equal(pick(0, 46.1), back)

  camera.updateMatrixWorld()
  root.updateMatrixWorld(true)
  const selector = new SelectionBox(camera, root)
  const selected = selector.select(new Vector3(-0.02, -0.02, 0.5), new Vector3(0.02, 0.02, 0.5))
  assert.ok(selected.includes(proxy), 'narrow box select around the frustum center still catches the camera proxy')
})

test('a click within 5.9 CSS pixels picks a line and 6.1 misses at both perspective depths', () => {
  const { root, pick } = scene()
  const line = pickableLines(geometryOf([0, -1, 0, 0, 1, 0]))
  root.add(line)
  for (const z of [-2, -30]) {
    line.position.z = z
    assert.equal(pick(5.9, 0), line)
    assert.equal(pick(6.1, 0), undefined)
  }
})

test('empty marker wins a tie on its supporting surface while true foreground solids still occlude it', () => {
  const camera = perspective()
  camera.position.set(6, 4, 8)
  camera.lookAt(0, 0, 0)
  camera.updateMatrixWorld()
  const { root, hits } = scene(camera)
  const objectOf = (o: Object3D): string | null => {
    for (let n: Object3D | null = o; n; n = n.parent) if (typeof n.userData?.objectID === 'string') return n.userData.objectID
    return null
  }
  const support = new Mesh(new BoxGeometry(2, 2, 2))
  support.userData.objectID = 'support'
  const r = 0.25
  const empty = pickableLines(geometryOf([-r, 0, 0, r, 0, 0, 0, -r, 0, 0, r, 0, 0, 0, -r, 0, 0, r]), true)
  empty.userData = { objectID: 'empty', preferOnTie: true }
  empty.position.set(0.75, 0.5, 1)
  root.add(support, empty)

  const centreHits = hits(0, 0)
  assert.equal(firstPickableObject(centreHits, objectOf, () => true), 'empty')
  const offHits = hits(30, 30)
  assert.equal(firstPickableObject(offHits, objectOf, () => true), 'support')

  const occluder = new Mesh(new BoxGeometry(2, 2, 0.5))
  occluder.userData.objectID = 'occluder'
  occluder.position.set(3, 2, 4)
  root.add(occluder)
  assert.equal(firstPickableObject(hits(0, 0), objectOf, () => true), 'occluder')

  // Same check in an orthographic view with near = -5000 (hit distances around 5000):
  // surface-mounted empty still wins a tie, while a solid 0.30 m in front occludes it.
  const orthoScene = scene(orthographic(-5000, 5000))
  const orthoSupport = new Mesh(new BoxGeometry(2, 2, 1))
  orthoSupport.userData.objectID = 'support'
  orthoSupport.position.set(0, 0, -5.5)
  const orthoEmpty = pickableLines(geometryOf([-r, 0, 0, r, 0, 0, 0, -r, 0, 0, r, 0, 0, 0, -r, 0, 0, r]), true)
  orthoEmpty.userData = { objectID: 'empty', preferOnTie: true }
  orthoEmpty.position.set(0, 0, -5)
  orthoScene.root.add(orthoSupport, orthoEmpty)
  assert.equal(firstPickableObject(orthoScene.hits(0, 0), objectOf, () => true), 'empty')

  const orthoFront = new Mesh(new BoxGeometry(2, 2, 0.1))
  orthoFront.userData.objectID = 'front'
  // Cross near tip is at z = -4.75 (distance 5004.75); front solid face is at z = -4.45 (distance 5004.45, 0.30 m nearer).
  orthoFront.position.set(0, 0, -4.5)
  orthoScene.root.add(orthoFront)
  assert.equal(firstPickableObject(orthoScene.hits(0, 0), objectOf, () => true), 'front')
})

test('spot cone gaps pass through to a solid, and the spokes and centre ball pick the light', () => {
  const { root, pick } = scene(orthographic())
  const back = box(0, -5)
  const angle = Math.PI / 4
  const height = 0.6 * Math.cos(angle)
  const radius = 0.6 * Math.sin(angle)
  const outline = pickableLines(spotConeGeometry(angle), true)
  const ball = new Mesh(new SphereGeometry(0.15, 16, 8))
  ball.layers.set(ASIDE_LAYER)
  const light = new Group().add(ball, outline)
  light.rotation.y = -Math.PI / 2
  light.position.z = -3
  root.add(back, light)
  const spokeX = 200 * height * 0.8
  assert.equal(pick(spokeX, 200 * radius * 0.8 * Math.sin(Math.PI / 8) / 2), back)
  assert.equal(pick(spokeX, 0), outline)
  assert.equal(pick(0, 0), ball)
})

test('volume and loading bounds pick through their interiors and are skipped by surface queries', () => {
  const { root, pick, hits } = scene(orthographic())
  const back = new Mesh(new BoxGeometry(3, 3, 1))
  back.position.z = -6
  root.add(back)
  const unitEdges = new EdgesGeometry(new BoxGeometry(1, 1, 1))
  for (const aside of [true, false]) {
    const bounds = pickableLines(unitEdges, aside)
    if (!aside) bounds.material = new LineBasicMaterial({ visible: false })
    bounds.scale.set(2, 2, 1)
    bounds.position.z = -4
    root.add(bounds)
    assert.equal(pick(0, 0), back)
    assert.equal(pick(200, 0), bounds)
    assert.equal(hits(200, 0, true)[0]?.object, back)
    root.remove(bounds)
  }
})

test('perspective view clips lines at its near and far planes', () => {
  const { root, hits, pick } = scene(perspective(1, 10))
  const line = pickableLines(geometryOf([0.2, 0, 1, -0.2, 0, -3]))
  root.add(line)
  const nearHit = hits(0, 0)[0]
  assert.equal(nearHit?.object, line)
  assertNear(nearHit.point.z, -1)

  line.geometry = geometryOf([-1, 0, -8, 1, 0, -12])
  const farHit = hits(0, 0)[0]
  assert.equal(farHit?.object, line)
  assertNear(farHit.point.z, -10)
  assert.equal(pick(15, 0), undefined, 'the span beyond the far clip plane is not pickable')

  line.geometry = geometryOf([-5, 0, -0.5, 5, 0, -0.5])
  assert.equal(pick(0, 0), undefined)
})

test('negative orthographic near sees positive view Z and sorts lines and meshes from the same origin', () => {
  const { root, aim, hits } = scene(orthographic(-5000, 5000))
  const line = pickableLines(geometryOf([-1, 0, 2, 1, 0, 2]))
  const solid = box(0, 1)
  root.add(solid, line)
  const front = hits(0, 0)
  assert.equal(front[0]?.object, line)
  assert.equal(front[0].distance, 4998)
  assert.equal(front[1]?.object, solid)
  assert.equal(front[1].distance, 4998.5)

  line.position.z = -1
  const behind = hits(0, 0)
  assert.equal(behind[0]?.object, solid)
  assert.equal(behind.at(-1)?.object, line)

  // Even a ray origin inside the visible range must use an infinite line for sphere culling.
  const raycaster = aim(0, 0)
  raycaster.ray.origin.z = 0
  raycaster.near = -5000
  assert.equal(raycaster.intersectObject(line)[0]?.distance, -1)
})

test('conservative sphere culling keeps a stretched edge in a sheared, mirrored hierarchy', () => {
  const { root, pick } = scene()
  const parent = new Group()
  parent.scale.set(4, 1, 1)
  parent.position.z = -5
  root.add(parent)
  for (const sign of [1, -1]) {
    const d = Math.SQRT1_2
    const edge = pickableLines(geometryOf([-sign * d, d, 0, sign * d, -d, 0]))
    edge.rotation.z = Math.PI / 4
    edge.scale.x = sign
    parent.add(edge)
    // The endpoint is four world units from the centre, farther than any matrix column's length.
    assert.equal(pick(240, 0), edge)
    parent.remove(edge)
  }
})

test('a long oblique line is picked at its projected far end, even when 3D proximity favours the near end', () => {
  const camera = perspective(0.1, 120)
  camera.position.set(3, 4, 5)
  camera.rotation.set(0.2, -0.6, 0.3)
  camera.updateMatrixWorld()
  const { root, hits } = scene(camera)
  const line = pickableLines(geometryOf([0.025, 0, -1, 2 / 3, 0, -100]))
  line.applyMatrix4(camera.matrixWorld)
  root.add(line)
  const hit = hits(0, 0)[0]
  assert.equal(hit?.object, line)
  assertNear(hit.distance, 100)
  assertNear(hit.point.clone().applyMatrix4(camera.matrixWorldInverse).x, 2 / 3)
})

test('perspective-correct interpolation orders a slanted line in front of a solid', () => {
  const { root, hits } = scene()
  const line = pickableLines(geometryOf([-0.4, 0, -2, 2, 0, -10]))
  const solid = box(0, -4.5)
  root.add(solid, line)
  const front = hits(0, 0)
  assert.equal(front[0]?.object, line)
  assertNear(front[0].distance, 10 / 3)
  assertNear(front[0].point.x, 0)
  assert.equal(front[1]?.object, solid)
  assert.equal(front[1].distance, 4)
})

test('segments that project to one point report the nearer endpoint in either vertex order', () => {
  const { root, hits } = scene()
  const line = pickableLines(geometryOf([]))
  root.add(line)
  for (const depths of [[-2, -8], [-8, -2]]) {
    line.geometry = geometryOf([0, 0, depths[0], 0, 0, depths[1]])
    const hit = hits(2, 0)[0]
    assert.equal(hit?.object, line)
    assertNear(hit.distance, 2 * (300 / Math.hypot(300, 2)))
    assert.equal(hit.point.z, -2)
  }
})

test('indexed segments respect drawRange and ignore trailing vertices, while Line walks adjacent pairs', () => {
  const { root, pick } = scene()
  const indexed = geometryOf([1, -1, -5, 1, 1, -5, 0, -1, -5, 0, 1, -5]).setIndex([2, 3, 0, 1, 2])
  const segments = pickableLines(indexed)
  root.add(segments)
  indexed.setDrawRange(2, 3)
  assert.equal(pick(0, 0), undefined)
  assert.equal(pick(60, 0), segments)
  assert.equal(pick(30, 0), undefined, 'LineSegments does not connect the pair to the trailing vertex')
  indexed.setDrawRange(-1, 2)
  assert.equal(pick(0, 0), undefined, 'negative drawRange.start clips count against start + count as WebGPU does')
  indexed.setDrawRange(-1, 3)
  assert.equal(pick(0, 0), segments)
  indexed.setDrawRange(0, 1)
  assert.equal(pick(0, 0), undefined)
  root.remove(segments)

  const strip = new Line(geometryOf([-1, -1, -5, -1, 1, -5, 1, 1, -5, 1, -1, -5]))
  strip.raycast = pickLinesRaycast
  root.add(strip)
  assert.equal(pick(0, 60), strip, 'the second segment joins vertices 1 and 2')
})

test('empty edges, missing positions, missing cameras and unregistered or zero-size contexts never pick', () => {
  const { root, aim, pick } = scene()
  const smoothEdges = new EdgesGeometry(new SphereGeometry(1, 32, 16), 30)
  assert.equal(smoothEdges.getAttribute('position').count, 0)
  const line = pickableLines(smoothEdges)
  line.position.z = -5
  root.add(line)
  assert.equal(pick(0, 0), undefined)
  line.geometry = new BufferGeometry()
  assert.equal(pick(0, 0), undefined)
  line.geometry = geometryOf([0, -1, 0, 0, 1, 0])

  const raycaster = aim(0, 0)
  assert.equal(raycaster.intersectObject(line)[0]?.object, line)
  const withoutContext = new Raycaster()
  withoutContext.setFromCamera(new Vector2(), perspective())
  assert.equal(withoutContext.intersectObject(line).length, 0)
  const withoutCamera = new Raycaster()
  setRaycasterContext(withoutCamera, { ...viewport, ndcX: 0, ndcY: 0 })
  assert.equal(withoutCamera.intersectObject(line).length, 0)
  for (const size of [{ width: 0, height: 600 }, { width: 800, height: 0 }]) {
    setRaycasterContext(raycaster, { ...size, ndcX: 0, ndcY: 0 })
    assert.equal(raycaster.intersectObject(line).length, 0)
  }
})

test('screen coordinates can be recovered from the ray and the raycaster depth limits still apply', () => {
  const { root, aim } = scene()
  const line = pickableLines(geometryOf([1, -1, -5, 1, 1, -5]))
  root.add(line)
  const raycaster = aim(60, 0)
  const hits: Intersection[] = []
  pickLineSegments(line, raycaster, hits, viewport)
  assert.equal(hits[0]?.object, line)
  assertNear(hits[0].distance, Math.hypot(1, 5))
  raycaster.near = 6
  assert.equal(raycaster.intersectObject(line).length, 0)
  raycaster.near = 0
  raycaster.far = 5
  assert.equal(raycaster.intersectObject(line).length, 0)
})

test('live pose edges rebuild their sphere after moving outside their previous bounds', () => {
  const { root, pick } = scene()
  const positions = Float32Array.of(0, -1, -5, 0, 1, -5, 1, 0, -5)
  const live = liveEdgesOf(geometryOf(positions))
  const line = pickableLines(live.geometry)
  root.add(line)
  assert.equal(pick(0, 0), line)
  assert.ok(live.geometry.boundingSphere)
  live.update(positions.map((v, i) => i % 3 === 0 ? v + 5 : v))
  assert.equal(live.geometry.boundingSphere, null)
  assert.equal(pick(300, 0), line)
  assert.equal(pick(0, 0), undefined)
  live.dispose()
})

test('a surface query keeps the front mesh slot and normal through BVH creation, then edge picking still passes through', (t) => {
  const { root, raycaster, pick, hits } = scene()
  const front = wireBox(0, -4)
  const back = wireBox(1, -8)
  const model = new Group().add(front.mesh)
  model.userData.objectID = 'front'
  front.mesh.userData.slot = 'frame'
  root.add(model, back.mesh)
  assert.equal(front.mesh.raycast, surfaceOnlyRaycast(raycastPieces))
  assert.equal(pick(0, 0), back.edges)
  assert.equal(isSurfaceQuery(raycaster), false)

  const before = hits(0, 0, true)[0]
  assert.equal(before?.object, front.mesh)
  assert.equal(isSurfaceQuery(raycaster), true)
  accelerateModels(root, (id) => id === 'front')
  const tree = front.mesh.geometry.boundsTree
  assert.ok(tree)
  const bvhRaycast = t.mock.method(tree, 'raycastObject3D')
  const surfaceHits = hits(0, 0, true)
  assert.ok(bvhRaycast.mock.callCount() > 0)
  assert.ok(surfaceHits.every((hit) => hit.face), 'surface queries suppress the rear edge even with a BVH')
  const hit = surfaceHits[0]
  assert.equal(hit?.object, front.mesh)
  assert.equal(hit.object.userData.slot, 'frame')
  assert.deepEqual(hit.point.toArray(), before.point.toArray())
  assert.deepEqual(hit.face?.normal.toArray(), [0, 0, 1])
  assert.deepEqual(snap({
    hits: [{ point: hit.point.toArray(), normal: hit.face!.normal.toArray() }],
    ray: null, mount: 'wall', bounds: { min: [-1, -1, -1], max: [1, 1, 1] }, fallback: [0, 0, 0],
  }).position, [0, 0, -3.5])

  const calls = bvhRaycast.mock.callCount()
  assert.equal(front.mesh.raycast, surfaceOnlyRaycast(raycastPieces))
  assert.equal(pick(0, 0), back.edges)
  assert.equal(isSurfaceQuery(raycaster), false)
  assert.equal(bvhRaycast.mock.callCount(), calls)
})

test('orthographic BVH keeps sheared foreground surfaces ahead of rear objects', () => {
  const { root, hits } = scene(orthographic(-5000, 5000))
  const parent = new Group()
  parent.position.set(0, 0, -5)
  parent.scale.set(8, 1, 1)
  const front = new Group()
  front.userData.objectID = 'front'
  front.rotation.y = Math.PI / 4
  const frontMesh = new Mesh(new BoxGeometry(1, 1, 1), hiddenMaterial)
  frontMesh.userData.slot = 'hero'
  frontMesh.raycast = surfaceOnlyRaycast(raycastPieces)
  front.add(frontMesh)
  parent.add(front)

  const back = new Group()
  back.userData.objectID = 'back'
  const backMesh = new Mesh(new BoxGeometry(4, 4, 1), hiddenMaterial)
  backMesh.position.set(0, 0, -10)
  backMesh.userData.slot = 'wall'
  backMesh.raycast = surfaceOnlyRaycast(raycastPieces)
  back.add(backMesh)
  root.add(parent, back)

  const before = hits(0, 0, true)[0]
  assert.equal(before?.object, frontMesh)
  assert.equal(before.object.userData.slot, 'hero')

  accelerateModels(root, () => true)
  assert.ok(frontMesh.geometry.boundsTree)
  const after = hits(0, 0, true)[0]
  assert.equal(after?.object, frontMesh)
  assert.equal(after.object.userData.slot, 'hero')
  assertNear(after.distance, before.distance, 1e-5)
  assertNear(after.point.z, before.point.z, 1e-5)
})

test('wireframe skin uses posed surfaces and rigid attachment BVH for placement after acceleration', (t) => {
  const { root, pick, hits } = scene()
  const model = new Group()
  model.userData.objectID = 'skin'
  model.position.z = -4
  const posed = new BoxGeometry(2, 2, 1)
  const mesh = new SkinnedMesh(new BoxGeometry(2, 2, 1).translate(10, 0, 0), hiddenMaterial)
  mesh.userData.posed = { geometry: posed, root: model }
  mesh.raycast = surfaceOnlyRaycast(raycastPosed)
  const lines = pickableLines(edgesOf(posed))
  const attachment = new Mesh(new BoxGeometry(1, 1, 0.5), hiddenMaterial)
  attachment.position.set(0, 0, 0.8)
  attachment.userData.slot = 'hat'
  attachment.raycast = surfaceOnlyRaycast(raycastPieces)
  model.add(mesh, lines, attachment)
  const back = box(0, -8)
  root.add(model, back)
  assert.equal(pick(0, 0), back)
  assert.equal(pick(300 / 3.5, 0), lines)
  accelerateModels(root, (id) => id === 'skin')
  assert.ok(posed.boundsTree)
  assert.ok(attachment.geometry.boundsTree)
  assert.equal(mesh.geometry.boundsTree, undefined)
  assert.equal(mesh.raycast, surfaceOnlyRaycast(raycastPosed))
  assert.equal(attachment.raycast, surfaceOnlyRaycast(raycastPieces))
  const attachTree = attachment.geometry.boundsTree
  const attachSpy = t.mock.method(attachTree, 'raycastObject3D')
  const hit = hits(0, 0, true)[0]
  assert.equal(hit?.object, attachment)
  assert.equal(hit.object.userData.slot, 'hat')
  assert.ok(attachSpy.mock.callCount() > 0, 'wireframe rigid attachment queries enter its BVH')
  const skinHit = hits(60, 0, true)[0]
  assert.equal(skinHit?.object, mesh)
  assertNear(skinHit.point.z, -3.5)
  assert.deepEqual(skinHit.face?.normal.toArray(), [0, 0, 1])
  assert.equal(pick(0, 0), back)
})

test('acceleration stays within the model and skips flagged, aside and placeholder subtrees', (t) => {
  const root = new Group()
  const parent = new Group()
  parent.userData.objectID = 'model'
  root.add(parent)
  const plain = box(0, -5)
  const marked = box(0, -5)
  marked.userData.noAccelerate = true
  const noRaycast = () => {}
  marked.raycast = noRaycast
  const markedChild = box(0, -5)
  marked.add(markedChild)
  const aside = box(0, -5)
  aside.layers.set(ASIDE_LAYER)
  const nested = new Group()
  nested.userData.objectID = 'nested'
  const nestedMesh = box(0, -5)
  nested.add(nestedMesh)
  const placeholder = new Group()
  placeholder.name = 'placeholder:bake'
  const placeholderMesh = box(0, -5)
  placeholderMesh.raycast = noRaycast
  placeholder.add(placeholderMesh)
  parent.add(plain, marked, aside, nested, placeholder)

  accelerateModels(root, (id) => id === 'model')
  assert.ok(plain.geometry.boundsTree)
  assert.notEqual(plain.raycast, Mesh.prototype.raycast)
  const plainSpy = t.mock.method(plain.geometry.boundsTree, 'raycastObject3D')
  const rc = new Raycaster()
  rc.setFromCamera(new Vector2(0, 0), perspective())
  root.updateMatrixWorld(true)
  assert.equal(rc.intersectObject(plain, false)[0]?.object, plain)
  assert.ok(plainSpy.mock.callCount() > 0)
  for (const mesh of [marked, markedChild, aside, nestedMesh, placeholderMesh]) {
    assert.equal(mesh.geometry.boundsTree, undefined)
  }
  assert.equal(marked.raycast, noRaycast)
  assert.equal(placeholderMesh.raycast, noRaycast)
  assert.equal(nestedMesh.raycast, Mesh.prototype.raycast)
})
