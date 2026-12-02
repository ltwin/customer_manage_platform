import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MutableRefObject } from 'react'
import { createPortal } from 'react-dom'
import { Bone, Grid2X2, Grid3X3, Plus, Search } from 'lucide-react'
import { currentAccount } from '../../creative-canvas/editor/api.ts'
import { mediaTicket, invalidateMediaTicket } from '../../creative-canvas/editor/media.ts'
import { builtinPoseThumbnail } from '../../creative-canvas/assets/builtin.ts'
import { useCatalog } from '../../creative-canvas/assets/useLibrary.ts'
import type { SceneObject } from '../api.ts'
import { DarkroomSelect } from '../components/DarkroomSelect.tsx'
import { builtinPoseCategories, filterBuiltinPoses } from '../pose/builtin.ts'
import { listPoseAssets, poseConflict, poseRequestFields, poseWriteAttempt, readPoseRevision, savePoseRevision, stagePoseThumbnail, type PoseAssetRow, type PoseWriteResult } from '../pose/api.ts'
import { checkPoseCompatibility, computePosePatch, extractPoseAsset, mergePoseAssetBones, removePoseAssetBones, type PoseAsset, type PoseSnapshot, type PoseTarget } from '../pose/library.ts'
import { usePoseShelfGesture, type BlendContext, type ShelfPose } from '../pose/shelfGesture.ts'
import { poseBodyChain } from '../pose/names.ts'
import { mergePose, type PosePatch } from '../pose/stored.ts'
import { ContextMenu, type MenuItem } from './ContextMenu.tsx'
import { ExportPoseDialog } from './ExportPoseDialog.tsx'
import { PoseTargetPicker } from './PoseTargetPicker.tsx'
import { capturePose, defaultHips, type PoseCapture } from '../pose/capture.ts'

type Card = { id: string; title: string; pose?: PoseSnapshot; image?: string; asset?: PoseAssetRow; error?: string }
type Picker = { card: ShelfPose; mirror: boolean }
type PendingRevision = { assetID: string; pose: PoseAsset; title: string; write: ReturnType<typeof poseWriteAttempt<PoseWriteResult>> }
type DraftAssetPage = { items: PoseAssetRow[]; cursor: string }

export type PoseShelfSlotProps = {
  visible: boolean
  objects: readonly SceneObject[]
  poseMode: boolean
  selectedBones: readonly string[]
  captureObjectID?: string | null
  readOnly: boolean
  blocked: boolean
  refresh: number
  onRefresh(): void
  saveReason?: string
  onSave(): void
  capture(): PoseCapture | null
  getTarget(id: string): PoseTarget
  getBlendContext(): BlendContext | null
  pickDrop(x: number, y: number): { id: string; name: string; row?: HTMLElement } | null
  apply(card: ShelfPose, id: string, mirror: boolean, selectedBones?: readonly string[]): void
  commitBlend(id: string, patch: PosePatch, title: string): void
  setDragging(dragging: boolean): void
  cancelPreviewRef?: MutableRefObject<(() => boolean) | null>
  notify(message: string): void
  viewport: HTMLElement | null
}

const message = (error: unknown) => error instanceof Error ? error.message : '姿态操作未完成'
const option = ({ id, name }: { id: string; name: string }) => ({ value: id, label: name })

function PoseImage({ card }: { card: Card }) {
  const revision = card.asset?.content_revision_id
  const thumbnailRevision = card.asset?.unavailable ? undefined : revision
  const [url, setURL] = useState<string>()
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    if (!thumbnailRevision) return
    let active = true
    void mediaTicket(thumbnailRevision, 'thumbnail', 'display').then(
      (ticket) => { if (active) setURL(ticket.url) },
      () => { if (active) setURL(undefined) },
    )
    return () => { active = false }
  }, [thumbnailRevision, retry])
  const image = card.image ?? url
  return <span className="cc-pose-card-image">
    {image ? <img src={image} width={256} height={256} alt="" decoding="async" draggable={false}
      onError={() => {
        setURL(undefined)
        if (thumbnailRevision && retry === 0) {
          invalidateMediaTicket(thumbnailRevision, 'thumbnail')
          setRetry(1)
        }
      }} /> : <Bone size={22} aria-hidden="true" />}
  </span>
}

function usePersonalPoses(enabled: boolean, q: string, group: string, tag: string, refresh: number) {
  const [page, setPage] = useState<DraftAssetPage>({ items: [], cursor: '' })
  const [loaded, setLoaded] = useState<ReadonlyMap<string, PoseAsset | string>>(new Map())
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [more, setMore] = useState(false)
  const request = useRef<AbortController | null>(null)
  const extra = useRef<AbortController | null>(null)
  const latestRevisions = useRef(new Map<string, string>())
  useEffect(() => {
    if (!enabled) return
    const controller = new AbortController()
    request.current = controller
    setLoading(true)
    setError('')
    setPage({ items: [], cursor: '' })
    setMore(false)
    const timer = window.setTimeout(() => {
      void listPoseAssets({ q, group, tag }, '', controller.signal)
        .then((result) => {
          if (!controller.signal.aborted) {
            for (const item of result.items) {
              const known = latestRevisions.current.get(item.id)
              if (known && Number(item.revision) >= Number(known)) latestRevisions.current.delete(item.id)
            }
            setPage({ items: result.items, cursor: result.next_cursor })
          }
        }, (error: unknown) => { if (!controller.signal.aborted) setError(message(error)) })
        .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    }, q ? 180 : 0)
    return () => { clearTimeout(timer); controller.abort(); extra.current?.abort() }
  }, [enabled, q, group, tag, refresh])
  useEffect(() => {
    if (!enabled) return
    let active = true
    const revisions = page.items.map((row) => row.content_revision_id)
    setLoaded((old) => new Map([...old].filter(([id]) => revisions.includes(id))))
    for (const row of page.items) {
      if (row.unavailable) continue
      const id = row.content_revision_id
      const inline = row.content?.payload
      const body = inline && 'pose' in inline ? Promise.resolve(inline.pose) : readPoseRevision(id)
      const remember = (pose: PoseAsset | string) => {
        if (active) setLoaded((old) => new Map(old).set(id, pose))
      }
      void body.then(remember, (error: unknown) => remember(message(error)))
    }
    return () => { active = false }
  }, [enabled, page.items])
  return {
    page, loaded, loading, error, more,
    revisionOf(asset: PoseAssetRow) {
      const known = latestRevisions.current.get(asset.id)
      return known && Number(known) > Number(asset.revision) ? known : asset.revision
    },
    applySaved(assetID: string, result: PoseWriteResult, pose: PoseAsset) {
      latestRevisions.current.set(assetID, result.revision)
      setPage((old) => ({
        ...old,
        items: old.items.map((item) => item.id === assetID
          ? { ...item, revision: result.revision, content_revision_id: result.content_revision_id }
          : item),
      }))
      setLoaded((old) => new Map(old).set(result.content_revision_id, pose))
    },
    loadMore() {
      if (more || !page.cursor || request.current?.signal.aborted) return
      const controller = new AbortController()
      extra.current = controller
      setMore(true)
      setError('')
      void listPoseAssets({ q, group, tag }, page.cursor, controller.signal).then((result) => {
        if (!controller.signal.aborted) setPage((old) => ({ items: [...old.items, ...result.items], cursor: result.next_cursor }))
      }, (error: unknown) => { if (!controller.signal.aborted) setError(message(error)) })
        .finally(() => { if (!controller.signal.aborted) setMore(false) })
    },
  }
}

export function PoseShelfSlot(props: PoseShelfSlotProps) {
  const { visible, readOnly, blocked, poseMode, refresh, onRefresh, notify } = props
  const [source, setSource] = useState<'mine' | 'builtin'>('mine')
  const [query, setQuery] = useState('')
  const [group, setGroup] = useState('')
  const [tag, setTag] = useState('')
  const [category, setCategory] = useState('')
  const [large, setLarge] = useState(false)
  const [selection, select] = useState<string>()
  const [menu, setMenu] = useState<{ id: string; x: number; y: number }>()
  const [picker, setPicker] = useState<Picker>()
  const [exporting, setExport] = useState<ShelfPose>()
  const [mirror, setMirror] = useState(false)
  const [revisionError, setRevisionError] = useState('')
  const [savingRevision, setSavingRevision] = useState(false)
  const revision = useRef<PendingRevision | null>(null)
  const grid = useRef<HTMLDivElement>(null)
  const { catalog, error: catalogError } = useCatalog(refresh)
  const personal = usePersonalPoses(visible && source === 'mine', query, group, tag, refresh)
  const cards: Card[] = source === 'builtin'
    ? filterBuiltinPoses(query, category).map((pose) => ({ id: pose.id, title: pose.label, pose, image: builtinPoseThumbnail(pose.id) }))
    : personal.page.items.map((asset) => {
      const pose = personal.loaded.get(asset.content_revision_id)
      return { id: asset.id, title: asset.title, asset, pose: typeof pose === 'string' ? undefined : pose,
        error: asset.unavailable ? '姿态内容不可用' : typeof pose === 'string' ? pose : undefined }
    })
  const selected = cards.find((card) => card.id === selection)
  const menuCard = cards.find((card) => card.id === menu?.id)
  const context = visible && poseMode ? props.getBlendContext() : null
  const gesture = usePoseShelfGesture({
    ...props,
    blocked: blocked || !visible || !!picker || !!exporting || !!menu,
    onMirrorChange: setMirror,
    applyDrop: (card, id, mirror) => props.apply(card, id, mirror),
  })
  const { cancelPreviewRef } = props
  useLayoutEffect(() => {
    if (!cancelPreviewRef) return
    cancelPreviewRef.current = gesture.cancelPreview
    return () => {
      cancelPreviewRef.current = null
    }
  }, [cancelPreviewRef, gesture.cancelPreview])
  useEffect(() => {
    if (!visible || blocked) {
      setPicker(undefined)
      setExport(undefined)
      setMenu(undefined)
    }
  }, [visible, blocked])

  const asPose = (card: Card): ShelfPose | null => card.pose ? { id: card.id, title: card.title, pose: card.pose } : null
  function activate(card: Card, mirrorHint?: boolean) {
    select(card.id)
    if (!poseMode || blocked) return
    const target = props.getBlendContext()
    const ready = asPose(card)
    if (!target || !ready) return notify(card.error ?? (target ? '姿态正在加载' : '当前角色无法套用姿态'))
    gesture.startPreview(ready, mirrorHint)
  }
  function chooseTarget(card: Card, mirrorIt = false) {
    gesture.cancelPreview()
    const ready = asPose(card)
    if (ready && !blocked) setPicker({ card: ready, mirror: mirrorIt })
  }
  function navigate(e: KeyboardEvent<HTMLDivElement>) {
    if (!poseMode || blocked || e.nativeEvent.isComposing || !(e.target instanceof HTMLButtonElement) || !e.target.dataset.poseCard) return
    const columns = (grid.current && window.getComputedStyle(grid.current).gridTemplateColumns.split(' ').length) || 1
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns }[e.key]
    if (!step) return
    e.preventDefault()
    e.stopPropagation()
    const focused = e.target.dataset.poseCard
    const index = cards.findIndex((card) => card.id === focused)
    const next = cards[Math.max(0, Math.min(cards.length - 1, index + step))]
    if (next && next.id !== cards[index]?.id) {
      grid.current?.querySelector<HTMLButtonElement>(`[data-pose-card="${CSS.escape(next.id)}"]`)?.focus()
      activate(next, e.ctrlKey || e.altKey ? true : undefined)
    }
  }

  async function runRevision(pending: PendingRevision) {
    if (savingRevision || blocked) return
    revision.current = pending
    setSavingRevision(true)
    setRevisionError('')
    try {
      const result = await pending.write.run()
      personal.applySaved(pending.assetID, result, pending.pose)
      revision.current = null
      onRefresh()
      notify(`「${pending.title}」已保存`)
    } catch (error) {
      if (poseConflict(error)) {
        revision.current = null
        setRevisionError('内容已被其他窗口修改，本机这次修改未保存')
        onRefresh()
      } else if (!pending.write.pendingReplay) {
        revision.current = null
        setRevisionError(message(error))
      } else {
        setRevisionError('保存结果尚未确认，重试会继续同一次保存')
      }
    } finally {
      setSavingRevision(false)
    }
  }
  function update(card: Card, pose: PoseAsset, render?: () => Promise<Blob>) {
    const asset = card.asset
    const account = currentAccount()
    if (!asset || !account || blocked || revision.current) return
    const expectedRevision = personal.revisionOf(asset)
    const write = poseWriteAttempt((envelope) => savePoseRevision(account, asset.id, {
      ...poseRequestFields(envelope),
      payload: {
        expected_revision: expectedRevision,
        pose,
        ...(envelope.thumbnailUploadId ? { thumbnail_upload_id: envelope.thumbnailUploadId } : {}),
      },
    }), render && (async () => {
      const png = await render()
      if (currentAccount() !== account) throw new Error('账号已变化，请重新打开姿态架')
      return stagePoseThumbnail(png)
    }))
    void runRevision({ assetID: asset.id, pose, title: card.title, write })
  }

  function actions(card: Card): Exclude<MenuItem, string | { section: string }>[] {
    const specific = !card.pose ? (card.error ?? '姿态正在加载') : readOnly ? '当前场景只读' : undefined
    const applyDisabled = !!specific || blocked
    const list = [{
      label: poseMode ? '套用到其他角色…' : '套用姿态…',
      disabled: applyDisabled, hint: specific, run: () => chooseTarget(card),
    }]
    if (!poseMode) list.push({
      label: '镜像套用…', disabled: applyDisabled || card.pose?.rig_kind !== 'humanoid',
      hint: specific ?? (card.pose?.rig_kind === 'skeleton' ? '仅标准人形姿态支持' : undefined), run: () => chooseTarget(card, true),
    })
    const original = card.asset && card.pose ? personal.loaded.get(card.asset.content_revision_id) : null
    if (!card.asset) return list
    const current = props.getBlendContext()
    const activeTarget = props.captureObjectID ? props.getTarget(props.captureObjectID) : null
    const maintenance = specific ?? (blocked ? '当前无法编辑' : revision.current ? '请先处理待确认的保存' : undefined)
    const incoming = current?.selectedBones.length ? extractPoseAsset(current.target, {
      scope: 'selected', selectedBones: current.selectedBones,
      includeHipsPosition: current.selectedBones.includes('hips') && !!current.target.pose?.hips?.position?.some((value) => value !== 0),
    }) : null
    const originalPose = original && typeof original !== 'string' ? original : null
    const sameRig = !!(originalPose && current?.target.rig &&
      originalPose.rig_kind === (current.target.rig.prepared ? 'humanoid' : 'skeleton') &&
      (originalPose.rig_kind === 'humanoid' || originalPose.skeleton_fingerprint === current.target.rig.skeleton.fingerprint))
    const missingLegBasis = !!(originalPose && incoming && originalPose.rig_kind === 'humanoid' &&
      originalPose.leg_length_m !== undefined && incoming.leg_length_m === undefined && incoming.bones.hips?.position)
    const removed = originalPose && sameRig && props.selectedBones.length
      ? removePoseAssetBones(originalPose, props.selectedBones) : null
    const thumbCompat = originalPose && activeTarget ? checkPoseCompatibility(originalPose, activeTarget) : null
    const noSelected = !props.selectedBones.length ? '在姿态模式中先选中骨骼' : undefined
    const replaceReason = maintenance ?? props.saveReason
    const addReason = maintenance ?? noSelected ?? (!sameRig || !incoming ? '姿态与当前角色的骨架不兼容' : missingLegBasis ? '当前角色缺少腿长基准，无法并入骨盆位移' : undefined)
    const removeReason = maintenance ?? noSelected ?? (!sameRig ? '姿态与当前角色的骨架不兼容' : undefined) ?? removed?.error ??
      (removed?.pose && originalPose && Object.keys(removed.pose.bones).length === Object.keys(originalPose.bones).length ? '选中骨骼尚未收录' : undefined)
    const thumbReason = replaceReason ?? (!thumbCompat?.compatible ? (thumbCompat?.reason ?? '姿态与当前角色的骨架不兼容') : undefined)
    const action = (label: string, hint: string | undefined, run: () => void) => ({ label, hint, disabled: !!hint, run })
    return [...list,
      action('用当前姿态替换', replaceReason, () => {
        gesture.cancelPreview()
        const now = props.capture()
        const pose = now && capturePose(now, 'all', defaultHips(now, 'all'))
        if (now && pose) update(card, pose, () => now.render())
        else notify('当前角色没有可收录的骨骼')
      }),
      action('加入选中骨骼', addReason, () => {
        gesture.cancelPreview()
        if (originalPose && incoming) update(card, mergePoseAssetBones(originalPose, incoming))
      }),
      action('移除选中骨骼', removeReason, () => {
        gesture.cancelPreview()
        if (removed?.pose) update(card, removed.pose)
      }),
      action('重新生成缩略图', thumbReason, () => {
        gesture.cancelPreview()
        const now = props.capture()
        if (!now || !originalPose) return
        const compat = checkPoseCompatibility(originalPose, now.target)
        if (!compat.compatible) return notify(compat.reason ?? '姿态与当前角色的骨架不兼容')
        const { patch } = computePosePatch(originalPose, { ...now.target, pose: undefined }, { t: 1 })
        const renderedPose = mergePose(undefined, patch)
        const keys = Object.keys(originalPose.bones)
        update(card, originalPose, () => now.render(keys, renderedPose))
      }),
      action('导出为内置姿态 JSON', specific ?? (card.pose?.rig_kind !== 'humanoid' ? '仅标准人形姿态支持' : undefined), () => {
        gesture.cancelPreview()
        const ready = asPose(card)
        if (ready) setExport(ready)
      }),
    ]
  }

  return <section className="cc-scene-pose-shelf" aria-label="姿态架" hidden={!visible}
    onKeyDown={(e) => { if (e.key === 'Escape' && menu) { e.preventDefault(); e.stopPropagation(); setMenu(undefined) } }}>
    <div className="cc-pose-toolbar" onClick={(e) => { if (e.target === e.currentTarget) gesture.cancelPreview() }}>
      <div className="cc-pose-segment" role="group" aria-label="姿态来源">
        <button type="button" aria-pressed={source === 'mine'} onClick={() => { gesture.cancelPreview(); setSource('mine'); select(undefined) }}>我的</button>
        <button type="button" aria-pressed={source === 'builtin'} onClick={() => { gesture.cancelPreview(); setSource('builtin'); select(undefined) }}>内置</button>
      </div>
      <label className="cc-pose-search"><Search size={14} /><input type="search" aria-label="搜索姿态" value={query} placeholder="搜索姿态" onChange={(e) => setQuery(e.target.value)} /></label>
      {source === 'builtin' ?
        <DarkroomSelect ariaLabel="姿态品类" value={category} onChange={setCategory} options={[{ value: '', label: '全部' }, ...builtinPoseCategories.map(({ id, label }) => ({ value: id, label }))]} /> :
        <>
          <DarkroomSelect ariaLabel="分组筛选" value={group} onChange={setGroup} searchable options={[{ value: '', label: '全部分组' }, ...(catalog?.groups ?? []).map(option)]} />
          <DarkroomSelect ariaLabel="标签筛选" value={tag} onChange={setTag} searchable options={[{ value: '', label: '全部标签' }, ...(catalog?.tags ?? []).map(option)]} />
        </>}
      <div className="cc-pose-segment cc-pose-size" role="group" aria-label="卡片大小">
        <button type="button" aria-label="紧凑卡片" title="紧凑卡片" aria-pressed={!large} onClick={() => setLarge(false)}><Grid3X3 size={14} /></button>
        <button type="button" aria-label="大卡片" title="大卡片" aria-pressed={large} onClick={() => setLarge(true)}><Grid2X2 size={14} /></button>
      </div>
      <span className="cc-pose-mode-hint">{poseMode ? '单击预览调强度 · 双击直接套用' : '拖到角色或双击选择目标'}</span>
      <button type="button" className="btn is-sm cc-pose-save-button" title={props.saveReason} disabled={!!props.saveReason || blocked}
        onClick={() => { gesture.cancelPreview(); props.onSave() }}><Plus size={14} />存为姿态…</button>
    </div>
    {readOnly && <p className="cc-pose-note" role="status">当前场景只读</p>}
    {source === 'mine' && (personal.error || catalogError) && <div className="cc-pose-error" role="alert">{personal.error || catalogError} <button className="btn is-sm" type="button" onClick={onRefresh}>重新加载</button></div>}
    {(revisionError || savingRevision) && <div className="cc-pose-operation" role={revisionError ? 'alert' : 'status'}>
      <span>{savingRevision ? '正在保存姿态版本…' : revisionError}</span>
      {!!revision.current && !savingRevision && <button type="button" className="btn is-sm" disabled={blocked} onClick={() => {
        if (revision.current) void runRevision(revision.current)
      }}>重试保存</button>}
      {!savingRevision && (!revision.current || !revision.current.write.pendingReplay) && <button type="button" className="btn is-sm" onClick={() => { revision.current = null; setRevisionError('') }}>关闭提示</button>}
    </div>}
    <div className="cc-pose-cards-scroll" onClick={(e) => {
      if (e.target === e.currentTarget || (e.target instanceof HTMLElement && e.target.classList.contains('cc-pose-grid'))) {
        gesture.cancelPreview()
        select(undefined)
      }
    }}>
    {source === 'mine' && personal.loading ? <p className="cc-pose-note" role="status">正在加载个人姿态…</p> :
      cards.length === 0 && <p className="cc-pose-note" role="status">{query || group || tag || category ? '没有匹配的姿态' : '还没有个人姿态'}</p>}
    <div ref={grid} className={`cc-pose-grid${large ? ' is-large' : ''}`} role="group" aria-label="姿态卡片" onKeyDown={navigate}>
      {cards.map((card) => {
        const ready = asPose(card)
        const previewing = gesture.hud?.cardID === card.id
        const reason = card.error ?? (!ready ? '姿态正在加载' : undefined) ??
          (poseMode && context && ready ? checkPoseCompatibility(ready.pose, context.target, {
            mirror: gesture.hud?.mirror ?? mirror, selectedBones: context.selectedBones,
          }).reason : poseMode && !context && !readOnly ? '当前角色无法套用姿态' : null)
        const kind = card.pose?.rig_kind ?? card.asset?.pose?.rig_kind
        const boneKeys = card.pose && Object.keys(card.pose.bones)
        const count = boneKeys?.length ?? card.asset?.pose?.bone_count
        const local = kind === 'humanoid' && boneKeys && new Set(boneKeys.map(poseBodyChain)).size <= 3
        return <button type="button" key={card.id} className={`cc-pose-card${reason ? ' is-dim' : ''}${previewing ? ' is-previewing' : ''}`} data-pose-card={card.id}
          aria-pressed={card.id === selection} title={reason ?? card.title}
          onPointerDown={(e) => { if (ready && !poseMode) gesture.startDrop(e, ready) }}
          onClick={(e) => {
            if (gesture.consumeClick(e.detail)) return
            if (poseMode && e.detail > 1) return
            activate(card, e.ctrlKey || e.altKey ? true : undefined)
          }}
          onDoubleClick={(e) => {
            if (gesture.consumeClick(e.detail)) return
            if (poseMode) {
              const pose = asPose(card)
              if (pose && !blocked) gesture.quickApply(pose, e.ctrlKey || e.altKey ? true : undefined)
            } else {
              chooseTarget(card, e.altKey)
            }
          }}
          onContextMenu={(e) => {
            e.preventDefault()
            e.stopPropagation()
            select(card.id)
            setMenu({ id: card.id, x: e.clientX, y: e.clientY })
          }}>
          <PoseImage key={card.asset?.content_revision_id ?? card.id} card={card} />
          <span className="cc-pose-card-title">{card.title}</span>
          <small>{kind === 'humanoid' ? '标准人形' : kind === 'skeleton' ? '非人形' : '骨架'}{count !== undefined && ` · ${local ? '局部 · ' : ''}${count} 骨`}</small>
          {reason && <small className="cc-pose-card-reason">{reason}</small>}
        </button>
      })}
    </div>
    {source === 'mine' && personal.page.cursor && <button type="button" className="btn is-sm cc-pose-more" disabled={personal.more} onClick={personal.loadMore}>{personal.more ? '加载中…' : '加载更多'}</button>}
    </div>
    {selected && <div className="cc-pose-detail" aria-label="姿态详情">
      <div><strong>{selected.title}</strong><small>{selected.pose
        ? `${Object.keys(selected.pose.bones).length} 根骨骼${selected.pose.bones.hips?.position ? ' · 含骨盆位移' : ''}`
        : selected.error ?? '正在读取骨骼…'}</small></div>
      <div className="cc-pose-detail-actions">{actions(selected).map((item) =>
        <button key={item.label} type="button" className="btn is-sm" title={item.hint} disabled={item.disabled} onClick={item.run}>{item.label}</button>)}</div>
    </div>}
    {visible && menu && menuCard && <ContextMenu x={menu.x} y={menu.y}
      items={actions(menuCard).map((item, index) => !poseMode && index === 0 ? { ...item, label: '套用到角色…' } : item)}
      onClose={() => setMenu(undefined)} />}
    {visible && !blocked && picker && <PoseTargetPicker title={picker.card.title} pose={picker.card.pose} objects={props.objects} getTarget={props.getTarget}
      initialMirror={picker.mirror} onClose={() => setPicker(undefined)}
      onApply={(id, mirrorIt) => { props.apply(picker.card, id, mirrorIt); setPicker(undefined) }} />}
    {visible && !readOnly && exporting && <ExportPoseDialog title={exporting.title} pose={exporting.pose} onClose={() => setExport(undefined)} />}
    {gesture.hud && props.viewport && createPortal(
      <div className="cc-pose-blend" role="region" aria-label="姿态混合预览"
        onPointerDown={(e) => e.stopPropagation()}
        onWheel={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}>
        <div className="cc-pose-blend-head">
          <div className="cc-pose-blend-title">
            <span className="cc-pose-blend-tag">预览</span>
            <strong>{gesture.hud.title}</strong>
            {gesture.hud.selectedCount > 0 && <span className="cc-pose-blend-scope">仅选中 {gesture.hud.selectedCount} 骨</span>}
            <span className="cc-pose-badges">
              {gesture.hud.mirror && <b>左右镜像</b>}
              {gesture.hud.extrapolate && <b>外推</b>}
              {gesture.hud.comparing && <b>原姿态</b>}
            </span>
          </div>
          <div className="cc-pose-blend-actions">
            <button type="button" className="btn is-sm" onClick={() => gesture.cancelPreview()}>取消</button>
            <button type="button" className="btn btn-primary is-sm" data-pose-apply="true"
              disabled={!!gesture.hud.reason}
              title={gesture.hud.reason ?? '应用当前混合姿态（Enter）'}
              onClick={() => gesture.applyPreview()}>应用</button>
          </div>
        </div>
        <div className="cc-pose-blend-controls">
          <label className="cc-pose-blend-slider">
            <span>混合强度</span>
            <input type="range" aria-label="混合强度"
              min={gesture.hud.extrapolate ? -200 : 0}
              max={gesture.hud.extrapolate ? 200 : 100}
              step={1}
              value={Math.round(gesture.hud.factor * 100)}
              onChange={(e) => gesture.setFactor(Number(e.target.value) / 100)} />
            <output>{gesture.hud.comparing ? 0 : Math.round(gesture.hud.factor * 100)}%</output>
          </label>
          <div className="cc-pose-blend-toggles" role="group" aria-label="混合选项">
            <button type="button" className="btn is-sm"
              aria-pressed={gesture.hud.mirror}
              disabled={gesture.hud.rigKind !== 'humanoid'}
              title={gesture.hud.rigKind !== 'humanoid' ? '镜像只支持标准人形姿态' : '左右镜像混合'}
              onClick={() => gesture.toggleMirror()}>镜像</button>
            <button type="button" className="btn is-sm"
              aria-pressed={gesture.hud.comparing}
              title="切换对比原姿态（Tab）"
              onClick={() => gesture.toggleComparing()}>对比原姿态</button>
            <button type="button" className="btn is-sm"
              aria-pressed={gesture.hud.extrapolate}
              title="开启 -200% 至 200% 外推（E）"
              onClick={() => gesture.toggleExtrapolate()}>外推</button>
          </div>
        </div>
        <small className="cc-pose-blend-hint">
          {gesture.hud.comparing
            ? `原姿态对比中 · 再点「对比原姿态」或按 Tab 回到 ${Math.round(gesture.hud.factor * 100)}%`
            : gesture.hud.reason ?? '可旋转视角检查效果 · Enter 应用 · Esc 或点击空白处取消'}
        </small>
      </div>,
      props.viewport,
    )}
    {gesture.drop && createPortal(<div className="cc-pose-drop" data-compatible={!gesture.drop.reason}
      style={{ left: Math.max(8, Math.min(window.innerWidth - 240, gesture.drop.x + 16)), top: Math.max(8, Math.min(window.innerHeight - 62, gesture.drop.y + 14)) }} role="status">
      <strong>{gesture.drop.title}{gesture.drop.mirror && ' · 镜像'}</strong>
      <span>{gesture.drop.name && `${gesture.drop.name} · `}{gesture.drop.reason ?? '可套用'}</span>
    </div>, document.body)}
  </section>
}
