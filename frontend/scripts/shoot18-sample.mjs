// Rehydrate only the saved photography exercise into a new local project.
// The sample is never applied to a creator's blank document.
import { readFileSync } from 'node:fs'
import { chromium } from 'playwright'
import { pathToFileURL } from 'node:url'
export const origin = 'http://127.0.0.1:8798'
export const entry = origin + '/v18.html'
export const root = entry + '#/creative/canvases/'
export async function seed(page, name = '近卫阿米娅 · 漫展场照', version = 18) {
  const read = (path) =>
    readFileSync(new URL('../../docs/prototypes/creative-workspace/' + path, import.meta.url))
  const input = JSON.parse(read('v18/fixtures/amiya.json'))
  const frames = {}
  for (const k of ['turnaround', 'frame'])
    frames[k] = 'data:image/png;base64,' + read('v16/' + k + '.png').toString('base64')
  for (const s of input.plan.shots)
    for (const k of [s.clay, s.lit])
      frames[k] = 'data:image/jpeg;base64,' + read('v18/fixtures/' + k + '.jpg').toString('base64')
  const url = version === 19 ? 'http://127.0.0.1:8799/v19.html' : entry
  await page.goto(url)
  await page.locator('.bk-launch,.bk').first().waitFor()
  return await page.evaluate(
    async ({ name, input, frames, url }) => {
      const { cardCommands } = await import('/src/shootstudio/characters.ts')
      const { readScene, commandScene } = await import('/src/creative-scene/api.ts')
      const { currentAccount } = await import('/src/creative-canvas/editor/api.ts')
      const { fetchCanvas, projectList, create, makePlan, add, publish } =
        await import('/src/shootexpo/data.ts')
      const { readPlan, writePlan, atMarker, snapshot } = await import('/src/shootdemo/data.ts')
      const { scene, plan, card } = input
      const projects = await projectList()
      if (location.origin !== new URL(url).origin) throw Error('请核对演示端口')
      const existing = projects.find((p) => p.name === name)
      if (existing) {
        const found = await fetchCanvas(existing.default_canvas_id)
        const docs = found.nodes.filter((n) => n.metadata.type_key === 'photo.shoot_plan')
        if (docs.length !== 1) throw Error('同名项目已存在，保留原样。请另取项目名。')
        return { c: found.id, id: docs[0].data.document_id }
      }
      const c = await create(name)
      const get = () => fetchCanvas(c)
      const find = async (type) => (await get()).nodes.find((n) => n.metadata.type_key === type)
      const account = currentAccount()
      const picture = async (key, title) => {
        const blob = await (await fetch(frames[key])).blob()
        return publish(
          new File([blob], title + (blob.type === 'image/png' ? '.png' : '.jpg'), { type: blob.type }),
          title,
        )
      }
      let role = await find('core.character')
      if (!role) {
        const source = await picture('turnaround', '近卫阿米娅 · 三视图')
        role = await cardCommands(
          account,
          c,
        )({
          canvas: c,
          card: {
            ...card,
            sources: [],
            views: [{ view: 'turnaround', provenance: 'generated', content_revision_id: source }],
          },
        })
      }
      const st =
        (await find('core.scene')) ??
        (await add(await get(), [{ type: 'core.scene', title: '立柱长廊 · 三镜预演' }]))[0]
      let doc = await readScene(st.data.document_id)
      if (doc.revision === '1') {
        for (const m of scene.timeline.markers)
          for (const ref of m.cast_refs ?? []) {
            ref.node_id = role.id
            ref.revision_id = role.data.content_revision_id
          }
        const operations = [
          { op: 'add_objects', objects: scene.objects.filter((o) => o.primitive?.builtin !== 'ground@1') },
          { op: 'set_timeline', timeline: scene.timeline },
        ]
        for (const unit of ['environment', 'render']) {
          const set = Object.entries(scene.animation)
            .filter(([k]) => k.startsWith(unit + '.'))
            .flatMap(([path, t]) => t.keys.map((k) => ({ path, ...k })))
          operations.push({ op: 'set_' + unit, [unit]: scene[unit], animation: { set } })
        }
        const { objects, timeline, environment, render } = doc.unit_revs
        await commandScene(account, doc.id, crypto.randomUUID(), new Date().toISOString(), {
          expected: { objects, timeline, environment, render },
          operations,
        })
        doc = await readScene(doc.id)
      }
      // Read the same historical edition the plan will use. Scene bindings
      // need the actor rig before their camera facts can be frozen.
      for (let attempt = 0; attempt < 3; attempt++) {
        doc = await snapshot(doc.id, doc.revision)
        const shot = atMarker(doc, plan.shots[0].marker)
        if (shot?.facts) break
        if (attempt === 2 || !shot?.problem?.includes('骨架')) throw Error(shot?.problem || '无法还原预演')
        await new Promise((resolve) => setTimeout(resolve, 350 * (attempt + 1)))
      }
      const old = await find('photo.shoot_plan')
      const book = old ? await readPlan(old.data.document_id) : (await makePlan(await get())).doc
      if (!book.plan.shots.length && book.revision === '1') {
        const images = []
        for (const s of plan.shots) {
          s.scene = doc.id
          s.adopted = doc.revision
          const fresh = atMarker(doc, s.marker)
          if (!fresh?.facts) throw Error(fresh?.problem || 'missing')
          if (fresh.facts.mm !== s.facts.mm || fresh.facts.frame !== s.facts.frame)
            throw Error('镜头未能按原样例还原')
          s.facts = fresh.facts
          for (const [k, title] of [
            ['clay', '结构'],
            ['lit', '试灯'],
            ['still', '渲染'],
          ]) {
            if (!s[k]) continue
            const key = s[k]
            s[k] = await picture(key, s.name + ' · ' + title)
            images.push({ type: 'core.image', title: s.name + ' · ' + title, source: s[k] })
          }
        }
        await add(await get(), images, true)
        await writePlan(book, plan)
      }
      return {
        c,
        id: book.id,
        scene: doc.id,
        rev: doc.revision,
        shots: (await readPlan(book.id)).plan.shots.map((s) => [
          s.id,
          s.time,
          s.facts?.exposure,
          s.facts?.frame,
        ]),
      }
    },
    { name, input, frames, url },
  )
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    const { c, id } = await seed(page, process.argv[2])
    console.log(root + c + '?plan=' + id)
  } finally {
    await browser.close()
  }
}
