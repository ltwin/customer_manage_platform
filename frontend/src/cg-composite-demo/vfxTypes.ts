/* ==========================================================================
   cg-composite P0 (M0-A) · 真实 2D ImageEditor ↔ 真实 3D SceneEditor 协同类型
   ========================================================================== */

export const DEMO_DOC_ID = 'doc_cg_composite_demo'
export const DEMO_SCENE_ID = 'doc_cg_composite_scene'

// 固定 21 位 nanoid 合法对象 ID（匹配 creative-scene objectOfUnit 正则）
export const DEMO_SCENE_OBJ = {
  cameraMain: 'sobj_CgDemoCameraMain00001',
  groupRight: 'sobj_CgDemoRightStruct0001',
  groupCone: 'sobj_CgDemoFgConeGroup0001',
  groupHex: 'sobj_CgDemoHexPedestal0001',
  standin: 'sobj_CgDemoStandinRef00001',
} as const

export type VfxLayerCarrier =
  | {
      kind: 'ai-insert'
      label: string
      bakedOffsetX: number
      bakedOffsetY: number
      needsRefuse?: boolean
      upstream3DChanged?: boolean
      linkedHoldout: boolean
      ringWidthPx: number
      has3DAnchor: boolean
      linkedShadowLayerId?: string | null
      scheme: 'c1' | 'c2' | 'blend'
    }
  | {
      kind: 'ai-shadow'
      label: string
      linkedSubjectLayerId: string
      needsRefuse?: boolean
    }
  | {
      kind: '3d-prop'
      propName: string
      focalMm: number
      fStop: number
      dofEnabled: boolean
      scope: 'foreground' | 'all'
      depthDataUrl: string
      normalDataUrl: string
      sceneDocId: string
      cameraId: string
    }

export type VfxReferenceItem = {
  id: string
  name: string
  thumb: string
  kind?: 'photo-ref' | '3d-structure'
  depthThumb?: string
  strictLock?: boolean
  intent: '提取道具主体' | '按实拍质感重绘' | '仅借几何轮廓' | '材质对齐画布'
  egress: boolean
}

export type VfxStage = 'idle' | 'compose' | 'generating' | 'review' | 'safety'

export type VfxSidecarPass = {
  layerId: string
  layerName: string
  pass: 'depth' | 'normal'
  dataUrl: string
}

export type CompositePlateOverlay = {
  url: string
  opacity: number
  placement: 'behind' | 'front'
}

export type Scene3DChannelAPayload = {
  clayDataUrl: string
  depthDataUrl: string
  contourDataUrl: string
  silhouetteCanvas: HTMLCanvasElement
  cameraSummary: string
  objectCount: number
  strictLock: boolean
}

export type Scene3DChannelBPayload = {
  targetLayerId?: string | null
  layerName: string
  propName: string
  focalMm: number
  fStop: number
  dofEnabled: boolean
  scope: 'foreground' | 'all'
  rgbaBlob: Blob
  shadowCanvas: HTMLCanvasElement | null
  depthDataUrl: string
  normalDataUrl: string
  sceneDocId: string
  cameraId: string
}

export type SceneCompositeBridge = {
  plateUrl: string | null
  initialCameraId: string
  reeditTargetLayer?: { id: string; name: string } | null
  busyAction: string | null
  onSwitchTo2D: () => void
  onSendChannelA: (payload: Scene3DChannelAPayload) => void
  onCommitChannelB: (payload: Scene3DChannelBPayload) => Promise<void>
}

export type VfxAgentCommand =
  | { type: 'autopilot-full' }
  | { type: 'autopilot-step-3d-a' }
  | { type: 'autopilot-step-nb3' }
  | { type: 'autopilot-step-3d-b' }
  | { type: 'open-3d' }
  | { type: 'open-export' }
  | { type: 'toggle-compare' }
  | { type: 'trigger-safety' }
  | { type: 'reset-demo' }

export const DEMO_REFERENCES: VfxReferenceItem[] = [
  {
    id: 'ref-sign',
    name: '蓝白街灯路牌',
    thumb: '/cg-demo-assets/ref-signpost.jpg',
    kind: 'photo-ref',
    intent: '按实拍质感重绘',
    egress: true,
  },
  {
    id: 'ref-mascot',
    name: '机械邦布',
    thumb: '/cg-demo-assets/ref-mascot.jpg',
    kind: 'photo-ref',
    intent: '提取道具主体',
    egress: true,
  },
]

export const INTENT_OPTIONS: readonly { value: VfxReferenceItem['intent']; desc: string }[] = [
  { value: '提取道具主体', desc: '自动忽略粗框截图里的桌面杂物与边框' },
  { value: '按实拍质感重绘', desc: '保留道具造型并按漫展暗顶冷暖光实拍化' },
  { value: '仅借几何轮廓', desc: '只锚定透视与比例结构，按画面重画表面材质' },
  { value: '材质对齐画布', desc: '同步现场反光高光、颗粒与对比度' },
]
