import { intentStudio } from '../shootbinding/version.ts'
import { Evidence } from './Evidence.tsx'
import { useState, useContext, useEffect, useRef } from 'react'
import { Download, Maximize2, Plus, Undo2, Expand, X } from 'lucide-react'
import { mediaTicket } from '../creative-canvas/editor/media.ts'
import { RoomContext } from '../shootroom/host.ts'
import { ReviewDialog } from '../shootroom/Proof.tsx'
import { lensLabel } from './optics.ts'
import { numberLabel } from './choices.ts'
import { chosen, receive, replaceRow, type Picture } from './group.ts'
import { visibleSelection, exportSet, layout, restoreSession, uploadRows } from './materials.ts'
import { referenceScene } from './previs.ts'
import LibraryPicker from '../creative-canvas/assets/LibraryPicker.tsx'
import { currentAccount, read, type Content } from '../creative-canvas/editor/api.ts'
import { projectPlacement } from '../creative-canvas/assets/operations.ts'
import { fileGroup, filed } from './file.ts'
import { reviewMessage } from './review.ts'
import { useGeneration } from './useGeneration.tsx'
import type { PanelProps } from './Planner.tsx'

export function Photo({ pic, loaded }: { pic: Picture; loaded?: (ratio: number) => void }) {
  const [src, set] = useState('')
  const [error, fail] = useState(false)
  useEffect(() => {
    let live = true
    void mediaTicket(pic.source, 'original', 'display')
      .then((t) => {
        if (live) set(t.url)
      })
      .catch(() => {
        if (live) fail(true)
      })
    return () => {
      live = false
    }
  }, [pic.source])
  if (error) return <span>原图不可用</span>
  return src ? (
    <img
      src={src}
      alt={pic.label}
      onError={() => fail(true)}
      onLoad={(e) => loaded?.(e.currentTarget.naturalWidth / e.currentTarget.naturalHeight)}
    />
  ) : (
    <span>读图中</span>
  )
}
export function Picker(props: PanelProps) {
  const { g, update, locked } = props
  const room = useContext(RoomContext)
  const ref = useRef<HTMLElement>(null)
  useEffect(() => {
    if (!location.hash.includes('picks=1') || !g.plan) return
    const id = window.setTimeout(() => ref.current?.scrollIntoView({ block: 'start' }), 950)
    return () => clearTimeout(id)
  }, [g.plan])
  const [expanded, expand] = useState(() => !!g.plan && location.hash.includes('compare=1'))
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    if (!expanded) return
    const el = dialog.current
    el?.showModal()
    return () => el?.close()
  }, [expanded])
  const [library, browse] = useState('')
  const [zoom, enlarge] = useState<Picture>()
  const [busy, work] = useState('')
  const [error, fail] = useState('')
  const [size, measure] = useState<Record<string, number>>({})
  const complete = g.rows.every(chosen)
  const [sizes, setSizes] = useState<Record<string, string>>({})
  const sources = g.rows
    .map((r) => r.chosen)
    .filter(Boolean)
    .join(',')
  useEffect(() => {
    let live = true
    const missing = sources.split(',').filter((id) => id && !sizes[id])
    if (!missing.length) return
    void Promise.all(
      missing.map(async (id) => {
        try {
          const content = await read<Content>('/content-revisions/' + encodeURIComponent(id))
          const m = content.media?.find((item) => item.role === 'original')
          if (m?.width && m.height) return [id, m.width + ' × ' + m.height]
        } catch {
          /* the image shows its own availability state */
        }
        return [id, '尺寸待核对']
      }),
    ).then((items) => {
      if (live) setSizes((prev) => ({ ...prev, ...Object.fromEntries(items) }))
    })
    return () => {
      live = false
    }
  }, [sources, sizes])
  const { boxes, height } = layout(
    g.rows.map((s) => {
      const pic = chosen(s)
      const [w, h] = s.aspect.split(':').map(Number)
      return (pic && size[pic.source]) || w / h
    }),
  )
  const canvas = room.current?.host.canvas
  async function run(label: string, action: () => Promise<void>) {
    if (busy) return
    work(label)
    fail('')
    try {
      await action()
    } catch (e) {
      fail((e as Error).message)
    } finally {
      work('')
    }
  }
  const frozen = locked || !!busy
  const generation = useGeneration({ ...props, locked: frozen })
  const mosaic = (
    <div className="rs-mosaic" style={{ aspectRatio: '1/' + height, '--ar': height } as React.CSSProperties}>
      {g.rows.map((r, i) => {
        const pic = chosen(r),
          b = boxes[i]
        return (
          <button
            key={r.id}
            aria-label={'放大第' + (i + 1) + '镜'}
            disabled={!pic}
            style={{
              left: b.x * 100 + '%',
              top: (100 * b.y) / height + '%',
              width: b.w * 100 + '%',
              height: (100 * b.h) / height + '%',
            }}
            onClick={() => enlarge(pic)}
          >
            {pic ? (
              <>
                <Photo
                  key={pic.source}
                  pic={pic}
                  loaded={(ratio) => measure((prev) => ({ ...prev, [pic.source]: ratio }))}
                />
                <Maximize2 size={13} />
              </>
            ) : (
              <span>
                {numberLabel(i)} · {r.aspect}
                <br />
                {r.framing}
              </span>
            )}
          </button>
        )
      })}
    </div>
  )
  return (
    <section ref={ref} className="rs-board" aria-label="整组选片">
      <div className="rs-bar">
        <strong>整组选片</strong>
        <small>
          {g.rows.length} 镜{g.replay ? ' · 含历史回放' : ''}
        </small>
        {complete && (
          <button type="button" onClick={() => expand(true)}>
            <Expand size={14} />
            原幅对照
          </button>
        )}
        <button className="rs-end" disabled={frozen} onClick={() => update({ ...g, stage: 'plan' })}>
          调整方向
        </button>
      </div>
      {(!intentStudio || complete) && mosaic}
      {expanded && (
        <dialog
          ref={dialog}
          className="rs-full"
          aria-label="原幅对照"
          onCancel={() => expand(false)}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          <header className="rs-bar">
            <strong>整组选片</strong>
            <small>
              {g.rows.length} 镜 · {g.rows.reduce((a, r) => a + r.pictures.length, 0)} 张候选
            </small>
            <button
              className="rs-end"
              onClick={() => void run('导出中', async () => exportSet(g))}
              disabled={!complete || !!busy}
            >
              <Download size={16} />
              导出组图
            </button>
            <button aria-label="关闭对照" onClick={() => expand(false)}>
              <X size={19} />
            </button>
          </header>
          <div className="rs-spread">
            <div className="rs-stage">{mosaic}</div>
            <div className="rs-options">
              {g.rows.map((r, i) => (
                <div className="rs-option" key={r.id}>
                  <div className="rs-bar">
                    <small>{numberLabel(i)}</small>
                    <b>{r.title}</b>
                    <small className="rs-end">
                      {r.aspect} · {r.method}
                    </small>
                  </div>
                  <div className="rs-strip">
                    {r.pictures.map((pic) => (
                      <button
                        key={pic.source}
                        aria-label={'改选 ' + pic.label}
                        aria-pressed={r.chosen === pic.source}
                        disabled={frozen}
                        onClick={() => update(replaceRow(g, r.id, { chosen: pic.source }))}
                      >
                        <Photo pic={pic} />
                        <span>
                          {pic.label}
                          {r.recommended === pic.source ? ' · 初选' : ''}
                        </span>
                      </button>
                    ))}
                  </div>
                  {!r.pictures.length && <small>还没有图片</small>}
                  {chosen(r)?.note && <small>{chosen(r)?.note}</small>}
                </div>
              ))}
              <footer className="rs-bar">
                <button
                  disabled={frozen}
                  onClick={() => update({ ...g, rows: g.rows.map((r) => ({ ...r, chosen: r.recommended })) })}
                >
                  <Undo2 size={14} />
                  恢复初选
                </button>
                <button className="rs-primary" onClick={() => expand(false)}>
                  完成选片
                </button>
              </footer>
              {error && <p role="alert">{error}</p>}
            </div>
          </div>
        </dialog>
      )}
      {generation.controls}
      {complete && (
        <div className="rs-bar">
          <button
            disabled={frozen || !!room.current?.host.agentState}
            title="发送所选图片预览与方向供子代理看图，使用对话额度"
            onClick={() =>
              void run('核对选中图…', async () => {
                const bridge = room.current
                if (!bridge) return
                await visibleSelection(bridge.host.canvas.id, g)
                bridge.host.refresh()
                bridge.follow(reviewMessage(g), 'shoot-set-review', true)
              })
            }
          >
            独立审片
          </button>
          <button
            disabled={frozen}
            onClick={() => update({ ...g, rows: g.rows.map((s) => ({ ...s, chosen: s.recommended })) })}
          >
            <Undo2 size={13} />
            恢复初选
          </button>
          <button className="rs-end" onClick={() => void run('导出中', async () => exportSet(g))}>
            <Download size={14} />
            导出组图
          </button>
        </div>
      )}
      {g.rows.map((r, i) => {
        const current = chosen(r) // Candidate source stays attached to the row.
        const pick = (source?: string) => update(replaceRow(g, r.id, { chosen: source }))
        const append = (ids: string[], origin: string) =>
          update(
            receive(
              g,
              r.id,
              r.revision,
              ids.map((source, j) => ({
                source,
                label: numberLabel(i) + '-' + (r.pictures.length + j + 1),
                origin,
                revision: r.revision,
              })),
            ),
          )
        return (
          <article key={r.id}>
            <div className="rs-bar">
              <b>
                {numberLabel(i)}　{r.title.replace(/^\d+\s*[·.、-]\s*/, '')}
              </b>
              <small className="rs-end">
                {r.method} · {r.aspect}
              </small>
            </div>
            {lensLabel(r) && (
              <small>
                {r.framing} · {lensLabel(r)}
              </small>
            )}
            {!intentStudio && <Evidence shot={r} />}
            {!!r.pictures.length && (
              <div className="rs-strip">
                {r.pictures.map((p) => (
                  <button
                    type="button"
                    key={p.source}
                    aria-label={'选择 ' + p.label}
                    aria-pressed={p.source === r.chosen}
                    disabled={frozen}
                    onClick={() => pick(p.source)}
                  >
                    <Photo pic={p} />
                    <span>
                      {p.label}
                      {p.source === r.recommended ? ' · 初选' : ''}
                    </span>
                  </button>
                ))}
              </div>
            )}
            {current && (
              <button
                disabled={frozen}
                aria-label={'对照第' + (i + 1) + '镜'}
                onClick={() =>
                  void run('打开预演…', async () => {
                    const value = room.current
                    if (!value?.camera) return
                    const { scene, request } = await referenceScene(value.host.canvas.id, g, i)
                    update({ ...g, scene })
                    value.host.refresh()
                    value.camera(request)
                  })
                }
              >
                {g.scene ? '对照预演' : '对照预演 · 建共用场景'}
              </button>
            )}
            {current?.note && <small>{current.note}</small>}
            {current && current.revision !== r.revision && <small>来自调整前的方向</small>}
            <details open={!r.pictures.length}>
              <summary>{current ? '素材与借用说明' : '添加参考图'}</summary>
              <div className="rs-bar">
                <label className="rs-upload">
                  <Plus size={14} />
                  上传
                  <input
                    aria-label={'上传第' + (i + 1) + '镜'}
                    type="file"
                    hidden
                    disabled={frozen}
                    accept="image/jpeg,image/png,image/webp"
                    multiple
                    onChange={(e) => {
                      const files = Array.from(e.target.files ?? [])
                      e.target.value = ''
                      if (!canvas || !files.length) return
                      void run('导入中', async () => {
                        const [ids] = await uploadRows(canvas.id, [{ files, title: r.title + ' · ' }])
                        append(ids, '上传')
                        room.current?.host.refresh()
                      })
                    }}
                  />
                </label>
                <select
                  aria-label={'画布图片 ' + (i + 1)}
                  disabled={frozen}
                  value=""
                  onChange={(e) => {
                    if (e.target.value) append([e.target.value], '画布')
                  }}
                >
                  <option value="">从画布选图</option>
                  {canvas?.nodes
                    .filter((n) => n.content?.kind === 'image' && n.data.content_revision_id)
                    .map((n) => (
                      <option key={n.id} value={n.data.content_revision_id!}>
                        {n.metadata.title || '画布图片'}
                      </option>
                    ))}
                </select>
                <button disabled={frozen} onClick={() => browse(r.id)}>
                  资产库
                </button>
                {library === r.id && (
                  <LibraryPicker
                    title="选择构图参考"
                    kind="image"
                    note="把选中版本放到画布，原资产保持不变。"
                    confirm="加入候选"
                    max={8}
                    accept={(a) => a.kind === 'image' && !a.unavailable}
                    onClose={() => browse('')}
                    onPick={(assets) => {
                      browse('')
                      void run('加入画布…', async () => {
                        if (!canvas || !assets.length) return
                        await projectPlacement(currentAccount()!, assets, { canvas: canvas.id })()
                        append(
                          assets.map((a) => a.content_revision_id),
                          '资产库',
                        )
                        room.current?.host.refresh()
                      })
                    }}
                  />
                )}
                {current && (
                  <button disabled={frozen} onClick={() => pick()}>
                    暂不选
                  </button>
                )}
              </div>
              {current && (
                <small>
                  {current.origin} · {current.label}{' '}
                  {current.width && current.height
                    ? current.width + ' × ' + current.height
                    : sizes[current.source]}
                </small>
              )}
              <textarea
                rows={1}
                aria-label="借用说明"
                placeholder="可选，注明借用哪张的动作、机位或光线"
                disabled={frozen}
                value={r.borrow ?? ''}
                onChange={(e) => update(replaceRow(g, r.id, { borrow: e.target.value }))}
              />
            </details>
          </article>
        )
      })}
      {!g.replay && !g.jobs?.length && g.rows.length === 3 && !locked && (
        <button
          disabled={frozen}
          onClick={() =>
            void run('正在把 12 张历史样片放到画布…', async () => {
              if (!room.current) throw Error('请打开当前画布')
              update(await restoreSession(room.current.host.canvas.id, g))
              room.current.host.refresh()
            })
          }
        >
          试用阿米娅历史样片 · 12 张，不计费
        </button>
      )}
      {complete && (
        <div className="rs-bar rs-actions">
          <small>{g.rows.length} 张采用图</small>
          <button
            className="rs-primary"
            disabled={frozen}
            onClick={() =>
              void run('正在收录…', async () => {
                const bridge = room.current
                if (!bridge) return
                const node = await fileGroup(bridge.host.canvas.id, g, update)
                bridge.host.refresh([node.id])
                bridge.host.open(node)
              })
            }
          >
            {filed(g) ? '打开拍摄策划' : g.plan ? '更新所选分镜' : '收录到拍摄策划'}
          </button>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      {busy && <p role="status">{busy}</p>}
      {zoom && (
        <ReviewDialog label={zoom.origin + ' · ' + zoom.label} close={() => enlarge(undefined)}>
          <div className="rs-zoom">
            <Photo pic={zoom} />
          </div>
        </ReviewDialog>
      )}
    </section>
  )
}
