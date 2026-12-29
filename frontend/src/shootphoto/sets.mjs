import { Quaternion, Vector3 } from 'three'
export function venueGeometry(place) {
  const objects = [],
    markers = []
  function add(kind, name, position, properties = {}, rotation = [0, 0, 0, 1]) {
    const order = objects.length + 1
    objects.push({
      id: '%object' + order + '%',
      kind,
      name,
      order,
      locked: false,
      visible: true,
      parent_id: null,
      transform: { position, rotation, scale: [1, 1, 1] },
      ...properties,
    })
    return objects[order - 1]
  }
  const box = (name, x, y, z, width, height, depth) =>
    add('primitive', name, [x, y, z], { primitive: { builtin: 'box@1', params: { width, height, depth } } })
  const column = (x, z) =>
    add('primitive', '承重柱', [x, 0, z], {
      primitive: { builtin: 'cylinder@1', params: { height: 7, radius_top: 0.48, radius_bottom: 0.48 } },
    })
  if (place === 'glass') {
    for (const x of [-3.3, -1.1, 1.1, 3.3, 5.5, 7.7, 9.9]) box('幕墙竖梃', x, 0, -4.5, 0.095, 6, 0.15)
    for (const y of [0.12, 4.15, 5.5]) box('幕墙横梁', 3.3, y, -4.5, 13.3, 0.11, 0.16)
    for (const z of [-3, -1, 1, 3, 5]) box('侧窗竖梃', -3.3, 0, z, 0.14, 6, 0.085)
    for (const y of [0, 4.15, 5.5]) box('窗沿', -3.3, y, 0.5, 0.19, 0.14, 10)
    for (const z of [4, 0, -3.6]) column(3.65, z)
    box('窗台', 3.3, 0, -4.5, 13.3, 0.22, 0.32)
  } else if (place === 'hall') {
    for (const z of [3, -1, -5, -9, -13]) {
      for (const x of [-2.65, 2.65]) column(x, z)
      box('顶梁', 0, 5, z, 12, 0.45, 0.65)
    }
    for (const x of [-4.4, 4.4]) box('展厅侧墙', x, 0, -4, 0.3, 5, 22)
  } else {
    for (const x of [-1, 1]) {
      for (const z of [3, -0.8, -4.6, -8.4, -12.2]) {
        box('展位背板', 5 * x, 0, z, 0.12, 3.2, 3.72)
        box('展位隔墙', 3.75 * x, 0, z - 1.82, 2.55, 3, 0.1)
        box('展位楣板', 2.42 * x, 2.6, z, 0.15, 0.55, 3.7)
        box('展示台', 2.98 * x, 0, z - 0.6, 1.05, 0.92, 1.85)
      }
    }
    box('跨廊指示牌', 0, 2.8, -6.7, 4.7, 0.9, 0.16)
  }
  return { objects, markers, add }
}

export const studioSizes = { studio_small: [4, 4, 4], studio_medium: [6, 5, 4], studio_large: [8, 6, 5] }

export function cyclorama(box, cyc) {
  const [w, d, h] = cyc
  const z = -d / 2,
    r = 0.42
  box('背景墙', [0, r, z - 0.025], w, h - r, 0.05)
  // Tangent strips describe the curved wall/floor transition. Object
  // origins are at the bottom of each editable strip.
  for (let i = 0; i < 12; i++) {
    const a = (i * Math.PI) / 24,
      b = a + Math.PI / 24
    const y = r * (1 - Math.cos(a)),
      depth = z + r * (1 - Math.sin(a))
    const rot = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), (a + b) / 2 - Math.PI / 2)
    box('弧面 ' + (i + 1), [0, y, depth], w, 2 * r * Math.sin((b - a) / 2) + 0.001, 0.019, rot.toArray())
  }
  for (const x of [-1, 1]) box((x < 0 ? '左' : '右') + '侧墙', [x * (w / 2 + 0.025), 0, 0], 0.05, h, d)
}
