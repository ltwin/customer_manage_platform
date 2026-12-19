import type { Composition, Entry, ElementImage } from '../document.ts'
import type { Subject, NormalMap, Volume } from './types.ts'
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

export function withNormal(entry: Entry, map: NormalMap) {
  if (map.sourceId !== entry.image?.source.id) throw Error('法线来源已改变')
  return editSubject(entry, { map, normal: 'map', flipX: false, flipY: false })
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
    next = editSubject(next, { weights: { ...entry.subject?.weights, [light]: settings.weight } })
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
      return editSubject(changed, {
        proxyMode: mode,
        shape: mode === 'volume' ? shapeFor(image, s?.shape) : s?.shape,
      })
    }
    case 'set_normals': {
      const { source, relief, flipX, flipY } = tool.args
      if (source === 'map' && (!s?.map || s.map.sourceId !== image.source.id))
        throw Error('请先导入或确认一张法线图')
      return editSubject(entry, {
        normal: source,
        shape: source === 'silhouette' ? shapeFor(image, s?.shape) : s?.shape,
        relief: relief ?? s?.relief,
        flipX: flipX ?? s?.flipX,
        flipY: flipY ?? s?.flipY,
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
      return prefix + { card: '平面投影', volume: '体积投影', off: '关闭投影' }[tool.args.mode]
    case 'set_normals': {
      const a = tool.args
      return (
        prefix +
        [
          { flat: '平面朝向', silhouette: '轮廓法线', map: '已有法线图' }[a.source],
          a.relief !== undefined ? '起伏 ' + percent(a.relief) : '',
          a.flipX !== undefined ? '左右翻转 ' + (a.flipX ? '开' : '关') : '',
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
