import { useState, useCallback, useMemo, useRef, useEffect } from 'react'
import type { HookArgs } from '../useVfxExtension.tsx'
import type { CompositionBridge } from './document.ts'
import type { VfxSidecarPass } from '../vfxTypes.ts'
import type { LinkMode, Inspection } from './passGraph.ts'
import { ContentSheet } from './ContentSheet.tsx'
import { generateLayerID } from '../../creative-image/api.ts'
import { canAdopt } from '../shot.ts'
import {
  activeCarriers,
  canReissue,
  clippingTop,
  editLabels,
  planContentEdit,
  lockedInStack,
  type Registry,
  type EditPrompt,
  type EditAction,
} from './layerNodes.ts'
import { linkedLayers, linkSummary } from './linkedLayers.ts'

// The image editor and assistant invoke the same commands. Only the scene
// produces render data. All ownership changes go through native history.
export function useLayerContent(
  args: HookArgs,
  {
    busy,
    setBusyCommit,
    report,
    openScene,
  }: {
    busy: boolean
    setBusyCommit: (value: boolean) => void
    report: (error: unknown) => void
    openScene: (request?: CompositionBridge['reissue']) => Promise<void>
  },
) {
  const { bridge, activeLayers, ready, selectLayer, sessionRef, revision } = args
  const enabled = !!bridge
  const [registry, setRegistry] = useState<Registry>({})
  const vfxMetaByLayer = useMemo<Registry>(
    () => (enabled ? activeCarriers(activeLayers, registry) : {}),
    [activeLayers, registry, enabled],
  )
  const [contentPrompt, setContentPrompt] = useState<{ id: string; kind: EditPrompt; revision?: string }>()
  const prompted = contentPrompt && activeLayers.find((l) => l.id === contentPrompt.id)
  const [paintDefault, setPaintDefault] = useState<'paint' | 'clip'>()
  const [sidecarPass, setSidecarPass] = useState<VfxSidecarPass | null>(null)
  const [linksOpen, setLinksOpen] = useState<string>()
  const [notice, setNotice] = useState({ text: '', cursor: null as string | null })
  const setSyncNote = useCallback(
    (text: string) => setNotice({ text, cursor: sessionRef.current?.historyCursor() ?? null }),
    [sessionRef],
  )
  const syncNote = notice.text && notice.cursor === sessionRef.current?.historyCursor() ? notice.text : ''
  useEffect(() => {
    if (!notice.text) return
    const timer = window.setTimeout(() => setSyncNote(''), 4600)
    return () => window.clearTimeout(timer)
  }, [notice, setSyncNote])
  const inspection = useRef<Inspection>({})
  const links = enabled
    ? linkedLayers(
        activeLayers,
        vfxMetaByLayer,
        (a, b) => !!sessionRef.current?.samePixelRoot(a, b),
        inspection.current,
      )
    : []
  const { changed: changedLinks, ready: canRefresh } = linkSummary(links)
  function editableSession(expected = revision) {
    const session = sessionRef.current
    const snap = session?.snapshot()
    if (
      !session ||
      !ready ||
      busy ||
      !expected ||
      !snap?.projected ||
      !canAdopt(expected, snap.base?.revision, !!snap.pendingCount || !!session.pendingStrokes)
    )
      throw Error('图层尚未就绪或已改变，请确认后重试')
    return session
  }
  async function setLinkMode(id: string, mode: LinkMode) {
    const session = editableSession()
    const layer = activeLayers.find((l) => l.id === id)
    const node = layer?.demo_node
    if (node?.type !== 'renderPass' || !links.some((l) => l.id === id && !l.locked))
      throw Error('请选择未锁定的关联图层')
    if (!!node.frozen === (mode === 'frozen')) return
    await session.commitOps({
      label: mode === 'frozen' ? '冻结渲染图层' : '恢复场景更新',
      ops: [{ op: 'update_layers', layers: [{ id, demo_node: { ...node, frozen: mode === 'frozen' } }] }],
    })
  }
  async function changeContent(id: string, action: EditAction, expected = revision) {
    const session = editableSession(expected)
    const plan = planContentEdit(activeLayers, id, action, generateLayerID())
    setBusyCommit(true)
    try {
      await session.commitOps({ label: editLabels[action], ops: plan.ops })
      selectLayer(plan.id, false)
      setSidecarPass(null)
      setSyncNote(
        plan.hidden
          ? '已保留剪贴关系，像素副本暂时隐藏'
          : action === 'rasterize'
            ? '已转为独立像素，更新场景不会覆盖此层'
            : action === 'copy'
              ? '已选中像素副本，原渲染层已隐藏'
              : '已选中绘画层，可以继续落笔',
      )
      return plan.id
    } finally {
      setBusyCommit(false)
    }
  }
  function editContent(id: string, kind: EditPrompt | 'copy', showChoices = false) {
    setLinksOpen(undefined)
    if (kind === 'copy') void changeContent(id, 'copy').catch(report)
    else if (kind === 'paint' && paintDefault && !showChoices && ready)
      void changeContent(id, paintDefault).catch(report)
    else setContentPrompt({ id, kind, revision: ready ? revision : undefined })
  }
  async function reissueLayer(
    id: string,
    hide: boolean,
    expected = revision,
    done?: NonNullable<CompositionBridge['reissue']>['done'],
    signal?: AbortSignal,
  ) {
    editableSession(expected)
    const l = activeLayers.find((l) => l.id === id)
    const node = l?.demo_node
    if (!l || node?.type !== 'raster') throw Error('请选择已经栅格化的图层')
    const m = registry[node.origin]
    if (hide && !l.clipped && clippingTop(activeLayers, l) !== l)
      throw Error('原层为剪贴基底，请保留原层显示')
    if (hide && lockedInStack(l, new Map(activeLayers.map((l) => [l.id, l]))))
      throw Error('原层已锁定，请取消隐藏原层')
    if (m?.kind === '3d-prop' || m?.kind === '3d-shadow')
      return openScene({
        id,
        model: m.model,
        shadow: m.kind === '3d-shadow',
        hide,
        done,
        signal,
      })
    if (m?.kind !== 'composite' || !m.receipt) throw Error('找不到渲染来源')
    await openScene({
      id,
      hide,
      done,
      signal,
      pass: {
        id,
        name: l.name,
        key: m.pass,
        shadow: m.shadow,
        objectId: m.objectId,
        channelId: m.groupId ?? m.lightId,
        members: m.members,
        receipt: m.receipt,
        edited: false,
        locked: false,
      },
    })
  }
  const contentSheet = contentPrompt && prompted && !bridge?.insideScene && (
    <ContentSheet
      layer={prompted}
      kind={contentPrompt.kind}
      automatic={canReissue(prompted, registry)}
      remembered={!!paintDefault}
      canHide={
        !lockedInStack(prompted, new Map(activeLayers.map((l) => [l.id, l]))) &&
        (!!prompted.clipped || clippingTop(activeLayers, prompted) === prompted)
      }
      disabled={!ready || busy || (!!contentPrompt.revision && revision !== contentPrompt.revision)}
      close={() => setContentPrompt(undefined)}
      apply={(action, remember) => {
        setContentPrompt(undefined)
        if (action === 'reissue') {
          if (canReissue(prompted, registry))
            void reissueLayer(prompted.id, remember, contentPrompt.revision).catch(report)
          else void openScene()
          return
        }
        void changeContent(prompted.id, action, contentPrompt.revision)
          .then(() => {
            if (action === 'clip' || action === 'paint') setPaintDefault(remember ? action : undefined)
          })
          .catch(report)
      }}
    />
  )
  return {
    registry,
    setRegistry,
    vfxMetaByLayer,
    sidecarPass,
    setSidecarPass,
    linksOpen,
    setLinksOpen,
    syncNote,
    setSyncNote,
    inspection,
    links,
    changedLinks,
    canRefresh,
    setLinkMode,
    changeContent,
    editContent,
    reissueLayer,
    contentSheet,
  }
}
