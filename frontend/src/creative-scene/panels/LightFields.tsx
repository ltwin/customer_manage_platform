import { rated } from '../fixtures/flash.ts'
import { FixtureControls } from '../fixtures/FixtureControls.tsx'
import { worldOf } from '../state/world.ts'
import { plain, kitFor, fitted, kitLabel, heads, aperture, dimensions } from '../fixtures/catalog.ts'
import type { ObjectUpdate, SceneObject } from '../api.ts'
import { DarkroomSelect } from '../components/DarkroomSelect.tsx'
import { coneAngle, coneDegrees, lightLabels } from '../editing.ts'
import { emittingArea, lightDefaultsOf, maxLightIntensity, mergeLight, worldAreaScale } from '../state/apply.ts'
import type { ShadowState } from '../objects/shadowBudget.ts'
import type { DisplayMode } from '../state/sceneStore.ts'
import { ColorField, Keyed, NumberField } from './Properties.tsx'

type Light = NonNullable<SceneObject['light']>
type LightPatch = NonNullable<ObjectUpdate['light']>

/**
 * The light section (design「属性栏与复制材质」): type, colour, intensity
 * with its unit, shadows, and the fields of point and spot lights. A new
 * type keeps the fields it shares (the server's mergeLight). An area light
 * (data: 面光源) has its shape, width and height, its intensity a luminance
 * with its equivalent luminous intensity beside it, its face scaled by the
 * object's world transform (objects, the scene's). A type change writes the
 * intensity the server would convert to, so the two agree.
 */
export function LightFields({ object, objects, readOnly, display, shadow, onLight, fixtures }: {
  fixtures?: boolean
  object: SceneObject & { light: Light }
  objects: readonly SceneObject[]
  readOnly: boolean
  display: DisplayMode
  /** Whether it casts shadows on surfaces, as the budget picked (objects/shadowBudget.ts). */
  shadow: ShadowState | undefined
  onLight: (patch: LightPatch, label: string, merge?: string) => void
}) {
  const l = { ...lightDefaultsOf(object.light.type), ...object.light }
  const areaScale = l.type === 'area' ? worldAreaScale(objects, object.id) : 1
  const kit = fitted(l)
  const face = aperture(l)
  const basis = kit && worldOf(objects)(object.id).elements
  const measures = basis
    ? dimensions(face.width * Math.hypot(basis[0], basis[1], basis[2]), face.height * Math.hypot(basis[4], basis[5], basis[6]))
    : undefined
  const name = object.name || lightLabels[l.type]
  const retype = (type: Light['type'] | 'studio') => {
    if (type === 'studio') {
      if (kit) return
      const defaults = l.type === 'area' ? {} : { type: 'area' as const, width: 1, height: 1, shape: 'rectangle' as const }
      onLight({ ...defaults, fixture: kitFor('octa') }, `给「${name}」装配摄影灯`)
      return
    }
    if (type === 'area' && kit) {
      onLight({ fixture: plain }, `「${name}」恢复普通面光`)
      return
    }
    const next = mergeLight(object.light, { type }, areaScale, worldAreaScale(objects, object.id))
    onLight({ type, ...(next ? { intensity: next.intensity } : {}) }, `「${name}」改为${lightLabels[type]}`)
  }
  const set = (patch: LightPatch, what: string, merge?: string) => onLight(patch, `调整「${name}」${what}`, merge)
  return (
    <fieldset className="cc-scene-light" disabled={readOnly} aria-label="灯光">
      <legend>灯光</legend>
      {kit && <strong className="cc-kit-title">{heads[kit.head]} · {kitLabel(kit)}</strong>}
      {display !== 'rendered' && <small className="cc-scene-note">灯光在「最终渲染」里生效</small>}
      <div className="cc-scene-field">
        <span>类型</span>
        <DarkroomSelect
          ariaLabel="灯光类型"
          value={kit ? 'studio' : l.type}
          options={[
            ...(fixtures || kit ? [{ value: 'studio' as const, label: '摄影灯' }] : []),
            ...(Object.keys(lightLabels) as Light['type'][]).map((value) => ({ value, label: lightLabels[value] })),
          ]}
          disabled={readOnly}
          onChange={retype}
        />
      </div>
      {(fixtures || kit) && l.type === 'area' && (
        <Keyed path="light.fixture" label="灯头与控光附件" disabled={readOnly}>
          <FixtureControls
            light={l}
            measures={measures}
            disabled={readOnly}
            gallery={fixtures}
            onChange={(fixture) => set({ fixture }, '器材配置')}
          />
        </Keyed>
      )}
      <Keyed path="light.color" label="灯光颜色" disabled={readOnly}>
        <ColorField label="颜色" ariaLabel="灯光颜色" value={l.color} onChange={(color) => set({ color }, '颜色', `${object.id}:light.color`)} />
      </Keyed>
      <Keyed path="light.intensity" label={l.type === 'area' ? '亮度' : '强度'} disabled={readOnly}>
        {rated(kit) ? <label className="cc-scene-field is-toggle">
          <input type="checkbox" checked={l.intensity>0} onChange={e=>set({intensity:e.target.checked ? 18 : 0},'闪光开关')}/>闪光开启
        </label> : <NumberField
          label={l.type === 'directional' ? '强度' : kit ? '基准亮度（cd/m²）' : l.type === 'area' ? '亮度（cd/m²）' : '强度（cd）'}
          value={l.intensity}
          step={l.type === 'directional' || kit ? 0.1 : l.type === 'area' ? 100 : 1}
          min={0}
          max={maxLightIntensity(l.type)}
          onCommit={(v) => set({ intensity: v }, l.type === 'area' ? '亮度' : '强度', `${object.id}:light.intensity`)}
        />}
      </Keyed>
      {l.type === 'area' && !rated(kit) && <small aria-label="等效发光强度">{kit ? '附件前基准 ' : ''}≈ {Math.round(l.intensity * emittingArea(l, areaScale))} cd</small>}
      <label className="cc-scene-field is-toggle">
        <span>投射阴影</span>
        <input type="checkbox" checked={l.cast_shadow} onChange={(e) => onLight({ cast_shadow: e.target.checked }, `${e.target.checked ? '打开' : '关闭'}「${name}」阴影`)} />
      </label>
      {shadow === 'over_budget' && (
        <small className="cc-scene-shadow-over" title="表面最多用 8 张阴影贴图：天空的太阳占 4 张，投影的灯按物件列表的顺序依次占用，平行光 4 张、其他灯 1 张，放不下的灯照常照明但不投影。把这盏灯在物件列表里往前移，或关掉前面某盏灯的阴影，就能让它投影。">
          阴影超出上限
        </small>
      )}
      {l.type === 'directional' && (
        // No step: the default 0.545 lies on no step's grid, and a number input would call it a step mismatch.
        <NumberField label="角径（°，0 为硬影子）" value={l.angular_diameter_deg ?? 0} min={0} max={30} onCommit={(v) => set({ angular_diameter_deg: v }, '角径', `${object.id}:light.angular_diameter_deg`)} />
      )}
      {(l.type === 'point' || l.type === 'spot') && (
        <NumberField label="半径（m，0 为硬影子）" value={l.radius_m ?? 0} step={0.01} min={0} max={10} onCommit={(v) => set({ radius_m: v }, '半径', `${object.id}:light.radius_m`)} />
      )}
      {l.type === 'area' && !kit && (
        <>
          <div className="cc-scene-field">
            <span>形状</span>
            <DarkroomSelect
              ariaLabel="面光源形状"
              value={l.shape ?? 'rectangle'}
              options={[
                { value: 'rectangle', label: '矩形' },
                { value: 'ellipse', label: '椭圆' },
              ]}
              disabled={readOnly}
              onChange={(shape) => onLight({ shape }, `「${name}」改为${shape === 'ellipse' ? '椭圆' : '矩形'}`)}
            />
          </div>
          <NumberField label="宽（m）" value={l.width} step={0.05} min={0.01} max={20} onCommit={(v) => set({ width: v }, '宽', `${object.id}:light.width`)} />
          <NumberField label="高（m）" value={l.height} step={0.05} min={0.01} max={20} onCommit={(v) => set({ height: v }, '高', `${object.id}:light.height`)} />
        </>
      )}
      {(l.type === 'point' || l.type === 'spot') && (
        <>
          <Keyed path="light.distance" label="距离" disabled={readOnly}>
            <NumberField label="距离（m，0 不截断）" value={l.distance} step={0.5} min={0} onCommit={(v) => set({ distance: v }, '距离', `${object.id}:light.distance`)} />
          </Keyed>
          <NumberField label="衰减" value={l.decay} step={0.1} min={0} max={10} onCommit={(v) => set({ decay: v }, '衰减', `${object.id}:light.decay`)} />
        </>
      )}
      {l.type === 'spot' && (
        <>
          <Keyed path="light.angle" label="光锥角" disabled={readOnly}>
            <NumberField label="光锥角（°）" value={coneDegrees(l.angle)} step={1} min={1} max={180} onCommit={(v) => set({ angle: coneAngle(v) }, '光锥角', `${object.id}:light.angle`)} />
          </Keyed>
          <Keyed path="light.penumbra" label="柔化" disabled={readOnly}>
            <NumberField label="柔化" value={l.penumbra} step={0.05} min={0} max={1} onCommit={(v) => set({ penumbra: v }, '柔化', `${object.id}:light.penumbra`)} />
          </Keyed>
        </>
      )}
    </fieldset>
  )
}
