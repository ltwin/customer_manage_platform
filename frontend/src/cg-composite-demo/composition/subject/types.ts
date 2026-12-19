import type { Orientation, Axes } from './orientation.ts'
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
  orientation?: Orientation
  kind: 'file' | 'nb3'
  pixels: HTMLCanvasElement
  sourceId: string
  bounds: Area
  label: string
}
export type Subject = {
  shape?: Volume
  proxyMode?: 'volume' | 'card' | 'linked' | 'mesh'
  // Restore the artist's last alternative when bypassing either input.
  beforeModel?: 'volume' | 'card' | 'linked'
  beforeMap?: Exclude<NormalSource, 'map'>
  blendBySource?: Partial<Record<NormalSource, number>>
  rig?: import('../proxy/model.ts').Rig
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
  axesBySource?: Partial<Record<NormalSource, Axes>>
  selfOcclusion?: number
  lampMasks?: Record<string, Stroke[]>
  weights?: Record<string, number>
  // Brush marks cover only new light. They never destroy the original matte.
  exclude?: Stroke[]
}

export const defaultShape: Volume = { depth: 0.64, shift: 0, roundness: 0.92, pins: [] }
export const unit = (n: number) => Math.max(0, Math.min(1, n))
