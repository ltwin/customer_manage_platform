/* ==========================================================================
   cg-composite M0-A · 真实 ImageEditor 扩展类型定义
   ========================================================================== */

export const DEMO_DOC_ID = 'doc_cg_composite_demo'

export type VfxLayerCarrier =
  | {
      kind: 'ai-insert'
      label: string
      bakedOffsetX: number
      bakedOffsetY: number
      needsRefuse?: boolean
      linkedHoldout: boolean
      scheme: 'c1' | 'c2' | 'blend'
    }
  | {
      kind: '3d-prop'
      propName: string
      focalMm: number
      dofBlurPx: number
      depthDataUrl: string
      normalDataUrl: string
    }
  | {
      kind: 'fx-compound'
      bodyVisible: boolean
      lightVisible: boolean
    }

export type VfxReferenceItem = {
  id: string
  name: string
  thumb: string
  intent: '提取道具主体' | '对齐现场光影' | '仅借几何轮廓' | '材质同步画布'
  egress: boolean
}

export type VfxStage = 'idle' | 'compose' | 'generating' | 'review' | 'safety'

export type VfxSidecarPass = {
  layerId: string
  layerName: string
  pass: 'depth' | 'normal'
  dataUrl: string
}

export type VfxAgentCommand =
  | { type: 'autopilot-full' }
  | { type: 'autopilot-right' }
  | { type: 'open-3d' }
  | { type: 'place-3d-cone' }
  | { type: 'open-export' }
  | { type: 'toggle-compare' }
  | { type: 'reset-demo' }

export const DEMO_REFERENCES: VfxReferenceItem[] = [
  {
    id: 'ref-sign',
    name: '蓝白街灯路牌',
    thumb: '/cg-demo-assets/ref-signpost.jpg',
    intent: '对齐现场光影',
    egress: true,
  },
  {
    id: 'ref-mascot',
    name: '机械邦布（桌面截图）',
    thumb: '/cg-demo-assets/ref-mascot.jpg',
    intent: '提取道具主体',
    egress: true,
  },
]

export const INTENT_OPTIONS: readonly { value: VfxReferenceItem['intent']; desc: string }[] = [
  { value: '提取道具主体', desc: '自动过滤截图里的桌面杂物与边框' },
  { value: '对齐现场光影', desc: '保留道具造型并匹配漫展暗顶冷暖光' },
  { value: '仅借几何轮廓', desc: '只借结构透视与姿态，按场景重写材质' },
  { value: '材质同步画布', desc: '同步表面高光与颗粒质感' },
]
