import { rehearse, selectedTakes, directionTitle } from './shot-auditions.mjs'
// One solve for an entire set. Builds a native scene operation batch; no
// model, credentials, DB or serialized application history in this process.
import { readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { sceneChannelPaths } from '../src/creative-scene/timeline/channels.ts'
import { direct } from './direct-frame.mjs'
import { perform, check } from './shot-performance.mjs'
import { lastUsed, writeTakes } from './shot-tracks.mjs'
import { review } from './shot-review.mjs'
import { applyOps } from '../src/creative-scene/state/apply.ts'
import { evaluateChannelsAt } from '../src/creative-scene/timeline/evaluate.ts'
import { atFrame } from '../src/creative-scene/rig/relations.ts'
import { newMarkerID } from '../src/creative-scene/ids.ts'
import { propIDs, implementsList } from '../src/shootpose/props.ts'
import { worldOf } from '../src/creative-scene/state/world.ts'
import { Vector3 } from 'three'

const text = (v) => (typeof v === 'string' ? v.trim() : '')
const cameraFor = (scene, id) => scene.objects.find((o) => o.id === id && o.camera)
const studioActorFields = new Set([
  'id',
  'object_id',
  'model',
  'name',
  'at',
  'yaw',
  'pose_id',
  'pose',
  'mirror',
  'layers',
  'grip',
  'prop',
  'left_hand',
  'right_hand',
  'gaze',
  'joints',
  'offset',
  'support',
  'plant',
  'left_knee',
  'right_knee',
  'left_foot_yaw',
  'right_foot_yaw',
  'ik',
  'keep_reason',
  'balance',
])
const actorOf = (o) => ['body_female@1', 'body_male@1'].includes(o.model?.builtin)
const asLink = (o, frame) => atFrame(o?.bone_links, frame)
function title(s) {
  check(text(s.name) && s.name.length <= 48, '每一镜需要简短的 name')
  return s.name.trim()
}
function notes(s) {
  return { intent: text(s.intent).slice(0, 220), adaptation: text(s.adaptation).slice(0, 220) }
}
function requireIntent(s) {
  check(
    text(s.intent) && text(s.adaptation),
    '请为人物镜写 intent（这一刻的动作动机）和 adaptation（按角色与实物做了哪些调整）',
  )
}
function lightingState(state, operations, report) {
  const e = operations.find((op) => op.op === 'set_environment')?.environment
  const render = operations.find((op) => op.op === 'set_render')?.render
  if (!e || !render) return state
  const environment = { ...state.environment, ambient: e.ambient }
  if (environment.sky.kind === 'color') environment.sky = e.sky
  else report.warnings.push('当前天空由全场共享。已保留原天空，仅调整环境光、灯与曝光。')
  return { ...state, environment, render: { ...state.render, exposure_ev: render.exposure_ev } }
}
function measureCamera(o, scene) {
  const mat = worldOf(scene.objects)(o.id)
  const at = new Vector3().setFromMatrixPosition(mat)
  return {
    at: at.toArray(),
    to: at
      .clone()
      .add(new Vector3(0, 0, -1).transformDirection(mat))
      .toArray(),
    mm: o.camera.focal_mm,
    aspect: o.camera.aspect,
  }
}
function newLamps(values, objects, slots) {
  // Width and height are fixed light properties. Different softboxes
  // occupy different slots. Visibility is keyed, not shared across cuts.
  for (const [i, o] of objects.filter((o) => o.light).entries()) {
    const k = [i, o.light.type, o.light.width, o.light.height].join('/')
    const id = slots.get(k) ?? o.id
    slots.set(k, id)
    values.set(id, { ...o, id })
  }
}
function group(roles, s, index, design, world, frame, slots, fixed) {
  check(!s.place && !s.blocks && !s.cast, '同组场地和人物定义放在顶层')
  check(Array.isArray(s.actors) && s.camera, '请为每镜给出 actors 和 camera')
  if (s.actors.length) requireIntent(s)
  const seen = new Set()
  const cast = s.actors.map((p) => {
    const id = p.id ?? (roles.size === 1 ? [...roles.keys()][0] : undefined)
    const role = roles.get(id)
    check(role && !seen.has(id), '每镜按 cast 的稳定 id 引用人物，每人每镜只能出现一次')
    seen.add(id)
    check(!p.model || p.model === role.model, '同一角色不可更换素体')
    check(!p.initial_pose, '请用 pose_id、layers、joints 或 IK 表达动作')
    const grip = p.grip ?? p.prop
    check(!grip || role.prop, '先在 cast 中声明已确认的实物道具')
    if (grip) {
      check(
        !grip.kind || grip.kind === role.prop.kind,
        '握法改变不能换武器，请沿用已确认的 ' + role.prop.kind,
      )
      check(
        grip.length_m == null && (grip.size == null || grip.size === (role.prop.size ?? 1)),
        '同一实物不能逐镜改变尺寸',
      )
    }
    const prop = role.prop && p.grip !== null && p.prop !== null ? { ...role.prop, ...grip } : undefined
    return { ...p, id, name: role.name, model: role.model, prop }
  })
  const input = {
    name: title(s),
    actors: cast,
    camera: s.camera,
    limits: design.limits,
    light: s.light,
    place: index === 0 && design.place !== 'existing' ? design.place : 'empty',
    blocks: index === 0 ? design.blocks : undefined,
  }
  const { operations, report } = direct({ design: input, performance: perform })
  const objects = operations[0].objects
  const values = new Map()
  const remap = new Map()
  for (const [i, a] of report.actors.entries()) {
    const role = roles.get(cast[i].id)
    role.actor ??= a.object_id
    const obj = objects.find((o) => o.id === a.object_id)
    remap.set(a.object_id, role)
    a.object_id = role.actor
    a.cast_id = role.id
    values.set(role.actor, { ...obj, id: role.actor })
  }
  for (const o of objects) {
    if (o.light || remap.has(o.id)) continue
    const k = asLink(o, 0)
    if (k) {
      const role = remap.get(k.actor_id)
      check(role, '道具挂点缺少这一镜的角色')
      role.weapon ??= o.id
      values.set(role.weapon, { ...o, id: role.weapon, bone_links: [{ ...k, actor_id: role.actor, frame }] })
    } else fixed.push(o)
  }
  newLamps(values, objects, slots)
  return {
    frame,
    sampleAt: frame,
    values,
    state: lightingState(world, operations, report),
    report: { ...report, ...notes(s), mode: s.light ? 'lit' : 'clay', marker: { ...report.marker, frame } },
  }
}

// A new frame can restore keyed values, never an unkeyable global setting
// from an old version. Refuse such a mixture rather than changing the set.
function sharedSettings(scene) {
  const fixed = structuredClone({ environment: scene.environment, render: scene.render })
  for (const path of sceneChannelPaths(scene)) {
    const parts = path.split('.')
    const leaf = parts.pop()
    const parent = parts.reduce((root, key) => root?.[key], fixed)
    if (parent) delete parent[leaf]
  }
  return fixed
}

function sourceValues(target, original, marker) {
  if (original !== target)
    check(
      isDeepStrictEqual(sharedSettings(target), sharedSettings(original)),
      '天空、雾或渲染设置已经全局改变，无法在单帧还原旧版。请用最新版或另建独立布景。',
    )
  const state = evaluateChannelsAt(original, marker.frame)
  const byID = new Map(target.objects.map((o) => [o.id, o]))
  const values = new Map()
  for (const o of state.objects) {
    const cur = byID.get(o.id)
    check(
      cur && cur.kind === o.kind && cur.parent_id === o.parent_id && cur.model?.builtin === o.model?.builtin,
      '旧版物件已删除或层级改变，请核对最新场景再继续',
    )
    if (original !== target) {
      if (o.light)
        check(
          ['type', 'width', 'height'].every((key) => o.light[key] === cur.light?.[key]),
          '光源类型或柔光面尺寸已全局改变，请核对最新版',
        )
      for (const k of ['primitive', 'model', 'material_slots'])
        check(isDeepStrictEqual(cur[k], o[k]), '布景或造型已全局变更，旧版不能安全复用，请核对最新版')
    }
    if (
      o.animation ||
      cur.animation ||
      o.bone_links ||
      cur.bone_links ||
      o.light ||
      actorOf(o) ||
      original !== target
    )
      values.set(o.id, o)
  }
  if (original !== target) {
    const ids = new Set(state.objects.map((o) => o.id))
    for (const o of target.objects) {
      if (!ids.has(o.id) && !o.camera) values.set(o.id, { ...o, visible: false, bone_links: undefined })
    }
  }
  return { state, values }
}
function modifyActors(s, base, values, limits) {
  requireIntent(s)
  const { state, marker, camera } = base
  const people = state.objects.filter((o) => actorOf(o) && o.visible)
  const used = new Set()
  const sourceActors = []
  const actors = s.actors.map((p) => {
    const old = p.object_id
      ? people.find((o) => o.id === p.object_id)
      : people.length === 1
        ? people[0]
        : undefined
    check(old && !used.has(old.id), '需逐人指定正确且唯一的 object_id')
    check(
      !old.parent_id && !old.locked && old.transform.scale.every((n) => n === 1),
      '已锁定、在组内或缩放过的角色请用原生局部摆姿',
    )
    used.add(old.id)
    sourceActors.push(old)
    const r = old.transform.rotation
    check(Math.abs(r[0]) + Math.abs(r[2]) < 0.0001, '保留角色根级倾斜，请用 pose_character 局部调整')
    check(!p.prop && !p.grip && !p.model && !p.initial_pose, '改姿沿用已有道具与素体，换手另用 set_grip')
    return {
      ...p,
      model: old.model.builtin === 'body_male@1' ? 'male' : 'female',
      name: old.name,
      at: p.at ?? old.transform.position,
      yaw: p.yaw ?? (Math.atan2(r[1], r[3]) * 360) / Math.PI,
      initial_pose: old.pose ?? {},
    }
  })
  const reference = measureCamera(camera, state)
  const { operations, report } = direct({
    design: { name: s.name, place: 'empty', camera: reference, actors, limits },
    performance: perform,
  })
  for (const [i, a] of report.actors.entries()) {
    const staged = operations[0].objects.find((o) => o.id === a.object_id)
    const old = sourceActors[i]
    values.set(old.id, { ...old, pose: staged.pose, transform: staged.transform })
    a.object_id = old.id
  }
  // A newly posed body drives the original prop. The relation key and
  // calibrated offsets remain in the photographed rig, not the solver's rig.
  for (const o of state.objects) {
    const link = asLink(o, marker.frame)
    if (
      link &&
      used.has(link.actor_id) &&
      o.model?.builtin &&
      Object.values(propIDs).includes(o.model.builtin)
    ) {
      check(
        limits?.props !== 'none' && (limits?.props !== 'grip' || o.model.builtin === propIDs['握柄']),
        '现有实物与本次限制不符，请先确认道具',
      )
    }
  }
  // The original camera may have roll, a nonstandard sensor or a parent.
  // Reproject through the actual native camera after the batch is evaluated.
  return report
}

function alternative(s, design, frame, base, fixed, slots) {
  check(!s.place && !s.blocks && !s.cast, '保持原场景，不能覆盖整组布景')
  const { state, marker, camera } = base
  const values = new Map(base.values)
  const kind = s.light ? 'light' : s.camera ? 'camera' : 'pose'
  check(
    [s.light, s.camera, s.actors].filter(Boolean).length === 1,
    '每个备选只能指定 light、camera 或 actors 之一',
  )
  let report = { warnings: [] },
    next = state,
    cam = camera
  const samePoseFrame = kind === 'camera' && !base.old
  if (kind === 'pose') {
    check(Array.isArray(s.actors) && s.actors.length, '请指定需要调整的演员')
    report = modifyActors(s, base, values, design.limits)
  } else {
    const designShot = {
      name: title(s),
      place: 'empty',
      actors: [],
      camera: s.camera ?? measureCamera(camera, state),
      light: s.light,
      limits: design.limits,
    }
    const built = direct({ design: designShot })
    report = built.report
    const created = built.operations[0].objects
    if (kind === 'camera') {
      cam = created.find((o) => o.camera)
      fixed.push(cam)
    } else {
      for (const [id, o] of values) if (o.light) values.set(id, { ...o, visible: false })
      newLamps(values, created, slots)
      next = lightingState(state, built.operations, report)
    }
  }
  const m = {
    id: newMarkerID(),
    name: title(s),
    camera_object_id: cam.id,
    ...(marker.cast_refs?.length ? { cast_refs: marker.cast_refs } : {}),
    frame: samePoseFrame ? marker.frame : frame,
  }
  if (!design.append) Object.assign(m, { variant_of: marker.variant_of || marker.id, variant_kind: kind })
  const lit =
    kind === 'light' || [...values.values()].some((o) => o.light && o.visible) || state.render.mode === 'lit'
  return {
    frame: samePoseFrame ? null : frame,
    sampleAt: marker.frame,
    values,
    state: next,
    report: { ...report, ...notes(s), marker: m, mode: lit ? 'lit' : 'clay' },
  }
}

export function compose({
  design,
  target,
  source,
  studio = false,
  bindings,
  picks,
  shotDirections,
  audition = false,
  replay = false,
}) {
  if (picks) {
    design = selectedTakes(design, picks)
    if (shotDirections?.length > 1)
      design = {
        ...design,
        shots: design.shots.map((s, i) => ({ ...s, name: directionTitle(s, shotDirections[i]) })),
      }
  }
  check(
    Array.isArray(design?.shots) && design.shots.length > 0 && design.shots.length <= 32,
    'shots 一次支持 1 至 32 个镜头',
  )
  const previous = target.timeline?.markers ?? []
  check(design.append === undefined || typeof design.append === 'boolean', 'append 必须为布尔值')
  const limits = design.limits ?? {}
  check(
    limits.headwear_m == null ||
      (Number.isFinite(limits.headwear_m) && limits.headwear_m >= 0 && limits.headwear_m <= 2),
    'headwear_m 填头顶以上的高度，单位米',
  )
  check(
    limits.retreat_m == null ||
      (Number.isFinite(limits.retreat_m) && limits.retreat_m > 0 && limits.retreat_m <= 100),
    'retreat_m 填实际可用退距，单位米',
  )
  check(
    limits.props == null || ['grip', 'none', 'available'].includes(limits.props),
    'props 仅接受 none、grip 和 available',
  )
  const slots = new Map(),
    fixed = []
  const roles = new Map()
  const existing = design.place === 'existing'
  const first = !previous.length && !design.from
  const scout = design.layout_only === true
  check(
    design.layout_only === undefined || typeof design.layout_only === 'boolean',
    'layout_only 必须为布尔值',
  )
  if (scout) {
    const s = design.shots[0]
    check(
      first &&
        !existing &&
        !design.append &&
        design.shots.length === 1 &&
        !s.light &&
        design.cast?.length === 0 &&
        s.actors?.length === 0,
      '只搭景需要空场景、空 cast、单个无人物无灯的勘景机位',
    )
  }
  let base,
    world = target
  if (first || existing) {
    if (existing) {
      // Keep a previously scouted or hand-built static set, including its
      // actual environment. Never treat its cast as disposable geometry.
      check(
        !source && !design.blocks && !design.sky && !scout,
        '沿用场地时不能重建大型、修改天空或覆盖为旧版本',
      )
      check(
        first || (design.append && previous.some((m) => m.id === design.from)),
        '保留已有空镜，请明确 from 与 append:true 后追加人物镜',
      )
      check(!target.objects.some(actorOf), '这份布景已经有人物，请用 from 沿用原镜的角色与道具')
      check(
        !target.animation && !target.objects.some((o) => o.animation || o.bone_links?.length),
        '已有动态布景请使用标记分镜或在原生场景中添加人物',
      )
      check(
        !design.shots.some((s) => s.light) || !target.objects.some((o) => o.light),
        '已有灯具，请先沿用布景拍摄，再单独试灯',
      )
    } else
      check(
        !source &&
          !target.animation &&
          target.objects.every((o) => o.primitive?.builtin === 'ground@1' && !o.animation),
        '这个场景已有内容，请先读取。无人物的静态布景可用 place=existing，已有角色则用 from 指明原镜',
      )
    check(Array.isArray(design.cast), 'cast 必须为数组，空镜给 []')
    for (const role of design.cast) {
      check(
        text(role.id) && !roles.has(role.id) && text(role.name) && ['male', 'female'].includes(role.model),
        'cast 的 id 须唯一，name 和 model 必填',
      )
      let prop = role.prop
      if (prop) {
        check(Object.hasOwn(implementsList, prop.kind), '请使用内置实物类型。定制道具可在场景中单独建模绑定')
        if (prop.length_m != null) {
          check(
            prop.size == null && Number.isFinite(prop.length_m) && prop.length_m > 0,
            'length_m 填实际长度，不能同时设置 size',
          )
          prop = { ...prop, size: prop.length_m / implementsList[prop.kind] }
        }
      }
      roles.set(role.id, { id: role.id, name: role.name, model: role.model, prop })
    }
    if (!existing) {
      const sky = design.sky ?? '#c2c9d2'
      check(/^#[a-fA-F0-9]{6}$/.test(sky), 'sky 使用 #RRGGBB')
      world = { ...target, environment: { ...target.environment, sky: { kind: 'color', color: sky } } }
    }
  } else {
    check(
      !design.place && !design.cast && !design.blocks,
      '已有布景请用 from 指明原镜，不能再传 place、cast 或 blocks。沿用原场景的角色和道具',
    )
    const original = source ?? target
    const marker = original.timeline?.markers.find((m) => m.id === design.from)
    check(
      marker && previous.some((m) => m.id === marker.id),
      'from 要使用同一场景仍存在的标记 ID，先读 timeline.shots',
    )
    base = { ...sourceValues(target, original, marker), marker, old: !!source }
    base.camera = cameraFor(base.state, marker.camera_object_id)
    check(base.camera, '分镜相机已移除')
  }
  const fps = target.timeline?.fps ?? 24
  let frame = first ? 0 : lastUsed(target) + fps
  const samples = design.shots.map((s, i) => {
    try {
      if (studio && !replay) {
        for (const p of s?.actors ?? []) {
          check(p && typeof p === 'object', 'actors 需要人物对象')
          for (const key of Object.keys(p)) {
            check(
              studioActorFields.has(key),
              key +
                ' 不是姿态控制项。重心请给 balance:{left:[x,z],right:[x,z],left_pct:百分数,bend:角度}，或用 offset:[x,y,z] 平移髋，不可混用。',
            )
          }
        }
      }
      const x =
        first || existing
          ? group(roles, s, i, design, world, frame, slots, fixed)
          : alternative(s, design, frame, base, fixed, slots)
      if (x.frame !== null) frame += fps
      return x
    } catch (e) {
      throw Error('第 ' + (i + 1) + ' 项 · ' + e.message)
    }
  })
  // A location study keeps its inspection camera but is not a photograph
  // to adopt. Deliberately requested empty plates still use a real marker.
  const shots = scout ? [] : samples.map((s) => s.report)
  if (studio && bindings?.length) {
    const refs = new Map(bindings.map((v) => [v.id, v]))
    for (const shot of shots) {
      const cast = shot.actors.map((actor) => {
        const bound = refs.get(actor.cast_id)
        check(bound, '出镜者缺少造型引用')
        return { actor_id: actor.object_id, node_id: bound.node_id, revision_id: bound.revision_id }
      })
      if (cast.length) shot.marker.cast_refs = cast
    }
  }
  const operations = writeTakes(
    target,
    samples,
    shots.map((s) => s.marker),
    fixed,
    first && !existing ? world.environment : undefined,
  )
  if (studio && target.render.engine !== 'realtime_gi') {
    const op = operations.find((v) => v.op === 'set_render')
    if (op) op.render = { ...op.render, engine: 'realtime_gi' }
    else operations.push({ op: 'set_render', render: { engine: 'realtime_gi' } })
  }
  const { scene } = applyOps({ scene: { timeline: { fps, markers: [] }, ...target }, title: '' }, operations)
  if (scout) {
    const { marker, warnings } = samples[0].report
    return { operations, report: { shots, roles: [], scout_camera: marker.camera_object_id, warnings } }
  }
  review(scene, samples, limits, studio)
  if (studio)
    for (const shot of shots) {
      shot.limits = { headwear_m: limits.headwear_m, retreat_m: limits.retreat_m }
    }
  if (studio && !design.from && !audition) {
    for (const [i, shot] of shots.entries()) {
      for (const [j, p] of shot.actors.entries()) {
        const performer = design.shots[i].actors[j]
        const reason = text(performer?.keep_reason)
        if (performer?.mirror === true) p.mirror = true
        if (p.performance?.near_neutral && !reason)
          throw Error(
            '第 ' +
              (i + 1) +
              ' 镜的全身动作接近自然站立。请选其他受力方式，或在确有静态演出意图时给 keep_reason。',
          )
      }
    }
  }
  return {
    operations,
    report: { shots, roles: [...roles.values()].map(({ id, actor, weapon }) => ({ id, actor, weapon })) },
  }
}
if (import.meta.main) {
  try {
    const input = JSON.parse(readFileSync(0, 'utf8'))
    const result = input.study ? rehearse(input, compose) : compose(input)
    if (input.study && input.proof) {
      const { scene } = applyOps(
        { scene: { timeline: { fps: 24, markers: [] }, ...input.target }, title: '' },
        result.operations,
      )
      const markers = result.report.markers.map((id) => scene.timeline.markers.find((m) => m.id === id))
      if (!input.preview) delete result.report.markers
      try {
        const { trialSheet } = await import('./poses/contact.mjs')
        const options = result.report.options.flatMap((row) => row.options)
        const guides = options.map((o) => o.guides ?? [])
        const sheet = await trialSheet(scene, markers, guides, !!input.visualReview)
        for (const [i, edges] of sheet.edges.entries()) {
          if (edges.length)
            options[i].warnings.unshift(
              '白模轮廓触及画幅' + edges.join('、') + '边，核对手脚和道具是否有意裁切',
            )
        }
        result.image = sheet.png().toString('base64')
        if (input.preview) result.ink = sheet.silhouette().toString('base64')
        result.report.contact_sheet = input.visualReview
          ? '编号从左到右、从上到下。灰边在画外。原镜头白模含内置人物、挂载道具、方盒和柱体，未含外部模型、服装与实际灯光。腕点为画幅百分比。'
          : '图中编号对应 cell，按镜头和选项从左至右排列。讨论时说第几镜的 A、B 版，picks 按每镜的 option 选，勿用 cell。原机位形体预览，只看素体和绑定的内置器材。灰边是画幅外，虚线是合成占位。背景、灯光和现场遮挡请另用 render_view。'
      } catch {
        result.report.thumbnail_omitted = '无法绘制形体预览，不可据此声称已看图'
      }
    }
    process.stdout.write(JSON.stringify(result))
  } catch (e) {
    process.stdout.write(JSON.stringify({ error: e.message }))
  }
}
