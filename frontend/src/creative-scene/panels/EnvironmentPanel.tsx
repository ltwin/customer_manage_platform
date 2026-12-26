import { HdriFields } from './HdriFields.tsx'
import type { Brightest } from '../world/hdri.ts'
import type { Scene, SceneDocument } from '../api.ts'
import { DarkroomSelect } from '../components/DarkroomSelect.tsx'
import { proceduralSky, withFog, withSkyKind } from '../editing.ts'
import type { DisplayMode } from '../state/sceneStore.ts'
import { isPhysical } from '../world/physicalSky.ts'
import { PhysicalSkyFields } from './PhysicalSkyFields.tsx'
import { ColorField, Keyed, KeysContext, NumberField, rangeStyle, type FieldKeys } from './Properties.tsx'

type Environment = Scene['environment']

const skyNames = { hdri: 'HDRI 全景', procedural: '程序化天空', physical: '物理天空', color: '纯色' } as const

/** A number with a slider beside it, for what is dragged to judge: the sun and the exposure. */
export function Slider({ label, value, min, max, step, disabled, onCommit }: { label: string; value: number; min: number; max: number; step: number; disabled?: boolean; onCommit: (v: number) => void }) {
  return (
    <div className="cc-scene-slider">
      <NumberField label={label} value={value} step={step} min={min} max={max} disabled={disabled} onCommit={onCommit} />
      <input
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        style={rangeStyle(value, min, max)}
        onChange={(e) => onCommit(Number(e.target.value))}
      />
    </div>
  )
}

/**
 * The environment tab (design「属性栏与复制材质」, R2「属性区选项卡」): sky,
 * ambient light and fog; the exposure moved to the render tab. A physical
 * sky has its own groups (PhysicalSkyFields) and no ambient light.
 * set_environment writes the environment whole, so each field edit sends
 * the current one with that field changed; a drag's commits fold by their
 * merge key while unsent. Only the rendered view and lit exports show it:
 * clay has the fixed studio light (render/studio.ts), and says so here.
 */
export function EnvironmentPanel({ environment, hdris, readOnly, display, keys, onPlace, inspection, onInspect, onEnvironment }: {
  environment: Environment
  hdris?: SceneDocument['hdris']
  readOnly: boolean
  display: DisplayMode
  keys?: FieldKeys
  onPlace: (peak: Brightest) => void
  inspection: number | null
  onInspect: (value: number | null) => void
  onEnvironment: (env: Environment, label: string, merge?: string) => void
}) {
  const { sky, ambient, fog } = environment
  const ambientDisabled = inspection !== null || readOnly || sky.kind === 'physical'
  const set = (env: Environment, what: string, field?: string) => onEnvironment(env, `调整${what}`, field && `environment.${field}`)
  const setSky = (patch: Partial<Environment['sky']>, what: string, field: string) => set({ ...environment, sky: { ...sky, ...patch } }, what, field)
  return (
    <KeysContext.Provider value={keys ?? null}>
      <div className="cc-scene-props cc-scene-environment" aria-label="环境" role="tabpanel">
        {inspection === null && display !== 'rendered' && <small className="cc-scene-note">环境在「最终渲染」里生效</small>}
        <button className="btn" type="button" aria-pressed={inspection !== null} onClick={() => onInspect(inspection === null ? 0 : null)}>
          {inspection === null ? '检查灯光' : '退出检查灯光（Esc）'}
        </button>
        {inspection !== null && <>
          <small className="cc-scene-note">仅视口使用标准柔光，不影响导出。</small>
          <Slider label="检查光旋转（°）" value={inspection} min={0} max={360} step={1} onCommit={onInspect} />
        </>}
        <fieldset disabled={readOnly || inspection !== null}>
          <legend>天空</legend>
          <div className="cc-scene-field">
            <span>类型</span>
            <DarkroomSelect
              ariaLabel="天空类型"
              value={sky.kind}
              disabled={readOnly}
              options={[
                { value: 'procedural', label: skyNames.procedural },
                { value: 'physical', label: skyNames.physical },
                { value: 'color', label: skyNames.color },
                { value: 'hdri', label: skyNames.hdri },
              ]}
              onChange={(kind) => {
                onEnvironment(withSkyKind(environment, kind), `天空改为${skyNames[kind]}`)
              }}
            />
          </div>
          {sky.kind === 'procedural' && (
            <>
              <Keyed path="environment.sky.sun_elevation_deg" label="太阳高度（°）" disabled={readOnly}>
                <Slider label="太阳高度（°）" value={sky.sun_elevation_deg ?? proceduralSky.sun_elevation_deg!} min={-10} max={90} step={1} onCommit={(v) => setSky({ sun_elevation_deg: v }, '太阳高度', 'sun_elevation_deg')} />
              </Keyed>
              <Keyed path="environment.sky.sun_azimuth_deg" label="太阳方位（°）" disabled={readOnly}>
                <Slider label="太阳方位（°）" value={sky.sun_azimuth_deg ?? proceduralSky.sun_azimuth_deg!} min={0} max={360} step={1} onCommit={(v) => setSky({ sun_azimuth_deg: v }, '太阳方位', 'sun_azimuth_deg')} />
              </Keyed>
              <NumberField label="浑浊度" value={sky.turbidity ?? proceduralSky.turbidity!} step={0.5} min={1} max={20} onCommit={(v) => setSky({ turbidity: v }, '天空浑浊度', 'turbidity')} />
            </>
          )}
          {sky.kind === 'color' && (
            <Keyed path="environment.sky.color" label="天空颜色" disabled={readOnly}>
              <ColorField label="颜色" ariaLabel="天空颜色" value={sky.color ?? '#000000'} onChange={(color) => setSky({ color }, '天空颜色', 'sky_color')} />
            </Keyed>
          )}
          {sky.kind === 'hdri' && <HdriFields sky={sky} summary={sky.content_revision_id ? hdris?.[sky.content_revision_id] : undefined} disabled={readOnly || inspection !== null} change={setSky} place={onPlace} />}
        </fieldset>
        {isPhysical(sky) && <PhysicalSkyFields environment={environment} sky={sky} readOnly={readOnly || inspection !== null} onEnvironment={onEnvironment} />}
        <fieldset disabled={ambientDisabled}>
          <legend>环境光</legend>
          {sky.kind === 'physical' && <small>物理天空下天空光由大气算出，环境光不生效</small>}
          <Keyed path="environment.ambient.color" label="环境光颜色" disabled={ambientDisabled}>
            <ColorField label="颜色" ariaLabel="环境光颜色" value={ambient.color} onChange={(color) => set({ ...environment, ambient: { ...ambient, color } }, '环境光颜色', 'ambient_color')} />
          </Keyed>
          <Keyed path="environment.ambient.intensity" label="强度" disabled={ambientDisabled}>
            <NumberField label="强度" value={ambient.intensity} step={0.05} min={0} max={10} onCommit={(v) => set({ ...environment, ambient: { ...ambient, intensity: v } }, '环境光强度', 'ambient_intensity')} />
          </Keyed>
        </fieldset>
        <fieldset disabled={readOnly || inspection !== null}>
          <legend>雾</legend>
          <label className="cc-scene-field is-toggle">
            <span>开启</span>
            <input type="checkbox" aria-label="雾" checked={!!fog} onChange={(e) => onEnvironment(withFog(environment, e.target.checked), e.target.checked ? '打开雾' : '关闭雾')} />
          </label>
          {fog && (
            <>
              <Keyed path="environment.fog.color" label="雾颜色" disabled={readOnly}>
                <ColorField label="颜色" ariaLabel="雾颜色" value={fog.color} onChange={(color) => set({ ...environment, fog: { ...fog, color } }, '雾颜色', 'fog_color')} />
              </Keyed>
              <Keyed path="environment.fog.near" label="起始（m）" disabled={readOnly}>
                <NumberField label="起始（m）" value={fog.near} step={1} min={0.01} max={fog.far - 0.01} onCommit={(v) => set({ ...environment, fog: { ...fog, near: v } }, '雾起始距离', 'fog_near')} />
              </Keyed>
              <Keyed path="environment.fog.far" label="结束（m）" disabled={readOnly}>
                <NumberField label="结束（m）" value={fog.far} step={1} min={fog.near + 0.01} onCommit={(v) => set({ ...environment, fog: { ...fog, far: v } }, '雾结束距离', 'fog_far')} />
              </Keyed>
            </>
          )}
        </fieldset>
      </div>
    </KeysContext.Provider>
  )
}
