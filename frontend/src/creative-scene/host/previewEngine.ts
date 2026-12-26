import type { Engine } from '../render/engines.ts'
import type { EvaluatedScene } from '../api.ts'

// An embedding app may require consistent lighting across review pictures
// even on an imported scene. Never change the user's settings, view or exports.
let preferred: Engine | undefined
export function preferLitPreview(engine?: Engine) {
  preferred = engine
}
export function previewScene(scene: EvaluatedScene, lit: boolean): EvaluatedScene {
  if (!lit || !preferred || scene.render.engine === preferred) return scene
  return { ...scene, render: { ...scene.render, engine: preferred } }
}
