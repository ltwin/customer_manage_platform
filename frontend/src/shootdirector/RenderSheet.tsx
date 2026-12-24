import { useEffect, useState, useRef } from 'react'
import { ArrowLeft, Check, Sparkles, ScanLine } from 'lucide-react'
import type { CanvasNode } from '../creative-canvas/editor/api.ts'
import { executionLabel } from '../creative-canvas/editor/generation.ts'
import type { DocumentHost } from '../creative-canvas/editor/documentExtension.ts'
import { atMarker, newShot, planType, readPlan, snapshot, writePlan } from '../shootdemo/data.ts'
import { Preview } from '../shootdemo/Preview.tsx'
import { Picture } from '../shootdemo/Elements.tsx'
import { nodeKind, titleOf, fullText, makePlan } from '../shootexpo/data.ts'
import { type Frame, type Proof, prepare, proofs, submit, revise, locate, isLit } from './data.ts'

type Props = {
  host: DocumentHost
  frame?: Frame
  frames: Frame[]
  ask: (text: string, images?: CanvasNode[]) => void
  work: (message: string, task: () => Promise<void>) => Promise<void>
  opinion: string
  back: () => void
  history: () => void
}

function Image({ id, label }: { id: string; label: string }) {
  return (
    <div className="v8-frame sp-reference">
      <Picture key={id} item={{ id, label, source: id, note: '' }} />
    </div>
  )
}
function Pair({ frame }: { frame: Frame }) {
  return (
    <>
      <div>
        <Preview doc={frame.doc} id={frame.marker.id} />
        <strong>01　结构</strong>
      </div>
      <div>
        <Preview doc={frame.doc} id={frame.marker.id} lit />
        <strong>02　场景光影</strong>
      </div>
    </>
  )
}

function recover(n: CanvasNode, frames: Frame[]): Proof | undefined {
  const [clay, lit, reference] = n.prompt?.references.map((r) => r.content_revision_id) ?? []
  if (!clay || !lit) return
  const name = titleOf(n).match(/^AI 渲染 · (.*) · v(\d+)$/)
  const sources = frames.filter((f) => f.marker.name.slice(0, 40) === name?.[1])
  const found = sources.length === 1 ? sources[0] : undefined
  return {
    name: name?.[1] ?? titleOf(n),
    scene: found?.doc.id ?? '',
    marker: found?.marker.id ?? '',
    revision: name?.[2] ?? '',
    output: n.id,
    clay,
    lit,
    reference: reference ?? undefined,
  }
}

export function RenderSheet({ host, frame, frames, ask, work, opinion, back, history }: Props) {
  const { canvas: c, refresh } = host
  const [selected, choose] = useState('')
  const [prompt, edit] = useState('')
  const [source, select] = useState('')
  const [appearance, attach] = useState('')
  const [expanded, expand] = useState(false)
  const [feedback, note] = useState('')
  const [replacement, replace] = useState('')
  const [submitted, mark] = useState('')
  const sending = useRef(false)
  const nodes = c.nodes
    .filter((n) => n.prompt?.model_key && titleOf(n).startsWith('AI 渲染 · '))
    .sort((a, b) => b.metadata.x - a.metadata.x)
  const n = selected ? nodes.find((item) => item.id === selected) : nodes[0]
  const proof = n && (proofs(c.id).find((p) => p.output === n.id) ?? recover(n, frames))
  const output = n?.status.generation_state === 'succeeded' ? n.data.content_revision_id : null
  const texts = c.nodes
    .filter((n) => nodeKind(n) === 'core.text' && n.content)
    .sort((a, b) => b.metadata.x - a.metadata.x)
  const replacementCard = texts.find((x) => x.id === replacement)
  const images = c.nodes.filter((n) => n.content?.kind === 'image' && n.data.content_revision_id)
  const reviewImages = [proof?.clay, proof?.lit, output].flatMap((id) =>
    images.filter((node) => id && node.data.content_revision_id === id).slice(0, 1),
  )
  const plans = c.nodes.filter((n) => nodeKind(n) === planType)
  const target = plans.find((p) => host.selection.includes(p.id)) ?? plans[0]
  const [plan, dest] = useState(target?.id ?? '')
  const chosenPlan = plans.find((p) => p.id === plan)
  const match =
    frame && texts.find((n) => titleOf(n).startsWith('渲染稿') && titleOf(n).includes(frame.marker.name))
  useEffect(() => {
    select(match?.id ?? '')
  }, [match?.id, frame?.marker.id])
  const selectedText = texts.find((t) => t.id === source)
  const textCard = useRef(selectedText)
  textCard.current = selectedText
  useEffect(() => {
    let live = true
    if (textCard.current)
      void fullText(textCard.current)
        .then((t) => {
          if (live) edit(t)
        })
        .catch(() => {
          if (live) edit('')
        })
    else edit('')
    return () => {
      live = false
    }
  }, [selectedText?.id, selectedText?.data.content_revision_id])
  useEffect(() => {
    if (
      frame ||
      !n ||
      (!n.status.active_execution_id && (submitted !== n.id || n.status.generation_state !== 'idle'))
    )
      return
    const t = setInterval(() => refresh(), 3500)
    return () => clearInterval(t)
  }, [frame, n, submitted, refresh])
  async function adopt(p: Proof, id: string) {
    const doc = await snapshot(p.scene, p.revision)
    const camera = atMarker(doc, p.marker)?.camera
    if (!camera) throw Error('采用场景缺少这个机位，请手动核对原片')
    const entry = plans.find((x) => x.id === plan)
    const { node, doc: result } = entry
      ? { node: entry, doc: await readPlan(entry.data.document_id!) }
      : await makePlan(c)
    const old = result.plan.shots.find((s) => s.still === id)
    const same = result.plan.shots.filter((s) => s.scene === p.scene && s.marker === p.marker)
    if (!old && same.length) {
      const prior = same[0]
      if (same.length !== 1 || prior.protected || prior.adopted !== p.revision || prior.still)
        throw Error('这镜已锁定、已有采用图或修订不同，请先在策划核对。')
      await writePlan(result, {
        ...result.plan,
        shots: result.plan.shots.map((s) => (s.id === prior.id ? { ...s, still: id } : s)),
      })
    } else if (!old) {
      const shot = {
        ...newShot(p.name, p.scene, p.marker),
        adopted: p.revision,
        still: id,
        framing: camera.camera?.focal_mm + ' mm · ' + camera.camera?.aspect,
        light: doc.scene.objects
          .filter((o) => o.light && o.visible)
          .map((o) => o.name + '　' + o.transform.position.map((x) => x.toFixed(2)).join(' / ') + ' m')
          .join('\n'),
      }
      await writePlan(result, {
        ...result.plan,
        shots: [...result.plan.shots, shot],
        order: [...result.plan.order, shot.id],
      })
    }
    sessionStorage.setItem('view-' + result.id, '3')
    refresh([node.id])
    host.open(node)
  }
  return (
    <div className="v10-render">
      <div className="ex-row v10-tabs">
        <button onClick={back}>
          <ArrowLeft />
          选片台
        </button>
        {frame ? (
          <strong>
            {frame.marker.name}　·　v{frame.doc.revision}
          </strong>
        ) : (
          <select aria-label="渲染记录" value={n?.id ?? ''} onChange={(e) => choose(e.target.value)}>
            {nodes.map((x) => (
              <option key={x.id} value={x.id}>
                {titleOf(x)} · {executionLabel(x.status.generation_state)}
              </option>
            ))}
          </select>
        )}
        {frame && nodes.length > 0 && <button onClick={history}>看渲染记录</button>}
      </div>
      {frame ? (
        <>
          <div className="v10-compare">
            <Pair frame={frame} />
            <div>
              {appearance ? (
                <Image id={appearance} label="造型参考" />
              ) : (
                <div className="v8-frame">
                  <small>
                    可选用画布上的造型参考图
                    <br />
                    未选时只发送左侧两图和渲染稿
                  </small>
                </div>
              )}
              <strong>03　造型参考（可选）</strong>
            </div>
          </div>
          {!isLit(frame) && <p>这版还没有专门布光。可返回选片台讨论光影，或沿用当前场景光。</p>}
          <div className="v10-options">
            <button
              disabled={!!host.agentState}
              className="ex-primary"
              onClick={() =>
                ask(
                  '选定' +
                    locate(frame) +
                    '。' +
                    opinion +
                    '请核对场景、动作和灯光，按我们的创意为这一张写完整图生图渲染稿。画布新建一张文字卡，标题为「渲染稿 · ' +
                    frame.marker.name +
                    '」，正文只放提示词。图一锁定白模结构，图二是实际光影。不要提交生成。',
                )
              }
            >
              <Sparkles />
              委托写渲染稿
            </button>
            <select aria-label="渲染稿" value={source} onChange={(e) => select(e.target.value)}>
              <option value="">手写或从画布选稿</option>
              {texts.map((x) => (
                <option key={x.id} value={x.id}>
                  {titleOf(x)}
                </option>
              ))}
            </select>
            <select aria-label="造型参考" value={appearance} onChange={(e) => attach(e.target.value)}>
              <option value="">不加造型参考</option>
              {images.map((x) => (
                <option key={x.id} value={x.data.content_revision_id!}>
                  {titleOf(x)}
                </option>
              ))}
            </select>
          </div>
          <textarea
            aria-label="提示词"
            placeholder="先委托助手写渲染稿，再回来选稿。也可以在这里直接写或修改。"
            value={prompt}
            onChange={(e) => edit(e.target.value)}
          />
          <div className="ex-row v10-actions">
            <small>这一步只在本机保存两张预演图和一份任务草稿。</small>
            <button
              className="ex-primary"
              disabled={!prompt.trim()}
              onClick={() =>
                void work('正在固定结构和光影…', async () => {
                  const saved = await prepare(c, frame, prompt, appearance || undefined)
                  choose(saved.output)
                  refresh([saved.output])
                  history()
                })
              }
            >
              <ScanLine />
              固定画面并核对
            </button>
          </div>
        </>
      ) : proof && n ? (
        <>
          <div className="v10-compare">
            <div>
              <Image id={proof.clay} label="白模" />
              <strong>01　结构</strong>
            </div>
            <div>
              <Image id={proof.lit} label="光影" />
              <strong>02　光影</strong>
            </div>
            <div>
              {output ? (
                <button className="v10-result" onClick={() => expand(!expanded)}>
                  <Image id={output} label="返回的 AI 图" />
                </button>
              ) : (
                <div className="v8-frame">
                  <small>
                    {n.status.generation_state === 'idle'
                      ? '确认后才会向 AICodeWith 提交'
                      : executionLabel(n.status.generation_state)}
                    <br />
                    {n.status.error}
                  </small>
                </div>
              )}
              <strong>
                03　{output ? 'AI 渲染 · 点击放大' : executionLabel(n.status.generation_state)}
              </strong>
            </div>
          </div>
          {expanded && output && (
            <button className="v10-result v10-zoom" onClick={() => expand(false)}>
              <Image id={output} label="放大查看" />
            </button>
          )}
          {proof.reference && (
            <div className="v10-extra">
              <Image id={proof.reference} label="附加造型参考" />
              另附一张造型参考
            </div>
          )}
          <details open={!output}>
            <summary>
              本次渲染稿　·　GPT Image 2　/　1K　/　{String(n.prompt?.parameters.aspect_ratio)}
            </summary>
            <pre>{n.prompt?.text}</pre>
            {n.status.generation_state === 'idle' && (
              <div className="v10-options">
                <select
                  value={replacement}
                  aria-label="更新渲染稿"
                  onChange={(e) => replace(e.target.value)}
                >
                  <option value="">从画布更新渲染稿…</option>
                  {texts.map((t) => (
                    <option key={t.id} value={t.id}>
                      {titleOf(t)}
                    </option>
                  ))}
                </select>
                {replacementCard && (
                  <button
                    onClick={() =>
                      void work('保存文案…', async () => {
                        await revise(c, n, replacementCard)
                        replace('')
                        refresh()
                      })
                    }
                  >
                    仅更新文字
                  </button>
                )}
              </div>
            )}
          </details>
          {n.status.generation_state === 'idle' && (
            <div className="ex-row v10-actions">
              <small>
                发送以上文字和 {proof.reference ? 3 : 2} 张参考给 AICodeWith，生成 1 张。项目估价
                $0.04，实际按供应商账单计费。
              </small>
              <button
                className="ex-primary"
                disabled={!!replacement || submitted === n.id || !!n.status.latest_execution_id}
                onClick={() =>
                  void work('正在提交，请勿重复操作…', async () => {
                    if (sending.current) return
                    sending.current = true
                    try {
                      await submit(c, n, proof)
                      mark(n.id)
                      refresh([n.id])
                    } finally {
                      sending.current = false
                    }
                  })
                }
              >
                <Sparkles />
                确认付费渲染 1 张
              </button>
            </div>
          )}
          {output && (
            <>
              <p>对照眼神、手与剑柄、剑尖位置、场馆线条与光向。只有选中的效果图会进入拍摄策划。</p>
              <div className="ex-row">
                <input
                  placeholder="写下偏差，或委托助手审片"
                  value={feedback}
                  onChange={(e) => note(e.target.value)}
                />
                <button
                  disabled={!!host.agentState || reviewImages.length !== 3}
                  onClick={() =>
                    ask(
                      '请审片。前两张为结构与光影，第三张为渲染。逐项比较手、剑、裁切和光向，告诉我应在何处修正，暂不改图。' +
                        feedback,
                      reviewImages,
                    )
                  }
                >
                  委托审片
                </button>
                <select aria-label="收录到" value={plan} onChange={(e) => dest(e.target.value)}>
                  <option value="">新建拍摄策划</option>
                  {plans.map((x) => (
                    <option key={x.id} value={x.id}>
                      {titleOf(x)}
                    </option>
                  ))}
                </select>
                <button
                  disabled={!!host.agentState || !proof.scene}
                  onClick={() =>
                    ask(
                      '采纳刚才的成图，请整理单镜拍摄策划。' +
                        (chosenPlan
                          ? '先读现有《' + titleOf(chosenPlan) + '》，避免重复建镜或覆盖已采用稿。'
                          : '新建一份拍摄策划。') +
                        '只整理这一镜，来源场景 ' +
                        proof.scene +
                        '，marker ' +
                        proof.marker +
                        '，adopted ' +
                        proof.revision +
                        '，成图修订 still ' +
                        output +
                        '。将动作、机位与现场布灯写成简短口令，核对设备可行性，不改原场景。已存在同镜只补执行信息，我自己用采纳按钮补图。',
                    )
                  }
                >
                  委托整理
                </button>
                <button
                  className="ex-primary"
                  disabled={!proof.scene}
                  onClick={() => void work('正在收录…', () => adopt(proof, output))}
                >
                  <Check />
                  采纳并打开策划
                </button>
              </div>
            </>
          )}
          {!proof.scene && <small>正在匹配来源。若同名或已移除，可从画布直接查看效果图。</small>}
        </>
      ) : (
        <p>正在同步任务。可从画布确认最新状态。</p>
      )}
    </div>
  )
}
