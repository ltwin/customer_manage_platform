// Local example for the photographer workspace. Only built-in motions, no provider.
import { chromium } from 'playwright'
import { seed } from './shoot31-sample.mjs'
import { demoURL } from '../src/shootdemo/entry.ts'
const version =
  process.env.EXPO_DEMO === 'v36'
    ? 'v36'
    : process.env.EXPO_DEMO === 'v35'
      ? 'v35'
      : process.env.EXPO_DEMO === 'v34'
        ? 'v34'
        : 'v33'
const browser = await chromium.launch({ channel: 'chrome' })
try {
  const page = await browser.newPage()
  await page.route('**/api/**', (r) =>
    r.request().method() === 'POST' &&
    /\/(runs|generations|executions|social\/(search|album))(\/|$)/.test(r.request().url())
      ? r.abort()
      : r.continue(),
  )
  const id = await seed(page, process.argv[2] || '近卫阿米娅 · 双灯工作室', version)
  const scene = await page.evaluate(async (canvas) => {
    const { fetchCanvas } = await import('/src/shootexpo/data.ts')
    const board = await fetchCanvas(canvas)
    const existing = board.nodes.find((n) => n.metadata.type_key === 'core.scene')
    if (existing) return existing.data.document_id
    const card = board.nodes.find((n) => n.metadata.type_key === 'core.character')
    if (!card?.data.content_revision_id) throw Error('演示角色卡缺失')
    const { female, male, loadBody } = await import('/src/shootpose/body.ts')
    const { tryPose, whole, blankTake, fit } = await import('/src/shootpose/frame.ts')
    const { readBuiltin, poseCard } = await import('/src/shootpose/builtin.ts')
    const { syncGrip } = await import('/src/shootbinding/grip.ts')
    const { grounds } = await import('/src/shootphoto/grounds.ts')
    const { sequence } = await import('/src/shootbinding/sequence.ts')
    const { createScene } = await import('/src/shootpose/bridge.ts')
    const rig = await loadBody(female)
    const shots = [
      ['breakthrough', '破阵前一刻', '2:3', 37],
      ['wake', '横扫', '16:9', 35],
      ['anchor', '蓄势', '4:5', 70],
    ].map(([key, name, aspect, mm]) => {
      const pose = readBuiltin(poseCard('pose_cosplay_' + key + '@1').builtin)
      const t = syncGrip(rig, tryPose(rig, blankTake(), pose, whole))
      t.light = { azimuth: -52, height: 38, intensity: 2.8, rim: 3.9, fill: 0.13 }
      t.lens = fit(rig, { ...t, lens: { ...t.lens, aspect, mm } }, 1.11)
      if (key === 'anchor') {
        rig.set(t.pose)
        const head = rig.point('head')
        t.lens = { ...t.lens, roll: -4, target: [head.x, head.y - 0.31, head.z], distance: 2.45 }
      }
      return { name, take: t, id: key }
    })
    const layout = sequence(shots, { [female]: rig, [male]: await loadBody(male) })
    const actor = layout.objects.find((o) => o.model?.builtin === female)
    actor.name = '近卫阿米娅 · 试装素体'
    for (const marker of layout.markers)
      marker.cast_refs = [
        { actor_id: actor.id, node_id: card.id, revision_id: card.data.content_revision_id },
      ]
    layout.realtime = true
    layout.environment.sky = { kind: 'color', color: '#36485a' }
    layout.environment.ambient = { color: '#a7c9ff', intensity: 0.13 }
    // Practical key and rim at the edge of the walkway. The lamp stands
    // are only editing aids, the scene stores the two real emitting surfaces.
    const { aimed } = await import('/src/shootphoto/spatial.ts')
    rig.set(shots[0].take.pose)
    const face = rig.point('head')
    layout.objects = layout.objects.map((o) => {
      if (o.camera) return { ...o, camera: { ...o.camera, shutter_s: 1 / 160, f_stop: 2.8, iso: 200 } }
      if (!o.light) return o
      const rim = o.name.includes('轮廓')
      return aimed(
        {
          ...o,
          name: rim ? '条形轮廓光' : '柔光主灯',
          transform: { ...o.transform, position: rim ? [1.58, 1.76, -1.25] : [-1.49, 2.02, 1.08] },
          light: {
            type: 'area',
            ...(/v36\.html$/.test(location.pathname)
              ? { fixture: { head: 'studio', modifier: rim ? 'strip' : 'octa' } }
              : {}),
            color: rim ? '#ff8153' : '#aad5ff',
            intensity: rim ? 84 : 38,
            width: rim ? 0.32 : 0.9,
            height: rim ? 1.2 : 0.9,
            shape: rim ? 'rectangle' : 'ellipse',
            cast_shadow: true,
          },
        },
        face,
      )
    })
    if (/v3[456]\.html$/.test(location.pathname)) {
      const { groupedSite } = await import('/src/shootphoto/sites.ts')
      layout.objects.push(
        ...groupedSite('hall', undefined, 1 + Math.max(...layout.objects.map((o) => o.order))),
      )
    } else layout.objects.push(...grounds('hall'))
    const node = await createScene(canvas, '展馆试镜 · 近卫阿米娅', layout)()
    return node.data.document_id
  }, id)
  console.log(demoURL(version) + '#/creative/canvases/' + id + '?rehearse=' + scene)
} finally {
  await browser.close()
}
