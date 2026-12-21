import { Check, Sparkles } from 'lucide-react'
import type { EvaluatedScene } from '../../creative-scene/api.ts'
import type { SceneModel } from '../../creative-scene/models/cache.ts'
import { subtree } from '../../creative-scene/state/apply.ts'
import { SceneReferences } from '../ReferenceTray.tsx'
import { binding } from '../shot.ts'
import { captureChannelAStructure, captureChannelBForeground } from '../scene3dPasses.ts'
import type { SceneCompositeBridge, Target } from '../vfxTypes.ts'
import { entryFor, renderables } from './document.ts'
import { QuickTools, Output, CompositeViews } from './Tools.tsx'
import type { CompositionTools } from './useComposition.ts'

type Props = {
  c: CompositionTools
  scene: EvaluatedScene
  bridge: SceneCompositeBridge
  sceneId: string
  cameraId: string | null
  models: Readonly<Record<string, SceneModel>>
  picked?: Target
  locked: boolean
  pending: boolean
  canMatch: boolean
  inspecting: boolean
  match: (place?: boolean) => void
  toggle: () => void
}
export function SceneBar({
  c,
  scene,
  bridge,
  sceneId,
  cameraId,
  models,
  picked,
  locked,
  pending,
  canMatch,
  inspecting,
  match,
  toggle,
}: Props) {
  const { scope, configure } = c
  const tracked = picked && bridge.workspace.bindings[picked.id]
  const many = c.selected.length > 1
  const target = scope.selection && !many ? picked : undefined
  const selected = scope.selection && many ? subtree(scene.objects, c.selected) : undefined
  const ids = target ? subtree(scene.objects, [target.id]) : selected
  const visible = renderables(scene.objects).filter(
    (o) => (!ids || ids.has(o.id)) && entryFor(c.doc, o.id).flags.visible,
  )
  const canCapture =
    !pending && !c.panelOpen && !bridge.busyAction && (!scope.selection || !!ids) && visible.length > 0
  const canRender =
    canCapture && visible.some((o) => !c.doc.entries[o.id]?.image && !c.doc.entries[o.id]?.fittedProxy)
  const shared = {
    scene,
    composition: c.doc,
    native: c.native,
    models,
    cameraId: cameraId ?? bridge.initialCameraId,
    target,
    selected,
  }
  const sendGuide = () =>
    c.transfer(scope.lighting ? '正在渲染构图、深度和场景光影…' : '正在抓取 3D 构图与深度…', async () => {
      const keepObjects = new Set(
        Object.values(bridge.workspace.bindings)
          .filter((b) => b.refs.length)
          .map((b) => b.id),
      )
      const payload = await captureChannelAStructure({
        ...shared,
        strictLock: scope.strict,
        lighting: scope.lighting,
        keepObjects,
      })
      bridge.onSendChannelA({
        ...payload,
        keepSelection: !!c.link?.selection && scope.keepSelection,
        cameraVersion: bridge.match.version,
      })
    })
  const sendGeometry = () =>
    c.transfer('正在渲染 3D 透明图层…', async () => {
      const payload = await captureChannelBForeground({
        ...shared,
        sceneId,
        scope: scope.geometry,
        side: Math.max(bridge.size.width, bridge.size.height),
        dofEnabled:
          scope.dof ?? !!scene.objects.find((o) => o.id === shared.cameraId)?.camera?.depth_of_field,
        separateShadow: scope.shadow,
        targetLayerId: c.link?.keepNative ? null : (bridge.reeditTargetLayer?.id ?? null),
      })
      await bridge.onCommitChannelB(payload)
    })
  const advanced = (
    <>
      <strong>机位与构图</strong>
      <button
        onClick={() => {
          c.reset()
          c.flipPlate()
        }}
      >
        {c.platePlacement === 'front' ? '底图置后' : '叠前校对'}
      </button>
      <label className="vfx-scene-plate-slider" title="仅用于 3D 空间校对透视">
        照片底图
        <input
          type="range"
          min={0}
          max={100}
          value={c.plateOpacity}
          onChange={(e) => c.setPlateOpacity(+e.target.value)}
        />
        <span className="vfx-mono">{c.plateOpacity}%</span>
      </label>
      <label className="cx-check">
        <input
          type="checkbox"
          checked={scope.selection}
          onChange={(e) => configure({ selection: e.target.checked })}
        />
        仅所选物件
      </label>
      <label className="cx-check" title="让 AI 优先保持 3D 轮廓。精确结构请使用直接渲染">
        <input
          type="checkbox"
          checked={scope.strict}
          onChange={(e) => configure({ strict: e.target.checked })}
        />
        优先轮廓
      </label>
      <label className="cx-check" title="按当前机位和渲染器输出场景灯光和投影，生成前可核对">
        <input
          type="checkbox"
          checked={scope.lighting}
          onChange={(e) => configure({ lighting: e.target.checked })}
        />
        附带场景光影
      </label>
      {c.link?.selection && (
        <label className="cx-check" title="保留手绘范围和孔洞，取消勾选则按物件轮廓重新选区">
          <input
            type="checkbox"
            checked={scope.keepSelection}
            onChange={(e) => configure({ keepSelection: e.target.checked })}
          />
          保留 2D 选区
        </label>
      )}
      <strong>原生几何渲染</strong>
      {!scope.selection && (
        <div className="cx-segment" title="选择渲染范围">
          <button
            aria-pressed={scope.geometry === 'foreground'}
            onClick={() => configure({ geometry: 'foreground' })}
          >
            仅前景
          </button>
          <button aria-pressed={scope.geometry === 'all'} onClick={() => configure({ geometry: 'all' })}>
            全部可见
          </button>
        </div>
      )}
      <label className="cx-check" title="使用 3D 相机真实物理景深">
        <input
          type="checkbox"
          checked={scope.dof ?? !!scene.objects.find((o) => o.id === shared.cameraId)?.camera?.depth_of_field}
          onChange={(e) => configure({ dof: e.target.checked })}
        />
        景深虚化
      </label>
      <label className="cx-check" title="仅在其他物件上有实际投影时生成，可用「接影地面」建立支撑面">
        <input
          type="checkbox"
          checked={scope.shadow}
          onChange={(e) => configure({ shadow: e.target.checked })}
        />
        附带场景投影
      </label>
      <small>原生几何渲染保留材质与景深。投影需要其他接影物件，图像和代理请用分层回传。</small>
      <button className="cx-native" disabled={!canRender} onClick={() => void sendGeometry()}>
        <Check />
        {c.link?.keepNative
          ? '另存为图层 · 保留手修或锁定层'
          : bridge.reeditTargetLayer
            ? '原位刷新「' + bridge.reeditTargetLayer.name + '」'
            : '渲染为图层'}
      </button>
    </>
  )
  return (
    <div className="cx cx-bar" role="region" aria-label="合成工具" inert={locked}>
      <QuickTools
        c={c}
        match={() => {
          c.end()
          match()
        }}
        canMatch={canMatch}
      />
      <div className="cx-row cx-line">
        <CompositeViews c={c} inCamera={!!cameraId} toggle={toggle} />
        {picked && !inspecting && (
          <>
            <button
              disabled={!canMatch || c.locked(picked.id)}
              onClick={() => {
                c.end()
                match(true)
              }}
            >
              点选落地
            </button>
            <SceneReferences
              key={picked.id}
              target={tracked ? { ...tracked, name: picked.name } : binding(picked)}
              change={bridge.workspace.change}
            />
          </>
        )}
        <button
          disabled={!canCapture}
          onClick={() => void sendGuide()}
          title={
            canCapture
              ? c.link?.selection && scope.keepSelection
                ? '保留原选区，用物件结构引导 AI'
                : scope.selection
                  ? '按所选物件的可见轮廓建立 AI 选区'
                  : '使用整场构图和对应设定图'
              : '选中入镜物件，或在单件与 AI 选项中取消「仅所选物件」'
          }
        >
          <Sparkles />
          用作 AI 构图
        </button>
        <Output c={c} pending={pending} advanced={advanced} />
      </div>
    </div>
  )
}
