import type { PassReceipt } from './composition/passGraph.ts'
import type { Exif, Locks } from './camera/match.ts'
import type { CompositionBridge } from './composition/document.ts'
import type { DualLayerMasks } from './vfxCompositeMath.ts'
export { DEMO_SCENE_OBJ, DEMO_DOC_ID, DEMO_SCENE_ID } from './demoIds.ts'

export type GeometrySource = {
  cameraId: string
  sceneDocId: string
  targetId?: string
  selected?: string[]
  scope: 'foreground' | 'all'
  dofEnabled: boolean
}
export type VfxLayerCarrier =
  | { kind: '3d-shadow'; model: GeometrySource; linkedSubjectLayerId?: string; pixelRoot?: string }
  | {
      kind: 'composite'
      family: string
      receipt?: PassReceipt
      shadow: boolean
      groupId?: string
      members?: string[]
      appearance?: string
      pixelRoot?: string
      objectId?: string
      lightId?: string
      pass: string
    }
  | {
      kind: 'ai-insert'
      label: string
      take: EditRecord
      has3DAnchor: boolean
      scheme: 'c1' | 'c2' | 'blend'
    }
  | {
      kind: 'ai-shadow'
      label: string
      linkedSubjectLayerId: string
    }
  | {
      kind: '3d-prop'
      pixelRoot?: string
      propName: string
      focalMm: number
      fStop: number
      model: GeometrySource
      depthDataUrl: string
      normalDataUrl: string
      shadowId?: string
    }

export type VfxReferenceItem = {
  // Original alpha and resolution for local staging. Outbound requests still
  // use only the preview explicitly listed in the sending sheet.
  original?: File
  id: string
  name: string
  thumb: string
  view?: string
  kind?: 'photo-ref' | '3d-structure'
  depthThumb?: string
  strictLock?: boolean
  intent: '提取道具主体' | '按实拍质感重绘' | '仅借几何轮廓' | '材质对齐画布'
  egress: boolean
}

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
  picking?: { pixels: ImageData; targets: Target[] }
  parts: (Target & { x: number; y: number; width: number; height: number })[]
  target: Target
  clayDataUrl: string
  lightingDataUrl?: string
  keepSelection?: boolean
  depthDataUrl: string
  contourDataUrl: string
  silhouetteCanvas: HTMLCanvasElement
  cameraVersion?: number
  cameraSummary: string
  objectCount: number
  strictLock: boolean
}

export type Scene3DChannelBPayload = {
  selected?: string[]
  reissue?: {
    id: string
    hide: boolean
    shadow: boolean
    revision?: string
    done?: import('./composition/document.ts').CompositeResult['settled']
  }
  target?: Target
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
  proxyJobs: ReturnType<typeof import('./composition/proxy/useProxyJobs.ts').useProxyJobs>
  subjectJobs: import('./composition/subject/useSubjectJobs.ts').SubjectJobs
  composition: CompositionBridge
  workspace: ShotWorkspace
  size: { width: number; height: number }
  plateUrl: string | null
  initialCameraId: string
  match: {
    auto: boolean
    area?: { x: number; y: number; width: number; height: number }
    exif: Exif
    prompt: string
    locks: Locks
    setLocks: (locks: Locks) => void
    version: number
    onApply: () => void
  }
  reeditTargetLayer?: { id: string; name: string } | null
  busyAction: string | null
  onSwitchTo2D: () => void
  onSendChannelA: (payload: Scene3DChannelAPayload) => void
  onCommitChannelB: (payload: Scene3DChannelBPayload) => Promise<void>
}

export const DEMO_REFERENCES: VfxReferenceItem[] = [
  {
    id: 'ref-sign',
    name: '蓝白街灯路牌',
    thumb: '/cg-demo-assets/ref-signpost.jpg',
    kind: 'photo-ref',
    intent: '按实拍质感重绘',
    egress: true,
    view: '主视图',
  },
  {
    id: 'ref-mascot',
    name: '机械邦布',
    thumb: '/cg-demo-assets/ref-mascot.jpg',
    kind: 'photo-ref',
    intent: '提取道具主体',
    egress: true,
    view: '主视图',
  },
]

export const REFERENCE_VIEWS = ['主视图', '侧面', '背面', '三视图', '细节', '风格'] as const
export const INTENT_OPTIONS: readonly { value: VfxReferenceItem['intent']; desc: string }[] = [
  { value: '提取道具主体', desc: '自动忽略粗框截图里的桌面杂物与边框' },
  { value: '按实拍质感重绘', desc: '保持造型，匹配当前画面的现场光' },
  { value: '仅借几何轮廓', desc: '只锚定透视与比例结构，按画面重画表面材质' },
  { value: '材质对齐画布', desc: '同步现场反光高光、颗粒与对比度' },
]

export type Target = { id: string; name: string }
export type Binding = Target & {
  refs: VfxReferenceItem[]
  version: number
  guide?: Scene3DChannelAPayload
  region?: HTMLCanvasElement
}
export type ShotWorkspace = {
  bindings: Record<string, Binding>
  current: string
  select: (target: Target) => void
  change: (binding: Binding) => void
}
// Keep a single source mask per adopted edit. Preview buffers are released on adoption.
export type EditRecord = Omit<Take, 'base' | 'masks'> & { core: HTMLCanvasElement | null }
export type CropMode = 'auto' | 'crop' | 'full'
export type Take = {
  size: { width: number; height: number }
  target: Binding
  prompt: string
  masks: DualLayerMasks | null
  revision: string
  ring: number
  source: string
  base: string
  replaceIds: string[]
  protection: HTMLCanvasElement | null
  references: { ref: VfxReferenceItem; owner: string; intent: string }[]
  parent?: string
  split: boolean
  crop?: { x: number; y: number; width: number; height: number }
}
