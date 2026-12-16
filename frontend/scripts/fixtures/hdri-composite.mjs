// Same-camera alpha check in the production shot host. This procedural
// equipment case exercises all four material slots, not the measured L0 prop.
export async function composite(outdoor) {
  const { T, openShooter, savePlate } = window
  const width = 3840,
    height = 2160
  const camera = new T.PerspectiveCamera(31, width / height, 0.01, 30)
  camera.up.set(0, 0, 1)
  camera.position.set(0.67, -1.48, 0.76)
  camera.lookAt(0, 0, 0.19)
  const framing = {
    width,
    height,
    fov: camera.fov,
    near: camera.near,
    far: camera.far,
    position: camera.position.toArray(),
    quaternion: camera.quaternion.toArray(),
  }
  const scene = {
    objects: [],
    environment: { sky: { kind: 'hdri', hdri: outdoor, rotation_deg: 55 }, ambient: { color: '#ffffff', intensity: 0 }, fog: null },
    render: {
      mode: 'lit',
      engine: 'workbench',
      resolution: '4k',
      transparent_background: false,
      exposure_ev: 0,
      exposure_mode: 'ambient',
      exposure_compensation: 0,
      exposure_ev100: 12,
    },
  }
  const metal = 'brushed_aluminium@1',
    shell = 'powder_coated_steel@1',
    plastic = 'black_engineering_plastic@1',
    rubber = 'black_grip_rubber@1'
  function box(preset, x, y, z, w, h, d) {
    const order = scene.objects.length
    scene.objects.push({
      id: 'sobj_' + String(order + 1).padStart(21, '0'),
      name: 'case ' + order,
      order,
      kind: 'primitive',
      parent_id: null,
      visible: true,
      locked: false,
      transform: { position: [x, y - h / 2, z], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
      primitive: { builtin: 'box@1', params: { width: w, height: h, depth: d } },
      material_slots: { main: { preset, params: {} } },
    })
  }
  box(shell, 0, 0.205, 0, 0.78, 0.36, 0.46)
  for (const y of [0.035, 0.276, 0.303, 0.38]) box(metal, 0, y, 0, 0.795, 0.021, 0.475)
  box(rubber, 0, 0.2895, 0, 0.79, 0.01, 0.47)
  for (const side of [-1, 1]) {
    for (const end of [-1, 1]) {
      box(metal, side * 0.38, 0.186, end * 0.222, 0.035, 0.29, 0.031)
      for (const y of [0.039, 0.363]) box(plastic, side * 0.37, y, end * 0.213, 0.071, 0.069, 0.066)
      box(rubber, side * 0.335, 0.013, end * 0.18, 0.088, 0.026, 0.072)
    }
    box(metal, side * 0.241, 0.263, 0.249, 0.085, 0.123, 0.023)
    box(plastic, side * 0.241, 0.25, 0.266, 0.064, 0.084, 0.017)
    box(metal, side * 0.241, 0.233, 0.279, 0.046, 0.018, 0.015)
    box(plastic, side * 0.11, 0.213, 0.26, 0.046, 0.059, 0.067)
    box(metal, side * 0.11, 0.21, 0.306, 0.034, 0.032, 0.065)
  }
  box(rubber, 0, 0.211, 0.335, 0.256, 0.039, 0.039)
  const shooter = await openShooter(scene, {}, 'lit')
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  const pixels = () => ctx.getImageData(0, 0, width, height).data
  const draw = async (transparent) => {
    const blob = await shooter.shoot(framing, { kind: 'lit', use: 'export', type: 'image/png', transparent })
    await shooter.confirm()
    const image = await createImageBitmap(blob)
    if (image.width !== width || image.height !== height) throw Error('4K export resized')
    return image
  }
  try {
    const visible = await draw(false)
    ctx.drawImage(visible, 0, 0)
    const reference = pixels()
    visible.close()
    const cutout = await draw(true)
    ctx.clearRect(0, 0, width, height)
    ctx.drawImage(cutout, 0, 0)
    await savePlate('transparent.png', canvas.toDataURL())
    const alpha = pixels()
    let empty = 0,
      solid = 0,
      edge = 0,
      delta = 0
    for (let i = 0; i < alpha.length; i += 4) {
      const a = alpha[i + 3]
      if (a === 0) empty++
      else if (a === 255) {
        solid++
        for (let c = 0; c < 3; c++) delta += Math.abs(alpha[i + c] - reference[i + c])
      } else edge++
    }
    await shooter.setScene({ ...scene, objects: [] })
    const photo = await draw(false)
    const montage = document.createElement('canvas')
    montage.width = 1920
    montage.height = 1080
    const grid = montage.getContext('2d')
    let n = 0,
      skyMismatch = 0,
      edgeError = 0
    for (const [label, background] of Object.entries({ black: '#000', white: '#fff', gray: '#808080', outdoor: photo })) {
      if (background === photo) ctx.drawImage(photo, 0, 0)
      else {
        ctx.fillStyle = background
        ctx.fillRect(0, 0, width, height)
      }
      const base = pixels()
      ctx.drawImage(cutout, 0, 0)
      const result = pixels()
      for (let i = 0; i < result.length; i += 4) {
        const a = alpha[i + 3]
        for (let c = 0; c < 3; c++) {
          if (a === 0 && result[i + c] !== base[i + c]) skyMismatch++
          if (a > 0 && a < 255)
            edgeError = Math.max(edgeError, Math.abs(result[i + c] - (alpha[i + c] * a + base[i + c] * (255 - a)) / 255))
        }
      }
      grid.drawImage(canvas, (n % 2) * 960, Math.floor(n / 2) * 540, 960, 540)
      n++
      await savePlate(label + '.png', canvas.toDataURL())
    }
    await savePlate('comparison.jpg', montage.toDataURL('image/jpeg', 0.95))
    photo.close()
    cutout.close()
    return { empty, solid, edge, skyMismatch, edgeError, solidMeanError: delta / (3 * solid) }
  } finally {
    shooter.close()
  }
}
