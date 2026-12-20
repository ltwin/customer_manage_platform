export const directions = ['front', 'left', 'back', 'right'] as const
export type Direction = (typeof directions)[number]
export type Views = Partial<Record<Direction, string>>
export const viewNames = { front: '正面', left: '左侧', back: '背面', right: '右侧' }
export type TripoStep = 'views' | 'single' | 'multi'
export const tripoModel = 'v3.1-20260211'
export const tripoPath = '/__cg-demo/tripo'
export type Detail = 100000 | 350000 | 1000000 | 2000000
export const details: Detail[] = [100000, 350000, 1000000, 2000000]
export const defaultFaces: Detail = 350000
export const quality = (faces: Detail) => {
  const ultra = faces >= 1000000
  return {
    ultra,
    credits: ultra ? 40 : 20,
    label: { 100000: '快速', 350000: '精细', 1000000: '高精 · Ultra', 2000000: '极致 · Ultra' }[faces],
  }
}
export type TripoRequest = {
  requestId: string
  step: TripoStep
  faces?: Detail
  images: Views
}
export type Ticket = {
  id: string
  step: TripoStep
  taskId?: string
  progress?: number
  status: 'sending' | 'waiting' | 'running' | 'ready' | 'failed' | 'uncertain'
  message: string
  credits?: number
  assets?: (Direction | 'model')[]
}
