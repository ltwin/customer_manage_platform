import type { Area } from '../../shot.ts'
import type { Stroke } from '../document.ts'

// A subject's shadow, camera pixels and illumination have independent inputs.
// All spatial edits use source UV (top left = 0,0) rather than screen pixels.
import type { Pin } from './contract.ts'
export type { Pin } from './contract.ts'
export type Volume = {
  depth: number // full thickness in multiples of the cutout's short edge
  shift: number
  roundness: number
  pins: Pin[]
}
export type NormalSource = 'flat' | 'silhouette' | 'map'
export type NormalMap = {
  kind: 'file' | 'nb3'
  pixels: HTMLCanvasElement
  sourceId: string
  bounds: Area
  label: string
}
export type Subject = {
  shape?: Volume
  proxyMode?: 'volume' | 'card' | 'linked'
  // A plate may already include this subject's shadow on the floor, but the
  // subject can still need to cast onto a newly added wall or prop.
  skipReceivers?: string[]
  normal?: NormalSource
  map?: NormalMap
  gain?: number
  muted?: boolean
  relief?: number
  flipX?: boolean
  flipY?: boolean
  weights?: Record<string, number>
  // Brush marks cover only new light. They never destroy the original matte.
  exclude?: Stroke[]
}

export const defaultShape: Volume = { depth: 0.64, shift: 0, roundness: 0.92, pins: [] }
export const unit = (n: number) => Math.max(0, Math.min(1, n))
