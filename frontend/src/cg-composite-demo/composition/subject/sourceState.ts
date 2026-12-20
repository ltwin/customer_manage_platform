import { isLit, type Entry } from '../document.ts'
import { effectiveLights, lampWeight } from '../lightGroups.ts'
import { modes } from '../proxy/model.ts'
import { activeRig } from '../proxy/geometry.ts'
import { currentDraft } from '../proxy/requests.ts'
import type { CompositionTools } from '../useComposition.ts'
import { currentMap } from './useSubjectJobs.ts'

export function shadowShape(c: CompositionTools) {
  const id = c.active!.id
  const linked = c.objects.some((o) => {
    const e = c.doc.entries[o.id]
    return e?.proxyFor === id && !e.fittedProxy
  })
  const mode = c.entry!.subject?.proxyMode
  if (mode === 'volume') return '拟合体积'
  if (mode === 'mesh') return '模型'
  return mode !== 'card' && linked ? '手工代理' : '透明平面'
}

export function surfaceName(e: Entry) {
  const s = e.subject
  if (s?.normal === 'map') return s.map?.kind === 'nb3' ? 'NB3' : '导入贴图'
  return s?.normal === 'silhouette' ? '轮廓估算' : '平面'
}

export function normalBalance(e: Entry) {
  const rig = activeRig(e)
  const model = Math.round((rig?.normals ?? 0) * 100)
  const source = surfaceName(e)
  const text = !rig
    ? source
    : e.subject?.normal === 'map'
      ? modes[rig.fusion ?? 'auto'] + ' · ' + source
      : model === 100
        ? '模型法线'
        : model === 0
          ? source
          : source + ' + 模型 ' + model + '%'
  return { model, source, text }
}

// This describes the light links, not a promise of visible radiance.
// A light can still miss the surface or be blocked at a particular pixel.
export function lightState(c: CompositionTools) {
  const e = c.entry!,
    s = e.subject
  const lamps = effectiveLights(c.doc, c.emitters).filter((l) => isLit(e, l.id))
  const count = lamps.filter((l) => l.spec.intensity > 0 && lampWeight(e, l.id) > 0).length
  if (!e.flags.visible && !(e.image?.aligned && e.flags.block)) return '未入镜'
  if (s?.muted) return '已暂停'
  if (!lamps.length) return '未关联灯光'
  if (!count || s?.gain === 0) return '强度为零'
  return count + ' 盏灯'
}

export function taskStates(c: CompositionTools, id = c.active!.id) {
  const e = c.doc.entries[id]
  const draft = c.proxies?.drafts[id],
    task = c.jobs?.tasks[id]
  const words = {
    running: '处理中',
    error: '查看错误',
    paused: '已暂停',
    ready: '待确认',
    confirm: '待确认',
    candidate: '待采用',
  }
  let mesh = ''
  if (draft) {
    if (!currentDraft(draft, e)) mesh = '旧任务'
    else if (draft.status !== 'idle') mesh = words[draft.status]
    else if (draft.message && draft.views.front) mesh = '视图待检查'
  }
  const normal = !task ? '' : !currentMap(task, e) ? '旧任务' : words[task.status]
  return { mesh, normal }
}
