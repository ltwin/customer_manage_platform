import { useAdoption } from '../shootgeneration/useAdoption.ts'
import { ConfirmShot } from '../shootgeneration/ShotOffer.tsx'
import { defaultLook, proofTarget, rememberLook } from '../shootgeneration/storyboard.ts'
import { lightStatus } from '../shootstudio/light.ts'
import { useWardrobe } from '../shootstudio/wardrobe.ts'
import { useEffect, useState, useRef } from 'react'
import { ArrowLeft, Check, Sparkles, ScanLine } from 'lucide-react'
import { LookPicker } from '../shootroom/LookPicker.tsx'
import { styleLabel } from '../shootroom/looks.ts'
import { read, type Content, type CanvasNode } from '../creative-canvas/editor/api.ts'
import { executionLabel } from '../creative-canvas/editor/generation.ts'
import type { DocumentHost } from '../creative-canvas/editor/documentExtension.ts'
import { atMarker, newShot, planType, readPlan, snapshot, writePlan } from '../shootdemo/data.ts'
import { Preview } from '../shootdemo/Preview.tsx'
import { Picture } from '../shootdemo/Elements.tsx'
import { nodeKind, titleOf, fullText, makePlan, fetchCanvas } from '../shootexpo/data.ts'
import { family } from '../shootroom/order.ts'
import { replaceEdition } from '../shootdemo/editions.ts'
import { skillFor } from './briefing.ts'
import { generationDemo, productionDemo, roomDemo } from '../shootbinding/version.ts'
import {
  type Frame,
  type Proof,
  prepare,
  readProof,
  verifiedProof,
  submit,
  revise,
  locate,
  isLit,
  isRenderNode,
} from './data.ts'

type Props = {
  initialID?: string
  host: DocumentHost
  frame?: Frame
  script?: string
  appearance: string
  attach: (value: string) => void
  ask: (text: string, images?: CanvasNode[], skill?: string) => void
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

export function RenderSheet({
  host,
  initialID,
  frame,
  script,
  ask,
  work,
  opinion,
  back,
  history,
  appearance,
  attach,
}: Props) {
  const { canvas: c, refresh } = host
  const [selected, choose] = useState(frame ? '' : (initialID ?? ''))
  const [prompt, edit] = useState('')
  const [source, select] = useState('')
  const [expanded, expand] = useState(false)
  const [feedback, note] = useState('')
  const [replacement, replace] = useState('')
  const [submitted, mark] = useState('')
  const sending = useRef(false)
  const nodes = c.nodes.filter(isRenderNode).sort((a, b) => b.metadata.x - a.metadata.x)
  const n = selected ? nodes.find((item) => item.id === selected) : nodes[0]
  const [savedProof, setSavedProof] = useState<Proof | null>()
  // A pending output can appear on the canvas before its receipt exists.
  // Read the receipt when switching to history, after prepare has finished.
  const outputID = frame ? undefined : n?.id
  useEffect(() => {
    let live = true
    setSavedProof(undefined)
    if (outputID)
      void readProof(c.id, outputID).then(
        (p) => {
          if (live) setSavedProof(p ?? null)
        },
        () => {
          if (live) setSavedProof(null)
        },
      )
    return () => {
      live = false
    }
  }, [c.id, outputID, n?.prompt?.draft_revision, n?.data.content_revision_id, n?.status.apply_state])
  const proof = n && verifiedProof(n, savedProof?.output === n.id ? savedProof : undefined)
  const output =
    n?.status.generation_state === 'succeeded' && (!generationDemo || n.status.apply_state === 'applied')
      ? n.data.content_revision_id
      : null
  const texts = c.nodes
    .filter((n) => nodeKind(n) === 'core.text' && n.content)
    .sort((a, b) => b.metadata.x - a.metadata.x)
  const replacementCard = texts.find((x) => x.id === replacement)
  const images = c.nodes.filter((n) => n.content?.kind === 'image' && n.data.content_revision_id)
  const wardrobe = useWardrobe(c, frame?.marker)
  const choices = roomDemo ? wardrobe.choices : []
  const recommended = generationDemo && wardrobe.restricted ? defaultLook(choices, wardrobe.changed) : ''
  useEffect(() => {
    if (!appearance && recommended) attach(recommended)
  }, [recommended, appearance, attach])
  const role = choices.find((x) => x.key === appearance)
  const [material, setMaterial] = useState<Content | null>()
  const [attachToChat, allowImage] = useState(!roomDemo)
  useEffect(() => {
    let live = true
    setMaterial(undefined)
    allowImage(!roomDemo)
    if (role?.image)
      void read<Content>('/content-revisions/' + encodeURIComponent(role.image)).then(
        (value) => {
          if (live) setMaterial(value.kind === 'image' ? value : null)
        },
        () => {
          if (live) setMaterial(null)
        },
      )
    return () => {
      live = false
    }
  }, [role?.image, appearance])
  const look = role
    ? material?.id === role.image
      ? {
          ...role.node,
          content: material,
          data: { ...role.node.data, content_revision_id: role.image },
          metadata: { ...role.node.metadata, title: role.title, type_key: 'core.image' },
        }
      : undefined
    : images.find((x) => x.data.content_revision_id === appearance)
  const loading = role && material === undefined
  const unavailable = !!appearance && !look
  const missing = wardrobe.restricted && (!role || !look || wardrobe.missing)
  const reviewImages = [proof?.clay, proof?.lit, output].flatMap((id) =>
    images.filter((node) => id && node.data.content_revision_id === id).slice(0, 1),
  )
  const plans = c.nodes.filter((n) => nodeKind(n) === planType && n.data.document_id)
  const collected = useAdoption(c, generationDemo && !frame ? output : null)
  const target = plans.find((p) => host.selection.includes(p.id)) ?? collected[0] ?? plans[0]
  const [destination, dest] = useState<string>()
  const plan = destination ?? target?.id ?? ''
  const adopted = collected.some((p) => p.id === plan)
  const chosenPlan = plans.find((p) => p.id === plan)
  const match =
    frame &&
    (roomDemo
      ? texts.find((t) => t.id === script)
      : texts.find((n) => titleOf(n).startsWith('渲染稿') && titleOf(n).includes(frame.marker.name)))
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
  function requestOffer(f: Frame) {
    rememberLook(c.id, f, appearance)
    ask(
      '选定' +
        locate(f) +
        '。场景文档 ' +
        f.doc.id +
        '。' +
        opinion +
        '请核对这一镜的构图和试灯，按我们的创意拟完整提示词并推送分镜渲染模型选项。图一固定白模，图二固定现场光影。' +
        (look
          ? '图三为' +
            (attachToChat ? '附上的' : '已选但本轮未附图的') +
            '「' +
            titleOf(look) +
            '」，只定义角色造型。'
          : '') +
        '只准备生成草稿。',
      look && attachToChat ? [look] : undefined,
      skillFor.render,
    )
  }
  async function adopt(p: Proof, id: string) {
    if (!n || !p.scene || !p.marker) throw Error('原镜来源未确认，请作为独立图片收录')
    const latest = await readProof(c.id, n.id)
    const record = verifiedProof(n, latest)
    if (
      !record?.scene ||
      record.scene !== p.scene ||
      record.marker !== p.marker ||
      record.revision !== p.revision
    )
      throw Error('来源有变化，请重新核对')
    if (generationDemo) {
      const live = (await fetchCanvas(c.id)).nodes.find((x) => x.id === n.id)
      if (
        !live ||
        live.status.apply_state !== 'applied' ||
        live.data.content_revision_id !== id ||
        live.status.latest_execution_id !== n.status.latest_execution_id ||
        !verifiedProof(live, latest)?.scene
      )
        throw Error('画布成图已变化，请重新核对后收录。')
    }
    const doc = await snapshot(p.scene, p.revision, p.marker)
    const facts = atMarker(doc, p.marker)?.facts
    if (!facts) throw Error('采用场景缺少这个机位，请手动核对原片')
    const entry = plans.find((x) => x.id === plan)
    if (generationDemo && plan && !entry) throw Error('原策划已移除，请明确选择收录到哪份策划。')
    const { node, doc: result } = entry
      ? { node: entry, doc: await readPlan(entry.data.document_id!) }
      : await makePlan(c)
    const old = result.plan.shots.find((s) => s.still === id)
    const same = result.plan.shots.filter(
      (s) =>
        s.scene === p.scene &&
        family(doc.scene.timeline.markers, s.marker) === family(doc.scene.timeline.markers, p.marker),
    )
    if (!old && same.length) {
      const prior = same[0]
      if (same.length !== 1 || prior.protected)
        throw Error('该镜已锁定或有多个备选，请从画布按图片选择目标镜头。')
      if (
        !confirm(
          '将这张成图用于「' +
            prior.name +
            '」？保留原镜号、结构图、试灯图及现场记录。' +
            (prior.adopted !== p.revision ? '来源将切换到 v' + p.revision + '。' : ''),
        )
      )
        return
      const next = {
        ...newShot(p.name, p.scene, p.marker),
        adopted: p.revision,
        still: id,
        clay: p.clay,
        lit: p.lit,
        facts,
      }
      await writePlan(result, replaceEdition(result.plan, prior, next))
    } else if (!old) {
      const shot = {
        ...newShot(p.name, p.scene, p.marker),
        adopted: p.revision,
        still: id,
        clay: p.clay,
        lit: p.lit,
        facts,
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
              {look ? (
                <Image id={role?.image ?? appearance} label="造型参考" />
              ) : (
                <div className="v8-frame">
                  <small>
                    {wardrobe.restricted ? '请选择出镜角色的造型图' : '可选用画布上的造型参考图'}
                    <br />
                    {wardrobe.restricted ? '核对画风和视角后继续' : '未选时只发送左侧两图和渲染稿'}
                  </small>
                </div>
              )}
              <strong>
                03　{role ? styleLabel(role.pin) : wardrobe.restricted ? '角色造型' : '造型参考（可选）'}
              </strong>
            </div>
          </div>
          {!isLit(frame) && <p>这版还没有专门布光。可返回选片台讨论光影，或沿用当前场景光。</p>}
          <div className="v10-options">
            <button
              disabled={!!host.agentState || unavailable || missing}
              className="ex-primary"
              onClick={() =>
                generationDemo
                  ? requestOffer(frame)
                  : ask(
                      '选定' +
                        locate(frame) +
                        '。' +
                        opinion +
                        '请核对场景、动作和灯光，按我们的创意为这一张写完整图生图渲染稿。画布新建一张文字卡，标题为「渲染稿 · ' +
                        frame.marker.name +
                        '」，正文只放提示词。图一锁定白模结构，图二是实际光影。' +
                        (look
                          ? '渲染时图三为' +
                            (attachToChat ? '本次附上的' : '已选但本轮未附图的') +
                            '「' +
                            titleOf(look) +
                            '」，只参考造型和服装，不改变人数、姿态、构图和灯位。'
                          : '') +
                        '不要提交生成。',
                      look && attachToChat ? [look] : undefined,
                      productionDemo ? skillFor.render : undefined,
                    )
              }
            >
              <Sparkles />
              {generationDemo ? '请助手准备渲染' : '委托写渲染稿'}
            </button>
            <select aria-label="渲染稿" value={source} onChange={(e) => select(e.target.value)}>
              <option value="">手写或从画布选稿</option>
              {texts.map((x) => (
                <option key={x.id} value={x.id}>
                  {titleOf(x)}
                </option>
              ))}
            </select>
            {!wardrobe.restricted && (
              <select aria-label="造型参考" value={appearance} onChange={(e) => attach(e.target.value)}>
                <option value="">不加造型参考</option>
                {role && <option value={appearance}>{role.title}</option>}
                {unavailable && !role && <option value={appearance}>参考已变化，需重选</option>}
                {images.map((x) => (
                  <option key={x.id} value={x.data.content_revision_id!}>
                    {titleOf(x)}
                  </option>
                ))}
              </select>
            )}
          </div>
          {wardrobe.changed && (
            <div className="ss-shift">
              <span>已换卡。当前查看{wardrobe.past ? '拍摄时的造型' : '画布新版'}，请明确选图。</span>
              <button
                onClick={() => {
                  attach('')
                  wardrobe.select(!wardrobe.past)
                }}
              >
                {wardrobe.past ? '使用画布新版' : '沿用原卡'}
              </button>
            </div>
          )}
          {wardrobe.loading ? (
            <p>正在读取画布修订…</p>
          ) : (
            wardrobe.missing && <p role="alert">原角色或可用的主参考缺失。请恢复画布卡或先补图。</p>
          )}
          {roomDemo && (
            <LookPicker
              key={frame.marker.id + String(wardrobe.past)}
              required={wardrobe.restricted}
              choices={choices}
              current={role}
              project={c.id}
              attach={attach}
            />
          )}
          {loading ? (
            <small>正在读取所选参考…</small>
          ) : unavailable ? (
            <p role="alert">造型参考已更换、移除或不可读，请重新选择或取消参考。</p>
          ) : (
            look &&
            (roomDemo ? (
              <label className="sr-chat-ref">
                <input
                  type="checkbox"
                  checked={attachToChat}
                  onChange={(e) => allowImage(e.target.checked)}
                />
                写稿时也给助手看「{titleOf(look)}」 · 需支持看图的模型
              </label>
            ) : (
              <small>委托写稿会在助手草稿附上「{titleOf(look)}」。请核对后再发送。</small>
            ))
          )}
          <textarea
            aria-label="提示词"
            placeholder={
              generationDemo
                ? '也可以自己写提示词，从这里固定预演图。'
                : '先委托助手写渲染稿，再回来选稿。也可以在这里直接写或修改。'
            }
            value={prompt}
            onChange={(e) => edit(e.target.value)}
          />
          <div className="ex-row v10-actions">
            <small>这一步只在本机保存两张预演图和一份任务草稿。</small>
            <button
              className="ex-primary"
              disabled={!prompt.trim() || unavailable || missing}
              onClick={() =>
                void work('正在固定结构和光影…', async () => {
                  const saved = await prepare(
                    c,
                    frame,
                    prompt,
                    role?.image || appearance || undefined,
                    role?.pin,
                  )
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
              <strong>02　光影{proof.lighting ? ' · ' + lightStatus(proof.lighting).label : ''}</strong>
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
                      ? generationDemo
                        ? '确认生成前请核对模型与输入'
                        : '确认后才会向 AICodeWith 提交'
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
              {proof.wardrobe ? (
                <span>
                  图三 · {styleLabel(proof.wardrobe)}
                  <small>
                    角色卡修订 {proof.wardrobe.character.slice(-8)} · 参考图 {proof.reference.slice(-8)}
                  </small>
                </span>
              ) : (
                '另附一张造型参考'
              )}
            </div>
          )}
          {generationDemo ? (
            n.status.generation_state === 'idle' && proof.scene ? (
              <ConfirmShot
                key={n.id}
                proof={proof}
                node={n}
                canvas={c}
                locked={submitted === n.id}
                offer={{ id: n.id, block: n.id, run: '', purpose: 'storyboard', shot: proofTarget(proof) }}
                submitted={() => {
                  mark(n.id)
                  refresh([n.id])
                }}
              />
            ) : (
              <details>
                <summary>
                  渲染草稿 · {n.prompt?.model_key} · {String(n.prompt?.parameters.resolution ?? '')} ·{' '}
                  {String(n.prompt?.parameters.aspect_ratio ?? '')}
                </summary>
                <pre>{n.prompt?.text}</pre>
              </details>
            )
          ) : (
            <>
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
                    disabled={
                      !proof.scene || !!replacement || submitted === n.id || !!n.status.latest_execution_id
                    }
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
            </>
          )}
          {output && (
            <>
              <p>对照主体轮廓、手部接触、空间线条与光向。只有选中的效果图会进入拍摄策划。</p>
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
                      '请审片。前两张为结构与光影，第三张为渲染。逐项比较主体、动作、空间、裁切和光向，告诉我应在何处修正，暂不改图。' +
                        feedback,
                      reviewImages,
                      productionDemo ? skillFor.review : undefined,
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
                      undefined,
                      productionDemo ? skillFor.brief : undefined,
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
                  {adopted ? '已收录 · 打开策划' : '采纳并打开策划'}
                </button>
              </div>
            </>
          )}
          {!proof.scene && (
            <small>
              {savedProof === undefined
                ? '正在核对来源…'
                : '无法确认原镜。可在画布选中成图，按独立图片收录，或明确替换某一镜。'}
            </small>
          )}
        </>
      ) : (
        <p>
          {generationDemo && n && !n.prompt?.references.length
            ? '这份草稿尚未固定参考图。请回到对应对话，核对取景和造型。'
            : '正在同步任务。可从画布确认最新状态。'}
        </p>
      )}
    </div>
  )
}
