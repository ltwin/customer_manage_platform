import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Dialog } from './Dialog.tsx'
import { Bookmark, PersonStanding, Check, CircleAlert } from 'lucide-react'
import { mediaTicket, readMediaImage } from '../creative-canvas/editor/media.ts'
import { useCatalog } from '../creative-canvas/assets/useLibrary.ts'
import { groupTree } from '../creative-canvas/assets/query.ts'
import { type CollectProps } from '../shootdirector/studioTools.ts'
import { snapshot } from '../shootdemo/data.ts'
import { draw } from '../shootdemo/draw.ts'
import {
  attach,
  fromNode,
  target,
  FOLIO,
  getGroup,
  savePose,
  savePicture,
  type Origin,
  type Attachment,
} from './assets.ts'
import { type BodyRig } from './body.ts'
import { type Take } from './frame.ts'
import { Studio } from './studio.ts'
import { posePath } from './bridge.ts'
import { partNames } from './adjust.ts'
import type { PosePart } from '../creative-scene/pose/semantic.ts'

export type SaveInput = CollectProps & {
  file?: File
  draft?: { rig: BodyRig; take: Take; asPose?: boolean }
  initialDescription?: string
}
type Snapshot = { bytes: Blob; source?: Origin; framing?: string }
async function prepare(input: SaveInput, signal: AbortSignal): Promise<Snapshot> {
  if (input.draft) {
    const { rig, take, asPose } = input.draft
    const studio = new Studio(document.createElement('canvas'))
    try {
      return { bytes: await studio.capture(rig, take, asPose) }
    } finally {
      studio.dispose()
    }
  }
  if (input.file) return { bytes: input.file }
  const source =
    input.documentID && input.revision && input.markerID
      ? { document: input.documentID, revision: input.revision, marker: input.markerID }
      : undefined
  if (input.image) {
    const ticket = await mediaTicket(input.image, 'original', 'display')
    const bytes = await readMediaImage(ticket.url, signal)
    if (!bytes.type.startsWith('image/')) throw Error('无法读取这张图片')
    return { bytes, source }
  }
  if (!source) throw Error('请先绑定分镜机位')
  const doc = await snapshot(source.document, source.revision, source.marker)
  const lit = input.lit ?? doc.scene.render.mode === 'lit'
  const marker = doc.scene.timeline.markers.find((m) => m.id === source.marker)
  const camera = doc.scene.objects.find((o) => o.kind === 'camera' && o.id === marker?.camera_object_id)
  if (!marker || !camera) throw Error('此版本缺少分镜或机位，请回到时间线检查绑定')
  return {
    bytes: await draw(doc, source.marker, lit ? 'lit' : 'clay'),
    source,
    framing: '第 ' + marker.frame + ' 帧 · ' + (camera.name || '摄像机'),
  }
}

export function Save({
  input,
  onDone,
  close,
}: {
  input: SaveInput
  onDone: (message: string) => void
  close: () => void
}) {
  const [status, message] = useState('')
  const [error, fail] = useState('')
  const [saved, setSaved] = useState<{ id: string; content_revision_id: string }>()
  const [shot, load] = useState<Snapshot>()
  const [url, urlOf] = useState('')
  const [title, setTitle] = useState(input.name.slice(0, 120))
  const [desc, setDesc] = useState(input.initialDescription ?? '')
  const [names, setNames] = useState('')
  const [group, pick] = useState('')
  const [part, select] = useState<PosePart>('all')
  const [rerun, retry] = useState(0)
  const { catalog } = useCatalog(0)
  const [data] = useState(input)
  const pose = !!data.draft?.asPose
  const busy = !!status
  const saving = useRef(false)
  useEffect(() => {
    const abort = new AbortController()
    let src = ''
    void prepare(data, abort.signal).then(
      (s) => {
        if (abort.signal.aborted) return
        src = URL.createObjectURL(s.bytes)
        urlOf(src)
        load(s)
      },
      (e: Error) => {
        if (!abort.signal.aborted) fail(e.message)
      },
    )
    return () => {
      abort.abort()
      if (src) URL.revokeObjectURL(src)
    }
  }, [data, rerun])
  async function submit() {
    if (!shot || saving.current || !title.trim()) return
    saving.current = true
    fail('')
    message('保存到资产库…')
    try {
      const draft = data.draft
      const ref: Attachment | undefined =
        draft && (!pose || part === 'all')
          ? { version: 1, take: pose ? { ...draft.take, pose: {} } : draft.take }
          : shot.source
            ? { version: 1, source: shot.source }
            : undefined
      let asset = saved
      if (!asset) {
        const groups = group ? [group] : []
        if (!pose) groups.push(await getGroup(FOLIO))
        const dest = await target(title, desc, groups, names.split(/[，,\n]+/), !pose)
        asset =
          pose && draft
            ? await savePose(draft.rig.asset(draft.take.pose, part), shot.bytes, dest)
            : data.node
              ? await fromNode(data.node, dest)
              : await savePicture(shot.bytes, dest)
        setSaved(asset)
      }
      if (ref) {
        message('保存可复用结构…')
        try {
          await attach(asset, ref)
        } catch (e) {
          throw Error('资产已保留。' + (e as Error).message + '，可重试附件。')
        }
      }
      onDone(pose ? '已另存到资产库 · 姿态' : '已收藏到资产库 · 分镜收藏')
    } catch (e) {
      fail((e as Error).message)
    } finally {
      message('')
      saving.current = false
    }
  }
  const label = pose ? '另存姿态' : '收藏分镜'
  return (
    <Dialog name={label} close={close} busy={busy}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <div className="pr-save">
          <div>
            <div className="pr-proof">
              {url ? (
                <img src={url} alt="保存预览" />
              ) : error ? (
                <button
                  type="button"
                  onClick={() => {
                    fail('')
                    retry((n) => n + 1)
                  }}
                >
                  重新预览
                </button>
              ) : (
                <small>正在准备预览…</small>
              )}
            </div>
            {shot?.framing && (
              <strong className="pr-proof-camera" title={shot.framing}>
                {shot.framing}
              </strong>
            )}
            <small>
              {pose
                ? part === 'all'
                  ? '姿态可单独套用，另附示范机位与道具。'
                  : '仅保存所选部位的骨骼，缩略图展示原姿。'
                : data.draft
                  ? '固定当前机位、动作、道具与预演光线。'
                  : !shot
                    ? '核对选中的分镜版本…'
                    : shot.source
                      ? '保留图片和场景 v' + shot.source.revision + ' 的来源。来源不可用时仍能看图。'
                      : '仅图片参考，无可编辑的 3D 数据。'}
            </small>
          </div>
          <fieldset disabled={busy || !!saved}>
            <label>
              名称
              <input
                autoFocus
                required
                maxLength={120}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
            </label>
            <label>
              描述
              <textarea
                maxLength={1000}
                rows={3}
                placeholder="下次想借用什么？"
                value={desc}
                onChange={(e) => setDesc(e.target.value)}
              />
            </label>
            {pose && (
              <label>
                保存部位
                <select value={part} onChange={(e) => select(e.target.value as PosePart)}>
                  {Object.entries(partNames).map(([k, l]) => (
                    <option key={k} value={k}>
                      {l}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label>
              分组
              <select value={group} onChange={(e) => pick(e.target.value)}>
                <option value="">{pose ? '暂不分组' : FOLIO + ' · 最爱'}</option>
                {groupTree(catalog?.groups ?? [])
                  .flatMap((g) => [g.group, ...g.children])
                  .filter((g) => pose || g.name !== FOLIO)
                  .map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                      {!pose ? ' + 分镜收藏' : ''}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              标签
              <input
                value={names}
                onChange={(e) => setNames(e.target.value)}
                list="pr-all-tags"
                placeholder="用逗号分隔"
              />
              <datalist id="pr-all-tags">
                {catalog?.tags.map((t) => (
                  <option key={t.id} value={t.name} />
                ))}
              </datalist>
            </label>
            {data.node && <small>已入库的图片沿用原名称和描述，并添加归类。</small>}
          </fieldset>
        </div>
        {error && (
          <p className="pr-failure" role="alert">
            <CircleAlert />
            {error}
          </p>
        )}
        <footer className="pr-row">
          <span className="pr-grow" />
          <button type="button" className="pr-action" disabled={busy} onClick={close}>
            {saved ? '关闭' : '取消'}
          </button>
          <button className="pr-key" disabled={busy || !shot || !title.trim()}>
            {status || (saved ? '重试保存附件' : label)}
          </button>
        </footer>
      </form>
    </Dialog>
  )
}

export function Collect(props: CollectProps) {
  const [open, set] = useState(false)
  const [recent, done] = useState(false)
  return (
    <>
      <button
        type="button"
        className="btn is-ghost pr-collect"
        title={props.disabled ? '请先保存当前帧' : '收藏当前版本到资产库'}
        disabled={props.disabled}
        onClick={() => set(true)}
      >
        {recent ? <Check size={15} /> : <Bookmark size={15} />} <span>{recent ? '已收藏' : '收藏分镜'}</span>
      </button>
      {open && (
        <Save
          input={props}
          close={() => set(false)}
          onDone={() => {
            set(false)
            done(true)
            setTimeout(() => done(false), 2500)
          }}
        />
      )}
    </>
  )
}
export function Rehearse({ canvas }: { canvas: string }) {
  return (
    <Link className="pr-link" to={posePath(canvas)}>
      <PersonStanding size={16} />
      分镜预演
    </Link>
  )
}
