// Editable scale models for composition and grip checks. +Y follows the prop, +Z faces camera.
export const params = {
  kind: {
    type: 'enum',
    default: '武士刀',
    label: '道具轮廓',
    options: ['武士刀', '大剑', '中世纪双手剑', '西洋刺剑', '大锤', '单手斧', '双手斧', '长棍', '双截棍'],
  },
  size: { type: 'number', default: 1, min: 0.4, max: 2, step: 0.01, label: '整体比例' },
  width: { type: 'number', default: 1, min: 0.5, max: 2, step: 0.05, label: '横向比例' },
}
export const mount = 'floor'
export const lib_version = 1

export default function build({ params, THREE, lib }) {
  const root = new THREE.Group()
  const body = lib.material('body', 'metal')
  const trim = lib.material('trim', 'brass')
  const wrap = lib.material('grip', 'leather')
  const add = (name, geometry, mat, x, y, z = 0) => {
    const mesh = new THREE.Mesh(geometry, mat)
    mesh.name = 'part:' + name
    mesh.position.set(x, y, z)
    root.add(mesh)
    return mesh
  }
  function mark(name, x, y, z = 0) {
    const a = new THREE.Object3D()
    a.name = 'anchor:' + name
    a.position.set(x, y, z)
    root.add(a)
  }
  const rod = (name, x, bottom, top, r, mat) =>
    add(name, new THREE.CylinderGeometry(r, r, top - bottom, 24), mat, x, (top + bottom) / 2)
  const profile = (name, points, depth, mat) => {
    const shape = new THREE.Shape(points.map(([x, y]) => new THREE.Vector2(x, y)))
    const mesh = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false })
    add(name, mesh, mat, 0, 0, -depth / 2)
  }
  const kind = params.kind
  if (kind === '双截棍') {
    for (const [i, x] of [-0.085, 0.085].entries()) {
      rod('handle' + i, x, 0, 0.32, 0.016, wrap)
      rod('cap' + i, x, 0.292, 0.335, 0.018, trim)
      mark(i ? 'support' : 'grip', x, 0.19)
    }
    const cord = new THREE.QuadraticBezierCurve3(
      new THREE.Vector3(-0.085, 0.33, 0),
      new THREE.Vector3(0, 0.45, 0),
      new THREE.Vector3(0.085, 0.33, 0),
    )
    add('cord', new THREE.TubeGeometry(cord, 18, 0.005, 8, false), body, 0, 0)
    mark('tip', 0, 0.39)
  } else if (kind === '长棍' || kind === '大锤' || kind.endsWith('斧')) {
    const staff = kind === '长棍',
      hammer = kind === '大锤',
      short = kind === '单手斧'
    const h = staff ? 1.8 : short ? 0.54 : 1.4
    rod('shaft', 0, 0, h, staff ? 0.017 : 0.021, wrap)
    rod('heel', 0, 0, 0.046, 0.024, trim)
    rod('collar', 0, h - 0.05, h, 0.025, trim)
    if (hammer) {
      add('block', new THREE.BoxGeometry(0.46, 0.25, 0.23), body, 0, h - 0.15)
      for (const [i, x] of [-0.22, 0.22].entries())
        add('cap' + i, new THREE.BoxGeometry(0.05, 0.27, 0.25), trim, x, h - 0.15)
    } else if (!staff) {
      const k = short ? 0.65 : 1
      const wing = [
        [-0.055, 0.06],
        [0.07, 0.06],
        [0.24, 0.15],
        [0.27, 0.03],
        [0.26, -0.1],
        [0.2, -0.22],
        [0.07, -0.06],
        [-0.055, -0.06],
      ]
      profile(
        'head',
        wing.map(([x, y]) => [k * x, h + k * (y - 0.16)]),
        k * 0.06,
        body,
      )
    }
    mark('grip', 0, staff ? 1.08 : short ? 0.15 : 0.69)
    if (!short) mark('support', 0, staff ? 0.65 : 0.17)
    mark('tip', 0, h)
  } else {
    const katana = kind === '武士刀',
      rapier = kind === '西洋刺剑',
      broad = kind === '大剑'
    const grip = katana ? 0.3 : rapier ? 0.19 : broad ? 0.42 : 0.36
    const h = katana ? 1.04 : rapier ? 1.13 : broad ? 1.68 : 1.52
    const w = katana ? 0.021 : rapier ? 0.009 : broad ? 0.127 : 0.036
    rod('hilt', 0, 0, grip, 0.018, wrap)
    rod('pommel', 0, 0, 0.043, 0.026, trim)
    if (katana) rod('guard', 0, grip - 0.01, grip + 0.01, 0.051, trim)
    else {
      const g = rapier ? 0.12 : broad ? 0.21 : 0.175
      profile(
        'guard',
        [
          [-g, grip - 0.04],
          [-g, grip],
          [0, grip + 0.035],
          [g, grip],
          [g, grip - 0.04],
          [0, grip - 0.012],
        ],
        0.04,
        trim,
      )
      if (rapier) add('bow', new THREE.TorusGeometry(0.074, 0.006, 8, 40), trim, 0.028, 0.123)
    }
    const blade = katana
      ? [
          [-w, grip],
          [w, grip],
          [w + 0.004, 0.61],
          [w + 0.024, 0.973],
          [0.02, h],
          [-0.016, 0.83],
          [-w, 0.61],
        ]
      : [
          [-w, grip],
          [w, grip],
          [w * 0.8, h - 0.19],
          [0, h],
          [-w * 0.8, h - 0.19],
        ]
    profile('blade', blade, broad ? 0.046 : rapier ? 0.009 : 0.018, body)
    mark('grip', 0, grip - 0.08)
    if (!rapier) mark('support', 0, 0.101)
    mark('tip', katana ? 0.02 : 0, h)
  }
  root.scale.set(params.size * params.width, params.size, params.size)
  return root
}
