/* ==========================================================================
   cg-composite P0 (M0-A) · 真实 3D 空间初始场景数据 & 内存命令执行器
   文档坐标：Y 向上、正面朝 +Z；相机朝局部 -Z 观察（100% 符合 CreativeSceneDocument 契约）
   ========================================================================== */

import { DEMO_SCENE_ID, DEMO_SCENE_OBJ } from './demoIds.ts'

type AnyObj = Record<string, any>

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T
}

function mat(
  color: string,
  opts: {
    metalness?: number
    roughness?: number
    clearcoat?: number
    emissive?: string
    emissive_intensity?: number
    opacity?: number
  } = {},
) {
  return {
    main: {
      preset: 'principled@1',
      params: {
        color,
        metalness: opts.metalness ?? 0.15,
        roughness: opts.roughness ?? 0.42,
        clearcoat: opts.clearcoat ?? 0,
        emissive: opts.emissive ?? '#000000',
        emissive_intensity: opts.emissive_intensity ?? 1,
        opacity: opts.opacity ?? 1,
      },
    },
  }
}

function transform(
  position: [number, number, number],
  rotation: [number, number, number, number] = [0, 0, 0, 1],
  scale: [number, number, number] = [1, 1, 1],
) {
  return { position, rotation, scale }
}

/** 绕 X/Y 轴简易欧拉转四元数（度） */
function eulerQuat(rxDeg: number, ryDeg = 0, rzDeg = 0): [number, number, number, number] {
  const rx = (rxDeg * Math.PI) / 360
  const ry = (ryDeg * Math.PI) / 360
  const rz = (rzDeg * Math.PI) / 360
  const cx = Math.cos(rx), sx = Math.sin(rx)
  const cy = Math.cos(ry), sy = Math.sin(ry)
  const cz = Math.cos(rz), sz = Math.sin(rz)
  return [
    Number((sx * cy * cz + cx * sy * sz).toFixed(6)),
    Number((cx * sy * cz - sx * cy * sz).toFixed(6)),
    Number((cx * cy * sz + sx * sy * cz).toFixed(6)),
    Number((cx * cy * cz - sx * sy * sz).toFixed(6)),
  ]
}

export function makeInitialSceneDoc(): { doc: AnyObj; revisions: AnyObj[] } {
  const now = new Date().toISOString()

  const objects: AnyObj[] = [
    // 1. 匹配漫展低机位仰拍的物理主相机（50mm f/1.4 · 对焦在 z=0 人物平面）
    {
      id: DEMO_SCENE_OBJ.cameraMain,
      kind: 'camera',
      name: '参考机位 · 估算',
      parent_id: null,
      order: 100,
      transform: transform([0, 0.58, 4.6], eulerQuat(4.0, 0, 0)),
      visible: true,
      locked: false,
      camera: {
        focal_mm: 50,
        sensor_mm: [36, 24],
        aspect: '3:2',
        near: 0.1,
        far: 1000,
        label: '漫展低机位主镜',
        depth_of_field: true,
        f_stop: 1.4,
        focus: 4.6,
        focus_object_id: '',
        iso: 100,
        shutter_s: 0.00025,
        exposure_mode: 'ambient',
        exposure_compensation: 0,
      },
    },

    // 2. 右侧空间结构粗模组（通道 A：送给 NB3 锚定透视、比例与深度）
    {
      id: DEMO_SCENE_OBJ.groupRight,
      kind: 'group',
      name: '蓝白街灯',
      parent_id: null,
      order: 200,
      transform: transform([1.28, 0, -0.55]),
      visible: true,
      locked: false,
    },
    {
      id: 'sobj_CgDemoLampPole0000001',
      kind: 'primitive',
      name: '金属街灯立柱',
      parent_id: DEMO_SCENE_OBJ.groupRight,
      order: 100,
      transform: transform([0.14, 0, 0]),
      visible: true,
      locked: false,
      primitive: {
        builtin: 'cylinder@1',
        params: { radius_top: 0.042, radius_bottom: 0.052, height: 2.25, radial_segments: 20 },
      },
      material_slots: mat('#8e9baa', { metalness: 0.72, roughness: 0.34 }),
    },
    {
      id: 'sobj_CgDemoLampArm00000001',
      kind: 'primitive',
      name: '顶部冷蓝LED灯头',
      parent_id: DEMO_SCENE_OBJ.groupRight,
      order: 110,
      transform: transform([-0.14, 2.08, 0]),
      visible: true,
      locked: false,
      primitive: {
        builtin: 'box@1',
        params: { width: 0.56, height: 0.11, depth: 0.18 },
      },
      material_slots: mat('#3b73b8', { metalness: 0.45, roughness: 0.28, emissive: '#38a6ff', emissive_intensity: 2.2 }),
    },
    {
      id: 'sobj_CgDemoRoadSign000001',
      kind: 'primitive',
      name: '蓝白指示路牌箱',
      parent_id: DEMO_SCENE_OBJ.groupRight,
      order: 120,
      transform: transform([-0.18, 1.38, 0.04], eulerQuat(0, -10, 0)),
      visible: true,
      locked: false,
      primitive: {
        builtin: 'box@1',
        params: { width: 0.58, height: 0.34, depth: 0.06 },
      },
      material_slots: mat('#2a6bc4', { metalness: 0.25, roughness: 0.32, clearcoat: 0.6 }),
    },
    {
      id: 'sobj_CgDemoKioskBox00001',
      kind: 'primitive',
      name: '立柱终端机箱',
      parent_id: DEMO_SCENE_OBJ.groupRight,
      order: 130,
      transform: transform([0.08, 0.68, 0.08], eulerQuat(0, -14, 0)),
      visible: true,
      locked: false,
      primitive: {
        builtin: 'box@1',
        params: { width: 0.28, height: 0.42, depth: 0.18 },
      },
      material_slots: mat('#9bb0c6', { metalness: 0.5, roughness: 0.35, emissive: '#2998e6', emissive_intensity: 0.65 }),
    },
    {
      id: DEMO_SCENE_OBJ.mascot,
      kind: 'group',
      name: '机械邦布',
      parent_id: null,
      order: 250,
      transform: transform([1.28, 0, -0.55]),
      visible: true,
      locked: false,
    },
    {
      id: 'sobj_CgDemoMascotBody0001',
      kind: 'primitive',
      name: '机械邦布粗模 · 躯干',
      parent_id: DEMO_SCENE_OBJ.mascot,
      order: 140,
      transform: transform([-0.34, 0, 0.32], eulerQuat(0, -18, 0)),
      visible: true,
      locked: false,
      primitive: {
        builtin: 'cylinder@1',
        params: { radius_top: 0.17, radius_bottom: 0.2, height: 0.42, radial_segments: 20 },
      },
      material_slots: mat('#3a3e48', { metalness: 0.35, roughness: 0.48 }),
    },
    {
      id: 'sobj_CgDemoMascotHead0001',
      kind: 'primitive',
      name: '机械邦布粗模 · 头部',
      parent_id: DEMO_SCENE_OBJ.mascot,
      order: 150,
      transform: transform([-0.34, 0.38, 0.32]),
      visible: true,
      locked: false,
      primitive: {
        builtin: 'sphere@1',
        params: { radius: 0.18, segments: 20 },
      },
      material_slots: mat('#d9a841', { metalness: 0.25, roughness: 0.36 }),
    },
    {
      id: 'sobj_CgDemoMascotEarL0001',
      kind: 'primitive',
      name: '机械邦布粗模 · 左耳',
      parent_id: DEMO_SCENE_OBJ.mascot,
      order: 160,
      transform: transform([-0.42, 0.68, 0.32], eulerQuat(0, 0, 12)),
      visible: true,
      locked: false,
      primitive: {
        builtin: 'cylinder@1',
        params: { radius_top: 0.015, radius_bottom: 0.045, height: 0.2, radial_segments: 14 },
      },
      material_slots: mat('#3a3e48', { metalness: 0.35, roughness: 0.45 }),
    },
    {
      id: 'sobj_CgDemoMascotEarR0001',
      kind: 'primitive',
      name: '机械邦布粗模 · 右耳',
      parent_id: DEMO_SCENE_OBJ.mascot,
      order: 170,
      transform: transform([-0.26, 0.68, 0.32], eulerQuat(0, 0, -12)),
      visible: true,
      locked: false,
      primitive: {
        builtin: 'cylinder@1',
        params: { radius_top: 0.015, radius_bottom: 0.045, height: 0.2, radial_segments: 14 },
      },
      material_slots: mat('#3a3e48', { metalness: 0.35, roughness: 0.45 }),
    },

    // 3. 前景蓝白反光锥真 3D 组（通道 B：紧贴镜头左下前景，由相机 f/1.4 物理虚化后直落 2D 图层）
    {
      id: DEMO_SCENE_OBJ.groupCone,
      kind: 'group',
      name: '前景蓝白反光锥（虚化前景）',
      parent_id: null,
      order: 300,
      transform: transform([-0.76, 0, 2.34], eulerQuat(0, 18, 0)),
      visible: true,
      locked: false,
    },
    {
      id: 'sobj_CgDemoConeBase000001',
      kind: 'primitive',
      name: '橡胶配重底座',
      parent_id: DEMO_SCENE_OBJ.groupCone,
      order: 100,
      transform: transform([0, 0, 0]),
      visible: true,
      locked: false,
      primitive: {
        builtin: 'box@1',
        params: { width: 0.38, height: 0.045, depth: 0.38 },
      },
      material_slots: mat('#1d2027', { metalness: 0.1, roughness: 0.78 }),
    },
    {
      id: 'sobj_CgDemoConeBand100001',
      kind: 'primitive',
      name: '锥身下段（蓝）',
      parent_id: DEMO_SCENE_OBJ.groupCone,
      order: 110,
      transform: transform([0, 0.045, 0]),
      visible: true,
      locked: false,
      primitive: {
        builtin: 'cylinder@1',
        params: { radius_top: 0.118, radius_bottom: 0.155, height: 0.19, radial_segments: 32 },
      },
      material_slots: mat('#2b6bc4', { metalness: 0.08, roughness: 0.32, clearcoat: 0.55 }),
    },
    {
      id: 'sobj_CgDemoConeBand200001',
      kind: 'primitive',
      name: '反光白环（中）',
      parent_id: DEMO_SCENE_OBJ.groupCone,
      order: 120,
      transform: transform([0, 0.235, 0]),
      visible: true,
      locked: false,
      primitive: {
        builtin: 'cylinder@1',
        params: { radius_top: 0.086, radius_bottom: 0.118, height: 0.155, radial_segments: 32 },
      },
      material_slots: mat('#edf3fa', { metalness: 0.12, roughness: 0.22, clearcoat: 0.8 }),
    },
    {
      id: 'sobj_CgDemoConeBand300001',
      kind: 'primitive',
      name: '锥身上段（蓝）',
      parent_id: DEMO_SCENE_OBJ.groupCone,
      order: 130,
      transform: transform([0, 0.39, 0]),
      visible: true,
      locked: false,
      primitive: {
        builtin: 'cylinder@1',
        params: { radius_top: 0.056, radius_bottom: 0.086, height: 0.15, radial_segments: 32 },
      },
      material_slots: mat('#2b6bc4', { metalness: 0.08, roughness: 0.32, clearcoat: 0.55 }),
    },
    {
      id: 'sobj_CgDemoConeBand400001',
      kind: 'primitive',
      name: '锥顶反光白环',
      parent_id: DEMO_SCENE_OBJ.groupCone,
      order: 140,
      transform: transform([0, 0.54, 0]),
      visible: true,
      locked: false,
      primitive: {
        builtin: 'cylinder@1',
        params: { radius_top: 0.026, radius_bottom: 0.056, height: 0.145, radial_segments: 32 },
      },
      material_slots: mat('#eef4fb', { metalness: 0.12, roughness: 0.22, clearcoat: 0.8 }),
    },

    // 4. 可选脚下六角金属地台（默认隐藏，在大纲点眼睛可立即体验场照脚下道具）
    {
      id: DEMO_SCENE_OBJ.groupHex,
      kind: 'group',
      name: '脚下六角金属地台（默认隐藏）',
      parent_id: null,
      order: 400,
      transform: transform([-0.14, 0, 0.02]),
      visible: false,
      locked: false,
    },
    ...(
      [
        ['sobj_CgDemoHexTile0000000', '中心六角板', 0, 0, 0.085],
        ['sobj_CgDemoHexTile0000001', '六角板 1', 0.44, 0, 0.065],
        ['sobj_CgDemoHexTile0000002', '六角板 2', -0.44, 0, 0.065],
        ['sobj_CgDemoHexTile0000003', '六角板 3', 0.22, 0.38, 0.065],
        ['sobj_CgDemoHexTile0000004', '六角板 4', -0.22, 0.38, 0.065],
        ['sobj_CgDemoHexTile0000005', '六角板 5', 0.22, -0.38, 0.065],
        ['sobj_CgDemoHexTile0000006', '六角板 6', -0.22, -0.38, 0.065],
      ] as const
    ).map(([id, name, x, z, h], idx) => ({
      id,
      kind: 'primitive',
      name,
      parent_id: DEMO_SCENE_OBJ.groupHex,
      order: 100 + idx * 10,
      transform: transform([x, 0, z]),
      visible: true,
      locked: false,
      primitive: {
        builtin: 'cylinder@1',
        params: { radius_top: 0.23, radius_bottom: 0.245, height: h, radial_segments: 6 },
      },
      material_slots: mat(idx === 0 ? '#697485' : '#4a5260', {
        metalness: 0.82,
        roughness: 0.28,
        emissive: idx === 0 ? '#32a8ff' : '#000000',
        emissive_intensity: idx === 0 ? 0.35 : 0,
      }),
    })),

    // 5. 人物站位空间参考标尺（1.68m，默认隐藏保持画面清爽，大纲一键点亮观察纵深，导出自动隐藏）
    {
      id: DEMO_SCENE_OBJ.standin,
      kind: 'primitive',
      name: '人物站位标尺（1.68m · 仅参考）',
      parent_id: null,
      order: 500,
      transform: transform([-0.14, 0, 0.0]),
      visible: false,
      locked: true,
      primitive: {
        builtin: 'cylinder@1',
        params: { radius_top: 0.014, radius_bottom: 0.014, height: 1.68, radial_segments: 12 },
      },
      material_slots: mat('#e2a453', { metalness: 0.1, roughness: 0.6, emissive: '#e2a453', emissive_intensity: 0.5, opacity: 0.45 }),
    },

    // 6. 漫展暗顶冷暖灯光组（精准控光不爆白，让蓝白反光锥与金属街灯呈现真实明暗层次）
    {
      id: 'sobj_CgDemoLightTopArea001',
      kind: 'light',
      name: '漫展顶棚主冷白灯',
      parent_id: null,
      order: 600,
      transform: transform([0.4, 4.2, 1.8], eulerQuat(-72, 0, 0)),
      visible: true,
      locked: false,
      light: {
        type: 'directional',
        color: '#ddeaff',
        intensity: 1.35,
        cast_shadow: true,
        angular_diameter_deg: 4.5,
      },
    },
    {
      id: 'sobj_CgDemoLightRimBlue001',
      kind: 'light',
      name: '右侧蓝调轮廓光',
      parent_id: null,
      order: 610,
      transform: transform([2.8, 2.2, 2.2], eulerQuat(-28, 42, 0)),
      visible: true,
      locked: false,
      light: {
        type: 'directional',
        color: '#7abaff',
        intensity: 0.85,
        cast_shadow: false,
        angular_diameter_deg: 2.0,
      },
    },
    {
      id: 'sobj_CgDemoLightFillFnt001',
      kind: 'light',
      name: '前景柔补光',
      parent_id: null,
      order: 620,
      transform: transform([-1.6, 1.4, 3.8]),
      visible: true,
      locked: false,
      light: {
        type: 'point',
        color: '#fff2e2',
        intensity: 3.2,
        cast_shadow: false,
        distance: 10,
        decay: 2,
        radius_m: 0.35,
      },
    },
  ]

  const unit_revs: Record<string, string> = {
    environment: '1',
    render: '1',
    timeline: '1',
    objects: '1',
  }
  for (const o of objects) {
    unit_revs[`object:${o.id}`] = '1'
    unit_revs[`object:${o.id}:content`] = '1'
  }

  const scene: AnyObj = {
    environment: {
      sky: { kind: 'color', color: '#0c0d11' },
      ambient: { color: '#aac4e8', intensity: 0.32 },
      fog: null,
    },
    render: {
      mode: 'lit',
      exposure_ev: -0.25,
      engine: 'workbench',
      resolution: '2k',
      transparent_background: true,
      exposure_ev100: 15,
      exposure_mode: 'ambient',
      exposure_compensation: 0,
    },
    timeline: {
      fps: 24,
      markers: [
        {
          id: 'smk_CgDemoShotMain000001',
          name: '主合成机位',
          frame: 0,
          camera_object_id: DEMO_SCENE_OBJ.cameraMain,
        },
      ],
    },
    objects,
  }

  const doc: AnyObj = {
    id: DEMO_SCENE_ID,
    title: '漫展半合成 · 3D 空间',
    type_key: 'scene',
    content_revision_id: 'crev_cg_demo_scene_1',
    revision: '1',
    unit_revs,
    trashed_at: null,
    created_at: now,
    updated_at: now,
    scene,
    models: {},
    images: {},
    hdris: {},
  }

  const revisions: AnyObj[] = [
    {
      revision: '1',
      title: '初始化 3D 合成空间',
      created_at: now,
      changed_units: ['*'],
      annotated_units: [],
      removed_units: [],
      unit_revs: clone(unit_revs),
      scene: clone(scene),
    },
  ]

  return { doc, revisions }
}

export const starterMaterial = () => mat('#9aa4b2', { metalness: 0.12, roughness: 0.45 })

/** 自由创作模式按照片画幅匹配主相机，附参考体块与棚拍基础布光。 */
export function makeBlankSceneDoc(
  width = 1200,
  height = 800,
  title = '自由创作 · 3D 空间',
): { doc: AnyObj; revisions: AnyObj[] } {
  const now = new Date().toISOString()
  const safeW = Math.max(64, Math.round(width))
  const safeH = Math.max(64, Math.round(height))
  const aspect = `${safeW}:${safeH}`

  const objects: AnyObj[] = [
    {
      id: DEMO_SCENE_OBJ.cameraMain,
      kind: 'camera',
      name: '参考机位 · 估算',
      parent_id: null,
      order: 100,
      transform: transform([0, 0.9, 4.4], eulerQuat(0, 0, 0)),
      visible: true,
      locked: false,
      camera: {
        focal_mm: 50,
        sensor_mm: [36, 24],
        aspect,
        near: 0.1,
        far: 1000,
        label: '匹配照片主镜',
        depth_of_field: false,
        f_stop: 2.0,
        focus: 4.4,
        focus_object_id: '',
        iso: 100,
        shutter_s: 0.00025,
        exposure_mode: 'ambient',
        exposure_compensation: 0,
      },
    },
    {
      id: DEMO_SCENE_OBJ.starter,
      kind: 'primitive',
      name: '构图方块',
      parent_id: null,
      order: 200,
      transform: transform([0, 0, 0]),
      visible: true,
      locked: false,
      primitive: {
        builtin: 'box@1',
        params: { width: 0.72, height: 0.72, depth: 0.72 },
      },
      material_slots: starterMaterial(),
    },
    {
      id: 'sobj_CgFreeLightKey00001',
      kind: 'light',
      name: '棚拍主光',
      parent_id: null,
      order: 600,
      transform: transform([2.6, 3.8, 3.2], eulerQuat(-42, 34, 0)),
      visible: true,
      locked: false,
      light: {
        type: 'directional',
        color: '#f4f7fc',
        intensity: 2.2,
        cast_shadow: true,
      },
    },
    {
      id: 'sobj_CgFreeLightFill0001',
      kind: 'light',
      name: '柔和辅光',
      parent_id: null,
      order: 610,
      transform: transform([-2.4, 2.2, 3.0]),
      visible: true,
      locked: false,
      light: {
        type: 'point',
        color: '#d8e6f8',
        intensity: 2.8,
        cast_shadow: false,
        distance: 14,
        decay: 2,
        radius_m: 0.4,
      },
    },
  ]

  const unit_revs: Record<string, string> = {
    environment: '1',
    render: '1',
    timeline: '1',
    objects: '1',
  }
  for (const o of objects) {
    unit_revs[`object:${o.id}`] = '1'
    unit_revs[`object:${o.id}:content`] = '1'
  }

  const scene: AnyObj = {
    environment: {
      sky: { kind: 'color', color: '#0c0d11' },
      ambient: { color: '#c4d2e4', intensity: 0.4 },
      fog: null,
    },
    render: {
      mode: 'lit',
      exposure_ev: -0.1,
      engine: 'workbench',
      resolution: '2k',
      transparent_background: true,
      exposure_ev100: 15,
      exposure_mode: 'ambient',
      exposure_compensation: 0,
    },
    timeline: {
      fps: 24,
      markers: [
        {
          id: 'smk_CgFreeShotMain000001',
          name: '主合成机位',
          frame: 0,
          camera_object_id: DEMO_SCENE_OBJ.cameraMain,
        },
      ],
    },
    objects,
  }

  const doc: AnyObj = {
    id: DEMO_SCENE_ID,
    title,
    type_key: 'scene',
    content_revision_id: `crev_cg_free_scene_${Date.now()}`,
    revision: '1',
    unit_revs,
    trashed_at: null,
    created_at: now,
    updated_at: now,
    scene,
    models: {},
    images: {},
    hdris: {},
  }

  const revisions: AnyObj[] = [
    {
      revision: '1',
      title: '初始化自由 3D 空间',
      created_at: now,
      changed_units: ['*'],
      annotated_units: [],
      removed_units: [],
      unit_revs: clone(unit_revs),
      scene: clone(scene),
    },
  ]

  return { doc, revisions }
}

/** 纯内存执行 CreativeSceneDocument 命令（覆盖常用 3D 空间编辑操作） */
export function applyDemoSceneOps(
  doc: AnyObj,
  ops: AnyObj[],
  nextRev: string,
  revisions: AnyObj[] = [],
): { nextDoc: AnyObj; changed_units: string[]; removed_units: string[] } {
  const next = clone(doc)
  const changed = new Set<string>()
  const removed = new Set<string>()
  const find = (id: string) => next.scene.objects.find((o: AnyObj) => o.id === id)

  const collectSubtree = (ids: string[]) => {
    const out = new Set<string>()
    const walk = (id: string) => {
      if (out.has(id)) return
      out.add(id)
      for (const o of next.scene.objects) {
        if (o.parent_id === id) walk(o.id)
      }
    }
    for (const id of ids) walk(id)
    return out
  }

  for (const op of ops) {
    if (op.op === 'restore_units') {
      // SceneEditor undoes one confirmed edit by restoring only its units.
      // In particular a camera pose and its optics live in different units.
      const source = revisions.find(r => r.revision === op.from_revision)
      if (!source) throw new Error('找不到要恢复的场景版本')
      for (const unit of op.units ?? []) {
        const [, id, content] = /^object:([^:]+)(:content)?$/.exec(unit) ?? []
        if (id) {
          const old = source.scene.objects.find((o: AnyObj) => o.id === id)
          const current = find(id)
          if (!old) {
            next.scene.objects = next.scene.objects.filter((o: AnyObj) => o.id !== id)
            delete next.unit_revs[unit]
            removed.add(unit)
            continue
          }
          if (!current) next.scene.objects.push(clone(old))
          else {
            const keys = content
              ? ['primitive', 'model', 'material_slots', 'light', 'camera', 'volume', 'pose']
              : ['name', 'transform', 'visible', 'locked']
            for (const key of keys) {
              if (old[key] === undefined) delete current[key]
              else current[key] = clone(old[key])
            }
          }
        } else if (['environment', 'render', 'timeline'].includes(unit)) {
          next.scene[unit] = clone(source.scene[unit])
        }
        changed.add(unit)
      }
    } else if (op.op === 'rename' && typeof op.title === 'string') {
      next.title = op.title
      changed.add('title')
    } else if (op.op === 'set_environment') {
      if (op.environment) next.scene.environment = clone(op.environment)
      changed.add('environment')
    } else if (op.op === 'set_render') {
      if (op.render) next.scene.render = { ...next.scene.render, ...clone(op.render) }
      changed.add('render')
    } else if (op.op === 'set_timeline') {
      if (op.timeline) {
        next.scene.timeline = { ...next.scene.timeline, ...clone(op.timeline) }
        if (op.timeline.range === null) delete next.scene.timeline.range
      }
      changed.add('timeline')
    } else if (op.op === 'add_objects') {
      for (const obj of op.objects ?? []) {
        if (!find(obj.id)) {
          next.scene.objects.push(clone(obj))
        }
        changed.add(`object:${obj.id}`)
        changed.add(`object:${obj.id}:content`)
      }
      changed.add('objects')
    } else if (op.op === 'update_objects') {
      for (const u of op.updates ?? []) {
        const target = find(u.object_id)
        if (!target) continue
        let placeChanged = false
        let contentChanged = false
        for (const k of ['name', 'transform', 'visible', 'locked']) {
          if (u[k] !== undefined) {
            target[k] = clone(u[k])
            placeChanged = true
          }
        }
        if (u.primitive && target.primitive) {
          target.primitive = {
            ...target.primitive,
            params: { ...(target.primitive.params ?? {}), ...(u.primitive.params ?? {}) },
            ...(u.primitive.faces !== undefined ? { faces: clone(u.primitive.faces) } : {}),
          }
          contentChanged = true
        }
        if (u.material_slots !== undefined) {
          target.material_slots = clone(u.material_slots)
          contentChanged = true
        }
        if (u.light && target.light) {
          target.light = { ...target.light, ...clone(u.light) }
          contentChanged = true
        }
        if (u.camera && target.camera) {
          target.camera = { ...target.camera, ...clone(u.camera) }
          contentChanged = true
        }
        if (u.volume && target.volume) {
          target.volume = { ...target.volume, ...clone(u.volume) }
          contentChanged = true
        }
        if (placeChanged) changed.add(`object:${target.id}`)
        if (contentChanged) changed.add(`object:${target.id}:content`)
      }
    } else if (op.op === 'remove_objects') {
      const gone = collectSubtree(op.object_ids ?? [])
      next.scene.objects = next.scene.objects.filter((o: AnyObj) => !gone.has(o.id))
      for (const id of gone) {
        removed.add(`object:${id}`)
        removed.add(`object:${id}:content`)
        delete next.unit_revs[`object:${id}`]
        delete next.unit_revs[`object:${id}:content`]
      }
      changed.add('objects')
    } else if (op.op === 'reparent_objects') {
      for (const g of op.create_groups ?? []) {
        if (!find(g.id)) {
          next.scene.objects.push(clone(g))
          changed.add(`object:${g.id}`)
          changed.add(`object:${g.id}:content`)
        }
      }
      for (const m of op.moves ?? []) {
        const target = find(m.object_id)
        if (!target) continue
        target.parent_id = m.parent_id ?? null
        target.order = m.order
        if (m.transform) target.transform = clone(m.transform)
        changed.add(`object:${target.id}`)
      }
      for (const id of op.remove_groups ?? []) {
        next.scene.objects = next.scene.objects.filter((o: AnyObj) => o.id !== id)
        removed.add(`object:${id}`)
        removed.add(`object:${id}:content`)
        delete next.unit_revs[`object:${id}`]
        delete next.unit_revs[`object:${id}:content`]
      }
      changed.add('objects')
    } else if (op.op === 'replace_objects') {
      const gone = new Set<string>(op.remove_object_ids ?? [])
      next.scene.objects = next.scene.objects.filter((o: AnyObj) => !gone.has(o.id))
      for (const o of op.add_objects ?? []) {
        next.scene.objects.push(clone(o))
        changed.add(`object:${o.id}`)
        changed.add(`object:${o.id}:content`)
      }
      for (const id of gone) {
        removed.add(`object:${id}`)
        removed.add(`object:${id}:content`)
        delete next.unit_revs[`object:${id}`]
        delete next.unit_revs[`object:${id}:content`]
      }
      changed.add('objects')
    }
  }

  for (const u of changed) {
    next.unit_revs[u] = nextRev
  }
  next.revision = nextRev
  next.content_revision_id = `crev_cg_demo_scene_${nextRev}`
  next.updated_at = new Date().toISOString()

  return {
    nextDoc: next,
    changed_units: [...changed],
    removed_units: [...removed],
  }
}
