import { directionIssue, restyle, coverage } from './artDirection.ts'
import { OutfitEvidence } from './OutfitEvidence.tsx'
import { styleNames } from '../creative-canvas/assets/character.ts'
import { Evidence } from '../shootvisual/Evidence.tsx'
import { OutfitOptions } from '../shootstudio/Research.tsx'
import { priorOutfitResearch } from './references.ts'
import { referenceHint } from '../shootstudio/choices.ts'
import { researchStudio, visualDemo } from '../shootbinding/version.ts'
import { useContext, useRef, useState } from 'react'
import { ArrowUpRight, Image, Film, PencilLine, Plus, X, ArrowLeftRight } from 'lucide-react'
import type { Canvas, CanvasNode } from '../creative-canvas/editor/api.ts'
import { activeGenerationMode, type Prompt } from '../creative-canvas/editor/generation.ts'
import { RoomContext } from '../shootroom/host.ts'
import type { Research } from '../shootroom/study.ts'
import { ModelOptions } from './ModelOptions.tsx'
import { Photo, PhotoPicker, RoleDetails, StyleSwitch } from './RoleDetails.tsx'
import { finishRole } from './finishRole.ts'
import { saveCorrection, corrected } from './roleDraft.ts'
import { researchedRole, targetStyle } from './role.ts'
import { useDraft } from './useDraft.ts'
import {
  approvalKey,
  approve,
  loadApproval,
  submitOnce,
  type Approval,
  type RoleChoice,
  type Target,
} from './approval.ts'
import { priceText, promptStyle, refIDs, styledPrompt, withReferences, type Offer } from './parameters.ts'

export type OptionsProps = {
  canvas: Canvas
  node: CanvasNode
  offer: Offer
  research?: Research
  fixedAspect?: string
  inputLabels?: string[]
  check?: (t: Target) => Promise<void>
  submitted: (value: Approval) => void
  locked?: boolean
}
export function GenerationCard(props: OptionsProps) {
  const { canvas: c, node: output, offer, research: r, submitted, inputLabels } = props
  const sheet = offer.purpose === 'character_sheet'
  const room = useContext(RoomContext)
  const key = approvalKey(c.id, output.id)
  const [entry, update] = useState(() => loadApproval(key))
  const [busy, working] = useState(false)
  const [failure, fail] = useState('')
  const lock = useRef(false)
  const waiting = !!entry && !entry.execution
  const locked = props.locked || waiting || busy
  const editor = useDraft(c, output, locked)
  const { canvas, node, model, models, prompt, change, quote } = editor
  const ids = refIDs(prompt)
  const needsRef = researchStudio && sheet && !ids.length
  const [edit, show] = useState<'role' | 'sheet' | 'ref'>()
  const prior = entry?.offer === offer.block ? entry.role : undefined
  const [card, setCard] = useState(() =>
    sheet && r ? researchedRole(corrected(c.id, prior?.research ?? r)) : undefined,
  )
  const [more, expand] = useState(false)
  const [inspect, verify] = useState(prior?.inspect ?? true)
  const [after, continueWith] = useState(prior ? prior.research.after : r?.after)
  const [custom, typed] = useState(false)
  const style = promptStyle(prompt.text, targetStyle(r?.style))
  const art = sheet ? offer.art : undefined
  const checked = coverage(r?.inspection, ids)
  const warning = art ? directionIssue(prompt.text, style) : ''
  const gaps = art && (!checked || !!checked.gaps.length || !!r?.missing)
  const frames = activeGenerationMode(model?.parameters ?? [], prompt.parameters) === 'frames'
  const [confirmedKey, setConfirmedKey] = useState('')
  const visibleKey = quote
    ? JSON.stringify([
        offer.block,
        node.prompt?.draft_revision,
        node.status.latest_execution_id,
        quote,
        inspect,
        after,
        card?.name,
        card?.variant,
        card?.appearance,
      ])
    : ''
  const confirmAgain = !!visibleKey && confirmedKey === visibleKey
  const confirm = (yes: boolean) => setConfirmedKey(yes ? visibleKey : '')
  const video = node.metadata.type_key === 'core.video'
  const savedRef = entry?.operation.payload.draft_revision
  const actions = (fn: () => Promise<void>) => {
    if (lock.current) return
    lock.current = true
    working(true)
    fail('')
    void fn()
      .catch((e: unknown) => {
        fail(e instanceof Error ? e.message : '请检查画布与上次生成结果。')
        update(loadApproval(key))
        room.current?.host.refresh()
      })
      .finally(() => {
        lock.current = false
        working(false)
      })
  }
  const role: RoleChoice | undefined =
    sheet && r && card
      ? {
          ...(art ? { prompt: prompt.text } : {}),
          research: {
            ...r,
            after,
            referenceIds: ids,
            style,
            name: card.name,
            variant: card.variant ?? '',
            appearance: card.appearance,
          },
          card: {
            ...card,
            sources: ids.map((content_revision_id) => ({ content_revision_id })),
            source_urls: researchedRole(r, ids).source_urls,
          },
          style,
          inspect,
        }
      : undefined
  function submit() {
    if (waiting && entry) {
      if (entry.offer !== offer.block || savedRef !== node.prompt?.draft_revision) {
        fail('原草稿已改变，请核对画布的执行记录。')
        return
      }
      actions(async () => submitted(await submitOnce(c.id, key, entry)))
      return
    }
    if (warning || needsRef || !model || !quote || locked || editor.syncing || editor.alert) return
    const target = { canvas, node, model, prompt, quote, offer, role }
    if ((gaps || node.status.latest_execution_id || quote.estimate_micros === null) && !confirmAgain) {
      confirm(true)
      return
    }
    actions(async () => {
      await props.check?.(target)
      const value = await approve(target)
      update(value)
      submitted(value)
    })
  }
  const setPrompt = (next: Prompt) => {
    if (prompt.text !== next.text) typed(true)
    confirm(false)
    fail('')
    change(next)
  }
  const names = frames ? ['首帧', '尾帧'] : inputLabels
  const label = waiting
    ? '核对上次提交'
    : confirmAgain
      ? '确认本次生成'
      : sheet
        ? inspect
          ? art
            ? '生成三视图并核对'
            : '生成三视图并建卡'
          : '生成后我来核对'
        : offer.purpose === 'storyboard'
          ? '生成分镜'
          : video
            ? '生成视频'
            : '生成图片'
  const missing = sheet && !role
  const disabled =
    busy ||
    props.locked ||
    (!waiting &&
      (!quote || editor.syncing || !!editor.alert || editor.conflict || missing || !!warning || needsRef))
  return (
    <section className="sr-sheet sg-card" aria-label="模型选项">
      <div className="sg-line sg-head">
        {ids[0] && !video && !(researchStudio && sheet) && (!names || ids.length === 1) ? (
          <Photo id={ids[0]} label="参考图" />
        ) : video ? (
          <Film size={19} />
        ) : (
          <Image size={18} />
        )}
        <div>
          <strong>{sheet ? card?.name + ' · 三视图' : node.metadata.title || '生成方案'}</strong>
          <small>
            {sheet
              ? card?.variant || r?.ip
              : video
                ? '视频草稿'
                : offer.purpose === 'storyboard'
                  ? '分镜渲染'
                  : '图片草稿'}
          </small>
        </div>
        <button
          title="在画布查看草稿"
          aria-label="在画布查看草稿"
          onClick={() => room.current?.host.focus?.([node.id], true)}
        >
          <ArrowUpRight size={16} />
        </button>
      </div>
      {sheet && card && r && (
        <>
          <div className="sg-tools">
            <button disabled={locked} onClick={() => show('role')}>
              <PencilLine size={13} />
              造型资料
            </button>
            <button disabled={locked} onClick={() => show('sheet')}>
              用已有图片
            </button>
          </div>
          <StyleSwitch
            disabled={locked}
            style={style}
            choose={(s) => {
              if (s !== style || !!warning) {
                change(art ? restyle(prompt, s, art) : styledPrompt(prompt, s))
                confirm(false)
              }
            }}
          />
          {art && ids.length ? (
            <OutfitEvidence research={r} ids={ids} style={style} locked={!!locked || editor.syncing} />
          ) : (
            visualDemo && <Evidence r={r} ids={ids} compact />
          )}
          {!visualDemo && r.missing && (
            <details className="sg-evidence">
              <summary>需要核对的细节</summary>
              <small>{r.missing}</small>
            </details>
          )}
          {custom && !art && <small>保留手改提示词，换画风后请核对描述。</small>}
        </>
      )}
      {missing && <p role="alert">缺少本轮造型资料，已保留生成草稿。请先重新载入。</p>}
      {researchStudio && sheet && ids.length > 0 && (
        <div className="sg-line">
          <strong>三视图输入 · {ids.length} 张</strong>
          {r && (
            <OutfitOptions
              r={r}
              canvas={canvas}
              ids={ids}
              locked={!!locked || editor.syncing}
              change={(next) => setPrompt(withReferences(prompt, next))}
            />
          )}

          <button
            type="button"
            onClick={() =>
              room.current?.host.focus?.(
                canvas.nodes.filter((n) => ids.includes(n.data.content_revision_id ?? '')).map((n) => n.id),
                true,
              )
            }
          >
            定位原图 <ArrowUpRight size={13} />
          </button>
        </div>
      )}
      {needsRef && !waiting && r ? (
        <div className="sg-ref-gap">
          <span>三视图还没有造型参考，生成已暂停。</span>
          <div className="sg-tools">
            <button
              type="button"
              className="sr-accent"
              disabled={locked || editor.syncing}
              onClick={() =>
                actions(async () => {
                  const priorImages = r.selection ? '' : await priorOutfitResearch(r.turn)
                  const session = room.current
                  if (!session || session.host.canvas.id !== c.id || session.host.agentState)
                    throw Error('请在原画布完成当前委托后再补选。')
                  session.follow(
                    [
                      '请为这套造型重新准备有参考图的三视图草稿，保留原草稿，不实际生图。',
                      [r.ip, card?.name, card?.variant].filter(Boolean).join(' · '),
                      referenceHint([], r.selection),
                      priorImages,
                      '沿用原造型与画风，先检查画布原图，导入缺少的原图，按实际图片整理造型，再推送模型选项。',
                      after === 'idea'
                        ? '建卡后继续讨论创意。'
                        : after === 'compose'
                          ? '建卡后继续分镜委托。'
                          : '',
                    ]
                      .filter(Boolean)
                      .join('\n')
                      .replaceAll('@[', '＠['),
                    'character-card',
                    true,
                  )
                })
              }
            >
              让助手补选参考
            </button>
            <button disabled={locked} onClick={() => show('ref')}>
              添加参考图
            </button>
          </div>
        </div>
      ) : inputLabels || frames || more || ids.length > 1 || (researchStudio && sheet && ids.length > 0) ? (
        <div className={researchStudio && sheet ? 'sg-mini sg-role-inputs' : 'sg-mini'}>
          {ids.map((id, j) => {
            const source = canvas.nodes.find((n) => n.data.content_revision_id === id)
            const title = names?.[j] ?? r?.referenceUses?.[id] ?? '参考 ' + (j + 1)
            return (
              <div key={id + '-' + j}>
                {source && source.content?.kind !== 'image' ? (
                  <small>{source.metadata.title}</small>
                ) : (
                  <Photo id={id} label={title} />
                )}
                <small>{title}</small>
                {!inputLabels && (
                  <button
                    disabled={locked}
                    className="sg-remove"
                    title={'移除' + title}
                    onClick={() =>
                      setPrompt(
                        withReferences(
                          prompt,
                          ids.filter((_, i) => i !== j),
                        ),
                      )
                    }
                  >
                    <X size={12} />
                  </button>
                )}
              </div>
            )
          })}
          {!inputLabels && frames && ids.length === 2 && (
            <button
              title="交换首尾帧"
              aria-label="交换首尾帧"
              disabled={locked}
              onClick={() => setPrompt(withReferences(prompt, [...ids].reverse()))}
            >
              <ArrowLeftRight size={16} />
            </button>
          )}
          {!inputLabels && ids.length < (frames ? 2 : 9) && (
            <button className="sg-add" disabled={locked} aria-label="添加参考图" onClick={() => show('ref')}>
              <Plus size={15} />
            </button>
          )}
        </div>
      ) : (
        <div className="sg-line">
          <small>{ids.length ? '参考图 1 张' : '仅使用文字'}</small>
          <button disabled={locked} onClick={() => (ids.length ? expand(true) : show('ref'))}>
            {ids.length ? '调整参考' : '添加参考图'}
          </button>
        </div>
      )}
      <ModelOptions
        prompt={prompt}
        change={setPrompt}
        models={
          props.fixedAspect
            ? models.filter((m) =>
                m.parameters.some((f) => f.key === 'aspect_ratio' && f.options.includes(props.fixedAspect!)),
              )
            : models
        }
        model={model}
        locked={locked}
        fixedAspect={props.fixedAspect}
      />
      {sheet && (
        <label className="sg-after">
          <input
            type="checkbox"
            disabled={locked}
            checked={inspect}
            onChange={(e) => verify(e.target.checked)}
          />
          生成后交助手看图核对
        </label>
      )}
      {sheet && r?.after && (
        <label className="sg-after">
          <input
            type="checkbox"
            disabled={locked}
            checked={!!after}
            onChange={(e) => continueWith(e.target.checked ? r.after : undefined)}
          />
          {r.after === 'idea' ? '建卡后继续聊拍法' : '建卡后继续分镜委托'}
        </label>
      )}
      {editor.conflict ? (
        <div role="alert">
          画布已有新版本，本机修改还在。
          <div className="sg-tools">
            <button onClick={editor.discard}>读取画布版</button>
            <button onClick={editor.keepText}>保留我的提示词</button>
          </div>
        </div>
      ) : editor.alert && !waiting && !warning ? (
        <div role="alert">
          {editor.alert} <button onClick={editor.retry}>重新核对</button>
        </div>
      ) : null}
      {warning && (
        <div role="alert">
          {warning}
          <button
            disabled={locked}
            onClick={() =>
              room.current?.follow(
                [
                  '帮我把下面的手改稿适配为' +
                    styleNames[style] +
                    '，保留造型事实和手改细节，消除画风冲突。准备新三视图草稿，不生图。',
                  prompt.text,
                ]
                  .join('\n')
                  .replaceAll('@[', '＠['),
                'character-card',
                false,
                canvas.nodes.filter((n) => ids.includes(n.data.content_revision_id ?? '')),
              )
            }
          >
            让助手适配画风
          </button>
        </div>
      )}
      {failure && <p role="alert">{failure}</p>}
      {confirmAgain && (
        <div className="sg-notice">
          {gaps && <p>{checked ? '未核实的部分将由模型推演。' : '已自行核对这组造型参考后再确认。'}</p>}
          {quote?.estimate_micros === null
            ? (quote.provider ?? '当前供应商') + ' 未接入项目报价，将按供应商账单计费。'
            : node.status.latest_execution_id
              ? '这是一次新的生成，可能再次扣费。'
              : ''}
          <button onClick={() => confirm(false)}>取消</button>
        </div>
      )}
      <div className="sg-foot">
        <div>
          <strong className={quote?.estimate_micros == null ? 'sg-muted' : ''}>
            {waiting
              ? '待核对回执'
              : editor.syncing
                ? '同步草稿…'
                : editor.alert
                  ? '待核对'
                  : priceText(quote)}
          </strong>
          {quote && (
            <small>
              {quote.provider && quote.provider + ' · '}
              {quote.estimate_micros === null
                ? '供应商实扣'
                : '项目预估 · ' + (video ? '1 段' : String(prompt.parameters.count ?? 1) + ' 张')}
            </small>
          )}
        </div>
        <button className="sg-go" disabled={disabled} onClick={submit}>
          {busy ? '正在核对…' : label}
        </button>
      </div>
      {waiting && <small>原提交尚未确认。核对时仅重放同一操作，不会另开任务。</small>}
      {edit === 'role' && r && card && (
        <RoleDetails
          role={card}
          data={r}
          close={() => show(undefined)}
          apply={(next) => {
            const old = card.appearance
            if (next.appearance !== old || next.variant !== card.variant || next.name !== card.name) {
              const note = [next.name, next.variant, next.appearance].filter(Boolean).join('，')
              change({
                ...prompt,
                text:
                  prompt.text.replace(/\n?本次造型修订：[^\n]*$/, '') +
                  '\n本次造型修订：' +
                  note.replaceAll('\n', ' '),
              })
            }
            saveCorrection(c.id, r, next)
            setCard(next)
          }}
        />
      )}
      {edit === 'ref' && (
        <PhotoPicker
          canvas={canvas.id}
          nodes={canvas.nodes}
          exclude={ids}
          close={() => show(undefined)}
          save={(id) => {
            room.current?.host.refresh()
            setPrompt(withReferences(prompt, [...ids, id]))
            expand(true)
          }}
        />
      )}
      {edit === 'sheet' && role && (
        <PhotoPicker
          sheet
          canvas={canvas.id}
          nodes={canvas.nodes}
          style={style}
          close={() => show(undefined)}
          save={async (id, kind, angle) => {
            const fresh = await finishRole(
              canvas,
              role.research,
              role.card,
              id,
              kind,
              false,
              undefined,
              undefined,
              angle,
            )
            room.current?.roleReady(fresh, role.research)
          }}
        />
      )}
    </section>
  )
}
