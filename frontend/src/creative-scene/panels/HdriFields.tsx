import { useEffect, useRef, useState } from 'react'
import { read, type Asset } from '../../creative-canvas/editor/api.ts'
import { uploadFile, type MediaCapabilities } from '../../creative-canvas/editor/media.ts'
import { fileTitle } from '../../creative-canvas/editor/fileImport.ts'
import { useAssetList } from '../../creative-canvas/assets/useLibrary.ts'
import { blank } from '../../creative-canvas/assets/query.ts'
import { spaceLabels } from '../../creative-canvas/viewer/hdriInfo.ts'
import { MediaFigure } from '../../creative-canvas/editor/MediaView.tsx'
import type { SceneDocument, SceneEnvironment } from '../api.ts'
import { DarkroomSelect } from '../components/DarkroomSelect.tsx'
import { hdriFailure, hdriGain, hdriID, hdris, measurePanorama, type Brightest } from '../world/hdri.ts'
import { Slider } from './EnvironmentPanel.tsx'
import { ColorField } from './Properties.tsx'

type Sky = SceneEnvironment['sky']
const accountQuery = { ...blank(), kind: 'hdri' as const }
const thumbnails = import.meta.glob<string>('../../creative-canvas/assets/builtin/hdri/*.webp', {
  eager: true,
  import: 'default',
  query: '?url',
})

export function HdriFields({
  sky,
  summary,
  disabled,
  change,
  place,
}: {
  sky: Sky
  summary?: SceneDocument['hdris'][string]
  disabled: boolean
  change: (patch: Partial<Sky>, label: string, key: string) => void
  place: (peak: Brightest) => void
}) {
  const [refresh, setRefresh] = useState(0)
  const [declared, setDeclared] = useState(false)
  const [uploading, setUploading] = useState('')
  const fileInput = useRef<HTMLInputElement>(null)
  const { page, error, loadMore, more } = useAssetList(accountQuery, refresh)
  const personal = page?.items ?? []
  const current = personal.find((a) => a.content_revision_id === sky.content_revision_id)
  // A document can retain an older revision even after its library asset
  // was replaced or moved beyond the first page.
  const payload = current?.content?.payload
  const space = summary?.space_source ?? (payload && 'hdri' in payload ? payload.hdri.space_source : null)
  const unavailable = summary?.usable === false || current?.unavailable === true
  const source = hdris.find((e) => e.id === sky.hdri)
  const id = hdriID(sky)
  const options = [
    ...hdris.map((e) => ({ value: 'builtin:' + e.id, label: e.label, subtitle: '内置' })),
    ...personal.map((a) => ({
      value: 'rev:' + a.content_revision_id,
      label: a.title,
      subtitle: '我的全景',
      disabled: a.unavailable,
    })),
  ]
  if (!options.some((o) => o.value === id)) options.push({ value: id, label: '当前全景', subtitle: '未在列表中' })
  const request = useRef<AbortController | null>(null)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const changeRef = useRef(change)
  useEffect(() => {
    changeRef.current = change
  }, [change])
  const upload = async (file: File) => {
    if (!/\.(hdr|exr)$/i.test(file.name)) {
      setFailure('请选择 .hdr 或 .exr 文件')
      return
    }
    const controller = new AbortController()
    request.current = controller
    setUploading('准备上传…')
    setFailure('')
    try {
      const { signal } = controller
      const caps = await read<MediaCapabilities>('/media-capabilities', signal)
      const result = await uploadFile(
        file,
        { kind: 'asset', asset: { title: fileTitle(file.name) } },
        caps,
        (p) => setUploading(p.stage === 'verifying' ? '正在校验全景…' : '上传 ' + Math.round((100 * p.sent) / file.size) + '%'),
        signal,
        declared ? 'linear_srgb' : undefined,
      )
      if (result.publication?.kind !== 'asset') throw Error('全景已上传，请到资产库确认归档')
      const asset = await read<Asset>('/assets/' + encodeURIComponent(result.publication.id), signal)
      if (signal.aborted) return
      setRefresh((n) => n + 1)
      changeRef.current({ hdri: undefined, content_revision_id: asset.content_revision_id }, '上传全景', 'source')
    } catch (e) {
      if (!controller.signal.aborted) setFailure(e instanceof Error ? e.message : '上传失败')
    } finally {
      setUploading('')
    }
  }
  const placeRef = useRef(place)
  useEffect(() => {
    placeRef.current = place
  }, [place])
  useEffect(() => {
    if (disabled) request.current?.abort()
    return () => request.current?.abort()
  }, [id, disabled])
  const add = async () => {
    const controller = new AbortController()
    request.current = controller
    setBusy(true)
    setFailure('')
    try {
      const peak = await measurePanorama(sky, controller.signal)
      if (!controller.signal.aborted) placeRef.current(peak)
    } catch {
      if (!controller.signal.aborted) setFailure(hdriFailure)
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <div className="cc-scene-field">
        <span>全景</span>
        <DarkroomSelect
          ariaLabel="HDRI 全景"
          value={id}
          options={options}
          searchable
          disabled={disabled || !!uploading}
          onChange={(value) =>
            change(
              value.startsWith('builtin:')
                ? { hdri: value.slice(8), content_revision_id: undefined }
                : { hdri: undefined, content_revision_id: value.slice(4) },
              '全景',
              'source',
            )
          }
        />
      </div>
      <input
        ref={fileInput}
        type="file"
        accept=".hdr,.exr"
        hidden
        onChange={(e) => {
          const file = e.currentTarget.files?.[0]
          e.currentTarget.value = ''
          if (file) void upload(file)
        }}
      />
      <button className="btn" type="button" disabled={disabled || busy || !!uploading} onClick={() => fileInput.current?.click()}>
        {uploading || '上传全景到资产库'}
      </button>
      <label className="cc-scene-field is-toggle">
        <span>上传时指定线性 sRGB</span>
        <input type="checkbox" checked={declared} disabled={!!uploading} onChange={(e) => setDeclared(e.target.checked)} />
      </label>
      {declared && <small className="cc-scene-note">该声明优先于文件标记，不会转换原件的色彩空间。</small>}
      {source && (
        <img
          src={thumbnails['../../creative-canvas/assets/builtin/hdri/' + source.id.replace('@', '_') + '.webp']}
          alt={source.label}
          className="cc-hdri-preview"
        />
      )}
      {current && <MediaFigure kind="hdri" content={current.content} title={current.title} className="cc-hdri-preview" />}
      {page?.next_cursor && (
        <button className="btn" type="button" disabled={more === 'loading'} onClick={loadMore}>
          加载更多全景
        </button>
      )}
      {error && <small role="alert">{error}</small>}
      <small className="cc-scene-note">
        {source
          ? '线性 sRGB · 内置标定 ' + source.ev_offset + ' EV'
          : unavailable
            ? hdriFailure
            : space
              ? '线性 sRGB · ' + spaceLabels[space]
              : '从资产库导入 .hdr 或 .exr 全景'}
      </small>
      <Slider
        label="旋转（°）"
        value={sky.rotation_deg ?? 0}
        min={0}
        max={360}
        step={1}
        onCommit={(v) => change({ rotation_deg: v }, '全景旋转', 'rotation_deg')}
      />
      <Slider
        label="强度"
        value={sky.intensity ?? 1}
        min={0}
        max={20}
        step={0.05}
        onCommit={(v) => change({ intensity: v }, '全景强度', 'intensity')}
      />
      <label className="cc-scene-field is-toggle">
        <span>显示背景</span>
        <input
          type="checkbox"
          checked={sky.background_visible !== false}
          onChange={(e) => change({ background_visible: e.target.checked }, '全景背景', 'background_visible')}
        />
      </label>
      {sky.background_visible === false ? (
        <ColorField
          label="背景色"
          ariaLabel="全景背景色"
          value={sky.background_color ?? '#1a1a1a'}
          onChange={(c) => change({ background_color: c }, '全景背景色', 'background_color')}
        />
      ) : (
        <Slider
          label="背景模糊"
          value={sky.background_blur ?? 0}
          min={0}
          max={1}
          step={0.01}
          onCommit={(v) => change({ background_blur: v }, '全景模糊', 'background_blur')}
        />
      )}
      <button
        className="btn"
        type="button"
        disabled={disabled || unavailable || busy || !!uploading || hdriGain(sky) === 0}
        onClick={() => void add()}
      >
        {busy ? '正在分析全景…' : '按最亮方向放置平行光'}
      </button>
      {failure && <small role="alert">{failure}</small>}
    </>
  )
}
