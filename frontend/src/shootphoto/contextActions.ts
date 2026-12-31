import { actorType } from './scene.ts'
import { withObject } from './spatial.ts'
import { trackSubject } from './trackSubject.ts'
import { aimAt, fixAim } from '../creative-scene/rig/trackEdit.ts'
import { authoredObject } from '../creative-scene/rig/tracking.ts'
import { fitted, opticOf } from '../creative-scene/fixtures/catalog.ts'
import type { MenuItem } from '../creative-scene/panels/ContextMenu.tsx'
import type { Station, Services } from './session.ts'

export function studioActions(s: Station, services: Services, id?: string): MenuItem[] {
  const o = s.scene.objects.find((item) => item.id === id)
  if (!o) return []
  const actions: MenuItem[] = []
  if (actorType(o)) {
    actions.push(
      {
        label: s.tab === 'pose' ? '调整站位' : '进入摆姿模式',
        run: () => {
          s.select(o.id)
          s.open(s.tab === 'pose' ? 'person' : 'pose')
        },
      },
      {
        label: '从姿态库套用…',
        run: () => {
          s.select(o.id)
          s.showPoses()
        },
      },
      {
        label: '保存当前姿态…',
        run: () => {
          s.select(o.id)
          services.savePose()
        },
      },
    )
  }
  if (o.light) {
    const kit = fitted(o.light)
    const grids = opticOf(kit)?.grids
    if (kit) {
      actions.push({
        label: '更换控光附件…',
        run: () => {
          s.select(o.id)
          services.shelf('modifiers')
        },
      })
      if (grids?.length) {
        const grid = kit.grid ? undefined : (grids[Math.floor(grids.length / 2)] as typeof kit.grid)
        actions.push({
          label: kit.grid ? '移除栅格' : '添加栅格',
          run: () => {
            const light = { ...o.light!, fixture: { ...kit, grid } }
            s.set(withObject(s.edit, { ...authoredObject(o), light }), Symbol('栅格'))
          },
        })
      }
    }
  }
  if (o.light || o.id === s.b.shot.camera_object_id) {
    const t = trackSubject(s, o)
    if (t && !t.disabled && s.ready && o.light?.type !== 'point') {
      actions.push({ label: '跟踪人物头部', run: () => aimAt(t, { object_id: s.focus.id, bone: 'head' }) })
      if (o.tracking?.mode) actions.push({ label: '固定朝向', run: () => fixAim(t) })
    }
  }
  if (o.id === s.b.shot.camera_object_id)
    actions.push({ label: '复制当前分镜', run: () => services.shot(true) })
  if (o.model || o.primitive) actions.push({ label: '选择材质…', run: () => services.shelf('materials') })
  return actions
}
