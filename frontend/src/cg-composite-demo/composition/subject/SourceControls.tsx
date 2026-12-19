import { Box, ChevronRight, ScanLine, Sun } from 'lucide-react'
import type { CompositionTools } from '../useComposition.ts'
import { entryName, entryFor, type Entry } from '../document.ts'
import { activeRig, enableModel } from '../proxy/geometry.ts'
import { editSubject } from './tools.ts'
import { lightState, normalBalance, surfaceName, taskStates } from './sourceState.ts'

type Props = { c: CompositionTools }
type Source = 'mesh' | 'normal'

function SourceSwitch({ c, source, on }: Props & { source: Source; on: boolean }) {
  const id = c.active!.id
  const mesh = source === 'mesh'
  const label = mesh ? '模型代理' : '法线贴图'
  function toggle() {
    if (mesh) {
      c.patch([id], (entry) => enableModel(entry, !on), on ? '停用模型代理' : '启用模型代理')
    } else {
      const next = on ? (c.entry!.subject?.beforeMap ?? 'flat') : 'map'
      c.subjectTool(
        { name: 'set_normals', args: { subject: id, source: next } },
        on ? '停用法线贴图' : '启用法线贴图',
      )
    }
  }
  return (
    <button
      type="button"
      role="switch"
      aria-label={'启用' + label}
      aria-checked={on}
      className="sx-switch"
      title={(on ? '停用' : '启用') + label + '，保留素材和参数'}
      onClick={toggle}
    >
      {on ? '已启用' : '已停用'}
      <span aria-hidden="true" />
    </button>
  )
}

function originLabel(e: Entry, source: Source) {
  const s = e.subject
  if (source === 'normal') {
    if (s?.map) return s.map.kind === 'nb3' ? 'NB3' : '导入'
    return s?.normal === 'silhouette' ? '轮廓估算' : 'NB3 / 导入'
  }
  const parts = s?.rig?.parts.filter((p) => p.enabled) ?? []
  if (!parts.length) return 'Tripo / GLB'
  if (parts.length > 1) return parts.length + ' 部件'
  return parts[0].asset.source === 'file' ? 'GLB' : 'Tripo'
}

export function SubjectBadge({ c, id, name }: Props & { id: string; name: string }) {
  const entry = entryFor(c.doc, id)
  const type = entryName(entry)
  if (!entry.image || type === '停用')
    return type ? <span className={'cx-badge' + (type === '停用' ? ' is-muted' : '')}>{type}</span> : null
  const { mesh, normal } = taskStates(c, id)
  const ready = mesh === '待采用' || normal === '待采用'
  const map = (normal === '待采用' && mesh !== '待采用') || (!mesh && !!normal)
  const status = map ? normal : mesh
  if (!status && !entry.subject?.rig) return <span className="cx-badge">{type}</span>
  const label =
    status === '视图待检查'
      ? status
      : (map ? '法线' : '模型') + (status || (activeRig(entry) ? '已启用' : '已停用'))
  return (
    <button
      className="cx-badge sx-badge"
      data-pending={!!status}
      data-muted={!status && !activeRig(entry)}
      type="button"
      aria-label={name + ' · ' + label}
      title={type + ' · ' + (ready ? '查看候选' : '查看' + (map ? '法线' : '模型代理'))}
      onClick={(ev) => {
        ev.stopPropagation()
        c.choose([id])
        c.openSubject(map ? 'normal' : 'mesh', [id])
      }}
    >
      {label}
      <ChevronRight size={10} />
    </button>
  )
}

// The short row is the same control on the inspector and in the editor.
// The name navigates. Only the switch changes the scene.
export function SourceRow({ c, source, detail = false }: Props & { source: Source; detail?: boolean }) {
  const e = c.entry!,
    s = e.subject
  const mesh = source === 'mesh'
  const label = mesh ? '模型代理' : '法线贴图'
  const on = mesh ? !!activeRig(e) : s?.normal === 'map'
  const available = mesh ? !!s?.rig : !!s?.map
  const state = detail ? '' : taskStates(c)[source]
  const origin = originLabel(e, source)
  const title = (
    <>
      {mesh ? <Box /> : <ScanLine />}
      <strong>{label}</strong>
      <small data-pending={!!state && !available}>{!available && state ? state : origin}</small>
    </>
  )
  return (
    <>
      <div className={'sx-input-row' + (detail ? ' sx-input-main' : '')} data-enabled={on}>
        {detail ? (
          <div>{title}</div>
        ) : (
          <button type="button" aria-label={label} onClick={() => c.openSubject(source)}>
            {title}
            <ChevronRight />
          </button>
        )}
        {available && <SourceSwitch c={c} source={source} on={on} />}
      </div>
      {state && available && (
        <button className="sx-related sx-pending" onClick={() => c.openSubject(source)}>
          新{mesh ? '模型' : '贴图'} · {state} <ChevronRight />
        </button>
      )}
    </>
  )
}

export function NormalMix({ c }: Props) {
  const e = c.entry!,
    id = c.active!.id
  const { model, source, text } = normalBalance(e)
  if (!activeRig(e)) return null
  return (
    <div className="sx-mix">
      <div>
        <span>
          {source} <b>{100 - model}%</b>
        </span>
        <span>
          模型法线 <b>{model}%</b>
        </span>
      </div>
      <input
        type="range"
        min="0"
        max="100"
        value={model}
        aria-label="网格法线"
        aria-valuetext={text}
        title="调整重合区域的法线方向，向右增加模型权重"
        onChange={(ev) => {
          const normals = +ev.target.value / 100
          c.patch(
            [id],
            (entry) => editSubject(entry, { rig: { ...entry.subject!.rig!, normals } }),
            '混合网格法线',
            id + ':mesh:normals',
          )
        }}
      />
      <small>
        {model === 100
          ? '重合处只用模型法线。'
          : model === 0
            ? '模型仍可参与遮挡和投影。'
            : '重合处混合法线。'}
        网格外沿用{source}。
      </small>
    </div>
  )
}

export function LightingLink({ c }: Props) {
  return (
    <button className="sx-related" onClick={() => c.openSubject('light')} aria-label="设置主体受光">
      <Sun />
      场景补光<span>{lightState(c)}</span>
      <ChevronRight />
    </button>
  )
}

export function SurfaceLink({ c }: Props) {
  const e = c.entry!
  const pending = taskStates(c).normal
  const current = activeRig(e)
    ? normalBalance(e).text
    : e.subject?.normal === 'map'
      ? e.subject.map?.label
      : surfaceName(e)
  return (
    <button className="sx-related" onClick={() => c.openSubject('normal')} aria-label="设置表面法线">
      <ScanLine />
      表面法线<span title={current}>{pending || current}</span>
      <ChevronRight />
    </button>
  )
}
