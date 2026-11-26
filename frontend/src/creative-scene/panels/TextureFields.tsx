import { useEffect, useState } from 'react'
import { DarkroomSelect } from '../components/DarkroomSelect.tsx'
import { MathUtils } from 'three'
import { mediaTicket } from '../../creative-canvas/editor/media.ts'
import { defaultAlphaCutoff } from '../materials/resolve.ts'
import {
  isChannelInput,
  mapInputLabel,
  mapInputs,
  withAlpha,
  withChannel,
  withMap,
  withMapping,
  type AlphaMode,
  type Channel,
  type MapInput,
  type MaterialSlot,
} from '../materials/slotEdits.ts'
import { ImagePicker } from './LibraryPicker.tsx'
import { NumberField } from './Properties.tsx'

const channels: Channel[] = ['r', 'g', 'b', 'a']
const alphaLabel: Record<AlphaMode, string> = { opaque: '不透明', clip: '透明裁切', blend: '半透明混合' }

/** An image's small picture, by its content revision alone; nothing while it comes or when it cannot. */
function Thumb({ revision, label }: { revision: string; label: string }) {
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    setUrl(null)
    mediaTicket(revision, 'thumbnail', 'display').then(
      (t) => live && setUrl(t.url),
      () => undefined,
    )
    return () => {
      live = false
    }
  }, [revision])
  return <span className="cc-scene-map-thumb">{url && <img src={url} alt={label} />}</span>
}

/**
 * A principled slot's textures (C5c1 proposal「编辑器」): six image inputs,
 * the mapping they share, and how the base colour's alpha is used. m is the
 * slot as it draws, made explicit; each edit gives the whole slot back.
 * hasUV: whether the slot's geometry has UVs (null while unknown).
 * unusable: why an image cannot be drawn, or null.
 */
export function TextureFields({
  slot,
  m,
  hasUV,
  unusable,
  canvasID,
  disabled,
  onEdit,
  builtin = false,
}: {
  slot: string
  m: MaterialSlot
  /** A built-in textured material (C5c2): its textures are the catalog's, so only the mapping and alpha are offered. */
  builtin?: boolean
  hasUV: boolean | null
  unusable: (revision: string) => string | null
  canvasID: string | undefined
  disabled: boolean
  onEdit: (label: string, change: (m: MaterialSlot) => MaterialSlot, merge?: string) => void
}) {
  const [picking, setPicking] = useState<MapInput | null>(null)
  const maps = m.maps ?? {}
  const mapping = m.mapping
  const alpha = m.alpha_mode ?? 'opaque'
  return (
    <div className="cc-scene-textures" role="group" aria-label={`${slot} 的贴图`}>
      {!builtin && mapInputs.map((input) => {
        const map = maps[input]
        const label = mapInputLabel[input]
        const why = map ? unusable(map.content_revision_id) : null
        return (
          <div key={input} className="cc-scene-map" data-filled={map ? 'true' : undefined} role="group" aria-label={`${label}贴图`}>
            <span className="cc-scene-map-label">{label}</span>
            {map ? <Thumb revision={map.content_revision_id} label={label} /> : <span className="cc-scene-map-thumb is-empty">无</span>}
            <span className="cc-scene-map-tools">
              <button type="button" className="btn is-sm" disabled={disabled} onClick={() => setPicking(input)}>
                {map ? '替换' : '选择'}
              </button>
              {map && (
                <button type="button" className="btn is-sm" disabled={disabled} onClick={() => onEdit(`清除${label}贴图`, (x) => withMap(x, input, null))}>
                  清除
                </button>
              )}
              {map && isChannelInput(input) && (
                <DarkroomSelect
                  size="sm"
                  ariaLabel={`${label}通道`}
                  value={(map as { channel?: Channel }).channel ?? 'r'}
                  options={channels.map((value) => ({ value, label: value.toUpperCase() }))}
                  disabled={disabled}
                  onChange={(channel) => onEdit(`设置${label}通道`, (x) => withChannel(x, input, channel))}
                />
              )}
            </span>
            {why && (
              <small className="cc-scene-map-note" role="status" title={why}>
                图片不可用
              </small>
            )}
          </div>
        )
      })}
      {mapping && (
        <div className="cc-scene-slot-params cc-scene-tex-group" role="group" aria-label="映射">
          <div className="cc-scene-field">
            <span>映射方式</span>
            <DarkroomSelect
              ariaLabel="映射方式"
              value={mapping.kind ?? 'triplanar'}
              options={[
                { value: 'triplanar', label: '三平面投影' },
                { value: 'uv', label: '模型 UV' },
              ]}
              disabled={disabled}
              onChange={(kind) => onEdit('设置贴图映射', (x) => withMapping(x, { kind }))}
            />
          </div>
          {mapping.kind === 'uv' ? (
            <>
              {([0, 1] as const).map((k) => (
                <NumberField
                  key={k}
                  label={k === 0 ? '重复 U' : '重复 V'}
                  value={mapping.repeat?.[k] ?? 1}
                  step={0.1}
                  min={0.01}
                  max={1000}
                  disabled={disabled}
                  onCommit={(v) => onEdit('调整贴图重复', (x) => {
                    const repeat: [number, number] = [...((x.mapping?.repeat as [number, number] | undefined) ?? [1, 1])]
                    repeat[k] = v
                    return withMapping(x, { repeat })
                  }, `${slot}.mapping.repeat`)}
                />
              ))}
            </>
          ) : (
            <NumberField label="尺寸（米）" value={mapping.size_m ?? 1} step={0.1} min={0.01} max={100} disabled={disabled} onCommit={(v) => onEdit('调整贴图尺寸', (x) => withMapping(x, { size_m: v }), `${slot}.mapping.size_m`)} />
          )}
          <NumberField label="旋转（°）" value={mapping.rotation_deg ?? 0} step={1} min={0} max={360} disabled={disabled} onCommit={(v) => onEdit('调整贴图旋转', (x) => withMapping(x, { rotation_deg: v }), `${slot}.mapping.rotation_deg`)} />
          <NumberField label="法线强度" value={mapping.normal_strength ?? 1} step={0.1} min={0} max={4} disabled={disabled} onCommit={(v) => onEdit('调整法线强度', (x) => withMapping(x, { normal_strength: MathUtils.clamp(v, 0, 4) }), `${slot}.mapping.normal_strength`)} />
          {mapping.kind === 'uv' && hasUV === false && <small role="status">这个模型没有 UV，按三平面显示</small>}
        </div>
      )}
      <div className="cc-scene-slot-params cc-scene-tex-group" role="group" aria-label="透明">
        <div className="cc-scene-field">
          <span>透明方式</span>
          <DarkroomSelect
            ariaLabel="透明方式"
            value={alpha}
            options={(['opaque', 'clip', 'blend'] as const).map((value) => ({ value, label: alphaLabel[value] }))}
            disabled={disabled}
            onChange={(mode) => onEdit('设置透明方式', (x) => withAlpha(x, mode))}
          />
        </div>
        {alpha === 'clip' && (
          <NumberField label="裁切阈值" value={m.alpha_cutoff ?? defaultAlphaCutoff} step={0.05} min={0} max={1} disabled={disabled} onCommit={(v) => onEdit('调整裁切阈值', (x) => withAlpha(x, 'clip', v), `${slot}.alpha_cutoff`)} />
        )}
        {alpha === 'clip' && (builtin || !maps.base_color) && <small role="status">没有透明贴图，裁切只看不透明度</small>}
      </div>
      {picking && (
        <ImagePicker
          title={`选择${mapInputLabel[picking]}贴图`}
          canvasID={canvasID}
          onClose={() => setPicking(null)}
          onPick={(revision) => {
            const input = picking
            setPicking(null)
            onEdit(`设置${mapInputLabel[input]}贴图`, (x) => withMap(x, input, revision))
          }}
        />
      )}
    </div>
  )
}
