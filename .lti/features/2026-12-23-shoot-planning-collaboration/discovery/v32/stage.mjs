// 独立研究场景。单位米，+Z 面向默认相机。人台仅用于投影、层次与剪影。
export function makeStage(T) {
  const V = (...a) => new T.Vector3(...a),
    rad = T.MathUtils.degToRad,
    up = V(0, 1, 0)
  const renderer = new T.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true })
  const canvas = renderer.domElement
  const base = {
    pose: 'leap',
    ratio: '21:9',
    lens: 28,
    d: 4.35,
    pitch: 15,
    roll: -10,
    yaw: 0,
    aim: 1.17,
    shift: 0,
    dx: 0,
    dy: 0,
    place: 'bridge',
    air: true,
    front: true,
    detail: true,
    light: 'mist',
    hair: true,
    prop: true,
    ears: true,
  }
  const geos = [new T.SphereGeometry(1, 18, 14), new T.BoxGeometry(1, 1, 1)]
  return function frame(input) {
    const opt = { ...base, ...input }
    const {
      pose,
      ratio,
      lens,
      d,
      pitch,
      roll,
      yaw,
      aim,
      shift,
      dx,
      dy,
      place,
      air,
      front,
      detail,
      light,
      hair,
      prop,
      ears,
    } = opt
    const [w, h] = ratio.split(':').map(Number),
      a = w / h
    const screenH = a >= 1 ? Math.min(24, 36 / a) : Math.min(36, 24 / a)
    const cam = new T.PerspectiveCamera((2 * Math.atan(screenH / (2 * lens)) * 180) / Math.PI, a, 0.03, 95)
    const pivot = V(0, aim, 0),
      ray = V(0, 0, 1)
        .applyAxisAngle(V(1, 0, 0), rad(pitch))
        .applyAxisAngle(up, rad(yaw))
    cam.position.copy(pivot).addScaledVector(ray, d)
    cam.lookAt(pivot)
    cam.rotateZ(rad(roll))
    cam.translateX(dx)
    cam.position.y += dy
    cam.rotateX(rad(opt.nod || 0))
    cam.setViewOffset(a * 1000, 1000, shift * a * 1000, 0, a * 1000, 1000)
    cam.updateMatrixWorld()
    const dark = ['night', 'spot', 'blade'].includes(light),
      sky = dark ? 0x18273f : light === 'sun' ? 0xf6d1ab : light === 'mid' ? 0x8290a3 : 0xd8edf2
    const scene = new T.Scene()
    scene.background = new T.Color(sky)
    if (air) scene.fog = new T.FogExp2(sky, dark ? 0.065 : 0.075)
    const body = new T.Group()
    scene.add(body)
    const mats = new Map(),
      extra = []
    function mesh(g, c, p, parent = body) {
      if (!mats.has(c))
        mats.set(
          c,
          typeof c === 'string'
            ? new T.MeshBasicMaterial({ color: c })
            : new T.MeshStandardMaterial({ color: c, roughness: 0.74, side: T.DoubleSide }),
        )
      const m = new T.Mesh(g, mats.get(c))
      m.position.copy(p)
      parent.add(m)
      return m
    }
    function ell(p, r, c, parent) {
      const m = mesh(geos[0], c, p, parent)
      m.scale.set(...r)
      return m
    }
    function box(p, r, c, parent = scene) {
      const m = mesh(geos[1], c, p, parent)
      m.scale.set(...r)
      return m
    }
    function rod(p, q, r, s, c, parent = body) {
      const v = q.clone().sub(p),
        g = new T.CylinderGeometry(s, r, v.length(), 12)
      extra.push(g)
      const m = mesh(g, c, p.clone().lerp(q, 0.5), parent)
      m.quaternion.setFromUnitVectors(up, v.normalize())
      return m
    }
    function strip(pts, width, c) {
      const path = new T.CatmullRomCurve3(pts),
        pos = [],
        indices = []
      for (let i = 0; i <= 30; i++) {
        const t = i / 30,
          p = path.getPoint(t),
          wing = V(0, Math.sin(4 * t + 0.7), Math.cos(4 * t + 0.7)).multiplyScalar(width * (1 - t * t))
        pos.push(...p.clone().add(wing).toArray(), ...p.clone().sub(wing).toArray())
        const j = i * 2
        if (i) indices.push(j - 2, j - 1, j, j - 1, j + 1, j)
      }
      const g = new T.BufferGeometry()
      extra.push(g)
      g.setAttribute('position', new T.Float32BufferAttribute(pos, 3))
      g.setIndex(indices)
      g.computeVertexNormals()
      mesh(g, c, V())
    }
    const ink = 0x192840,
      boot = 0x162031,
      coat = 0x365273,
      snow = 0xe3e1d4,
      red = 0xe53438,
      skin = 0xdbb49a,
      brass = 0xf5b873
    const raise = pose === 'signal',
      release = pose === 'lower'
    const jump = pose === 'leap',
      crouch = pose === 'load',
      still = pose === 'idle',
      stop = pose === 'stop',
      dance = pose === 'dance'
    const hip = jump ? V(-0.04, 1.09, 0) : crouch ? V(-0.08, 0.63, 0) : V(still ? 0 : -0.07, 0.89, 0)
    const neck = hip
      .clone()
      .add(
        jump
          ? V(0.28, 0.4, 0.11)
          : crouch
            ? V(0.28, 0.37, 0.12)
            : still
              ? V(0, 0.49, 0)
              : V(0.09, 0.48, 0.01),
      )
    const head = neck.clone().add(jump ? V(0.08, 0.135, 0.075) : V(0.012, 0.14, 0.03))
    const add = (p, ...q) => p.clone().add(V(...q))
    const tilt = jump ? -0.5 : crouch ? -0.52 : still ? 0 : -0.135
    ell(hip, [0.173, 0.133, 0.117], ink).rotation.z = tilt
    rod(hip, neck, 0.134, 0.145, coat)
    const chest = hip.clone().lerp(neck, 0.77)
    ell(chest, [0.188, 0.17, 0.126], snow).rotation.z = tilt
    rod(hip, hip.clone().lerp(neck, 0.14), 0.16, 0.15, boot)
    rod(neck, head, 0.067, 0.061, skin)
    ell(head, [0.104, 0.135, 0.115], skin)
    const face = add(head, jump ? 0.047 : 0.016, -0.012, 0.104)
    for (const k of [-1, 1]) {
      const eye = add(head, (jump ? 0.042 : 0.013) + k * 0.036, -0.004, 0.108 - (jump ? 0.016 : 0.004) * k)
      ell(eye, [0.012, 0.011, 0.007], boot)
      ell(add(eye, 0.002, 0.005, 0.005), [0.004, 0.004, 0.003], snow)
    }
    ell(add(face, 0, -0.044, -0.001), [0.017, 0.003, 0.007], red)
    ell(add(head, -0.012, 0.042, -0.022), [0.123, 0.131, 0.126], ink)
    if (ears)
      for (const k of [-1, 1]) {
        const p = add(head, 0.056 * k, 0.13, -0.025),
          q = add(p, k * 0.06 - (jump ? 0.165 : 0.04), jump ? 0.23 : 0.265, -0.045)
        rod(p, q, 0.042, 0.009, ink)
        rod(add(p, 0, 0, 0.036), add(q, 0, -0.02, 0.013), 0.018, 0.003, brass)
      }
    ell(neck, [0.15, 0.067, 0.138], red).rotation.z = tilt
    if (hair) {
      const wind = jump && opt.wind,
        tail = jump ? 1.28 : crouch ? 0.88 : 0.57
      for (let i = 0; i < 5; i++) {
        const start = i < 2 ? neck : head,
          t = tail * (1 + i * 0.095)
        strip(
          [
            start,
            add(start, -0.22, -0.05, -0.18),
            add(start, -t * 0.52, (jump ? 0.01 : -0.28) + i * 0.032, -0.26),
            add(start, -t * 0.79, (jump ? 0.17 : -0.52) + 0.04 * i, -0.36),
            add(start, -t, (jump ? -0.02 : -0.64) + 0.076 * i, -0.27),
          ],
          i === 0 ? 0.064 : 0.039,
          i < 2 ? red : ink,
        )
      }
      for (let i = 0; i < 4; i++)
        strip(
          [
            add(hip, 0, 0.03, -0.08),
            add(hip, -0.18, -0.16, -0.2),
            add(hip, -tail * 0.58, (wind ? -0.092 : -0.34) + 0.052 * i, -0.29),
            add(hip, -tail * (0.75 + 0.08 * i), (wind ? -0.07 : -0.52) + i * 0.087, -0.17),
          ],
          0.112,
          i === 3 ? coat : ink,
        )
    }
    const feet = [],
      palms = []
    for (const k of [-1, 1]) {
      const right = k === 1,
        pelvis = add(hip, 0.1 * k, still ? 0 : 0.035 * k, 0.025 * k)
      const [knee, ankle] = jump
        ? right
          ? [V(0.46, 1.01, 0.24), V(0.28, 0.64, 0.13)]
          : [V(-0.5, 0.78, -0.07), V(-0.91, 0.87, -0.13)]
        : crouch
          ? right
            ? [V(0.45, 0.5, 0.23), V(0.5, 0.115, 0.16)]
            : [V(-0.49, 0.38, -0.12), V(-0.82, 0.115, -0.23)]
          : dance && right
            ? [V(0.18, 0.54, 0.23), V(0.29, 0.63, -0.17)]
            : still
              ? [V(0.107 * k, 0.51, 0), V(0.107 * k, 0.115, 0)]
              : right
                ? [V(0.21, 0.52, 0.12), V(0.33, 0.115, 0.21)]
                : [V(-0.166, 0.5, -0.02), V(-0.195, 0.115, -0.06)]
      rod(pelvis, knee, 0.104, 0.068, ink)
      ell(knee, [0.073, 0.073, 0.074], coat)
      rod(knee, ankle, 0.082, 0.042, boot)
      rod(knee, knee.clone().lerp(ankle, 0.103), 0.082, 0.083, brass)
      const toe = add(ankle, jump ? (right ? 0.07 : -0.13) : 0.047 * k, jump ? -0.12 : -0.068, 0.126)
      rod(ankle, toe, 0.059, 0.04, boot)
      ell(toe, [0.057, 0.048, 0.071], boot)
      feet.push(toe)
      const shoulder = add(
        chest,
        0.171 * k,
        (still ? 0 : jump ? 0.05 : -0.039) * k,
        (jump ? 0.065 : -0.038) * k,
      )
      const [elbow, hand] =
        raise && !right
          ? [add(shoulder, 0.016, -0.09, 0.26), add(shoulder, 0.124, 0.005, 0.53)]
          : release && !right
            ? [add(shoulder, -0.053, -0.25, 0.014), add(shoulder, -0.038, -0.48, 0.158)]
            : jump
              ? right
                ? [V(0.61, 1.38, 0.38), V(0.86, 1.52, 0.49)]
                : [V(-0.225, 1.21, 0.11), V(-0.45, 1.32, 0.2)]
              : crouch
                ? right
                  ? [V(0.57, 0.9, 0.23), V(0.74, 0.68, 0.28)]
                  : [V(-0.27, 0.84, 0.09), V(-0.39, 0.6, 0.19)]
                : still
                  ? [add(shoulder, 0.026 * k, -0.27, 0), add(shoulder, 0.03 * k, -0.54, 0.04)]
                  : dance
                    ? right
                      ? [add(shoulder, 0.17, 0.212, 0.02), add(shoulder, 0.23, 0.46, 0.085)]
                      : [add(shoulder, -0.219, -0.14, 0.064), add(shoulder, -0.473, -0.065, 0.13)]
                    : stop && right
                      ? [add(shoulder, 0.062, -0.035, 0.26), add(shoulder, 0.107, 0.065, 0.51)]
                      : right
                        ? [add(shoulder, 0.19, -0.2, -0.03), add(hip, 0.165, 0.12, 0.132)]
                        : [add(shoulder, -0.075, -0.23, 0.081), add(hip, -0.315, 0.042, 0.213)]
      rod(shoulder, elbow, 0.082, 0.059, snow)
      ell(shoulder, [0.09, 0.086, 0.086], coat)
      ell(elbow, [0.063, 0.064, 0.063], ink)
      rod(elbow, hand, 0.068, 0.038, coat)
      rod(hand.clone().lerp(elbow, 0.15), hand, 0.049, 0.047, brass)
      ell(hand, [0.048, 0.06, 0.044], boot)
      palms.push(hand)
      if ((raise && !right) || (stop && right) || dance || (jump && right)) {
        for (let n = -2; n <= 2; n++) {
          const v = jump
            ? V(0.11, n * 0.031, 0.018)
            : n === -2
              ? V(raise ? 0.09 : -0.09, 0.03, 0.01)
              : V(n * 0.029 - 0.005, 0.139 - Math.abs(n) * 0.013, 0.013)
          rod(add(hand, v.x * 0.33, v.y * 0.32, 0), hand.clone().add(v), 0.01, 0.007, boot)
        }
      }
      if (prop && !right) {
        const dir = (
          jump ? V(-1, -0.38, 0.075) : crouch ? V(-1, 0.51, 0) : V(-0.308, -0.855, 0.01)
        ).normalize()
        const tip = (t) => hand.clone().addScaledVector(dir, t)
        rod(tip(-0.14), tip(0.124), 0.016, 0.016, brass)
        rod(tip(0.09), tip(0.118), 0.09, 0.072, ink)
        rod(tip(0.12), tip(1.06), 0.038, 0.003, light === 'blade' ? '#ff4b39' : red)
        rod(add(tip(0.12), 0, 0.012, 0.028), tip(1.06), 0.008, 0.002, '#ff9a70')
        if (light === 'blade') {
          const l = new T.PointLight(0xff2417, 1.05, 1.25)
          l.position.copy(tip(0.31))
          scene.add(l)
        }
      }
    }
    // 前景、主体、远处大形分开，灯光不随相机移动。
    if (place !== 'void') {
      const metal = 0x34435b
      const hall = place === 'hall'
      if (hall || !jump) {
        box(V(0, -0.06, 0), [38, 0.12, 34], 0x677887)
        for (let j = -4; j <= 3; j++) box(V(j * 1.1, 0.001, 0), [0.014, 0.002, 14], metal)
        for (const toe of feet)
          if (toe.y < 0.2) ell(add(toe, -0.06, -toe.y + 0.001, -0.05), [0.145, 0.004, 0.24], 0x273449, scene)
      }
      for (let k of [-1, 1]) {
        for (let j = 0; j < 6; j++) {
          let x = k * (hall ? 1.46 : 2.55) + j * k * 0.58,
            z = -1.65 - 2.6 * j
          box(V(x, 1.9, z), [0.5, 9, 0.54], metal)
          box(V(x, 0.84, z), [0.612, 2.4, 0.615], 0x55647c)
          if (detail)
            for (let i = 0; i < 4; i++)
              box(
                V(x - 0.235 * k, 1.6 + i * 0.071, z + 0.277),
                [0.041, 0.034, 0.026],
                i === 0 ? '#ffb969' : ink,
              )
          if (hall) {
            if (j < 2) box(V(0, 3.7, z), [12, 0.13, 0.19], metal)
            for (let i = -1; i <= 1; i++) box(V(x + i * 0.2, 3.58, z), [0.072, 0.042, 0.21], '#fdf4dd')
            box(V(x - k * 0.27, 1.92, z), [0.044, 1.8, 0.1], dark ? '#9cb4dd' : '#fef5d6')
          }
        }
      }
      for (let i = -9; i <= 9; i++) {
        const h = 5.5 + 2.8 * Math.cos(i * 3.74)
        box(V(i * 1.6, h / 2 - 4, -13), [1.53, h, 1.7], 0x405265)
        if (detail)
          for (let n = 0; n < 6; n++)
            box(V(i * 1.6, h - 4 - n * 0.36, -12.138), [1.12, 0.023, 0.035], '#bdd4de')
      }
      if (!hall) {
        box(V(-3.5, 3.3, -1.4), [5.6, 0.26, 1.4], metal).rotation.z = -0.26
        if (front) {
          box(V(-2.1, 0.08, 0.79), [2.6, 0.32, 1.5], metal).rotation.z = -0.11
          box(V(2.58, 0.065, 0.71), [3, 0.3, 1.3], ink).rotation.z = 0.22
        }
        if (detail)
          for (let i = 0; i < 38; i++) {
            const x = (i % 2 ? -1 : 1) * (0.94 + Math.abs(Math.sin(i * 14.81)) * 2.36),
              s = 0.018 + (i % 7) * 0.021
            box(
              V(x, 0.02 + ((i * 37) % 47) * 0.06, Math.sin(7 * i) * 1.3),
              [s, 0.29 * s, s * 0.7],
              i % 4 ? metal : brass,
            ).rotation.z = i * 2
          }
      }
    }
    const daylight =
      light === 'mist' || light === 'sun' || light === 'mid' || light === 'warm' || light === 'cool'
    scene.add(new T.HemisphereLight(0xd7eeff, 0x9090af, daylight ? 1.45 : light === 'back' ? 0.125 : 0.24))
    function lit(pos, col, force) {
      const l = new T.DirectionalLight(col, force)
      l.position.set(...pos)
      scene.add(l)
    }
    if (light !== 'back' && light !== 'spot')
      lit(
        [-3, 4, 3],
        light === 'warm' ? 0xffbd83 : light === 'cool' ? 0x83bfff : light === 'night' ? 0x90caff : 0xfff1de,
        daylight ? 2.35 : 1.4,
      )
    if (light === 'spot') {
      const q = new T.SpotLight(0xffc486, 12, 9, 0.18, 0.94)
      q.position.set(-1.2, 2.36, 1.2)
      q.target.position.copy(neck)
      scene.add(q, q.target)
    }
    lit([2, 1.5, -3], light === 'sun' ? 0xffb859 : 0xb4e4ff, light === 'mid' ? 1 : 3.15)
    const width = Math.round(Math.min(1140, a * 890)),
      height = Math.round(width / a)
    renderer.setSize(width, height)
    let output = canvas
    const sy = screenH / (2 * lens)
    if (opt.fish) {
      // 透过立方体采样方向，等距投影 r = f * theta。中心比例不变。
      const cube = new T.WebGLCubeRenderTarget(1024)
      const eye = new T.CubeCamera(0.03, 95, cube)
      eye.position.copy(cam.position)
      eye.update(renderer, scene)
      const screen = new T.Scene()
      const material = new T.ShaderMaterial({
        uniforms: {
          env: { value: cube.texture },
          basis: { value: new T.Matrix3().setFromMatrix4(cam.matrixWorld) },
          extent: { value: new T.Vector2(a * sy, sy) },
        },
        vertexShader: 'varying vec2 xy;void main(){xy=position.xy;gl_Position=vec4(xy,0.,1.);}',
        fragmentShader: `varying vec2 xy;uniform samplerCube env;uniform mat3 basis;uniform vec2 extent;
        void main(){vec2 p=xy*extent;float t=length(p);vec3 ray=vec3(p*(sin(t)/max(t,.0001)),-cos(t));
        gl_FragColor=textureCube(env,basis*ray);
        #include <colorspace_fragment>
        }`,
      })
      const g = new T.PlaneGeometry(2, 2)
      screen.add(new T.Mesh(g, material))
      renderer.render(screen, new T.OrthographicCamera(-1, 1, 1, -1, 0, 1))
      extra.push(cube, material, g)
    } else if (opt.fstop) {
      // 有限孔径采样。各相机平行，光轴平移后在同一对焦面会合。
      output = document.createElement('canvas')
      output.width = width
      output.height = height
      const ctx = output.getContext('2d')
      for (let i = 0; i < 40; i++) {
        const phase = i * 2.399963,
          radius = (Math.sqrt((i + 0.5) / 40) * lens) / (2000 * opt.fstop)
        const x = radius * Math.cos(phase),
          y = radius * Math.sin(phase)
        const sample = cam.clone()
        sample.translateX(x)
        sample.translateY(y)
        const px = 1000 / (2 * sy * (opt.focus ?? d))
        sample.setViewOffset(1000 * a, 1000, shift * 1000 * a - x * px, y * px, 1000 * a, 1000)
        renderer.render(scene, sample)
        ctx.globalAlpha = 1 / (i + 1)
        ctx.drawImage(canvas, 0, 0)
      }
    } else renderer.render(scene, cam)
    const P = (v) => {
      const t = v.clone().project(cam)
      const distance = Math.hypot(t.x * a, t.y) * sy
      const scale = opt.fish && distance > 0 ? Math.atan(distance) / distance : 1
      return [t.x * scale * 0.5 + 0.5, 0.5 - t.y * scale * 0.5]
    }
    let top = 1,
      bottom = 1,
      left = 1,
      right = 1
    body.traverse((m) => {
      if (!m.isMesh) return
      const pts = m.geometry.attributes.position
      for (let i = 0; i < pts.count; i++) {
        const [x, y] = P(V().fromBufferAttribute(pts, i).applyMatrix4(m.matrixWorld))
        left = Math.min(x, left)
        right = Math.min(1 - x, right)
        top = Math.min(y, top)
        bottom = Math.min(1 - y, bottom)
      }
    })
    const result = {
      data: output.toDataURL('image/jpeg', 0.92),
      meta: {
        ...opt,
        top,
        bottom,
        left,
        right,
        head: P(head),
        palms: palms.map(P),
        feet: feet.map(P),
        height: cam.position.y,
      },
    }
    for (const m of [...mats.values(), ...extra]) m.dispose()
    return result
  }
}
