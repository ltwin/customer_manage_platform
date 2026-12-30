export async function skinPoint(page, key, wait = true) {
  if (wait)
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
  return page.evaluate(async (key) => {
    const { s, c, device, surface, w, h } = globalThis.probe38
    const { segmentEnd } = await import('/src/shootphoto/skinPick.ts')
    const rect = surface.current.getBoundingClientRect(),
      rig = s.view.rig
    rig.set(s.view.take.pose)
    const project = (p) => p.applyMatrix4(s.world(s.focus.id)).project(c)
    const base = rig.point(key)
    const tips = segmentEnd(key)
    const end = tips && rig.rig.mapping[tips] ? rig.point(tips) : base.clone().add({ x: 0, y: 0.12, z: 0 })
    const attempts = []
    for (const f of [0.5, 0.72, 0.3, 0.91, 0.1, 1.13]) {
      const p = project(base.clone().lerp(end, f))
      for (const [dx, dy] of [
        [0, 0],
        [12, 0],
        [-12, 0],
        [0, -12],
        [0, 12],
      ]) {
        const x = ((1 + p.x) * w) / 2 + dx,
          y = ((1 - p.y) * h) / 2 + dy
        const px = rect.left + x,
          py = rect.top + y
        const top = document.elementFromPoint(px, py)
        if (top !== surface.current) continue
        const pick = device.current.pick(c, { x: (2 * x) / w - 1, y: 1 - (2 * y) / h })
        attempts.push(pick?.part ?? '无')
        if (pick?.part === key && pick.id === s.focus.id) return [px, py]
      }
    }
    throw Error('未在变形网格表面命中 ' + key + ': ' + attempts.join(','))
  }, key)
}
export async function manipulate(h, key, delta, shift = false) {
  const p = await skinPoint(h.page, key)
  await h.page.mouse.move(...p)
  await h.ph.locator('.pv-skin[data-part="' + key + '"]').waitFor({ timeout: 3500 })
  await h.shot('hover-' + key)
  const moved = await h.drag(p, delta, { key: shift ? 'Shift' : undefined, tag: key, steps: 8 })
  console.log(key, p.map(Math.round), moved.past)
  return moved
}
