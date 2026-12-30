import assert from 'node:assert/strict'
export async function addBlocks({ page, until }, doc) {
  const names = await page.evaluate(async (doc) => {
    const { readScene, commandScene } = await import('/src/creative-scene/api.ts')
    const { newPrimitive } = await import('/src/creative-scene/editing.ts')
    const { currentAccount } = await import('/src/creative-canvas/editor/api.ts')
    const d = await readScene(doc)
    const block = (name, at, order) => ({
      ...newPrimitive('box@1', at, d.scene.objects),
      name: 'V38' + name,
      order,
      primitive: { builtin: 'box@1', params: { width: 0.35, height: 0.35, depth: 0.3 } },
    })
    const cube = block('方块', [-0.72, 0.61, 0], 81)
    const root = block('父组', [0.9, 0.5, 0], 82)
    root.kind = 'group'
    delete root.primitive
    root.transform.rotation = [0, Math.SQRT1_2, 0, Math.SQRT1_2]
    const leaf = block('子块', [0, 0.14, 0.13], 0)
    leaf.parent_id = root.id
    const objects = [cube, root, leaf]
    await commandScene(currentAccount(), doc, crypto.randomUUID(), new Date().toISOString(), {
      expected: { objects: d.unit_revs.objects },
      operations: [{ op: 'add_objects', objects }],
    })
    ;(await import('/src/creative-canvas/editor/canvasEvents.ts')).notifyCanvasInvalidate()
    return objects.map((o) => o.id)
  }, doc)
  await until(
    async () =>
      await page.evaluate(
        (ids) => ids.every((id) => globalThis.probe38.s.scene.objects.some((o) => o.id === id)),
        names,
      ),
    '搭建方块',
  )
  return names
}
export async function general(h) {
  const { page, click, ph, until } = h
  await click('通用模式')
  await ph.waitFor({ state: 'detached' })
  const el = page.locator('.cc-scene-viewport canvas').first()
  await el.waitFor()
  await until(() => page.evaluate(() => !!globalThis.edit38.handle.current?.captureViewLock()))
  const solid = page.locator('.cc-scene-editor').getByRole('button', { name: '白模', exact: true }).first()
  if (await solid.isVisible()) await solid.click()
  const b = await el.boundingBox()
  assert.ok(b)
  await page.mouse.move(b.x + b.width * 0.61, b.y + b.height * 0.47)
  await page.locator('.cc-scene-editor').first().focus()
  return b
}
export async function current(page, id) {
  return page.evaluate(async (id) => {
    const { shownObjects, ui, projected, session } = globalThis.edit38
    const { worldOf } = await import('/src/creative-scene/state/world.ts')
    return {
      world: worldOf(shownObjects)(id).toArray(),
      object: shownObjects.find((o) => o.id === id),
      revision: session.state.view.revision,
      sel: ui.getState().selection,
      past: projected.past.length,
      modal: ui.getState().modal,
    }
  }, id)
}
