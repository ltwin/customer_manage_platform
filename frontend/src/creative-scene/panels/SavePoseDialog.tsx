import { useEffect, useMemo, useRef, useState } from 'react'
import { ApiError } from '../../api/transport.ts'
import { currentAccount, type Group, type Tag } from '../../creative-canvas/editor/api.ts'
import { useCatalog } from '../../creative-canvas/assets/useLibrary.ts'
import { DarkroomSelect } from '../components/DarkroomSelect.tsx'
import { createPoseAsset, poseRequestFields, poseWriteAttempt, stagePoseThumbnail, type PoseAssetTarget, type PoseWriteResult } from '../pose/api.ts'
import { capturePose, defaultHips, defaultPoseScope, type PoseCapture } from '../pose/capture.ts'
import type { PoseAsset } from '../pose/library.ts'
import { PoseDialog } from './PoseDialog.tsx'

const scopes = [
  { value: 'selected', label: '仅选中骨骼' },
  { value: 'modified', label: '已调整骨骼' },
  { value: 'all', label: '全部可编辑骨骼' },
] as const

function SelectionField({ label, items, selected, change, disabled }: {
  label: string; items: readonly (Group | Tag)[]; selected: string[]; change(ids: string[]): void; disabled: boolean
}) {
  const options = items.filter(({ id }) => !selected.includes(id)).map(({ id, name }) => ({ value: id, label: name }))
  return <div className="cc-pose-form-field">
    <span>{label}</span>
    <DarkroomSelect value="" ariaLabel={label} placeholder={`添加${label}`} options={options} searchable
      disabled={disabled || !options.length} onChange={(id) => change([...selected, id])} />
    {selected.length > 0 && <div className="cc-pose-chips">{selected.map((id) => {
      const name = items.find((item) => item.id === id)?.name ?? id
      return <button className="btn is-sm" key={id} type="button" disabled={disabled}
        aria-label={`移除${label} ${name}`} onClick={() => change(selected.filter((item) => item !== id))}>{name} ×</button>
    })}</div>}
  </div>
}

export function SavePoseDialog({ capture, open, disabled, onClose, onSaved }: {
  capture: PoseCapture; open: boolean; disabled: boolean; onClose(keepAttempt: boolean): void; onSaved(id: string): void
}) {
  const [catalogRefresh, refreshCatalog] = useState(0)
  const { catalog, error: catalogError } = useCatalog(catalogRefresh)
  const [scope, setScope] = useState(() => defaultPoseScope(capture))
  const [includeHips, setIncludeHips] = useState(() => defaultHips(capture, scope))
  const [title, setTitle] = useState(capture.name.slice(0, 200))
  const [description, setDescription] = useState('')
  const [groups, setGroups] = useState<string[]>([])
  const [tags, setTags] = useState<string[]>([])
  const [favorite, setFavorite] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [preview, setPreview] = useState<{ url: string; promise: Promise<Blob> }>()
  const [failedPreview, setFailedPreview] = useState<Promise<Blob>>()
  const [previewRetry, retryPreview] = useState(0)
  const attempt = useRef<ReturnType<typeof poseWriteAttempt<PoseWriteResult>> | null>(null)
  const staged = useRef<{ id: string; thumbnail: object } | undefined>(undefined)
  const pose = useMemo(() => capturePose(capture, scope, includeHips), [capture, scope, includeHips])
  const boneKeySig = scope === 'all' ? '*' : Object.keys(pose?.bones ?? {}).sort().join(',')
  const boneKeys = useMemo(() => (boneKeySig === '*' ? undefined : boneKeySig ? boneKeySig.split(',') : []), [boneKeySig])
  const thumbnail = useMemo(() => ({ render: () => capture.render(boneKeys), retry: previewRetry }), [capture, boneKeys, previewRetry])
  const rendering = useRef<{ thumbnail: typeof thumbnail; promise: Promise<Blob> } | null>(null)
  useEffect(() => {
    if (!boneKeys?.length && boneKeys) return
    const promise = rendering.current?.thumbnail === thumbnail ? rendering.current.promise : thumbnail.render()
    rendering.current = { thumbnail, promise }
    let active = true
    let url: string | undefined
    void promise.then((png) => {
      if (active) setPreview({ url: url = URL.createObjectURL(png), promise })
    }, () => { if (active) setFailedPreview(promise) })
    return () => {
      active = false
      if (url) URL.revokeObjectURL(url)
    }
  }, [thumbnail, boneKeys])
  const previewRequest = rendering.current?.thumbnail === thumbnail ? rendering.current.promise : undefined
  const readyPreview = previewRequest && preview?.promise === previewRequest ? preview.url : undefined
  const previewError = !!previewRequest && previewRequest === failedPreview
  const frozen = busy || !!attempt.current?.pendingReplay
  const humanoid = !!capture.target.rig?.prepared
  const canHips = humanoid && (scope !== 'selected' || capture.selectedBones.includes('hips'))
  async function save(snapshot: PoseAsset) {
    if (busy || disabled) return
    const account = currentAccount()
    if (!account) return
    const target: PoseAssetTarget = { title: title.trim(), description: description.trim(), group_ids: groups, tag_ids: tags, is_favorite: favorite }
    if (!target.title) return setError('请填写姿态名称')
    const write = attempt.current?.pendingReplay ? attempt.current : poseWriteAttempt(
      (envelope) => createPoseAsset(account, {
        ...poseRequestFields(envelope),
        payload: { pose: snapshot, target, thumbnail_upload_id: envelope.thumbnailUploadId! },
      }),
      async (renew) => {
        if (!renew && staged.current?.thumbnail === thumbnail) return staged.current.id
        if (renew) staged.current = undefined
        const png = await (renew || !previewRequest || previewError ? thumbnail.render() : previewRequest)
        if (currentAccount() !== account) throw new Error('账号已变化，请重新打开保存面板')
        return stagePoseThumbnail(png)
      },
    )
    attempt.current = write
    setBusy(true)
    setError('')
    try {
      const result = await write.run()
      onSaved(result.asset_id)
    } catch (err) {
      if (write.refused) {
        if (err instanceof ApiError && err.status === 404) refreshCatalog((value) => value + 1)
        staged.current = write.stagedThumbnail ? { id: write.stagedThumbnail, thumbnail } : undefined
        attempt.current = null
      } else if (!write.pendingReplay) {
        // Render or staging failed before any asset-write envelope existed; unfreeze the form.
        attempt.current = null
      }
      setError(write.pendingReplay ? '保存结果尚未确认，重试会继续同一次保存' : err instanceof Error ? err.message : '姿态保存未完成')
    } finally {
      setBusy(false)
    }
  }

  if (!open) return null
  const close = () => onClose(!!attempt.current?.pendingReplay)
  return <PoseDialog title="存为姿态" busy={busy} onClose={close}>
    <form className="cc-pose-save" onSubmit={(e) => { e.preventDefault(); if (pose) void save(pose) }}>
      <div className="cc-pose-save-layout">
        <div className="cc-pose-preview">
          <div className="cc-pose-preview-frame">
            {readyPreview ? <img src={readyPreview} alt="姿态白模预览" width={256} height={256} /> :
              <span role="status">{previewError ? '预览生成失败' : !pose && !boneKeys?.length ? '此范围没有骨骼' : '正在渲染白模…'}</span>}
          </div>
          {previewError && <button type="button" className="btn is-sm" disabled={busy} onClick={() => retryPreview((n) => n + 1)}>重试预览</button>}
          <div className="cc-pose-note">{pose ? `${Object.keys(pose.bones).length} 根骨骼` : '没有可收录的骨骼'}{pose?.leg_length_m && ` · 腿长 ${pose.leg_length_m.toFixed(3)} m`}</div>
        </div>
        <div className="cc-pose-form-fields">
          <label className="cc-pose-form-field">名称<input data-autofocus value={title} maxLength={200} required disabled={frozen} onChange={(e) => setTitle(e.target.value)} /></label>
          <label className="cc-pose-form-field">描述<textarea value={description} maxLength={1000} rows={2} disabled={frozen} onChange={(e) => setDescription(e.target.value)} /></label>
          <div className="cc-pose-form-field"><span>收录范围</span>
            <DarkroomSelect ariaLabel="收录范围" value={scope} options={scopes.map((item) => ({ ...item, disabled: item.value === 'selected' && !capture.selectedBones.length }))}
              disabled={frozen} onChange={(next) => { setScope(next); setIncludeHips(defaultHips(capture, next)) }} />
          </div>
          {humanoid && <label className="cc-pose-check"><input type="checkbox" checked={includeHips} disabled={frozen || !canHips} onChange={(e) => setIncludeHips(e.target.checked)} />包含骨盆位移 {!canHips && <small>当前范围未包含骨盆</small>}</label>}
          <SelectionField label="分组" items={catalog?.groups ?? []} selected={groups} change={setGroups} disabled={frozen} />
          <SelectionField label="标签" items={catalog?.tags ?? []} selected={tags} change={setTags} disabled={frozen} />
          {catalogError && <small role="status">{catalogError}</small>}
          <label className="cc-pose-check"><input type="checkbox" checked={favorite} disabled={frozen} onChange={(e) => setFavorite(e.target.checked)} />加入收藏</label>
        </div>
      </div>
      {error && <p className="cc-pose-error" role="alert">{error}</p>}
      <footer>
        <button type="button" className="btn" disabled={busy} onClick={close}>取消</button>
        <button type="submit" className="btn btn-primary" disabled={busy || disabled || !pose || !title.trim()}>{busy ? '正在保存…' : error ? '重试保存' : '保存姿态'}</button>
      </footer>
    </form>
  </PoseDialog>
}
