import type { SceneRender } from '../api.ts'
import { DarkroomSelect } from '../components/DarkroomSelect.tsx'
import type { Engine } from '../render/engines.ts'
import type { TraceStatus } from '../render/trace/base.ts'
import { tracedFallbackNotice, type Backend, type DisplayMode } from '../state/sceneStore.ts'
import { Slider } from './EnvironmentPanel.tsx'
import { Keyed, KeysContext, type FieldKeys } from './Properties.tsx'

type RenderPatch = Partial<SceneRender>

const engineNames: Record<Engine, string> = { workbench: '工作台', realtime_gi: '实时 GI' }

export { SHADOW_FALLBACK_NOTICE } from '../state/sceneStore.ts'

/**
 * The world-space layer's note beside the backend (S1 design「降级与提示」, S2 design「提示文字」): none when it draws
 * in full or is switched off by hand. Ready with its probes still warming, it still prepares; at tier 2 only the
 * reflections take the simplified geometry, the probes trace it at either tier.
 */
function traceNote(trace: TraceStatus, warming: boolean): string | null {
  switch (trace.state) {
    case 'off':
      return trace.reason === 'compatibility' ? '兼容模式：未绘制屏幕外的光照与反射' : trace.reason === 'device' ? '当前设备不支持屏幕外的光照与反射' : null
    case 'preparing':
      return '正在准备屏幕外的光照与反射'
    case 'ready':
      if (warming) return '正在准备屏幕外的光照与反射'
      if (trace.mapsOver) return `贴图过多：${trace.mapsOver} 张贴图在屏幕外的光照与反射里按材质参数显示`
      return trace.tier === 'proxy' ? '场景较大：屏幕外的反射使用简化几何' : null
    case 'tooLarge':
      return '场景过大：未绘制屏幕外的光照与反射'
    case 'failed':
      return '屏幕外的光照与反射暂时不可用'
  }
}

/**
 * The render tab (R2 design「属性区选项卡」): the renderer, the lit look's exposure (under a physical sky the
 * default camera's, for views without a camera: ambient metering with a
 * compensation or by hand at an EV100, W2 and Epic revision v5) and, read
 * only, the renderer backend the viewport draws with and, in the real-time
 * GI, its world-space layer's state. Each field writes set_render with only
 * itself; the exposure drag folds by its merge key as before.
 */
export function RenderPanel({ render, composite, backend, trace, warming, shadowFallbackNote = false, finalGatherFallbackNote = false, sharedTraceFallbackNote = false, readOnly, display, physical, keys, onRender }: {
  render: SceneRender
  composite?: boolean
  backend: Backend | null
  /** The viewport's world-space layer, once known (sceneStore ui.trace). */
  trace: TraceStatus | null
  /** Its probes still warming in the background (sceneStore ui.probesWarming). */
  warming: boolean
  /** Latest manual export fell back from traced shadows while keeping reflections & probes (Q4 J6). */
  shadowFallbackNote?: boolean
  finalGatherFallbackNote?: boolean
  sharedTraceFallbackNote?: boolean
  readOnly: boolean
  display: DisplayMode
  /** The sky is physical: the lit look is exposed by the default camera's exposure, not compensated. */
  physical: boolean
  keys?: FieldKeys
  onRender: (patch: RenderPatch, label: string, merge?: string) => void
}) {
  const manual = render.exposure_mode === 'manual'
  const fallback = tracedFallbackNotice(shadowFallbackNote, finalGatherFallbackNote, sharedTraceFallbackNote)
  const gi = render.engine === 'realtime_gi'
  const note = gi && trace !== null ? traceNote(trace, warming) : null
  return (
    <KeysContext.Provider value={keys ?? null}>
      <div className="cc-scene-props cc-scene-render" aria-label="渲染" role="tabpanel">
        <fieldset disabled={readOnly}>
          <legend>渲染器</legend>
          <div className="cc-scene-field">
            <span>渲染引擎</span>
            <DarkroomSelect
              ariaLabel="渲染器"
              value={render.engine}
              disabled={readOnly}
              options={[
                { value: 'workbench', label: '工作台' },
                { value: 'realtime_gi', label: '实时 GI' },
                { value: 'path_tracing', label: '路径追踪 · 规划中', disabled: true },
              ]}
              onChange={(engine) => {
                if (engine !== 'path_tracing') onRender({ engine }, `渲染器改为${engineNames[engine]}`)
              }}
            />
          </div>
          {composite ? <small className="cc-scene-note">合成预览与分层回传共用此引擎。移动时显示交互预览。</small> : display !== 'rendered' && <small className="cc-scene-note">渲染器只作用于「最终渲染」和材质光照导出</small>}
          {gi && !composite && (trace?.state === 'ready' ? <small>画面外的物体也会出现在反射里，也会把光反弹进画面。正交视图按工作台显示。</small> : <small>只计算画面里可见的表面：画面外和被遮挡的物体不产生反弹光，也不出现在反射里。正交视图按工作台显示。</small>)}
        </fieldset>
        <fieldset disabled={readOnly}>
          <legend>曝光</legend>
          {!composite && display !== 'rendered' && <small className="cc-scene-note">曝光只作用于「最终渲染」和材质光照导出</small>}
          {!physical && (
            <Keyed path="render.exposure_ev" label="曝光补偿（EV）" disabled={readOnly}>
              <Slider label="曝光补偿（EV）" value={render.exposure_ev} min={-10} max={10} step={0.1} onCommit={(v) => onRender({ exposure_ev: v }, '调整曝光补偿', 'render.exposure_ev')} />
            </Keyed>
          )}
          <div className="cc-scene-segmented" role="group" aria-label="默认摄像机曝光">
            <button type="button" aria-pressed={!manual} disabled={!physical} onClick={() => manual && onRender({ exposure_mode: 'ambient' }, '默认摄像机改为环境测光')}>
              环境测光
            </button>
            <button type="button" aria-pressed={manual} disabled={!physical} onClick={() => !manual && onRender({ exposure_mode: 'manual' }, '默认摄像机改为手动曝光')}>
              手动
            </button>
          </div>
          {manual ? (
            <Keyed path="render.exposure_ev100" label="默认曝光（EV100）" disabled={readOnly || !physical}>
              <Slider label="默认曝光（EV100）" value={render.exposure_ev100} min={-10} max={20} step={1 / 3} disabled={!physical} onCommit={(v) => onRender({ exposure_ev100: v }, '调整默认曝光', 'render.exposure_ev100')} />
            </Keyed>
          ) : (
            <Keyed path="render.exposure_compensation" label="环境测光补偿（档）" disabled={readOnly || !physical}>
              <Slider label="环境测光补偿（档）" value={render.exposure_compensation} min={-5} max={5} step={1 / 3} disabled={!physical} onCommit={(v) => onRender({ exposure_compensation: v }, '调整环境测光补偿', 'render.exposure_compensation')} />
            </Keyed>
          )}
          {physical ? (
            <>
              {manual ? <small>参考：晴天 15 · 阴天 12–13 · 日落 9–12 · 蓝调时刻 5–8 · 城市夜景 3–5 · 月光 −3 · 银河 −7</small> : <small>按场景的环境光测光，不看画面：入夜后平滑变暗，满月之夜约比正午暗 2.5 档、新月之夜约 3.5 档</small>}
              <small>只用于视口的自由视角和助手的临时视点，摄像机用自己的曝光</small>
            </>
          ) : (
            <small>默认摄像机的曝光只在物理天空下生效</small>
          )}
        </fieldset>
        <fieldset>
          <legend>渲染后端</legend>
          <div
            className="cc-scene-backend-readout"
            data-state={backend === null ? 'unknown' : backend.kind === 'webgpu' && !backend.compatibility ? 'webgpu' : 'compat'}
          >
            <span className="cc-scene-backend-dot" aria-hidden="true" />
            <output aria-label="渲染后端">{backend === null ? '—' : backend.kind === 'webgpu' && !backend.compatibility ? 'WebGPU' : '兼容模式'}</output>
          </div>
          {note && <small className="cc-scene-note">{note}</small>}
          {gi && fallback && <small className="cc-scene-note">{fallback}</small>}
        </fieldset>
      </div>
    </KeysContext.Provider>
  )
}
