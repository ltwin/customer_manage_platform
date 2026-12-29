import type { Scene, SceneObject, EvaluatedScene, Marker, SceneOperation } from '../creative-scene/api.ts'
export function lastUsed(scene: Scene): number
export function writeTakes(
  scene: Scene,
  cuts: { frame: number; sampleAt: number; values: Map<string, SceneObject>; state: EvaluatedScene }[],
  markers: Marker[],
  fixed: SceneObject[],
  environment?: Scene['environment'],
  protect?: boolean,
): SceneOperation[]
