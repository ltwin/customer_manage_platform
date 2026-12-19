import type { Composition, Entry, ElementImage } from '../document.ts'
import { recommendedAxes, type Axes } from './orientation.ts'
import { enableModel } from '../proxy/geometry.ts'
import type { Subject, NormalMap, NormalSource, Volume } from './types.ts'
import { fitVolume, readSilhouette } from './field.ts'
import { verifyTools, type Tool } from './contract.ts'

export type Scope = {
  subjects: { id: string; alias: string; name: string; entry: Entry }[]
  lights: { id: string; alias: string; name: string }[]
  receivers?: { id: string; alias: string; name: string }[]
}

export function editSubject(entry: Entry, patch: Partial<Subject>): Entry {
  if (!entry.image) throw Error('仅可修改图像元素')
  return { ...entry, subject: { ...entry.subject, ...patch } }
}

export function shapeFor(image: ElementImage, existing?: Volume) {
  return existing ?? fitVolume(readSilhouette(image.pixels))
}

function rememberedAxes(entry: Entry) {
  const s = entry.subject
  return { ...s?.axesBySource, [s?.normal ?? 'flat']: { flipX: !!s?.flipX, flipY: !!s?.flipY } }
}
// Source changes are reversible, even while the model is bypassed. Preserve
// each source's chosen balance including 0% and 100%, and leave the rig
// reference alone on axis/relief changes (a model candidate may be waiting).
function selectNormal(s: Subject = {}, source: NormalSource): Partial<Subject> {
  const old = s.normal ?? 'flat'
  if (source === old) return {}
  const beforeMap = old === 'map' ? s.beforeMap : old
  const rig = s.rig
  if (!rig) return { beforeMap }
  const blendBySource = { ...s.blendBySource, [old]: rig.normals }
  const normals = blendBySource[source] ?? (source === 'flat' ? 1 : 0.35)
  return { beforeMap, blendBySource, rig: normals === rig.normals ? rig : { ...rig, normals } }
}

export function withNormal(entry: Entry, map: NormalMap, axes: Axes = recommendedAxes(map.orientation)) {
  if (map.sourceId !== entry.image?.source.id) throw Error('法线来源已改变')
  return editSubject(entry, {
    map,
    normal: 'map',
    ...selectNormal(entry.subject, 'map'),
    ...axes,
    axesBySource: { ...rememberedAxes(entry), map: axes },
  })
}

export function maskStrokes(entry: Entry, light?: string) {
  return light ? entry.subject?.lampMasks?.[light] : entry.subject?.exclude
}
export function editMask(entry: Entry, light?: string, mark?: import('../document.ts').Stroke) {
  const strokes = mark ? [...(maskStrokes(entry, light) ?? []), mark] : []
  if (!light) return editSubject(entry, { exclude: strokes })
  const lampMasks = { ...entry.subject?.lampMasks }
  if (strokes.length) lampMasks[light] = strokes
  else delete lampMasks[light]
  return editSubject(entry, { lampMasks })
}

export function setLamp(
  entry: Entry,
  light: string,
  settings: { lit?: boolean; cast?: boolean; weight?: number },
) {
  let next = entry
  if (settings.lit !== undefined) next = { ...next, litBy: { ...entry.litBy, [light]: settings.lit } }
  if (settings.cast !== undefined) next = { ...next, castsFor: { ...entry.castsFor, [light]: settings.cast } }
  if (settings.weight !== undefined)
    next = !entry.image
      ? { ...next, geometryWeights: { ...entry.geometryWeights, [light]: settings.weight } }
      : editSubject(next, { weights: { ...entry.subject?.weights, [light]: settings.weight } })
  return next
}

// Both the direct controls and the assistant evaluate these local tools.
// Only a separate human-confirmed effect may start a billable job.
export function applyTool(entry: Entry, tool: Tool, light?: string): Entry {
  const { image, subject: s } = entry
  if (!image) throw Error('找不到主体')
  switch (tool.name) {
    case 'fit_volume': {
      const previous = shapeFor(image, s?.shape)
      const {
        depth = previous.depth,
        shift = previous.shift,
        roundness = previous.roundness,
        pins = [],
      } = tool.args
      return editSubject(entry, {
        proxyMode: 'volume',
        shape: { depth, shift, roundness, pins: [...previous.pins, ...pins] },
      })
    }
    case 'set_shadow': {
      const { mode } = tool.args
      const changed = { ...entry, flags: { ...entry.flags, cast: mode !== 'off' } }
      if (mode === 'off') return changed
      if (mode === 'mesh') return enableModel(changed, true)
      return editSubject(changed, {
        proxyMode: mode,
        shape: mode === 'volume' ? shapeFor(image, s?.shape) : s?.shape,
      })
    }
    case 'set_normals': {
      const { source, relief, flipX, flipY, occlusion } = tool.args
      if (source === 'map' && (!s?.map || s.map.sourceId !== image.source.id))
        throw Error('请先导入或确认一张法线图')
      const axesBySource = rememberedAxes(entry)
      const saved =
        axesBySource[source] ?? recommendedAxes(source === 'map' ? s?.map?.orientation : undefined)
      const selection = selectNormal(s, source)
      const rig = selection.rig ?? s?.rig
      return editSubject(entry, {
        ...selection,
        axesBySource,
        normal: source,
        shape:
          source === 'silhouette' || (s?.proxyMode !== 'mesh' && occlusion)
            ? shapeFor(image, s?.shape)
            : s?.shape,
        ...(s?.proxyMode === 'mesh' && rig
          ? occlusion !== undefined && occlusion !== rig.occlusion
            ? { rig: { ...rig, occlusion } }
            : {}
          : { selfOcclusion: occlusion ?? s?.selfOcclusion }),
        relief: relief ?? s?.relief,
        flipX: flipX ?? saved.flipX,
        flipY: flipY ?? saved.flipY,
      })
    }
    case 'set_receiver': {
      const skip = new Set(s?.skipReceivers)
      if (tool.args.cast) skip.delete(tool.args.receiver)
      else skip.add(tool.args.receiver)
      return editSubject(entry, { skipReceivers: [...skip] })
    }
    case 'set_gain':
      return editSubject(entry, { gain: tool.args.gain, muted: false })
    case 'set_light': {
      if (!light) throw Error('灯光已改变')
      return setLamp(entry, light, tool.args)
    }
    case 'prepare_nb3_normal':
      return entry
  }
}

export function runTools(doc: Composition, scope: Scope, calls: Tool[], locked: (id: string) => boolean) {
  const subjects = new Map(scope.subjects.map((s) => [s.alias, s]))
  const lights = new Map(scope.lights.map((l) => [l.alias, l]))
  const receivers = new Map(scope.receivers?.map((r) => [r.alias, r]))
  const tools = verifyTools(calls, [...subjects.keys()], [...lights.keys()], [...receivers.keys()])
  const entries = { ...doc.entries }
  const normals = new Set<string>()
  for (const tool of tools) {
    const { id, entry } = subjects.get(tool.args.subject)!
    if (locked(id) || doc.entries[id] !== entry) throw Error('对象已锁定或有新修改，未自动覆盖。请重新分析')
    const light = tool.name === 'set_light' ? lights.get(tool.args.light) : undefined
    if (tool.name === 'prepare_nb3_normal') normals.add(id)
    const action =
      tool.name === 'set_receiver'
        ? { ...tool, args: { ...tool.args, receiver: receivers.get(tool.args.receiver)!.id } }
        : tool
    entries[id] = applyTool(entries[id], action, light?.id)
  }
  return {
    document: { ...doc, entries },
    requests: [...normals],
    changed: scope.subjects.some(({ id }) => entries[id] !== doc.entries[id]),
  }
}
const percent = (n: number) => Math.round(100 * n) + '%'
export function describeTool(scope: Scope, tool: Tool) {
  const name = scope.subjects.find((s) => s.alias === tool.args.subject)?.name
  const prefix = scope.subjects.length > 1 ? name + ' · ' : ''
  switch (tool.name) {
    case 'fit_volume': {
      const a = tool.args
      return (
        prefix +
        [
          '体积拟合',
          a.depth !== undefined ? '厚 ' + percent(a.depth) : '自动厚度',
          a.shift ? '偏移 ' + percent(a.shift) : '',
          a.roundness !== undefined ? '圆润 ' + percent(a.roundness) : '',
          a.pins?.length ? a.pins.length + ' 处微调' : '',
        ]
          .filter(Boolean)
          .join(' · ')
      )
    }
    case 'set_shadow':
      return (
        prefix +
        { card: '平面投影', volume: '体积投影', off: '关闭投影', linked: '手工代理', mesh: '模型投影' }[
          tool.args.mode
        ]
      )
    case 'set_normals': {
      const a = tool.args
      return (
        prefix +
        [
          { flat: '平面朝向', silhouette: '轮廓法线', map: '已有法线图' }[a.source],
          a.relief !== undefined ? '起伏 ' + percent(a.relief) : '',
          a.flipX !== undefined ? '左右翻转 ' + (a.flipX ? '开' : '关') : '',
          a.occlusion !== undefined ? '体积遮光 ' + percent(a.occlusion) : '',
          a.flipY !== undefined ? '上下翻转 ' + (a.flipY ? '开' : '关') : '',
        ]
          .filter(Boolean)
          .join(' · ')
      )
    }
    case 'set_receiver': {
      const args = tool.args
      return (
        prefix +
        (args.cast ? '向此物件投影' : '跳过投影') +
        ' · ' +
        scope.receivers?.find((r) => r.alias === args.receiver)?.name
      )
    }
    case 'set_gain':
      return prefix + '补光强度 ' + percent(tool.args.gain)
    case 'set_light': {
      const a = tool.args
      return (
        prefix +
        [
          scope.lights.find((l) => l.alias === a.light)?.name,
          a.lit !== undefined ? (a.lit ? '受光' : '不受光') : '',
          a.cast !== undefined ? (a.cast ? '投影' : '不投影') : '',
          a.weight !== undefined ? percent(a.weight) : '',
        ]
          .filter(Boolean)
          .join(' · ')
      )
    }
    case 'prepare_nb3_normal':
      return prefix + '准备 NB3 法线 · 另行确认'
  }
}
