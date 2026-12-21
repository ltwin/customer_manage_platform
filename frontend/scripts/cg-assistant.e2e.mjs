// cd frontend && node --experimental-transform-types --test scripts/cg-assistant.e2e.mjs
// All provider replies come from a test-only Go executable. No paid requests.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { fixture } from './cg-assistant-host.mjs'

const bottle = 'public/cg-demo-assets/subject-bottle.png'
const cone = 'public/cg-demo-assets/fg-cone.png'
const tool = (name, args = {}) => ({ calls: [{ name, args }] })
const read = () => tool('read_workspace')
const write =
  (name, args = {}) =>
  (ctx) =>
    tool(name, { version: ctx.version, ...(typeof args === 'function' ? args(ctx) : args) })
const view = (source, target) => () => tool('view_artwork', { source, target, reason: '核对局部画面' })
const current = (ctx) => ctx.scene.selected[0]
const twoD = write('switch_view', { view: '2d' })
const threeD = write('switch_view', { view: '3d' })
function editorDriver() {
  let ctx, queue
  function setup(title, steps) {
    ctx = { title, results: [], frames: [], images: [], errors: [] }
    queue = [...steps]
    return ctx
  }
  async function reply(request) {
    const msg = request.messages.at(-1)
    ctx.frames.push(request)
    ctx.images.push(request.images)
    let r
    try {
      r = JSON.parse(msg)
    } catch {}
    if (r?.success === false) ctx.errors.push(r)
    if (r?.version) ctx.version = r.version
    if (r?.access) ctx[r.view === '2d' ? 'image' : 'scene'] = r
    ctx.sid ??= request.messages.join(' ').match(/ccsv_[0-9a-f-]+/)?.[0]
    ctx.last = r
    ctx.results.push(r)
    if (!queue.length) return { text: ctx.title }
    return queue.shift()(ctx)
  }
  return { setup, reply }
}

test('真实画布 Agent、Skill、队列与双编辑器共享工具', { timeout: 260000 }, async (t) => {
  const driver = editorDriver()
  const { page, calls } = await fixture(t, driver.reply)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(18000)
  const btn = (name, root = page) => root.getByRole('button', { name, exact: true })
  const click = (name, root = page) => btn(name, root).first().click()
  const panel = page.getByRole('complementary', { name: '创作助手' })
  const draft = panel.getByRole('textbox', { name: '创作问题' })
  const mode = page.getByLabel('助手编辑权限')
  const choose = async (value) => {
    await mode.selectOption(value)
  }
  const permit = async () => {
    await click('同意并发送')
  }
  const send = async (text) => {
    if (text) await draft.fill(text)
    await click('发送', panel)
  }
  const done = async (state) => {
    await panel.getByText(state.title, { exact: true }).waitFor({ timeout: 40000 })
    assert.deepEqual(state.errors, [])
  }
  const fresh = async (files = []) => {
    await page.reload()
    await click('空白画布')
    await click('切换助手面板')
    await draft.waitFor()
    await choose('auto')
    if (files.length) {
      await panel.locator('input[type=file]').first().setInputFiles(files)
      await panel
        .locator('.ca-media button')
        .nth(files.length - 1)
        .waitFor()
    }
  }
  const uploadRequests = []
  await page.route('**/__cg-demo/nb3/jobs', async (r) => {
    uploadRequests.push(r.request().postDataJSON())
    await r.fulfill({ status: 422, json: { error: '测试通道已拒绝' } })
  })

  await t.test(
    '纯 2D 从快捷入口带入草稿，拒绝首次外发不调用模型，回看仅共享选区，候选可改稿导出',
    async () => {
      await fresh()
      const state = driver.setup('局部调光已完成', [
        read,
        write('select_region', {
          shape: 'ellipse',
          points: [
            [0.12, 0.25],
            [0.45, 0.8],
          ],
        }),
        read,
        view('selection'),
        () => tool('ask_artist', { question: '想怎么处理？', options: ['只调整亮度', '不必修改'] }),
        write('make_candidate', { area: 'selection', prompt: '提亮选中位置', engine: 'local' }),
        write('review_candidate', (ctx) => ({ target: ctx.last.candidate, action: 'apply' })),
        read,
        write('edit_layer', (ctx) => ({ target: ctx.image.selected, opacity: 0.65, name: '局部提亮' })),
        read,
        write('export_artwork'),
      ])
      // A blank editor can still be reading its first layer. Its shortcut must
      // remain separate from the generation form even during this transition.
      await page.getByLabel('创作指令', { exact: true }).fill('请给左侧加一点光')
      assert.equal(await btn('问助手').first().getAttribute('type'), 'button')
      await click('问助手')
      await panel.getByText('摄影后期合成', { exact: true }).first().waitFor()
      assert.match(await draft.innerText(), /给左侧/)
      assert.equal(calls.length, 0)
      await send()
      await page.getByText('发送前说明', { exact: true }).waitFor()
      await click('取消', page.getByRole('alertdialog').last())
      assert.equal(calls.length, 0)
      assert.match(await draft.innerText(), /给左侧/)
      await send()
      await permit()
      await click('只调整亮度')
      const download = page.waitForEvent('download')
      await click('下载 PNG')
      assert.equal((await download).suggestedFilename(), '合成作品.png')
      await done(state)
      assert.equal(state.image.layers.length, 2)
      assert.equal(state.image.layers[1].opacity, 0.65)
      assert.deepEqual(state.image.selection, { x: 184, y: 256, width: 508, height: 564 })
      assert.equal(
        state.images.reduce((a, b) => a + b),
        1,
      )
      assert.ok(state.frames[0].messages.some((s) => s.includes('只为必要的步骤付出时间')))
      assert.equal(
        state.frames.some((f) => f.messages.join('').includes('data:image')),
        false,
      )
      assert.equal(uploadRequests.length, 0)
    },
  )

  await t.test(
    '全合成按需加载 Skill 与方法，两件素材独立关联与投影，按灯回传，手动与助手交替操作',
    async () => {
      await fresh([bottle, cone])
      const state = driver.setup('双主体已回传', [
        (ctx) => tool('load_skill', { skill_version_id: ctx.sid }),
        (ctx) => tool('read_skill_resource', { skill_version_id: ctx.sid, path: 'references/studio.md' }),
        read,
        threeD,
        write('add_geometry', { kind: 'studio' }),
        write('add_element', { source: 'reference', target: 'r1', placement: 'free' }),
        read,
        write('bind_reference', (ctx) => ({ target: current(ctx), reference: 'r1' })),
        write('edit_object', (ctx) => ({ target: current(ctx), height: 1.28 })),
        (ctx) => ({
          calls: [
            {
              name: 'fit_volume',
              args: {
                subject: current(ctx),
                version: ctx.version,
                depth: 0.62,
                pins: [{ x: 0.5, y: 0.2, radius: 0.2, depth: 0.75, shift: 0.1 }],
              },
            },
            {
              name: 'set_normals',
              args: { subject: current(ctx), version: ctx.version, source: 'silhouette' },
            },
            {
              name: 'set_light',
              args: {
                subject: current(ctx),
                version: ctx.version,
                light: ctx.scene.emitting[0].id,
                lit: true,
              },
            },
          ],
        }),
        write('edit_light', (ctx) => ({ target: ctx.scene.emitting[0].id, azimuth: 90, elevation: 36 })),
        write('add_element', { source: 'reference', target: 'r2', placement: 'free' }),
        read,
        write('bind_reference', (ctx) => ({ target: current(ctx), reference: 'r2' })),
        write('edit_object', (ctx) => ({ target: current(ctx), camera_depth: 3.25 })),
        write('set_shadow', (ctx) => ({ subject: current(ctx), mode: 'off' })),
        read,
        (ctx) =>
          tool('view_artwork', { source: 'subject', target: current(ctx), reason: '仅核对第二件物品' }),
        write('render_layers', { passes: 'all', split: 'light' }),
        read,
      ])
      await send('用本机两件素材搭建影棚，保留第一件主体的投影，按灯回传。')
      await permit()
      await done(state)
      const subjects = state.scene.objects.filter((o) => o.subject)
      assert.equal(subjects.length, 2)
      assert.deepEqual(
        subjects.map((s) => s.subject.fromReference),
        ['r1', 'r2'],
      )
      assert.equal(subjects[0].subject.shape.depth, 0.62)
      assert.ok(Math.abs(subjects[0].subject.height - 1.28) < 1e-4)
      assert.ok(Math.abs(subjects[1].subject.camera_depth - 3.25) < 1e-4)
      assert.equal(subjects[1].transform.rotation.length, 3)
      assert.equal(subjects[0].subject.shape.pins[0].depth, 0.75)
      assert.equal(subjects[0].subject.normal, 'silhouette')
      assert.equal(subjects[0].subject.lights[0].lit, true)
      assert.equal(subjects[1].flags.cast, false)
      assert.equal(subjects[1].subject.lights[0].lit, false)
      assert.equal(state.scene.objects.find((o) => o.title === '构图方块').enabled, false)
      assert.deepEqual(
        subjects.map((o) => state.scene.bindings.find((b) => b.id === o.id).refs[0].id),
        ['r1', 'r2'],
      )
      assert.ok(
        state.frames.some(
          (f) =>
            f.images === 1 &&
            f.messages.at(-1).includes('"source":"subject"') &&
            f.messages.at(-1).includes(subjects[1].id),
        ),
      )
      assert.ok(state.frames[2].messages.at(-1).includes('全合成'))
      assert.ok(state.image.layers.length >= 6)
      assert.ok(state.image.layers.some((l) => l.title.includes('补光')))
      assert.equal(
        state.images.reduce((a, b) => a + b),
        1,
      )
      assert.equal(uploadRequests.length, 0)
      await click('收起创作助手')
      await click('合成预览')
      await page.locator('.cx-frame[data-rendered]').waitFor()
      await page.locator('[role=treeitem]').filter({ hasText: '素材 r1' }).first().click()
      await click('问助手', page.locator('.cx-inspector'))
      await panel.getByText(state.title, { exact: true }).waitFor()
      await draft.press('g')
      assert.match(await draft.innerText(), /g/)
      assert.match(await draft.innerText(), /投影/)
      const actions = state.frames.length
      await click('收起创作助手')
      await click('助手', page.locator('.cc-scene-topbar'))
      assert.equal(state.frames.length, actions)
      assert.match(await draft.innerText(), /投影/)
    },
  )

  await t.test('助手读取动态层，冻结一层，原位同步另一层并保留手动样式', async () => {
    await fresh([bottle])
    const subject = (ctx) => ctx.scene.objects.find((o) => o.subject).id
    const lights = (ctx) => ctx.image.layers.filter((l) => l.title.endsWith(' · 补光'))
    let kept, updated
    const state = driver.setup('动态关联已检查', [
      read,
      threeD,
      write('add_element', { source: 'reference', target: 'r1', placement: 'free' }),
      read,
      ...[0, 1].map((index) =>
        write('set_light', (ctx) => ({
          subject: subject(ctx),
          light: ctx.scene.emitting[index].id,
          lit: true,
        })),
      ),
      write('set_normals', (ctx) => ({ subject: subject(ctx), source: 'silhouette' })),
      write('render_layers', { passes: 'lights', split: 'light' }),
      read,
      write('set_layer_link', (ctx) => {
        const pair = lights(ctx)
        kept = pair[0].id
        updated = pair[1].id
        return { target: kept, mode: 'frozen' }
      }),
      write('edit_layer', () => ({ target: updated, opacity: 0.62 })),
      read,
      threeD,
      read,
      write('set_gain', (ctx) => ({ subject: subject(ctx), gain: 0.5 })),
      read,
      view('update'),
      twoD,
      read,
      (ctx) => {
        assert.equal(ctx.image.sceneLinks.filter((l) => l.changes.length).length, 2)
        return threeD(ctx)
      },
      read,
      write('render_layers', { passes: 'linked' }),
      read,
    ])
    await send(
      '两盏灯都照商品，按灯导出补光，冻结第一层，把另一层透明度设为 62%，整体补光减半，先比较完整成片，再同步动态层。',
    )
    await permit()
    await done(state)
    assert.ok(state.images.some((count) => count > 0))
    assert.equal(state.scene.sceneLinks.filter((l) => l.changes.length).length, 2)
    const answer = state.results.find((r) => r?.passes === 'linked')
    assert.deepEqual(answer.layers, [updated])
    assert.deepEqual(answer.retained, [kept])
    assert.equal(state.image.sceneLinks.find((l) => l.layer === kept).mode, 'frozen')
    assert.equal(lights(state).find((l) => l.id === updated).opacity, 0.62)
    assert.equal(lights(state).length, 2)
    assert.ok(state.image.sceneLinks.find((l) => l.layer === kept).changes.length)
    assert.deepEqual(state.image.sceneLinks.find((l) => l.layer === updated).changes, [])
    const frames = state.frames.length
    await click('收起创作助手')
    await click('3D 图层联动')
    await click('问助手', page.getByRole('dialog', { name: '3D 图层联动' }))
    await draft.waitFor()
    assert.match(await draft.innerText(), /只检查图层联动/)
    assert.equal(state.frames.length, frames)
    assert.equal(uploadRequests.length, 0)
  })

  await t.test('助手追踪隐藏关联，默认跳过，显式包含隐藏，冻结只能点名单层更新', async () => {
    await fresh([bottle])
    const subject = (ctx) => ctx.scene.objects.find((o) => o.subject).id
    let original
    const state = driver.setup('隐藏补光已核对', [
      read,
      threeD,
      write('add_element', { source: 'reference', target: 'r1', placement: 'free' }),
      read,
      write('set_light', (ctx) => ({ subject: subject(ctx), light: ctx.scene.emitting[0].id, lit: true })),
      write('set_normals', (ctx) => ({ subject: subject(ctx), source: 'silhouette' })),
      write('render_layers', { passes: 'lights', split: 'light' }),
      read,
      write('prepare_layer', (ctx) => {
        original = ctx.image.sceneLinks[0].layer
        return { target: original, action: 'copy' }
      }),
      read,
      threeD,
      read,
      write('set_gain', (ctx) => ({ subject: subject(ctx), gain: 0.35 })),
      read,
      write('render_layers', { passes: 'linked' }),
      read,
      threeD,
      read,
      write('render_layers', { passes: 'linked', include_hidden: true }),
      read,
      write('set_layer_link', () => ({ target: original, mode: 'frozen' })),
      read,
      threeD,
      read,
      write('set_gain', (ctx) => ({ subject: subject(ctx), gain: 1.5 })),
      read,
      write('render_layers', () => ({ passes: 'linked', target: original })),
      read,
    ])
    await send(
      '补光分层后复制并栅格化。改补光后先只更新可见层，再连隐藏层一起更新。冻结原层，修改增益后单次更新原层，始终保持隐藏。',
    )
    await permit()
    await done(state)
    const [skip, all, single] = state.results.filter((r) => r?.passes === 'linked')
    assert.deepEqual(skip.layers, [])
    assert.deepEqual(skip.hiddenRetained, [original])
    assert.deepEqual(skip.retained, [original])
    assert.equal(skip.scope, 'visible')
    assert.deepEqual(all.layers, [original])
    assert.equal(all.scope, 'all')
    assert.deepEqual(single.layers, [original])
    assert.equal(single.scope, 'single')
    for (const view of ['2d', '3d']) {
      const ctx = state.results.find((r) => r?.view === view && r.sceneUpdates?.hidden === 1)
      assert.equal(ctx.sceneUpdates.ready, 0)
      assert.equal(ctx.sceneUpdates.all, 1)
      assert.equal(ctx.sceneLinks.length, 1)
      assert.equal(ctx.sceneLinks[0].layer, original)
      assert.equal(ctx.sceneLinks[0].update, 'include_hidden')
      assert.equal(ctx.sceneLinks[0].visible, false)
      assert.equal(ctx.sceneLinks[0].hiddenBy, 'layer')
      assert.equal(ctx.sceneLinks[0].channel, state.scene.emitting[0].id)
      assert.ok(!ctx.previewSources.includes('update'))
    }
    assert.equal(state.scene.sceneLinks[0].update, 'single')
    assert.equal(state.image.sceneLinks[0].mode, 'frozen')
    assert.equal(state.image.sceneLinks[0].update, 'current')
    assert.equal(state.image.layers.find((l) => l.id === original).visible, false)
    assert.equal(state.image.layers.find((l) => l.origin === 'renderPass').visible, true)
    assert.equal(uploadRequests.length, 0)
  })

  await t.test('助手按节点能力创建手绘层，原地栅格化需单独确认，另存新渲染不会接管像素', async () => {
    await fresh([bottle])
    const subject = (ctx) => ctx.scene.objects.find((o) => o.subject).id
    let original, retouch
    const state = driver.setup('图层转换完成', [
      read,
      threeD,
      write('add_element', { source: 'reference', target: 'r1', placement: 'free' }),
      read,
      write('set_light', (ctx) => ({ subject: subject(ctx), light: ctx.scene.emitting[0].id, lit: true })),
      write('set_normals', (ctx) => ({ subject: subject(ctx), source: 'silhouette' })),
      write('render_layers', { passes: 'lights', split: 'light' }),
      read,
      write('prepare_layer', (ctx) => {
        original = ctx.image.sceneLinks[0].layer
        return { target: original, action: 'paint' }
      }),
      read,
      write('prepare_layer', (ctx) => {
        retouch = ctx.image.selected
        return { target: original, action: 'rasterize' }
      }),
      read,
      write('prepare_layer', () => ({ target: original, action: 'reissue', hide_original: true })),
      read,
    ])
    await send('补光上方增加手绘层，再把补光原地栅格化。最后从场景另存一层补光，隐藏像素版。')
    await permit()
    await click('切断关联并栅格化')
    await done(state)
    const pixel = state.image.layers.find((l) => l.id === original)
    assert.equal(pixel.node, 'raster')
    assert.equal(pixel.canReissue, true)
    assert.equal(pixel.canPaint, true)
    assert.equal(pixel.visible, false)
    assert.equal(state.image.layers.find((l) => l.id === retouch).canPaint, true)
    assert.ok(!state.image.sceneLinks.some((l) => l.layer === original))
    const freshLayer = state.image.layers.find((l) => l.id === state.image.selected)
    assert.equal(freshLayer.node, 'renderPass')
    assert.equal(freshLayer.canPaint, false)
    assert.ok(state.image.sceneLinks.some((l) => l.layer === freshLayer.id))
    assert.equal(uploadRequests.length, 0)
  })

  await t.test('助手建立灯组、单灯保护、独看和指定主体的分组回传，不触发外发', async () => {
    await fresh([bottle])
    const item = (ctx) => ctx.scene.objects.find((o) => o.subject).id
    const group = (ctx) => ctx.scene.lightingGroups[0].id
    const state = driver.setup('灯组回传完成', [
      read,
      threeD,
      write('add_element', { source: 'reference', target: 'r1', placement: 'free' }),
      read,
      write('edit_light_group', (ctx) => ({
        action: 'create',
        lights: ctx.scene.emitting.map((l) => l.id),
        name: '瓶身',
      })),
      read,
      write('set_light', (ctx) => ({ subject: item(ctx), light: group(ctx), lit: true, weight: 0.85 })),
      write('set_normals', (ctx) => ({ subject: item(ctx), source: 'silhouette', occlusion: 0.4 })),
      write('paint_light_mask', (ctx) => ({
        action: 'protect',
        subject: item(ctx),
        light: ctx.scene.emitting[0].id,
        points: [
          [0.5, 0.3],
          [0.5, 0.55],
        ],
        radius: 0.15,
      })),
      write('inspect_lighting', (ctx) => ({ target: group(ctx), isolated: true })),
      read,
      write('render_layers', (ctx) => ({
        passes: 'lights',
        split: 'group',
        channel: group(ctx),
        subject: item(ctx),
      })),
      read,
    ])
    await send('给瓶子加两盏灯，编为瓶身灯组，保护主灯中央，检查后只回传这组补光。')
    await permit()
    await done(state)
    for (const name of [
      'edit_light_group',
      'inspect_lighting',
      'paint_light_mask',
      'set_light',
      'render_layers',
    ]) {
      assert.ok(
        state.frames.some((f) => f.tools.includes(name)),
        name,
      )
    }
    const s = state.scene.objects.find((o) => o.subject).subject
    assert.equal(s.occlusion, 0.4)
    assert.ok(s.lights.every((l) => l.lit && l.weight === 0.85))
    assert.equal(s.lights.filter((l) => l.protected).length, 1)
    assert.equal(state.scene.preview.solo, group(state))
    assert.ok(state.scene.preview.isolated)
    assert.equal(state.image.layers.filter((l) => l.title.includes('瓶身 · 补光')).length, 1)
    assert.equal(uploadRequests.length, 0)
    assert.ok(state.images.every((n) => n === 0))
  })

  await t.test('半合成校准荷兰角、接影面与场景灯，主体不入镜，只回传两层阴影', async () => {
    await fresh()
    const state = driver.setup('阴影已回传', [
      read,
      threeD,
      read,
      write('set_render_engine', { engine: 'realtime_gi' }),
      write('match_camera', { roll: -11, focal: 39 }),
      write('add_geometry', { kind: 'ground', visible: false }),
      read,
      write('edit_object', (ctx) => ({
        target: ctx.scene.objects.find((o) => o.kind === 'box@1').id,
        visible: false,
        cast: true,
      })),
      write('edit_light', { kind: 'directional', azimuth: 80, elevation: 35, intensity: 2.4, cast: true }),
      view('shadow'),
      write('render_layers', { passes: 'shadows', split: 'combined' }),
      read,
    ])
    await send('启用实时 GI，保留斜构图，把物件的地面阴影单独送回画布。')
    await permit()
    await done(state)
    assert.equal(
      state.images.reduce((a, b) => a + b),
      1,
    )
    assert.equal(state.scene.renderEngine, 'realtime_gi')
    assert.ok(Math.abs(state.scene.camera.roll + 11) < 0.01)
    assert.deepEqual(
      state.image.layers.map((l) => l.title),
      ['底图', '投射影', '接触影'],
    )
    assert.equal(uploadRequests.length, 0)
  })

  await t.test('素材局部植入与 NB3 单独确认，跳过后可继续本机编辑', async () => {
    await fresh([bottle])
    const state = driver.setup('已保留素材图层', [
      read,
      write('place_image', { reference: 'r1', name: '瓶子', fit: 'contain' }),
      read,
      write('select_region', {
        shape: 'rectangle',
        points: [
          [0.42, 0.28],
          [0.66, 0.51],
        ],
      }),
      write('make_candidate', { engine: 'nb3', prompt: '让标签反光更柔和', area: 'selection', crop: true }),
      read,
    ])
    await send('把商品放在画布中间，局部改标签。')
    await permit()
    await panel.getByText('NB3 · 生成 1 张候选').waitFor()
    assert.equal(uploadRequests.length, 0)
    assert.equal(await panel.locator('.ca-strip img').count(), 2)
    await click('跳过', panel)
    await done(state)
    assert.equal(uploadRequests.length, 0)
    assert.ok(state.results.some((r) => r?.status === 'skipped'))
    assert.equal(state.image.layers[1].title, '瓶子')
    await panel.locator('.cc-agent-fold[aria-expanded="false"]').first().click()
    await panel.getByText('已置入图层「瓶子」', { exact: true }).waitFor()
    await panel.getByText('已跳过，保留现状', { exact: true }).waitFor()
    const another = driver.setup('继续留在本地', [
      read,
      write('edit_layer', (ctx) => ({ target: ctx.image.selected, opacity: 0.4 })),
      read,
    ])
    await send('刚才的商品图层改到四成不透明度。')
    await done(another)
    assert.ok(another.frames[0].messages.some((m) => m.includes('商品放在画布中间')))
    assert.equal(another.image.layers[1].opacity, 0.4)
  })

  await t.test('绑定物件的结构、深度、选区和设定图一起回到 2D，请求不包含其他素材', async () => {
    await fresh([bottle, cone])
    const cube = (ctx) => ctx.scene.objects.find((o) => o.title === '构图方块').id
    const state = driver.setup('结构已保留', [
      read,
      write('select_region', {
        shape: 'rectangle',
        points: [
          [0.1, 0.13],
          [0.3, 0.4],
        ],
      }),
      threeD,
      read,
      write('bind_reference', (ctx) => ({
        target: cube(ctx),
        reference: 'r1',
        view: '三视图',
        intent: '材质对齐画布',
      })),
      write('send_structure', (ctx) => ({ target: cube(ctx), strict: true, keep_selection: false })),
      read,
      write('make_candidate', {
        engine: 'nb3',
        prompt: '保持瓶身轮廓，用对应的设定图完善质感。',
        crop: false,
        area: 'selection',
      }),
      read,
    ])
    await send('构图方块按第一份设定图生成。先给我看将用于生成的素材。')
    await permit()
    await panel.getByText('NB3 · 生成 1 张候选').waitFor({ timeout: 35000 })
    const labels = await panel.locator('.ca-strip figcaption').allTextContents()
    assert.deepEqual(labels, ['底图', '实际蒙版', '结构', '深度', '构图方块 1'])
    await click('放大查看实际蒙版', panel)
    const preview = page.getByRole('dialog', { name: '核对图片' })
    await preview.getByAltText('实际蒙版').waitFor()
    await click('下一张预览', preview)
    await preview.getByAltText('结构').waitFor()
    await click('关闭图片预览', preview)
    await preview.waitFor({ state: 'hidden' })
    assert.equal(state.image.target, cube(state))
    assert.ok(state.image.selection?.width > 0)
    assert.deepEqual(state.image.bindings.find((b) => b.id === cube(state))?.refs, [
      { id: 'r1', view: '三视图', intent: '材质对齐画布', enabled: true },
    ])
    assert.equal(uploadRequests.length, 0)
    await click('跳过', panel)
    await done(state)
    assert.equal(state.image.candidate, null)
    assert.equal(uploadRequests.length, 0)
  })

  await t.test('云端中断保留已写入的图层，停止本轮后继续对话，避免重复置入', async () => {
    await fresh([bottle])
    const interrupted = driver.setup('不应自动重发', [
      read,
      write('place_image', { reference: 'r1', name: '玻璃瓶', fit: 'contain' }),
      () => ({ unknown: true }),
    ])
    await send('把 r1 独立置入为玻璃瓶')
    await permit()
    await panel.getByText('已置入图层「玻璃瓶」', { exact: true }).waitFor()
    await click('停止本轮', panel)
    assert.equal(interrupted.frames.length, 3)
    await btn('隐藏 玻璃瓶').waitFor()
    const next = driver.setup('保留当前画面', [read])
    await send('确认刚才的图层还在')
    await done(next)
    assert.deepEqual(
      next.image.layers.map((l) => l.title),
      ['底图', '玻璃瓶'],
    )
    assert.equal(uploadRequests.length, 0)
  })

  await t.test('逐步确认支持停止，本机选择变化使旧确认失效', async () => {
    await fresh()
    await choose('ask')
    const state = driver.setup('已跳过旧修改', [
      read,
      write('edit_layer', (ctx) => ({ target: ctx.image.selected, opacity: 0.6 })),
      read,
    ])
    await send('把底图调到六成')
    await permit()
    await panel.getByText('调整图层', { exact: true }).last().waitFor()
    await btn('执行这一步', panel).waitFor()
    await click('隐藏 底图')
    await btn('显示 底图').waitFor()
    await click('执行这一步', panel)
    await panel.getByText(state.title, { exact: true }).waitFor()
    assert.equal(state.image.layers[0].visible, false)
    assert.equal(state.image.layers[0].opacity, 1)
    assert.equal(state.errors.length, 1)
    await click('显示 底图')
    const cancelled = driver.setup('不应抵达', [
      read,
      write('edit_layer', (ctx) => ({ target: ctx.image.selected, opacity: 0.1 })),
    ])
    await send('再把底图调到一成')
    await btn('执行这一步', panel).waitFor()
    await click('停止', panel)
    await btn('执行这一步', panel).waitFor({ state: 'detached' })
    assert.equal(cancelled.frames.length, 2)
  })
  await t.test('提问借用主输入框，补交素材后把答复交给本轮，原来的下一条草稿保留', async () => {
    await fresh()
    let resume
    const hold = new Promise((ok) => {
      resume = ok
    })
    const state = driver.setup('收到这次答复', [
      read,
      async () => {
        await hold
        return tool('ask_artist', { question: '想加哪件商品？', options: ['暂时不加'] })
      },
      read,
    ])
    await send('先问我想加什么')
    await permit()
    await btn('停止', panel).waitFor()
    await draft.fill('下一步先看效果')
    resume()
    const response = panel.getByRole('textbox', { name: '给助手的答复' })
    await response.waitFor()
    assert.equal(await draft.count(), 0)
    await panel.locator('input[type=file]').first().setInputFiles(bottle)
    await panel.locator('.ca-media button').first().click()
    await response.fill('我刚加的 r1，居中放置')
    await click('答复助手', panel)
    await done(state)
    assert.equal(state.results.find((r) => r?.answer)?.answer, '我刚加的 r1，居中放置')
    assert.ok(state.results.find((r) => r?.answer)?.workspaceChanged)
    assert.equal(state.image.references.length, 1)
    assert.ok(state.images.every((n) => n === 0))
    assert.equal(await draft.innerText(), '下一步先看效果')
  })

  await t.test('首页一句话保留草稿，随时切换编辑器，离开作品时清理授权', async () => {
    await page.reload()
    const text = '帮我查看 3D 机位，再回原画布，不要生成和渲染。'
    const before = calls.length
    await page.getByLabel('开画指令').fill(text)
    await click('从对话开始')
    await panel.getByText('摄影后期合成', { exact: true }).first().waitFor()
    assert.equal(await draft.innerText(), text)
    assert.equal(await mode.inputValue(), 'ask')
    assert.equal(calls.length, before)
    const flow = driver.setup('回到原图', [read, threeD, read, twoD, read])
    await send()
    await permit()
    await click('本轮允许本机编辑', panel)
    await done(flow)
    assert.equal(flow.scene.view, '3d')
    assert.equal(flow.image.view, '2d')
    assert.equal(flow.image.layers.length, 1)
    assert.equal(uploadRequests.length, 0)
    const closing = page.waitForResponse((res) => res.url().endsWith('/assistant/close'))
    page.once('dialog', (dialog) => dialog.accept())
    await page.getByTitle('返回画布（Shift+W）', { exact: true }).click()
    assert.equal((await closing).status(), 204)
    await click('从对话开始')
    await draft.waitFor()
    assert.equal(await panel.getByText(flow.title, { exact: true }).count(), 0)
    await send('只分析')
    await page.getByText('发送前说明', { exact: true }).waitFor()
    await click('取消', page.getByRole('alertdialog').last())
  })
  await t.test('从一份素材提取多个独立主体，先核对本机裁片，按需回看分区预览', async () => {
    await fresh([bottle])
    const state = driver.setup('局部分件已完成', [
      read,
      threeD,
      write('extract_subjects', {
        source: 'reference',
        target: 'r1',
        placement: 'free',
        frontFirst: true,
        subjects: [
          {
            name: '瓶盖',
            polygon: [
              [0, 0],
              [1, 0],
              [1, 0.21],
              [0, 0.21],
            ],
          },
          {
            name: '玻璃瓶身',
            polygon: [
              [0, 0.16],
              [1, 0.16],
              [1, 1],
              [0, 1],
            ],
          },
        ],
      }),
      read,
      view('ownership'),
      read,
    ])
    await send('将原图拆为瓶盖和瓶身，核对蒙版后独立加入 3D，查看主体分区。')
    await permit()
    await panel.getByText('检查 2 个主体').waitFor()
    assert.deepEqual(await panel.locator('.ca-strip figcaption').allTextContents(), ['瓶盖', '玻璃瓶身'])
    await click('按这些蒙版添加', panel)
    await done(state)
    const elements = state.scene.objects.filter((o) => o.subject)
    assert.deepEqual(
      elements.map((o) => o.title),
      ['瓶盖', '玻璃瓶身'],
    )
    assert.deepEqual(
      elements.map((o) => o.subject.fromReference),
      ['r1', 'r1'],
    )
    assert.ok(elements[0].subject.crop.height < elements[1].subject.crop.height)
    assert.ok(state.frames.some((f) => f.images === 1 && f.messages.at(-1).includes('"source":"ownership"')))
    assert.equal(
      state.images.reduce((a, b) => a + b),
      1,
    )
    const shape = driver.setup('本机补件已完成', [
      read,
      write('add_proxy_part', { subject: elements[1].id, kind: 'cylinder' }),
      write('adjust_proxy', {
        subject: elements[1].id,
        part: 1,
        partShade: false,
        partBlock: false,
        partCast: true,
        depth: 0.7,
      }),
      read,
    ])
    await send('只给玻璃瓶身搭一个圆柱，只用来投影。')
    await done(shape)
    const items = shape.scene.objects.filter((o) => o.subject)
    assert.equal(items[0].subject.proxy, undefined)
    const [piece] = items[1].subject.proxy.parts
    assert.equal(piece.source, 'basic')
    assert.equal(piece.partCast, true)
    assert.equal(piece.partShade, false)
    assert.equal(piece.partBlock, false)
    assert.equal(piece.pose.depth, 0.7)
    const repair = driver.setup('瓶身已拆分', [
      read,
      write('repair_proxy', {
        subject: elements[1].id,
        part: 1,
        action: 'split',
        points: [
          [0.28, 0.24],
          [0.72, 0.24],
        ],
        radius: 0.23,
      }),
      read,
    ])
    await send('请分出玻璃瓶身上部，先给我看会拆哪些面。')
    const review = panel.getByLabel('助手等待确认')
    await review.getByText('检查模型局部修改').waitFor()
    assert.deepEqual(await review.locator('.ca-strip figcaption').allTextContents(), [
      '正面 · 变更范围',
      '侧面 · 穿透范围',
    ])
    const colors = await review.locator('.ca-strip img').evaluateAll((imgs) =>
      Promise.all(
        imgs.map(async (img) => {
          await img.decode()
          const c = document.createElement('canvas')
          c.width = img.naturalWidth
          c.height = img.naturalHeight
          const ctx = c.getContext('2d')
          ctx.drawImage(img, 0, 0)
          const data = ctx.getImageData(0, 0, c.width, c.height).data
          let active = 0,
            rest = 0
          for (let i = 0; i < data.length; i += 4) {
            if (data[i] === 255 && data[i + 1] === 133 && data[i + 2] === 48) active++
            else if (data[i + 3]) rest++
          }
          return [active, rest]
        }),
      ),
    )
    assert.ok(
      colors.every(([mark, rest]) => mark > 0 && rest > 0),
      JSON.stringify(colors),
    )
    await click('采用这次修改', panel)
    await done(repair)
    assert.equal(repair.scene.objects.find((o) => o.id === elements[1].id).subject.proxy.parts.length, 2)
  })
  await t.test('统一助手由参考准备视图，计费与采用分开确认，调整 GLB 不重提', async () => {
    await fresh([bottle, cone])
    const requests = []
    await page.route('**/__cg-demo/tripo/jobs**', async (r) => {
      if (r.request().method() === 'POST') {
        const body = r.request().postDataJSON()
        requests.push(body)
        return r.fulfill({ json: { id: body.requestId } })
      }
      if (r.request().url().endsWith('/model'))
        return r.fulfill({
          contentType: 'model/gltf-binary',
          body: await readFile('public/cg-demo-assets/subject-bottle.glb'),
        })
      return r.fulfill({
        json: { id: requests[0].requestId, step: 'multi', status: 'ready', credits: 20, assets: ['model'] },
      })
    })
    const subject = (ctx) => ctx.scene.objects.find((o) => o.subject).id
    const state = driver.setup('几何代理已采用并调整', [
      read,
      threeD,
      write('add_element', { source: 'reference', target: 'r1', placement: 'free' }),
      read,
      write('set_proxy_view', (ctx) => ({ subject: subject(ctx), view: 'front', reference: 'r1' })),
      write('set_proxy_view', (ctx) => ({ subject: subject(ctx), view: 'back', reference: 'r2' })),
      read,
      write('generate_proxy', (ctx) => ({ subject: subject(ctx), step: 'multi' })),
      read,
      write('apply_proxy', (ctx) => ({ subject: subject(ctx) })),
      read,
      write('adjust_proxy', (ctx) => ({
        subject: subject(ctx),
        part: 1,
        depth: 0.68,
        occlusion: 0.29,
        fusion: 'model',
        detail: 1.24,
        detailScale: 1.6,
        spatial: false,
        pin: [0.5, 0.3, 0.02, 0, 0.1, 0.2],
      })),
      write('set_shadow', (ctx) => ({ subject: subject(ctx), mode: 'off' })),
      write('adjust_proxy', (ctx) => ({ subject: subject(ctx), active: false })),
      read,
      write('adjust_proxy', (ctx) => ({ subject: subject(ctx), active: true })),
      read,
    ])
    await send('把 r1 置入 3D，用这两张参考建模，确认后采用。调整局部并关闭外投影，再停用和恢复模型。')
    await permit()
    await btn('确认发送并生成', panel).waitFor()
    assert.equal(requests.length, 0)
    await click('确认发送并生成', panel)
    await btn('确认采用模型', panel).waitFor()
    assert.equal(requests.length, 1)
    assert.equal(requests[0].faces, 350000)
    assert.deepEqual(Object.keys(requests[0].images).sort(), ['back', 'front'])
    await click('确认采用模型', panel)
    await done(state)
    assert.equal(requests.length, 1)
    const o = state.scene.objects.find((o) => o.subject)
    const paused = state.results
      .flatMap((r) => r?.objects ?? [])
      .find((x) => x.subject?.proxy?.parts?.length && !x.subject.proxy.active)
    assert.equal(paused.flags.cast, false)
    assert.equal(paused.subject.proxy.parts[0].enabled, true)
    assert.equal(o.subject.proxy.active, true)
    assert.equal(o.subject.shadow, 'mesh')
    assert.equal(o.flags.cast, false)
    assert.equal(o.subject.proxy.occlusion, 0.29)
    assert.equal(o.subject.proxy.parts[0].pose.depth, 0.68)
    assert.equal(o.subject.proxy.fusion, 'model')
    assert.equal(o.subject.proxy.detail, 1.24)
    assert.equal(o.subject.proxy.spatial, false)
    assert.equal(o.subject.proxy.parts[0].controls, 1)
    assert.equal(o.subject.proxy.parts[0].triangles, 87160)
    assert.equal(
      state.images.every((n) => n === 0),
      true,
    )
    assert.doesNotMatch(JSON.stringify(state.results), /data:image|model_url|file_token/)
    const inspect = driver.setup('镜头检查完成', [
      read,
      (ctx) => tool('view_artwork', { source: 'proxy_angles', target: subject(ctx), reason: '检查厚度' }),
      (ctx) => tool('view_artwork', { source: 'proof', target: subject(ctx), reason: '检查可见关系' }),
      read,
    ])
    await send('请检查这个模型的侧面和输出通道。')
    await done(inspect)
    assert.equal(
      inspect.images.reduce((a, b) => a + b),
      2,
    )
    const pair = driver.setup('已核对并局部配准', [
      read,
      (ctx) =>
        tool('view_artwork', { source: 'proxy_features', target: subject(ctx), reason: '检查瓶盖与肩部' }),
      write('adjust_proxy', (ctx) => ({
        subject: subject(ctx),
        part: 1,
        landmarks: [
          [0.48, 0.12, 0.5, 0.12],
          [0.5, 0.5, 0.5, 0.5],
        ],
        reach: 0.12,
      })),
      read,
    ])
    await send('核对原片和模型的内部特征，校正瓶盖并保持瓶身位置。')
    await click('采用特征点校正', panel)
    await done(pair)
    assert.equal(pair.scene.objects.find((o) => o.subject).subject.proxy.parts[0].controls, 3)
    assert.equal(requests.length, 1)
  })
  await t.test('组合手工投影代理，按接影面排除，法线提交和采用分开确认', async () => {
    await fresh([bottle])
    const subject = (ctx) => ctx.scene.objects.find((o) => o.subject).id
    const state = driver.setup('仅为瓶子采用贴图', [
      read,
      threeD,
      write('add_geometry', { kind: 'ground', name: '摄影地面', visible: false }),
      write('add_element', { source: 'reference', target: 'r1', placement: 'free' }),
      read,
      write('add_geometry', (ctx) => ({
        kind: 'cylinder',
        owner: subject(ctx),
        name: '瓶身代理',
        size: [0.3, 0.84, 0.3],
      })),
      write('add_geometry', (ctx) => ({
        kind: 'sphere',
        owner: subject(ctx),
        name: '瓶盖代理',
        position: [0, 0.63, 0],
        size: [0.2, 0.23, 0.2],
      })),
      write('set_shadow', (ctx) => ({ subject: subject(ctx), mode: 'linked' })),
      write('set_receiver', (ctx) => ({
        subject: subject(ctx),
        receiver: ctx.scene.objects.find((o) => o.title === '摄影地面').id,
        cast: false,
      })),
      read,
      write('prepare_nb3_normal', (ctx) => ({ subject: subject(ctx) })),
      read,
      write('apply_normal', (ctx) => ({ subject: subject(ctx) })),
      read,
    ])
    // Exercise the full request and candidate lifecycle with the archived bottle map.
    // All three routes terminate in the browser. No production generation is possible.
    await page.route('**/__cg-demo/nb3/jobs', (r) => {
      uploadRequests.push(r.request().postDataJSON())
      return r.fulfill({ json: { jobId: 'local-map' } })
    })
    await page.route('**/__cg-demo/nb3/jobs/local-map', (r) =>
      r.fulfill({
        json: {
          status: 'done',
          candidates: [{ status: 'ready', imageUrl: '/__cg-demo/nb3/image/local-map' }],
        },
      }),
    )
    await page.route('**/__cg-demo/nb3/image/local-map', async (r) => {
      // The archived map is a trimmed object. The transport delivers it in
      // the padded frame sent to the provider, before the app crops it back.
      const data = await page.evaluate(async (maskURL) => {
        const mask = new Image(),
          map = new Image()
        mask.src = maskURL
        map.src = '/cg-demo-assets/subject-bottle-normal.png'
        await Promise.all([mask.decode(), map.decode()])
        const canvas = document.createElement('canvas')
        const w = (canvas.width = mask.naturalWidth)
        const h = (canvas.height = mask.naturalHeight)
        const ctx = canvas.getContext('2d')
        ctx.drawImage(mask, 0, 0)
        const pixels = ctx.getImageData(0, 0, w, h).data
        let x = w,
          y = h,
          right = 0,
          bottom = 0
        for (let i = 0; i < w * h; i++)
          if (pixels[i * 4]) {
            x = Math.min(x, i % w)
            y = Math.min(y, Math.floor(i / w))
            right = Math.max(right, i % w)
            bottom = Math.max(bottom, Math.floor(i / w))
          }
        ctx.fillStyle = '#8080ff'
        ctx.fillRect(0, 0, w, h)
        ctx.drawImage(map, x, y, right - x + 1, bottom - y + 1)
        return canvas.toDataURL().split(',')[1]
      }, uploadRequests[0].maskImageDataUrl)
      await r.fulfill({ body: Buffer.from(data, 'base64'), contentType: 'image/png' })
    })
    await send('做两个手工几何代理，保留地面原影。给瓶子生成法线，采用前让我看。')
    await permit()
    await panel.getByText('生成 1 张 NB3 法线').waitFor({ timeout: 35000 })
    assert.equal(uploadRequests.length, 0)
    assert.deepEqual(await panel.locator('.ca-strip figcaption').allTextContents(), ['主体裁片', '蒙版'])
    const item = state.scene.objects.find((o) => o.subject)
    assert.equal(item.subject.shadow, 'linked')
    assert.deepEqual(item.subject.skipReceivers, [state.scene.objects.find((o) => o.title === '摄影地面').id])
    assert.equal(
      state.scene.objects.filter((o) => o.parent === item.id && o.owner === item.id && !o.flags.visible)
        .length,
      2,
    )
    await click('确认生成 1 张法线', panel)
    const checkMap = panel.getByText('将这张法线用于主体受光')
    await checkMap
      .or(panel.getByText(state.title, { exact: true }))
      .first()
      .waitFor()
    assert.deepEqual(
      state.errors,
      [],
      '法线任务 ' +
        JSON.stringify({
          errors: state.errors,
          pending: state.scene.objects.find((o) => o.subject)?.subject.normalTask,
          ratio: uploadRequests[0]?.aspectRatio,
        }),
    )
    assert.ok(await checkMap.isVisible())
    assert.equal(uploadRequests.length, 1)
    assert.equal(uploadRequests[0].purpose, 'subject-normal')
    assert.equal(uploadRequests[0].references, undefined)
    assert.equal(state.scene.objects.find((o) => o.subject).subject.hasMap, false)
    await click('采用法线', panel)
    await done(state)
    assert.equal(state.scene.objects.find((o) => o.subject).subject.normal, 'map')
    assert.equal(uploadRequests.length, 1)
    assert.ok(state.images.every((n) => n === 0))
  })
  await t.test('局部候选按裁片还原，二次改稿导出后蒙版外仍是底图', async () => {
    await fresh()
    const jobs = []
    // The test vendor deliberately paints the entire crop. Outside the
    // approved mask the editor must keep the original even inside that crop.
    await page.route('**/__cg-demo/nb3/jobs', (r) => {
      jobs.push(r.request().postDataJSON())
      return r.fulfill({ json: { jobId: 'test-retouch' } })
    })
    await page.route('**/__cg-demo/nb3/jobs/test-retouch', (r) =>
      r.fulfill({
        json: {
          status: 'done',
          candidates: [{ index: 0, status: 'ready', imageUrl: '/__cg-demo/nb3/image/test-retouch' }],
        },
      }),
    )
    await page.route('**/__cg-demo/nb3/image/test-retouch', async (r) => {
      const png = await page.evaluate(async (url) => {
        const base = new Image()
        base.src = url
        await base.decode()
        const c = document.createElement('canvas')
        c.width = base.naturalWidth
        c.height = base.naturalHeight
        const ctx = c.getContext('2d')
        ctx.fillStyle = '#2070c0'
        ctx.fillRect(0, 0, c.width, c.height)
        return c.toDataURL().split(',')[1]
      }, jobs[0].baseImageDataUrl)
      await r.fulfill({ contentType: 'image/png', body: Buffer.from(png, 'base64') })
    })
    const apply = write('review_candidate', (ctx) => ({ target: ctx.last.candidate, action: 'apply' }))
    const first = driver.setup('已写入第一版', [
      read,
      write('select_region', {
        shape: 'rectangle',
        points: [
          [0.28, 0.25],
          [0.72, 0.75],
        ],
      }),
      write('make_candidate', { engine: 'nb3', prompt: '只在框内填充蓝色', area: 'selection', crop: true }),
      apply,
      read,
    ])
    await send('只修改选区，使用局部生成并采用')
    await permit()
    await btn('确认生成 1 张', panel).waitFor()
    assert.equal(jobs.length, 0)
    await click('确认生成 1 张', panel)
    await done(first)
    assert.equal(jobs.length, 1)
    assert.equal(jobs[0].localCropHint, true)
    assert.equal(jobs[0].modelId, 'nano-banana-3')
    assert.match(jobs[0].maskImageDataUrl, /^data:image\/png/)
    assert.equal(first.image.layers.length, 2)
    const next = driver.setup('已局部提亮并导出', [
      read,
      write('select_region', {
        shape: 'ellipse',
        points: [
          [0.43, 0.38],
          [0.57, 0.62],
        ],
      }),
      write('make_candidate', { engine: 'local', prompt: '提亮瓶身中间', area: 'selection' }),
      apply,
      read,
      write('export_artwork'),
    ])
    await send('中心区域再提亮一点，采用后导出')
    const job = page.waitForEvent('download')
    await click('下载 PNG', panel)
    const file = await job
    await done(next)
    assert.equal(next.image.layers.length, 3)
    assert.equal(jobs.length, 1)
    const pixels = await page.evaluate(
      async (data) => {
        const im = new Image()
        im.src = data
        await im.decode()
        const c = document.createElement('canvas')
        c.width = im.width
        c.height = im.height
        const ctx = c.getContext('2d')
        ctx.drawImage(im, 0, 0)
        return {
          size: [im.width, im.height],
          samples: [0.04, 0.26, 0.33, 0.5].map((x) => [
            ...ctx.getImageData(Math.round(x * c.width), c.height / 2, 1, 1).data,
          ]),
        }
      },
      'data:image/png;base64,' + (await readFile(await file.path())).toString('base64'),
    )
    assert.deepEqual(pixels.size, [1536, 1024])
    const [outside, near, inside, center] = pixels.samples
    assert.deepEqual(outside, [255, 255, 255, 255])
    assert.deepEqual(near, outside)
    assert.ok(inside[0] < 60 && inside[2] > 160 && inside[3] === 255, JSON.stringify(pixels))
    assert.ok(center[2] > inside[2] + 8, JSON.stringify(pixels))
  })
  await t.test('模型等待期间修改代理，候选保留，同批的过期启用指令失效', async () => {
    const props = page.locator('.cx-inspector')
    const sw = props.getByRole('switch', { name: '启用模型代理' })
    await page.route('**/*', (r) =>
      new URL(r.request().url()).hostname.match(/localhost|127\.0\.0\.1/) ? r.fallback() : r.abort(),
    )
    await page.setViewportSize({ width: 1440, height: 960 })
    await fresh([bottle])
    let ticket
    const release = Promise.withResolvers()
    await page.route('**/__cg-demo/tripo/jobs**', async (r) => {
      if (r.request().method() === 'POST') {
        ticket = r.request().postDataJSON().requestId
        return r.fulfill({ json: { id: ticket } })
      }
      if (r.request().url().endsWith('/model'))
        return r.fulfill({
          contentType: 'model/gltf-binary',
          body: await readFile('public/cg-demo-assets/subject-bottle.glb'),
        })
      await release.promise
      return r.fulfill({
        json: { id: ticket, step: 'single', status: 'ready', credits: 20, assets: ['model'] },
      })
    })
    const sub = (c) => c.scene.objects.find((o) => o.subject).id
    const state = driver.setup('已完成离线验证', [
      read,
      threeD,
      write('add_element', { source: 'reference', target: 'r1', placement: 'free' }),
      read,
      write('add_proxy_part', (c) => ({ subject: sub(c), kind: 'cylinder' })),
      read,
      (c) => ({
        calls: [
          { name: 'generate_proxy', args: { subject: sub(c), step: 'single', version: c.version } },
          { name: 'adjust_proxy', args: { subject: sub(c), active: true, version: c.version } },
        ],
      }),
      read,
    ])
    await send('置入测试图并添加本地圆柱，随后准备单图建模候选，保持现有代理启用。')
    await permit()
    try {
      await click('确认发送并生成', panel)
      await props.getByText('等待任务进度…').waitFor()
      assert.equal(await sw.getAttribute('aria-checked'), 'true')
      await sw.click()
      assert.equal(await sw.getAttribute('aria-checked'), 'false')
    } finally {
      release.resolve()
    }
    await panel.getByText(state.title, { exact: true }).waitFor({ timeout: 29000 })

    assert.equal(await sw.getAttribute('aria-checked'), 'false')
    const result = state.scene.objects.find((o) => o.subject).subject.proxy
    assert.equal(result.active, false)
    assert.equal(result.status, 'candidate')
    assert.ok(
      state.errors.some((r) => r.message.includes('作品版本已变化')),
      JSON.stringify(state.errors),
    )
  })
  assert.deepEqual(errors, [])
})

test('漫展场照 · 多选区、场景光影、全图参考与主体保护', { timeout: 150000 }, async (t) => {
  const driver = editorDriver()
  const { page } = await fixture(t, driver.reply)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(26000)
  const panel = page.getByRole('complementary', { name: '创作助手' })
  const click = (name, root = page) => root.getByRole('button', { name, exact: true }).first().click()
  const start = async (title, steps, text) => {
    const state = driver.setup(title, steps)
    await panel.getByRole('textbox', { name: '创作问题' }).fill(text)
    await click('发送', panel)
    return state
  }
  const done = async (state) => {
    await panel.getByText(state.title, { exact: true }).waitFor()
    assert.deepEqual(state.errors, [])
  }
  const fill = async (url, plate = false) =>
    page.evaluate(
      async ({ url, plate }) => {
        const c = document.createElement('canvas')
        c.width = 1536
        c.height = 1024
        if (url) {
          const src = new Image()
          src.src = url
          await src.decode()
          c.width = src.width
          c.height = src.height
        }
        const ctx = c.getContext('2d')
        ctx.fillStyle = plate ? '#ffffff' : '#155599'
        ctx.fillRect(0, 0, c.width, c.height)
        if (plate) {
          ctx.fillStyle = '#cc5120'
          ctx.fillRect(685, 310, 160, 400)
        }
        return c.toDataURL().split(',')[1]
      },
      { url, plate },
    )
  const jobs = []
  await page.route('**/__cg-demo/nb3/jobs', async (r) => {
    jobs.push(r.request().postDataJSON())
    await r.fulfill({ json: { jobId: 'scene' } })
  })
  await page.route('**/__cg-demo/nb3/jobs/scene', (r) =>
    r.fulfill({
      json: {
        status: 'done',
        candidates: [{ index: 0, status: 'ready', imageUrl: '/__cg-demo/nb3/image/scene' }],
      },
    }),
  )
  // Paint over everything returned by the provider. Only the local mask can protect the source.
  await page.route('**/__cg-demo/nb3/image/scene', async (r) => {
    const data = await fill(jobs.at(-1).baseImageDataUrl)
    await r.fulfill({ contentType: 'image/png', body: Buffer.from(data, 'base64') })
  })
  const photo = Buffer.from(await fill('', true), 'base64')
  const open = async (draft = '') => {
    await page
      .locator('.vf-start input[type=file]')
      .setInputFiles({ name: 'studio.png', mimeType: 'image/png', buffer: photo })
    if (draft) {
      await page.getByLabel('创作指令', { exact: true }).fill(draft)
      await click('问助手')
      await panel.getByRole('button', { name: '不用 Skill「摄影后期合成」' }).waitFor()
      assert.equal(await panel.getByRole('textbox', { name: '创作问题' }).innerText(), draft)
    } else await click('切换助手面板')
    await page.getByLabel('助手编辑权限').selectOption('auto')
  }
  const sample = (data) =>
    page.evaluate(async (url) => {
      const im = new Image()
      im.src = url
      await im.decode()
      const c = document.createElement('canvas')
      c.width = im.width
      c.height = im.height
      const ctx = c.getContext('2d')
      ctx.drawImage(im, 0, 0)
      return {
        size: [c.width, c.height],
        red: [0.04, 0.33, 0.5, 0.67, 0.95].map(
          (x) => ctx.getImageData(Math.round(x * c.width), c.height / 2, 1, 1).data[0],
        ),
      }
    }, data)
  const download = async () => {
    const waiting = page.waitForEvent('download')
    await click('下载 PNG')
    const data = await readFile(await (await waiting).path())
    return sample('data:image/png;base64,' + data.toString('base64'))
  }
  const box = (left, right, operation = 'replace') =>
    write('select_region', {
      shape: 'rectangle',
      points: [
        [left, 0.25],
        [right, 0.75],
      ],
      operation,
    })
  const generate = write('make_candidate', {
    engine: 'nb3',
    prompt: '按现场光向合成金属效果',
    area: 'selection',
  })
  const apply = write('review_candidate', (ctx) => ({ target: ctx.image.candidate.id, action: 'apply' }))
  const approve = () => click('确认生成 1 张', panel)
  const receipt = panel.locator('.ca-strip figcaption')

  await open()
  const first = await start(
    '两处已生成并采用',
    [
      read,
      box(0.28, 0.38),
      box(0.62, 0.72, 'add'),
      read,
      generate,
      read,
      view('candidate'),
      apply,
      read,
      write('export_artwork'),
    ],
    '给漫展场照两侧各加一个特效，保留中间主体。采用并导出。',
  )
  await click('同意并发送')
  await receipt.nth(2).waitFor()
  assert.deepEqual(await receipt.allTextContents(), ['局部底图', '实际蒙版', '全图参考'])
  assert.equal(jobs.length, 0)
  assert.equal(first.image.maskRequired, true)
  assert.ok(first.frames[0].messages.some((s) => s.includes('漫展场照半合成') && s.includes('shape=protect')))
  await approve()
  const pixels = await download()
  await done(first)
  assert.deepEqual(pixels, { size: [1536, 1024], red: [255, 21, 204, 21, 255] })
  assert.equal(first.image.layers.length, 2)
  assert.equal(jobs.length, 1)
  assert.equal(jobs[0].structure3D, null)
  assert.deepEqual((await sample(jobs[0].overview.dataUrl)).size, [1024, 683])
  assert.ok((await sample(jobs[0].baseImageDataUrl)).size[0] < 1024)
  assert.equal(
    first.images.reduce((a, b) => a + b),
    1,
  )

  await page.reload()
  await open('帮我保留原片中的物件')
  await click('不用 Skill「摄影后期合成」', panel)
  const bad = await start(
    '需要有效蒙版',
    [
      read,
      write('make_candidate', { engine: 'nb3', area: 'full', prompt: '修改背景' }),
      read,
      write('select_region', {
        shape: 'rectangle',
        points: [
          [0, 0],
          [1, 1],
        ],
      }),
      generate,
    ],
    '检查没有蒙版和全选时会发生什么。',
  )
  await click('同意并发送')
  await panel.getByText(bad.title, { exact: true }).waitFor()
  assert.ok(!bad.frames[0].messages.some((s) => s.includes('只为必要的步骤付出时间')))
  assert.ok(
    bad.errors.some((e) => e.message.includes('场照默认保护原片')),
    JSON.stringify(bad.errors),
  )
  assert.ok(
    bad.errors.some((e) => e.message.includes('没有保护任何像素')),
    JSON.stringify(bad.errors),
  )
  assert.equal(jobs.length, 1)
  const second = await start(
    '保护主体后采用',
    [
      read,
      () =>
        tool('ask_artist', { question: '如何保留中间的物件？', options: ['请帮我画保护范围', '我自己画'] }),
      read,
      box(0.42, 0.58),
      write('select_region', { shape: 'protect' }),
      read,
      generate,
      read,
      apply,
      read,
      write('export_artwork'),
    ],
    '要改整个背景，保留中间物件。确认范围后生成、采用并导出。',
  )
  await click('请帮我画保护范围', panel)
  await receipt.nth(1).waitFor()
  assert.ok(second.frames[0].messages.some((s) => s.includes('只为必要的步骤付出时间')))
  assert.equal(second.image.protected, true)
  assert.deepEqual(await receipt.allTextContents(), ['底图', '实际蒙版'])
  assert.equal(jobs.length, 1)
  await approve()
  const background = await download()
  await done(second)
  assert.equal(jobs.length, 2)
  assert.equal(jobs[1].overview, undefined)
  assert.deepEqual((await sample(jobs[1].maskImageDataUrl)).red, [255, 255, 0, 255, 255])
  assert.deepEqual(background.red, [21, 21, 204, 21, 21])

  await page.reload()
  await open()
  await panel.locator('input[type=file]').first().setInputFiles([bottle, cone])
  await panel.locator('.ca-media button').nth(1).waitFor()
  const cube = (ctx) => ctx.scene.objects.find((o) => o.title === '构图方块').id
  const third = await start(
    '已保留机位与手绘区域',
    [
      (ctx) => tool('read_skill_resource', { skill_version_id: ctx.sid, path: 'references/plate.md' }),
      read,
      box(0.28, 0.38),
      box(0.62, 0.72, 'add'),
      read,
      threeD,
      read,
      write('match_camera', { roll: -4, focal: 50 }),
      read,
      write('add_geometry', { kind: 'ground', visible: false }),
      read,
      write('edit_light', (ctx) => ({ target: ctx.scene.emitting[0].id, color: '#ff8033', intensity: 3 })),
      write('bind_reference', (ctx) => ({ target: cube(ctx), reference: 'r1', view: '三视图' })),
      write('send_structure', (ctx) => ({ target: cube(ctx), lighting: true })),
      read,
      generate,
      read,
    ],
    '漫展场照半合成。用方块与第一份设定图，匹配机位和灯光，按两块选区准备生成。',
  )
  await click('同意并发送')
  await receipt.nth(6).waitFor({ timeout: 45000 })
  assert.ok(third.frames.some((f) => f.messages.some((s) => s.includes('需要空间约束时'))))
  assert.deepEqual(await receipt.allTextContents(), [
    '局部底图',
    '实际蒙版',
    '全图参考',
    '结构',
    '深度',
    '场景光影',
    '构图方块 1',
  ])
  assert.equal(third.image.structure.keptSelection, true)
  assert.equal(third.image.structure.lighting, true)
  assert.equal(third.image.transitionPx, 0)
  const imgs = await panel.locator('.ca-strip img').evaluateAll((els) => els.map((e) => e.src))
  assert.equal(imgs[1], jobs[0].maskImageDataUrl)
  for (const i of [1, 3, 4, 5]) assert.deepEqual((await sample(imgs[i])).size, (await sample(imgs[0])).size)
  assert.notEqual(imgs[3], imgs[5])
  assert.equal(jobs.length, 2)
  await click('跳过', panel)
  await done(third)
  assert.equal(jobs.length, 2)
  assert.deepEqual(errors, [])
})
