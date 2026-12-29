import { artStudio } from '../shootbinding/version.ts'
import { useThumbnails } from '../creative-canvas/editor/MediaView.tsx'
import { DraftDialog } from './DraftDialog.tsx'
import { useContext, useState, useRef } from 'react'
import { useGenerationCatalog } from '../creative-canvas/editor/generationCatalog.ts'
import { RoomContext } from '../shootroom/host.ts'
import { ModelOptions } from '../shootgeneration/ModelOptions.tsx'
import { priceText } from '../shootgeneration/parameters.ts'
import { compositionLabel } from './optics.ts'
import { draftNote } from './mjDraft.ts'
import { numberLabel } from './choices.ts'
import { prepare, suggested, type Order } from './jobs.ts'
import type { PanelProps } from './Planner.tsx'
import '../shootgeneration/options.css'

type Props = PanelProps & { storyboard?: boolean }
export function ModelSheet({
  g,
  locked,
  start,
  cancel,
  busy,
  storyboard,
}: Props & { start: (orders: Order[]) => Promise<void>; cancel: () => void; busy: boolean }) {
  const { catalog } = useGenerationCatalog()
  const room = useContext(RoomContext)
  const models = (catalog?.models ?? []).filter(
    (m) => m.kind === 'image' && (!storyboard || m.key === 'mj-v9'),
  )
  const [index, focus] = useState(
    Math.max(
      0,
      g.rows.findIndex((r) => !r.pictures.some((p) => p.revision === r.revision)),
    ),
  )
  const shotRefs = g.rows[index].pick_revisions ?? []
  const pick = artStudio && g.rows[index].chosen
  const inputs = storyboard ? [...new Set([...(pick ? [pick] : []), ...shotRefs])] : []
  const thumbnails = useThumbnails(
    inputs.map(
      (id) => room.current?.host.canvas.nodes.find((n) => n.data.content_revision_id === id)?.content,
    ),
  )
  const [forms, fill] = useState(() =>
    g.rows.map((s) =>
      suggested(
        s,
        storyboard ? 'mj-v9' : (models.find((m) => m.key === 'mj-v9')?.key ?? models[0]?.key ?? ''),
      ),
    ),
  )
  const [selected, choose] = useState(() =>
    g.rows.map((s) =>
      storyboard ? !artStudio && !s.pictures.some((p) => p.revision === s.revision) : !s.pictures.length,
    ),
  )
  const [orders, quote] = useState<Order[]>([])
  const [working, set] = useState(false)
  const [error, fail] = useState('')
  const gate = useRef(false)
  const disabled = !!locked || busy || working
  async function submit() {
    const host = room.current?.host
    if (!host || disabled || gate.current) return
    gate.current = true
    set(true)
    fail('')
    try {
      if (orders.length) {
        await start(orders)
        return
      }
      quote(await prepare(host.canvas.id, models, g.rows, forms, selected))
      host.refresh()
    } catch (e) {
      fail((e as Error).message)
    } finally {
      gate.current = false
      set(false)
    }
  }
  if (storyboard) {
    const shot = g.rows[index]
    const notes = g.rows.map((r, i) => selected[i] && draftNote(r, forms[i].text))
    const note = notes[index]
    const n = selected.filter(Boolean).length
    return (
      <DraftDialog title="Midjourney V9 · 分镜初稿" close={cancel} busy={busy || working}>
        <div className="rs-draft-work">
          <nav aria-label="选择出图镜头">
            <small>{artStudio ? '勾选要探索的镜头 · 每镜 4 个随机候选' : <>本次 {n} 镜 · 每镜 4 张</>}</small>
            {g.rows.map((r, i) => (
              <div key={r.id} data-current={i === index}>
                <input
                  type="checkbox"
                  aria-label={'生成第 ' + (i + 1) + ' 镜'}
                  checked={selected[i]}
                  disabled={disabled || !!orders.length}
                  onChange={() => {
                    choose(selected.map((v, k) => (k === i ? !v : v)))
                    focus(i)
                  }}
                />
                <button aria-pressed={index === i} onClick={() => focus(i)}>
                  <b>
                    {numberLabel(i)}　{r.title}
                  </b>
                  <small>
                    {r.aspect} · {r.framing}
                    {!orders.length && notes[i] && ' · 核对'}
                  </small>
                </button>
              </div>
            ))}
          </nav>
          <section key={shot.id}>
            <strong>
              {numberLabel(index)}　{shot.title}
            </strong>
            <div className="rs-view-label">{compositionLabel(shot)}</div>
            <div className="rs-mj-source">
              {inputs.some((id) => thumbnails[id]) && (
                <div>
                  {inputs.map(
                    (id) =>
                      thumbnails[id] && (
                        <img
                          key={id}
                          src={thumbnails[id]}
                          alt={
                            shot.pick_numbers?.[shotRefs.indexOf(id)]
                              ? '参考图 ' + shot.pick_numbers[shotRefs.indexOf(id)]
                              : '本镜选择'
                          }
                        />
                      ),
                  )}
                </div>
              )}
              <div>
                {shot.inspiration && (
                  <p>
                    <b>参考拆解</b>　{shot.inspiration}
                  </p>
                )}
                <p>
                  <b>动作设计</b>　{shot.beat}
                </p>
              </div>
            </div>
            {!orders.length && note && (
              <p className="rs-view-note" role="status">
                {note}
              </p>
            )}
            {orders.length ? (
              <div>
                {orders.map((o) => (
                  <details key={o.job.node} open={o.job.id === shot.id}>
                    <summary>
                      {o.job.label} · {o.job.aspect} × {o.job.quantity}　{priceText(o.target.quote)}
                    </summary>
                    <p>{o.job.prompt}</p>
                  </details>
                ))}
              </div>
            ) : models.length ? (
              <ModelOptions
                prompt={forms[index]}
                models={models}
                model={models[0]}
                revealPrompt={!!note}
                fixedAspect={shot.aspect}
                locked={disabled || !selected[index]}
                change={(v) => fill(forms.map((f, i) => (i === index ? v : f)))}
              />
            ) : (
              <p role="alert">未找到可用的 Midjourney V9，请核对模型配置。</p>
            )}
          </section>
        </div>
        {error && <p role="alert">{error}</p>}
        <footer>
          <small>
            {orders.length
              ? orders.some((o) => o.job.estimate == null)
                ? '存在未报价镜头，按供应商实扣'
                : '预计 $' +
                  (orders.reduce((sum, o) => sum + (o.job.estimate ?? 0), 0) / 1e6).toFixed(3) +
                  ' · 共 ' +
                  orders.length * 4 +
                  ' 张'
              : '仅发送提示词与参数，不上传参考图。估价时会在画布建草稿。'}
          </small>
          {!!orders.length && (
            <button disabled={disabled} onClick={() => quote([])}>
              返回修改
            </button>
          )}
          <button
            className="rs-primary"
            disabled={disabled || !n || !models.length}
            onClick={() => void submit()}
          >
            {working ? '处理中…' : orders.length ? '确认付费生成' : '创建草稿并估价'}
          </button>
        </footer>
      </DraftDialog>
    )
  }
  return (
    <div className="rs-order">
      <div className="rs-bar">
        <strong>生成参考图</strong>
        <button className="rs-end" disabled={disabled} onClick={cancel}>
          取消
        </button>
      </div>
      {!models.length && <small>暂无可用模型，仍可上传或从画布选图。</small>}
      {orders.length ? (
        <>
          {orders.map(({ job: j, target: t }) => (
            <details key={j.node}>
              <summary>
                {j.label}　{j.model} · {j.aspect} × {j.quantity}　{priceText(t.quote)}
              </summary>
              <p>{j.prompt}</p>
            </details>
          ))}
          <p>
            只发送上述文字与参数，共 {orders.length} 次，预计 {orders.reduce((n, o) => n + o.job.quantity, 0)}{' '}
            张。
          </p>
          <b>
            {orders.some((o) => o.job.estimate === null)
              ? '部分模型未报价，按供应商实扣'
              : '合计 $' + (orders.reduce((n, o) => n + (o.job.estimate ?? 0), 0) / 1e6).toFixed(3)}
          </b>
          <button disabled={disabled} onClick={() => quote([])}>
            返回修改
          </button>
        </>
      ) : (
        g.rows.map((s, i) => (
          <div key={s.id} className="rs-order-row">
            <label>
              <input
                type="checkbox"
                checked={selected[i]}
                disabled={disabled}
                onChange={() => choose(selected.map((v, k) => (k === i ? !v : v)))}
              />{' '}
              {numberLabel(i)}　{s.title}
            </label>
            {selected[i] && (
              <>
                <ModelOptions
                  prompt={forms[i]}
                  models={models}
                  model={models.find((m) => m.key === forms[i].model_key)}
                  locked={disabled}
                  change={(form) => fill(forms.map((v, k) => (k === i ? form : v)))}
                />
              </>
            )}
          </div>
        ))
      )}
      {error && <p role="alert">{error}</p>}
      <div className="rs-bar">
        <button
          className="rs-primary"
          disabled={disabled || !selected.some(Boolean) || !models.length}
          onClick={() => void submit()}
        >
          {working ? '处理中…' : orders.length ? '确认付费生成' : '建画布草稿并估价'}
        </button>
      </div>
    </div>
  )
}
