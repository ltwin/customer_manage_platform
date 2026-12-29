import { Research as VisualReferences } from '../shootstudio/Research.tsx'
import { Manual } from '../shootset/Manual.tsx'
import { artStudio } from '../shootbinding/version.ts'
import { Questions } from './Questions.tsx'
import { Offers } from '../shootset/Offers.tsx'
import { PickerTurn, SharedPictures } from '../shootsearch/Picker.tsx'
import { pickerStudio, referenceStudio, socialStudio } from '../shootbinding/version.ts'
import { Direction } from '../shootstudio/Direction.tsx'
import { SourceNotes } from '../shootstudio/SourceNote.tsx'
import { childStudio, photographer, reviewStudio, researchStudio } from '../shootbinding/version.ts'
import { Visual } from '../shootvisual/Visual.tsx'
import { Auditions } from '../shootstudio/Auditions.tsx'
import { ReviewResult } from '../shootgeneration/SheetReview.tsx'
import { OfferResult } from '../shootgeneration/OfferResult.tsx'
import { RoleOffer } from '../shootgeneration/RoleOffer.tsx'
import { generationDemo, studioDemo, visualDemo } from '../shootbinding/version.ts'
import { projectCards } from '../shootstudio/characters.ts'
import { characterOf } from '../creative-canvas/assets/character.ts'
import { useEffect, useState, useContext, useRef } from 'react'
import { useLocation } from 'react-router-dom'
import { ArrowUpRight, Camera, ScanSearch, UserRound } from 'lucide-react'
import type { ResultProps } from '../creative-canvas/editor/documentExtension.ts'
import { roomRecord } from './records.ts'
import { nodeRefs } from '../creative-canvas/editor/agentBlocks.ts'
import { titleOf, textOf } from '../shootexpo/data.ts'
import { studyFrom, roleTitle, type Research } from './study.ts'
import { SourceList } from './StudySources.tsx'
import { savedConditions } from './resume.ts'
import { completed, requestedTake } from './takes.ts'
import { ObservationShot } from '../creative-canvas/editor/AgentScene.tsx'
import { TakeSheet } from './TakeSheet.tsx'
import { RoomContext } from './host.ts'

const studyTools = [
  'search_images',
  'search_web',
  'read_webpage',
  'import_web_images',
  'select_references',
  'propose_character',
  'propose_generation',
  'review_generation',
  'present_visual',
  'edit_canvas',
]

function ResearchStrip({
  r,
  readOnly,
  canvas,
}: {
  r: Research
  readOnly: boolean
  canvas: ResultProps['canvas']
}) {
  const room = useContext(RoomContext)
  const hits = r.batches.reduce((n, b) => n + b.hits.length, 0)
  if (studioDemo) {
    const found = projectCards(canvas.nodes).find((n) => {
      const card = characterOf(n.content)
      return card && card.name === r.name && (!r.variant || r.variant === card.variant)
    })
    return (
      <section className="sr-sheet ss-study" aria-label="角色研究">
        <div className="sr-top">
          <strong>
            <UserRound size={15} />
            {r.name || '角色研究'}
          </strong>
          <span>{found ? '已有画布卡' : hits ? hits + ' 张候选' : '待选主图'}</span>
        </div>
        {r.variant && <p>{r.variant}</p>}
        {r.performance && <p className="ss-beat">{r.performance}</p>}
        {(r.facts || r.appearance || r.sources.length > 0 || r.missing) && (
          <details>
            <summary>资料与出处</summary>
            {r.facts && <p>{r.facts}</p>}
            {r.appearance && <p>{r.appearance}</p>}
            {r.missing && <p>待核对　{r.missing}</p>}
            <SourceList r={r} />
          </details>
        )}
        {!readOnly && (
          <div className="sr-tools">
            <button
              className={found ? '' : 'sr-accent'}
              type="button"
              onClick={() => room.current?.study(found ? { ...r, resume: false, cardNode: found.id } : r)}
            >
              {found ? '查看画布卡' : '核对造型并建卡'} <ArrowUpRight size={14} />
            </button>
          </div>
        )}
      </section>
    )
  }
  return (
    <section className="sr-sheet sr-study" aria-label="角色研究">
      <div className="sr-top">
        <strong>
          <UserRound size={15} />
          {roleTitle(r) || '公开资料'}
        </strong>
        <span>
          {hits
            ? hits + ' 张候选'
            : r.imported.length
              ? r.imported.length + ' 张参考'
              : r.sources.length
                ? '文字资料'
                : '待核实'}
        </span>
      </div>
      {r.facts && <p>{r.facts}</p>}
      {r.performance && <p className="sr-proposal">{r.performance}</p>}
      {r.missing && <p>待核实 · {r.missing}</p>}
      {r.failed && <p>部分检索未完成，请以实际可读的来源为准。</p>}
      {!r.failed && r.attempted && !hits && !r.sources.length && (
        <p>本轮没有可展示的来源，仍可以先做白模。</p>
      )}
      <SourceList r={r} />
      {!readOnly && (
        <div className="sr-tools">
          {r.name && (
            <button className="sr-accent" onClick={() => room.current?.useStudy(r)}>
              仅本次采用
            </button>
          )}
          <button onClick={() => room.current?.study(r)}>
            {hits ? '核对候选与建卡' : '选图建卡'}
            <ArrowUpRight size={13} />
          </button>
          <button
            onClick={() =>
              room.current?.brief(
                'idea',
                undefined,
                '围绕' +
                  (roleTitle(r) || '刚才讨论的角色') +
                  '换一批可验证的公开造型参考，优先可信出处，注明待核视角。先展示候选，不导入、不建卡。',
              )
            }
          >
            换一批
          </button>
        </div>
      )}
    </section>
  )
}

function TurnResults({
  blocks,
  canvas,
  readOnly,
  request,
  rememberScript,
  succeeded,
  latest,
}: ResultProps & { rememberScript: (id: string) => void }) {
  const bridge = useContext(RoomContext)
  const [turn, update] = useState<ReturnType<typeof studyFrom>>()
  const [failed, error] = useState(false)
  const [n, retry] = useState(0)
  const output = completed(blocks, studyTools)
  const hasSocial = socialStudio && completed(blocks, ['search_social']).length > 0
  const hasStudies = hasSocial || (researchStudio && completed(blocks, ['preview_web_images']).length > 0)
  const key = output.map((b) => b.id).join('/')
  const current = useRef(output)
  current.current = output
  useEffect(() => {
    if (!key) return
    let live = true
    const rows = current.current
    void Promise.allSettled(
      rows.map(async (b) => ({
        tool: String(b.payload.tool_key),
        detail: await roomRecord(b),
        run: b.run_id,
        block: b.id,
      })),
    ).then((results) => {
      if (!live) return
      update(studyFrom(results.flatMap((x) => (x.status === 'fulfilled' ? [x.value] : []))))
      error(results.some((x) => x.status === 'rejected'))
    })
    return () => {
      live = false
    }
  }, [key, n])
  const { search } = useLocation()
  const opened = useRef('')
  const runID = blocks[0]?.run_id
  useEffect(() => {
    const query = new URLSearchParams(search)
    if (query.get('review') !== 'study' || query.get('turn') !== runID) {
      opened.current = ''
      return
    }
    const room = bridge.current
    if (
      readOnly ||
      !turn?.research ||
      !room ||
      room.host.canvas.id !== canvas.id ||
      room.host.active ||
      opened.current === search
    )
      return
    opened.current = search
    room.study({ ...turn.research, resume: false }, search)
  }, [search, runID, turn, bridge, canvas.id, readOnly])
  const byID = new Map(canvas.nodes.map((x) => [x.id, x]))
  const cards = [
    ...new Set([
      ...(turn?.nodes ?? []),
      ...output.filter((b) => b.payload.tool_key === 'edit_canvas').flatMap(nodeRefs),
    ]),
  ].flatMap((id) => {
    const t = byID.get(id)
    return t?.metadata.type_key === 'core.text' && t.content ? [t] : []
  })
  const scripts = cards.filter((t) => titleOf(t).startsWith('渲染稿'))
  const linked = requestedTake(request) && scripts.length === 1 ? scripts[0].id : ''
  useEffect(() => rememberScript(linked), [linked, rememberScript])
  if (!key && !hasStudies) return null
  const planned = referenceStudio && completed(blocks, ['propose_shots']).length > 0
  const studies = hasStudies && (
    <VisualReferences
      blocks={blocks}
      canvas={canvas}
      readOnly={readOnly || (!!turn?.research?.selection && !turn.offer && !!latest)}
      hideCharacter={
        !!turn?.offer &&
        turn.offer.purpose === 'character_sheet' &&
        !!(turn.research?.webInputs || turn.research?.selection)
      }
    />
  )
  return (
    <>
      {planned && studies && !hasSocial ? (
        <details className="rs-studies">
          <summary>浏览本轮调研图</summary>
          {studies}
        </details>
      ) : (
        studies
      )}
      {failed && (
        <section className="sr-sheet">
          <button onClick={() => retry(n + 1)}>部分结果未读出，重新读取</button>
        </section>
      )}
      {visualDemo &&
        turn?.sketches?.map((v) => <Visual key={v.id} v={v} canvas={canvas} readOnly={readOnly} />)}
      {turn?.check && generationDemo && (
        <ReviewResult canvas={canvas} review={turn.check} active={!!latest && !readOnly && !!succeeded} />
      )}
      {turn?.offer && generationDemo && (
        <OfferResult
          key={turn.offer.id}
          offer={turn.offer}
          canvas={canvas}
          readOnly={readOnly}
          latest={!!latest}
          research={turn.research}
        />
      )}
      {!planned &&
        !turn?.offer &&
        turn?.research &&
        generationDemo &&
        (!researchStudio ||
          turn.research.name ||
          turn.research.sources.length > 0 ||
          turn.research.failed) && (
          <RoleOffer key={key} r={turn.research} readOnly={readOnly} latest={latest} canvas={canvas} />
        )}
      {turn?.research && !generationDemo && (
        <ResearchStrip
          r={{ ...turn.research, resume: latest && turn.research.resume, directions: cards.map((t) => t.id) }}
          readOnly={readOnly}
          canvas={canvas}
        />
      )}
      {cards.length > 0 && (
        <section className="sr-sheet sr-written" aria-label="本轮画布卡">
          {cards.map((t) => {
            const title = titleOf(t),
              render = title.startsWith('渲染稿')
            const direction =
              !render &&
              !/^(?:公开设定|角色研究|角色设定|实拍条件|设定核对|参考资料|研究笔记|场地|勘景|现场|道具|资料|用光|布光|拍摄清单|光影)/.test(
                title,
              )
            const lines = textOf(t).split('\n')
            if (lines[0]?.trim() === title) lines.shift()
            return (
              <article key={t.id}>
                <strong>{title}</strong>
                <p>{lines.join(' ').trim()}</p>
                <div className="sr-tools">
                  {!readOnly && render && !linked && (
                    <button onClick={() => bridge.current?.choose(t.id, 'render')}>选择渲染镜头</button>
                  )}
                  {!readOnly && direction && studioDemo && (
                    <button
                      type="button"
                      onClick={() => {
                        if (latest && turn?.research?.name && !projectCards(canvas.nodes).length) {
                          bridge.current?.study({ ...turn.research, directions: [t.id] })
                        } else bridge.current?.choose(t.id, 'compose')
                      }}
                    >
                      沿用这个方向
                    </button>
                  )}
                  {!readOnly && direction && !studioDemo && (
                    <>
                      <button className="sr-accent" onClick={() => bridge.current?.choose(t.id, 'compose')}>
                        选这个方向
                      </button>
                      <button onClick={() => bridge.current?.choose(t.id, 'scout')}>先看场地</button>
                      <button onClick={() => bridge.current?.choose(t.id, 'idea')}>再讨论</button>
                    </>
                  )}
                  <button
                    aria-label={'定位到' + title}
                    title="在画布定位"
                    onClick={() => bridge.current?.host.focus?.([t.id], true)}
                  >
                    {!direction ? '在画布查看' : ''}
                    <ArrowUpRight size={15} />
                  </button>
                </div>
              </article>
            )
          })}
        </section>
      )}
    </>
  )
}
// In a live studio these are review images of an edit. The shot is already
// open. Keep the native change list adjacent instead of starting a new brief.
function StudioProofs({ blocks }: ResultProps) {
  const views = blocks.filter(
    (b) => b.type === 'tool' && b.state === 'succeeded' && b.payload.tool_key === 'render_view',
  )
  if (!views.length) return null
  return (
    <div className="ph-agent-images" aria-label="本轮取景记录">
      {views.map((v, i) => (
        <ObservationShot block={v} key={v.id} title={'取景记录 ' + (i + 1)} />
      ))}
    </div>
  )
}
export function Results(props: ResultProps) {
  const room = useContext(RoomContext)
  const { request, canvas, running, sentAt, readOnly } = props
  const [script, rememberScript] = useState('')
  useEffect(() => {
    if (running || !sentAt || readOnly || room.current?.host.canvas.id !== canvas.id) return
    const conditions = savedConditions(request, canvas.nodes)
    const time = Date.parse(sentAt)
    if (conditions && Number.isFinite(time)) room.current.offer(conditions, time)
  }, [request, canvas.id, canvas.nodes, room, running, sentAt, readOnly])
  return (
    <>
      {pickerStudio && <SharedPictures {...props} />}
      {!props.running && <TurnResults {...props} rememberScript={rememberScript} />}
      {props.studio ? <StudioProofs {...props} /> : <TakeSheet {...props} script={script} />}
      {researchStudio && props.running && <VisualReferences {...props} />}
      {childStudio && <SourceNotes {...props} />}
      {pickerStudio && <PickerTurn {...props} />}
      {artStudio && <Questions {...props} />}
      {referenceStudio && <Offers {...props} />}
      {reviewStudio && <Direction {...props} />}
      {studioDemo && <Auditions {...props} />}
    </>
  )
}
export function Starters({ canvas }: { canvas: import('../creative-canvas/editor/api.ts').Canvas }) {
  const room = useContext(RoomContext)
  return (
    <div className={referenceStudio ? 'rs-start' : 'sr-start'}>
      <button onClick={() => room.current?.brief('idea', 'example')}>
        <UserRound />
        近卫阿米娅 · 漫展场照
        <ArrowUpRight />
      </button>
      {!photographer && (
        <button onClick={() => room.current?.brief('idea')}>
          <ScanSearch />
          从创意与角色开始
          <ArrowUpRight />
        </button>
      )}
      {referenceStudio && <Manual canvas={canvas.id} key={canvas.id} />}
      {(!photographer || canvas.nodes.length > 0) && (
        <button onClick={() => room.current?.brief('compose')}>
          <Camera />
          {photographer ? '用画布素材试摆白模' : '委托设计一组分镜'}
          <ArrowUpRight />
        </button>
      )}
    </div>
  )
}
