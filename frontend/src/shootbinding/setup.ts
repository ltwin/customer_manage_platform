import { NativePanel } from './NativePanel.tsx'
import { prepareActors, registerRig, evaluateLinks, routeLinks } from './native.ts'
import { provideBindings } from '../creative-scene/rig/attachmentRuntime.ts'
import { builtinBodies } from '../creative-scene/models/catalog.ts'
import { loadBody, type Body } from '../shootpose/body.ts'

export async function install() {
  await Promise.all(
    builtinBodies.map(async (m) => {
      const actor = await loadBody(m.id as Body)
      registerRig('builtin:' + m.id, actor.rig)
    }),
  )
  provideBindings({
    panel: NativePanel,
    prepare: prepareActors,
    evaluate: (s, f) => evaluateLinks(s, f).scene,
    edit: routeLinks,
  })
}
