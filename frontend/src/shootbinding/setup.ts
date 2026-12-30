import { preferLitPreview } from '../creative-scene/host/previewEngine.ts'
import { studioDemo, productionDemo } from './version.ts'
import { NativePanel } from './NativePanel.tsx'
import { bindingCommand } from './actions.ts'
import { labelBone } from './captions.ts'
import { actorRig, prepareActors, evaluateLinks, routeLinks } from './native.ts'
import { provideBindings, unresolvedFrame } from '../creative-scene/rig/attachmentRuntime.ts'

export function install() {
  if (studioDemo) preferLitPreview('realtime_gi')
  provideBindings({
    scope: productionDemo,
    panel: NativePanel,
    label: labelBone,
    rigOf: actorRig,
    hasRig: (o) => !!actorRig(o),
    release: (source, objects, frame, actor, child, scope) =>
      bindingCommand(source, objects, frame, actor, child, { op: 'release' }, scope),
    prepare: prepareActors,
    evaluate: (s, f) => {
      const { scene, stats } = evaluateLinks(s, f)
      const reason = [...stats.values()].find((r) => r.error)?.error
      return reason ? unresolvedFrame(scene, reason) : scene
    },
    edit: routeLinks,
  })
}
