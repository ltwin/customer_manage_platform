// Switch the live material channels in an isolated project. No paid generation.
import { studio, write } from './shoot38-studio.mjs'
import assert from 'node:assert/strict'
assert.equal(process.env.EXPO_DEMO, 'v39')
await studio('V39-材质按需启用', async ({ open, page, ph, shot, ready, writes }) => {
  const faults = []
  page.on('console', (m) => {
    if (
      /validation error|destroyed (texture|buffer)|invalid (texture|buffer|render)|uncaught error|device lost|GPUValidationError|pipeline.*failed/i.test(
        m.text(),
      )
    )
      faults.push(m.text().slice(0, 128))
  })
  await open(false)
  const before = writes.length
  await page.evaluate(async () => {
    const dep = performance
      .getEntriesByType('resource')
      .find((t) => t.name.includes('/creative-scene/render/sceneRenderer.ts')).name
    const { SceneRenderer } = await import(dep)
    const p = SceneRenderer.prototype,
      r = p.render
    window.live39 = {}
    p.render = function (c, f) {
      const ok = r.call(this, c, f)
      if (ok && f.engine === 'realtime_gi' && f.quality === 'interactive') {
        const role = this.monitorView ? 'film' : 'stage'
        live39[role] = {
          key: this.built?.key,
          version: this.trace().materialVersion,
          probes: this.probeStats?.serial,
          full: this.probeStats?.drawn,
          waiting: this.trace().maps.pending,
          cutout: this.trace().tables.cutout,
          textured: this.trace().slots.some((s) => s.material.preset === 'wood_floor@1'),
          time: performance.now(),
        }
      }
      return ok
    }
  })
  await ph.getByRole('combobox', { name: '显示模式' }).click()
  await page.getByRole('option', { name: /^实时 GI/ }).click()
  const evidence = []
  const verify = async (name, expect) => {
    await page.waitForFunction(
      (expected) =>
        ['stage', 'film'].every((k) => {
          const p = window.live39[k]
          return (
            p?.full &&
            p.key.includes('+plain') === expected[0] &&
            p.key.includes('+uniform') === expected[1] &&
            p.time >= (window.after39 || 0)
          )
        }),
      expect,
      { timeout: 35000 },
    )
    await ready()
    const state = await page.evaluate(() => window.live39)
    evidence.push({ name, ...state })
    write('render', evidence)
    console.log(name, JSON.stringify(state))
    assert.equal(state.stage.version, state.film.version)
    const cutout = ['neutral', 'paint'].includes(name) ? 'none' : name === 'mappedClip' ? 'texture' : 'constant'
    assert.equal(state.film.cutout, cutout)
    assert.equal(state.stage.cutout, cutout)
    assert.notEqual(state.stage.probes, state.film.probes)
    await shot(name)
  }
  const change = async (preset, params = {}) => {
    await page.evaluate(
      ([preset, params]) => {
        const { s } = window.probe38
        window.after39 = performance.now()
        const body = { preset, params }
        if ('opacity' in params) Object.assign(body, { alpha_mode: 'clip', alpha_cutoff: 0.5 })
        const actor = s.focus.id
        s.set({ ...s.edit, surfaces: { [actor]: { body } } })
      },
      [preset, params],
    )
    await page.waitForFunction((preset) => {
      const { s } = window.probe38
      return s.scene.objects.find((o) => o.id === s.focus.id)?.material_slots?.body?.preset === preset
    }, preset)
  }
  try {
    // Exposure display toggles force a fresh sample without changing the shot.
    await ph
      .getByRole('button', { name: /直方图/ })
      .first()
      .click()
    await verify('neutral', [true, true])
    await change('paint@1', { color: '#f04c29', roughness: 0.25 })
    await verify('paint', [true, false])
    await change('principled@1', { opacity: 0.1, color: '#fe1212' })
    await verify('clip', [false, false])
    // A finish is a non-keyframeable preview. Restore it through the
    // preview channel. Global undo here would remove the initial studio.
    await change('wood_floor@1')
    await page.waitForFunction(
      () => Object.values(window.live39).every((s) => s.textured && !s.waiting),
      null,
      { timeout: 30000 },
    )
    await verify('texture', [false, false])
    await change('paint@1', { color: '#f04c29', roughness: 0.25 })
    await verify('revert', [false, false])
    await change('wood_floor@1', { opacity: 0.95 })
    await verify('mappedClip', [false, false])
    assert.equal(writes.length, before)
    assert.deepEqual(faults, [])
  } finally {
    console.log('最后绘制', JSON.stringify(await page.evaluate(() => live39)), faults.slice(0, 3))
  }
})
