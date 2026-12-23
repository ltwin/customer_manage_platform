import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, Check, ChevronRight, FolderOpen, ImagePlus, Maximize2, Plus, RefreshCw, Search, Trash2, X } from 'lucide-react'
import { useMaterialCandidates } from './useMaterialCandidates.ts'
import type { Asset, CanvasNode, Content } from '../../creative-canvas/editor/api.ts'
import { imageReference, startImageDrag, startLayeredDrag } from '../../creative-canvas/editor/imageTransfer.ts'
import { ApiError } from '../../api/transport.ts'
import type { ImageDocument, MaterialChoice, MaterialOperation, MaterialPatch, ProjectMaterial } from '../api.ts'
import { addImages, checkSource, choiceKey, chooseImage, matchesMaterial, MATERIAL_UNIT,
  projectChoice, sourceLabel, type Pickable } from '../state/materials.ts'
import type { ImageSession } from '../state/session.ts'
import { ImageActions, MaterialImage, MaterialViewer, type MaterialActions, type ViewImage } from './MaterialViewer.tsx'
import './materials.css'

type Props = {
  document: ImageDocument
  session: ImageSession
  nodes: readonly CanvasNode[]
  canvas: string
  width: number
  readOnly: boolean
  actions: MaterialActions
  libraryTick?: number
  importLayers?: (asset: Asset) => void
  choices: MaterialChoice[]
  select: (value: MaterialChoice[]) => void
  close: () => void
}

type Inspector = { id: string; data: ProjectMaterial; rev?: string; draft?: Pick<ProjectMaterial, 'name' | 'description'> }
type Tab = 'project' | 'canvas' | 'assets' | 'cards' | 'layered'

function position(error: unknown) {
  if (error instanceof ApiError && error.details && typeof error.details === 'object' && 'entry_index' in error.details &&
      typeof error.details.entry_index === 'number') return error.details.entry_index
}

const label = { project: '工程', canvas: '画布', assets: '资产库', cards: '设定图', layered: '分层图像' }
const image = (m: ProjectMaterial, title = m.name): ViewImage => ({ id: m.content_revision_id, title, name: m.name })

function Thumb({ item, onClick, onContent, drag }: {
  item: ProjectMaterial; onClick: () => void; onContent?: (value: Content) => void; drag?: boolean
}) {
  return <button className="im-mat-thumb" type="button" title={'查看原图 · ' + item.name} onClick={onClick}
    draggable={drag} onDragStart={drag ? e => startImageDrag(e, [imageReference(item.content_revision_id, item.name)]) : undefined}>
    <MaterialImage id={item.content_revision_id} onContent={onContent} />
    <Maximize2 size={13} />
  </button>
}

function MaterialRow({ item, actions, position, failed, inspect, preview, toggle, locked, replace }: {
  item: ProjectMaterial; actions: MaterialActions; position: number; failed?: boolean; inspect?: () => void
  preview: () => void; toggle: () => void; locked: boolean; replace?: boolean
}) {
  const [content, setContent] = useState<Content>()
  const image = imageReference(item.content_revision_id, item.name, content)
  const checked = !replace && position >= 0
  const detail = (item.derived_from ? '手修版 · ' : '') + sourceLabel(item.source) + ' · ' + item.content_revision_id.slice(-6)
  return <div className="im-mat-row" data-picked={checked} data-failed={failed}
    draggable={!!(actions.place || actions.reference)} onDragStart={e => startImageDrag(e, [image])}>
    <Thumb item={item} onClick={preview} onContent={setContent} />
    <div className="im-mat-body">
      <button type="button" className="im-mat-info" disabled={!inspect && locked} onClick={inspect ?? toggle}
        title={item.description || detail} aria-pressed={inspect || replace ? undefined : checked}>
        <strong>{item.name}</strong><small>{inspect ? detail : item.description || detail}</small>
      </button>
      <ImageActions image={image} actions={actions} />
    </div>
    <div className="im-mat-controls">
      <button type="button" className="im-mat-tick" disabled={locked} onClick={toggle}
        aria-label={(inspect ? '勾选 ' : replace ? '采用 ' : '选择 ') + item.name} aria-pressed={checked}
        title={replace ? '采用此图' : '勾选后可批量操作'}>
        {checked ? position + 1 : inspect ? null : <Plus size={13} />}
      </button>
      {inspect && <button type="button" aria-label={'编辑 ' + item.name} title="查看与编辑" onClick={inspect}><ChevronRight size={15} /></button>}
    </div>
  </div>
}

export function MaterialDrawer({ document: doc, session, nodes, canvas, width, choices, select, readOnly, close, actions, importLayers, libraryTick }: Props) {
  const [tab, setTab] = useState<Tab>(doc.image_materials_enabled || doc.image.composition ? 'project' : 'layered')
  const [query, setQuery] = useState('')
  const [selectedItem, edit] = useState<Inspector>()
  const [replace, setReplace] = useState<'replace' | 'derive'>()
  const [zoom, setZoom] = useState<ViewImage[]>([])
  const [error, setError] = useState('')
  const [failed, setFailed] = useState<string>()
  const [busy, setBusy] = useState(false)
  const mounted = useRef(true)
  const choicesRef = useRef(choices)
  useEffect(() => { choicesRef.current = choices }, [choices])
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const { candidates, layered, text, library, reload, loading, error: listError, next } =
    useMaterialCandidates(tab, query, canvas, nodes, !!width, libraryTick)
  const items = doc.image.composition?.materials ?? {}
  const revision = doc.unit_revs[MATERIAL_UNIT]
  // A read-only inspector follows undo and changes from another tab. As soon
  // as someone starts typing or picking a replacement, pin that edit's base.
  const current = selectedItem && items[selectedItem.id]
  const editing = current && !selectedItem.draft && !replace
    ? { ...selectedItem, data: current, rev: revision } : selectedItem
  const filtered = Object.entries(items).filter(([, m]) => matchesMaterial(m, text))
    .sort((a, b) => a[1].name.localeCompare(b[1].name, 'zh') || a[0].localeCompare(b[0]))
  const frozen = choices.filter(c => c.kind === 'candidate')
  const retry = session.unconfirmedMaterial
  const locked = readOnly || busy || !!retry || !doc.image_materials_enabled
  const picked = (k: string) => choices.findIndex(c => choiceKey(c) === k)
  function toggle(v: MaterialChoice) {
    const key = choiceKey(v)
    const at = picked(key)
    if (at === -1 && choices.length >= 256) { setError('一次最多选择 256 张素材'); return }
    select(at >= 0 ? choices.filter((_, j) => j !== at) : [...choices, v])
    if (failed === key || !failed) { setError(''); setFailed(undefined) }
  }
  function switchTab(next: Tab) {
    setTab(next)
    setQuery('')
    if (!failed) setError('')
  }
  function back() {
    setReplace(undefined)
    edit(undefined)
    switchTab('project')
  }
  async function retryPrevious() {
    if (busy || !retry) return
    setBusy(true)
    setError('')
    try {
      await session.retryMaterialReceipt()
      if (mounted.current) back()
    } catch (e) {
      if (mounted.current) setError(e instanceof Error ? e.message : '未能核对上次保存')
    } finally {
      if (mounted.current) setBusy(false)
    }
  }
  async function commit(operation: MaterialOperation, title: string, clear = false) {
    if (locked) return
    setBusy(true)
    setError('')
    setFailed(undefined)
    try {
      await session.commitMaterials(operation, title, editing ? editing.rev : revision)
      if (!mounted.current) return
      if (choicesRef.current === choices) {
        if (clear) select(choices.filter(c => c.kind === 'entry'))
        else if (editing) select(choices.filter(c => c.entry_id !== editing.id))
      }
      back()
    } catch (e) {
      if (!mounted.current) return
      const at = position(e)
      const row = !clear || at === undefined ? undefined : frozen[at]
      if (row) setFailed(choiceKey(row))
      if (row && choices.length !== frozen.length) {
        setError('已选第 ' + (choices.indexOf(row) + 1) + ' 张素材无法使用，请重新选择')
        return
      }
      setError(e instanceof ApiError && e.status === 409 ? '工程已更新。请核对素材后再操作，选择已保留。'
        : e instanceof Error ? e.message : '未能保存素材，请重试')
    } finally {
      if (mounted.current) setBusy(false)
    }
  }
  function update(patch: Omit<MaterialPatch, 'intent' | 'entry_id'>, title: string) {
    if (!editing) return
    void commit({ op: 'put_image_material', entries: [{ intent: 'replace', entry_id: editing.id, ...patch }] }, title)
  }
  function choose(m: Pickable) {
    if (!replace) toggle(chooseImage(m))
    else if (replace === 'derive') update({ content_revision_id: m.content_revision_id, source: m.source, as_derivative: true }, '采用衍生图')
    else update({ content_revision_id: m.content_revision_id, source: m.source }, '替换工程图片')
  }
  const inspecting = editing && !replace
  const empty = tab === 'layered' ? !layered.length : tab === 'project' ? !filtered.length : !candidates.length
  const stale = editing && editing.rev !== revision
  const choiceTitle = (c: MaterialChoice) => c.name ?? items[c.entry_id]?.name ?? '原条目已变更'

  if (!width) return null
  return (
    <aside className="cc-image-drawer im-mat" aria-label="工程素材" style={{ width }}
      onKeyDown={e => {
        if (e.key === 'Escape') { e.stopPropagation(); if (zoom.length) setZoom([]); else if (editing) back(); else close() }
        if ((e.target as HTMLElement).matches('textarea,input')) e.stopPropagation()
      }}>
      <div className="cc-image-drawer-head">
        {editing && <button type="button" aria-label="返回工程素材" disabled={busy} onClick={back}><ArrowLeft size={15} /></button>}
        <h3>{inspecting ? '素材详情' : replace ? (replace === 'derive' ? '选择手修版' : '选择替换图片') : '工程素材'}</h3>
        {!editing && <small>{Object.keys(items).length}</small>}
        <button type="button" aria-label="收起工程素材" onClick={close}><X size={15} /></button>
      </div>
      {stale && <div className="im-mat-msg">{current ? '工程素材已更新，未覆盖你的输入。' : '此项已从工程移除。'}
        <button type="button" onClick={() => {
            if (!current) return back()
            edit({ id: editing.id, rev: revision, data: current })
            setReplace(undefined)
          }}>
          {current ? '放弃本次修改，读取新版' : '返回工程'}</button>
      </div>}
      {error && <div role="alert" className="im-mat-msg">{error}</div>}
      {retry && <div className="im-mat-note">{retry} · 尚未确认
        <button type="button" className="im-mat-primary" disabled={readOnly || busy} onClick={() => void retryPrevious()}>
          核对上次保存
        </button>
      </div>}
      {inspecting ? <InspectorPanel key={editing.id + ':' + editing.rev} actions={actions} item={editing.data} canvas={canvas} nodes={nodes}
        draft={editing.draft} pin={draft => edit({ ...editing, draft })}
        locked={locked || !!stale} zoom={setZoom} update={update}
        replace={mode => { edit(editing); setReplace(mode); switchTab('canvas') }}
        remove={() => void commit({ op: 'remove_image_material', entry_id: editing.id }, '移除素材')}
        collect={m => void commit({ op: 'put_image_material', entries: addImages([chooseImage(m)]) }, '另存新版')} /> :
        <>
          <div className="im-mat-tabs" role="group" aria-label="素材范围">
            {(['project', 'canvas', 'assets', 'cards'] as const).map(t => (t === 'project' && replace) ? null : (
              <button type="button" key={t} aria-pressed={tab === t || (tab === 'layered' && t === 'assets')} onClick={() => switchTab(t)}>{label[t]}</button>
            ))}
          </div>
          {!replace && (tab === 'assets' || tab === 'layered') && (
            <div className="im-mat-tabs" role="group" aria-label="资产类型">
              <button type="button" aria-pressed={tab === 'assets'} onClick={() => switchTab('assets')}>图片</button>
              <button type="button" aria-pressed={tab === 'layered'} onClick={() => switchTab('layered')}>分层图像</button>
            </div>
          )}
          <div className="im-mat-search">
            <Search size={14} />
            <input type="search" value={query} placeholder={tab === 'project' ? '按名称或描述查找' : '搜索' + label[tab]}
              aria-label="搜索素材" onChange={e => setQuery(e.target.value)} />
            {library && <button type="button" title="刷新资产库" onClick={reload}><RefreshCw size={13} /></button>}
          </div>
          {replace && <div className="im-mat-note">{replace === 'derive' ? '以所选图作为手修版，保留原来源。' : '替换当前图片及来源。'}选择前可点缩略图查看。</div>}
          <section className="im-mat-list" aria-label={label[tab] + '图片'}>
            {listError ? <p className="im-mat-msg">{listError}</p> :
              loading ? <p className="im-mat-note">正在读取…</p> :
              empty && <div className="im-mat-empty">
                <FolderOpen size={28} strokeWidth={1.5} />
                <strong>{query ? '未找到匹配项' : tab === 'project' ? '留一份参考，供下次改稿' : tab === 'layered' ? '资产库还没有分层图像' : '这里还没有可用图片'}</strong>
                {!query && tab === 'project' && <><p>画布、资产库和设定图里的图片都能直接拖到画面或助手。要长期留用，再勾选添加到工程。</p>
                  {!locked && <button type="button" className="im-mat-primary" onClick={() => switchTab('canvas')}><ImagePlus size={15} /> 添加素材</button>}</>}
              </div>}
            {tab === 'layered' ? layered.map(asset => (
              <div className="im-mat-row" key={asset.id} draggable={!!importLayers}
                onDragStart={event => startLayeredDrag(event, asset)}>
                <div className="im-mat-thumb">
                  {asset.layered_image?.preview_content_revision_id
                    ? <MaterialImage id={asset.layered_image.preview_content_revision_id} />
                    : <span className="im-layered-placeholder"><FolderOpen size={20} /></span>}
                </div>
                <div className="im-mat-body">
                  <button type="button" className="im-mat-info" disabled={!importLayers}
                    onClick={() => importLayers?.(asset)} title="拖到画面或点击导入图层组">
                    <strong>{asset.title}</strong>
                    <small>{asset.layered_image?.width} × {asset.layered_image?.height} · {asset.layered_image?.layer_count} 层</small>
                  </button>
                  <button type="button" className="im-mat-primary" disabled={!importLayers}
                    onClick={() => importLayers?.(asset)}>导入图层组</button>
                </div>
              </div>
            )) : tab === 'project' ? filtered.map(([id, m]) => (
              <MaterialRow key={id} item={m} actions={actions} position={picked(id)} locked={locked}
                preview={() => setZoom([image(m)])} inspect={() => edit({ id, data: m, rev: revision })}
                toggle={() => toggle(projectChoice(id, m))} />
            )) : candidates.map(m => {
              const k = choiceKey(m)
              return <MaterialRow key={k} item={m} actions={actions} position={picked(k)} failed={failed === k}
                locked={locked || !!stale} replace={!!replace} preview={() => setZoom([image(m)])} toggle={() => choose(m)} />
            })}
            {next && <button type="button" className="im-mat-more" onClick={next.load}
              disabled={next.busy}>{next.title}</button>}
          </section>
          {!replace && <footer>
            {!!choices.length && <>
              <div className="im-mat-actions"><span>已选 {choices.length} 张{frozen.length > 0 && choices.length > frozen.length && ' · 待添加 ' + frozen.length + ' 张'}</span>
                <button type="button" disabled={busy} onClick={() => { select([]); setFailed(undefined); setError('') }}>清除选择</button>
              </div>
              <div className="im-mat-basket">{choices.map((c, index) => (
                <button key={c.entry_id} type="button" data-failed={choiceKey(c) === failed}
                  draggable={!!(actions.place || actions.reference)} onDragStart={e => startImageDrag(e, [imageReference(c.content_revision_id, choiceTitle(c))])}
                  disabled={busy} title={choiceTitle(c)} aria-label={`移出第 ${index+1} 张 ${choiceTitle(c)}`} onClick={() => toggle(c)}>
                  <MaterialImage id={c.content_revision_id} /><b>{index + 1}</b><X size={12} />
                </button>
              ))}</div>
            </>}
            {frozen.length > 0 ? <button type="button" className="im-mat-primary" disabled={locked}
              onClick={() => void commit({ op: 'put_image_material', entries: addImages(frozen) }, '收录 ' + frozen.length + ' 张工程素材', true)}>
              <Check size={14} /> {busy ? '保存中…' : '添加到工程 · ' + frozen.length}
            </button> : choices.length ? <small>勾选只提供素材信息，直接拖给助手可引用图片。</small> :
            !locked && tab === 'project' && Object.keys(items).length > 0 ?
              <button type="button" className="im-mat-primary" onClick={() => switchTab('canvas')}><Plus size={14} /> 添加素材</button> :
              <small>{tab === 'layered' ? '拖到画面或图层面板，保留可编辑的图层组。' : doc.image_materials_enabled ? '拖到画面置入，拖到助手引用。勾选可批量收录。' : '当前仅可查看已保存的版本。'}</small>}
          </footer>}
        </>}
      {!!zoom.length && <MaterialViewer images={zoom} actions={actions} close={() => setZoom([])} />}
    </aside>
  )
}

function InspectorPanel({ item, locked, zoom, update, remove, replace, collect, canvas, nodes, pin, draft, actions }: {
  actions: MaterialActions
  draft?: Inspector['draft']
  pin: (draft: Inspector['draft']) => void
  item: ProjectMaterial; canvas: string; nodes: readonly CanvasNode[]
  locked: boolean; zoom: (images: ViewImage[]) => void
  update: (patch: Omit<MaterialPatch, 'intent'|'entry_id'>, label: string) => void
  remove: () => void; replace: (mode: 'replace' | 'derive') => void; collect: (item: Pickable) => void
}) {
  const { name, description } = draft ?? item
  const [options, setOptions] = useState<Pickable[]>([])
  const [status, setStatus] = useState('')
  const controller = useRef<AbortController | null>(null)
  useEffect(() => () => controller.current?.abort(), [])
  const dirty = name.trim() !== item.name || description !== item.description
  function compare(m: Pickable) {
    const base = item.derived_from
    zoom([image(item, base ? '工程手修版' : '工程当前版'),
      ...(base && base !== m.content_revision_id ? [{ id: base, title: '来源基准', name: item.name + ' · 来源基准' }] : []),
      image(m, base === m.content_revision_id ? '来源新版 · 同原基准' : '来源新版')])
  }
  async function inspect() {
    if (!item.source) return
    controller.current?.abort()
    const job = new AbortController()
    controller.current = job
    setStatus('正在检查来源…')
    setOptions([])
    try {
      const candidates = await checkSource(item.source, canvas, nodes, job.signal)
      if (job.signal.aborted) return
      const changed = candidates.filter(c => c.content_revision_id !== (item.derived_from ?? item.content_revision_id) ||
        c.source.card_revision_id !== item.source?.card_revision_id)
      setStatus(!candidates.length ? '来源已不可用，工程仍保留当前版本。' : !changed.length ? '来源版本未变' :
        item.source.kind === 'character_view' ? '设定图已更新，请选择具体视图' : '来源有新版')
      setOptions(changed)
    } catch { if (!job.signal.aborted) setStatus('暂时无法读取来源，当前版本已保留。') }
  }
  return <>
    <section className="im-mat-detail">
      <Thumb item={item} drag={!!(actions.place || actions.reference)} onClick={() => zoom([image(item)])} />
      <ImageActions image={imageReference(item.content_revision_id, item.name)} actions={actions} />
      <small>{sourceLabel(item.source)} · {item.derived_from ? '手修版' : '当前版'} {item.content_revision_id.slice(-8)}</small>
      {item.derived_from && <button type="button" onClick={() => zoom([image(item, '工程手修版'), { id: item.derived_from!, title: '来源基准', name: item.name + ' · 来源基准' }])}>
        对比来源基准 {item.derived_from.slice(-8)}
      </button>}
      <label>工程名称<input aria-label="工程名称" value={name} maxLength={200} readOnly={locked} onChange={e => pin({ name: e.target.value, description })} /></label>
      <label>描述<textarea aria-label="描述" rows={3} value={description} maxLength={2000} placeholder="版本、细节或用途（可选）" readOnly={locked}
        onChange={e => pin({ name, description: e.target.value })} /></label>
      {dirty && <button type="button" className="im-mat-primary" disabled={!name.trim() || locked}
        onClick={() => update({ ...(name.trim() !== item.name && { name: name.trim() }),
          ...(description !== item.description && { description }) }, '更新素材信息')}>保存信息</button>}
      {item.source && <button type="button" onClick={() => void inspect()}><RefreshCw size={14} /> 检查来源更新</button>}
      {status && <p role="status">{status}</p>}
      {options.map(m => <div key={choiceKey(m)} className="im-mat-version">
        <Thumb item={m} drag={!!(actions.place || actions.reference)} onClick={() => compare(m)} />
        <strong>{m.name}</strong>
        <ImageActions image={imageReference(m.content_revision_id, m.name)} actions={actions} />
        <div className="im-mat-actions">
          <button type="button" onClick={() => compare(m)}>对比</button>
          <button type="button" disabled={locked || dirty} onClick={() => collect(m)}>另存一项</button>
          <button type="button" disabled={locked || dirty} onClick={() => update({ content_revision_id: m.content_revision_id, source: m.source }, '采用来源新版')}>采用新版</button>
        </div>
      </div>)}
    </section>
    <footer>
      <div className="im-mat-actions">
        <button type="button" disabled={locked || dirty} onClick={() => replace('replace')}>换图</button>
        <button type="button" disabled={locked || dirty} onClick={() => replace('derive')}>换成手修版</button>
        <button type="button" disabled={locked || dirty} title="仅从本工程移除，可撤销" onClick={remove}><Trash2 size={13} /> 移除</button>
      </div>
    </footer>
  </>
}
