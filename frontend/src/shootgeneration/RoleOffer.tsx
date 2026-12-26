import { Evidence } from '../shootvisual/Evidence.tsx'
import { OutfitOptions } from '../shootstudio/Research.tsx'
import { referenceHint } from '../shootstudio/choices.ts'
import { priorOutfitResearch } from './references.ts'
import { researchStudio, visualDemo } from '../shootbinding/version.ts'
import { useContext, useRef, useState } from 'react'
import { ArrowUpRight, Check, PencilLine, UserRound } from 'lucide-react'
import type { Canvas } from '../creative-canvas/editor/api.ts'
import { styleNames, type Character } from '../creative-canvas/assets/character.ts'
import { RoomContext } from '../shootroom/host.ts'
import { SourceList } from '../shootroom/StudySources.tsx'
import type { Research } from '../shootroom/study.ts'
import { fetchCanvas } from '../shootexpo/data.ts'
import { matchingRole, researchedRole, targetStyle, visibleImage } from './role.ts'
import { finishRole, reuseSelected } from './finishRole.ts'
import { corrected, saveCorrection } from './roleDraft.ts'
import { Photo, RoleDetails, PhotoPicker } from './RoleDetails.tsx'

export function RoleOffer({
  r,
  canvas,
  readOnly,
  latest,
}: {
  r: Research
  canvas: Canvas
  readOnly: boolean
  latest?: boolean
}) {
  const room = useContext(RoomContext)
  const [editor, open] = useState<'role' | 'sheet' | 'photo'>()
  const [role, set] = useState<Character>(() => researchedRole(corrected(canvas.id, r)))
  const [warning, error] = useState('')
  const [pending, busy] = useState(false)
  const flight = useRef(false)
  const existing = matchingRole(canvas.nodes, { ...r, name: role.name, variant: role.variant ?? '' })
  const chosen = role.sources.map((s) => s.content_revision_id)
  const cover = visibleImage(canvas.nodes, r.turnaround) ?? visibleImage(canvas.nodes, chosen[0])
  const small = existing || !latest || readOnly
  const adopted = {
    ...r,
    name: role.name,
    ip: role.ip?.name ?? '',
    variant: role.variant ?? '',
    appearance: role.appearance,
  }
  const stage = async (fn: () => Promise<void>) => {
    if (flight.current) return
    busy(true)
    error('')
    flight.current = true
    try {
      await fn()
    } catch (e) {
      error((e as Error).message)
    } finally {
      busy(false)
      flight.current = false
    }
  }
  function current() {
    const session = room.current
    if (!session || session.host.canvas.id !== canvas.id) throw Error('已切换画布，请回到原委托。')
    if (session.host.agentState) throw Error('请等当前委托完成。')
    return session
  }
  const next = async (id?: string) => {
    const session = current()
    const c = await fetchCanvas(canvas.id)
    const refs = id ? [id] : role.sources.map((x) => x.content_revision_id)
    const pictures = refs.map((ref) => visibleImage(c.nodes, ref))
    if (pictures.some((n) => !n)) throw Error('原图已经变化，请再次选择。')
    const identity = [adopted.ip, adopted.name, adopted.variant].filter(Boolean).join(' · ')
    const intent =
      r.after === 'idea'
        ? '建卡后继续讨论创意。'
        : r.after === 'compose'
          ? '建卡后继续分镜委托。'
          : '仅建画布卡。'
    const text = [
      id
        ? '以我选择的服装图为准，核对实际造型，修正外貌。'
        : r.question
          ? '确认这套造型。'
          : '继续准备三视图。',
      '造型资料（仅供参考） ' + identity,
      role.appearance,
      researchStudio
        ? referenceHint(refs, id ? undefined : r.selection)
        : refs.length
          ? '已确认参考修订 ' + refs.join('、')
          : '',
      researchStudio && !refs.length && !r.selection ? await priorOutfitResearch(r.turn) : '',
      '请在本轮先整理造型再推送' +
        styleNames[targetStyle(r.style)] +
        '三视图生成方案。不要直接付费，不重复已完成的研究。' +
        intent,
    ]
      .filter(Boolean)
      .join('\n')
      .replaceAll('@[', '＠[')
    if (current() !== session && room.current?.host.canvas.id !== canvas.id) throw Error('请返回原画布。')
    session.host.refresh()
    session.follow(
      text,
      'character-card',
      true,
      researchStudio && pictures.length
        ? pictures.filter((n) => !!n)
        : id && pictures[0]
          ? [pictures[0]]
          : undefined,
    )
  }
  if (!r.name) {
    return (
      <section className="sr-sheet ss-study">
        <details>
          <summary>{r.failed ? '检索资料不完整' : '本轮参考资料'}</summary>
          <SourceList r={r} />
        </details>
      </section>
    )
  }
  const portrait = existing?.id ?? cover?.id
  return (
    <section className="sr-sheet sg-offer" aria-label="角色资料">
      <div className="sg-line">
        {cover?.data.content_revision_id && !existing ? (
          <Photo id={cover.data.content_revision_id} label="造型参考" />
        ) : (
          <UserRound size={17} />
        )}
        <div>
          <strong>{role.name}</strong>
          <small>{[role.ip?.name, role.variant].filter(Boolean).join(' · ')}</small>
        </div>
        {existing ? (
          <button onClick={() => room.current?.host.focus?.([existing.id], true)}>
            <Check size={13} />
            画布卡
          </button>
        ) : (
          !small && (
            <button onClick={() => open('role')}>
              <PencilLine size={14} />
              核对
            </button>
          )
        )}
      </div>
      {!small && (!visualDemo || r.question || r.reuse || r.turnaround) && (
        <p>
          {r.question ||
            (r.reuse ? '已找到库中角色卡。' : r.turnaround ? '已找到可复用的设定图。' : role.appearance)}
        </p>
      )}
      {researchStudio && r.noMatch && <p>暂无可用造型图 · {r.noMatch}</p>}
      {visualDemo && <Evidence r={r} ids={chosen} compact={!!small} />}
      <details>
        <summary>{visualDemo ? '外貌与资料来源' : '造型依据与出处'}</summary>
        <p>{role.appearance}</p>
        {(!visualDemo || !small) && r.facts && <p>{r.facts}</p>}
        {!visualDemo && r.missing && <p>待核对　{r.missing}</p>}
        <SourceList r={r} />
        {!!portrait && (
          <button onClick={() => room.current?.host.focus?.([portrait], true)}>
            定位到画布 <ArrowUpRight size={13} />
          </button>
        )}
      </details>
      {!small && (
        <div className={visualDemo ? 'sr-tools sv-role' : 'sr-tools'}>
          <button
            disabled={pending}
            className="sr-accent"
            onClick={() => {
              if (r.reuse)
                void stage(async () => {
                  const n = await reuseSelected(canvas, r)
                  current().roleReady(n, adopted)
                })
              else if (r.turnaround) open('sheet')
              else void stage(() => next())
            }}
          >
            {pending
              ? '核对中…'
              : r.reuse
                ? '选用库中角色卡'
                : r.turnaround
                  ? '核对三视图并建卡'
                  : r.question
                    ? '确认这套造型'
                    : researchStudio && !role.sources.length && !r.selection
                      ? '让助手补选参考'
                      : visualDemo
                        ? '准备三视图'
                        : '请助手准备三视图'}
          </button>
          {researchStudio && !r.reuse && !r.turnaround && (
            <OutfitOptions
              r={r}
              canvas={canvas}
              ids={chosen}
              locked={pending}
              change={(ids) =>
                set((prev) => ({
                  ...prev,
                  sources: ids.map((content_revision_id) => ({ content_revision_id })),
                }))
              }
            />
          )}
          {!r.turnaround && (
            <button disabled={pending} onClick={() => open('sheet')}>
              用已有图片
            </button>
          )}
          <button disabled={pending} onClick={() => open('photo')}>
            换服装图
          </button>
        </div>
      )}
      {warning && <p role="alert">{warning}</p>}
      {editor === 'role' && (
        <RoleDetails
          role={role}
          data={r}
          apply={(value) => {
            saveCorrection(canvas.id, r, value)
            set(value)
          }}
          close={() => open(undefined)}
        />
      )}
      {editor === 'sheet' && (
        <PhotoPicker
          sheet
          canvas={canvas.id}
          nodes={canvas.nodes}
          style={targetStyle(r.style)}
          initial={r.turnaround}
          close={() => open(undefined)}
          save={async (id, s, angle) => {
            const n = await finishRole(canvas, adopted, role, id, s, false, undefined, undefined, angle)
            current().roleReady(n, adopted)
          }}
        />
      )}
      {editor === 'photo' && (
        <PhotoPicker
          useInChat
          canvas={canvas.id}
          nodes={canvas.nodes}
          close={() => open(undefined)}
          save={(id) => next(id)}
        />
      )}
    </section>
  )
}
