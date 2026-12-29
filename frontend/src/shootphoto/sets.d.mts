import type { SceneObject } from '../creative-scene/api.ts'
export function venueGeometry(place: string): { objects: SceneObject[] }
export const studioSizes: Record<string, number[]>
export function cyclorama(
  box: (name: string, at: number[], w: number, h: number, d: number, rot?: number[]) => void,
  size: number[],
): void
