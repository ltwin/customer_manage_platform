import type { ShotResearch } from './direction.ts'
import { chosenGroups, purposeLabels, referenceGroups, type Selection } from './choices.ts'
import { StudyConversation } from '../shootset/scope.ts'
import { useContext, useEffect, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { ArrowUpRight, Check, ChevronRight, Images, Plus } from 'lucide-react'
import { currentAccount, read, send } from '../creative-canvas/editor/api.ts'
import { useNearViewport, useThumbnails } from '../creative-canvas/editor/MediaView.tsx'
import type { AgentBlock } from '../creative-canvas/editor/agentBlocks.ts'
import { shownRun, useAgentRuns } from '../creative-canvas/editor/agentRuns.ts'
import type { ResultProps } from '../creative-canvas/editor/documentExtension.ts'
import { RoomContext } from '../shootroom/host.ts'
import { ReviewDialog } from '../shootroom/Proof.tsx'
import type { Research as RoleResearch } from '../shootroom/study.ts'
import { visibleImage } from '../shootgeneration/role.ts'
import { completed } from '../shootroom/takes.ts'
import { socialGallery, type SocialPage } from './social.ts'
import { socialStudio, version } from '../shootbinding/version.ts'
import { pictures, mention, pickReference, type Reference, type Sheet } from './research.ts'
import './research.css'

const path = '/' + version + '/reference-choice'
function useStudies(blocks: AgentBlock[], active: boolean) {
  const key = active
    ? blocks.map((b) => new URLSearchParams({ run: b.run_id, block: b.id }).toString()).join('|')
    : ''
  const [state, set] = useState<{
    key: string
    items: Reference[]
    selections: Selection[]
    pages: SocialPage[]
    failed: boolean
  }>()
  const [reload, bump] = useState(0)
  useEffect(() => {
    if (!key) return
    const ctl = new AbortController()
    void Promise.allSettled(
      key.split('|').map(async (q) => {
        const detail = await read<{ result: string }>(path + '?' + q, ctl.signal)
        const data = JSON.parse(detail.result) as Sheet | Selection | SocialPage
        if ('search_id' in data) {
          const params = new URLSearchParams(q)
          data.run = params.get('run') ?? ''
          data.block = params.get('block') ?? ''
        }
        return data
      }),
    ).then((all) => {
      if (!ctl.signal.aborted)
        set({
          key,
          items: pictures(
            all.flatMap((r) => (r.status === 'fulfilled' && 'cells' in r.value ? [r.value] : [])),
          ),
          pages: all.flatMap((r) => (r.status === 'fulfilled' && 'search_id' in r.value ? [r.value] : [])),
          selections: all.flatMap((r) =>
            r.status === 'fulfilled' && 'selection_id' in r.value ? [r.value] : [],
          ),
          failed: all.some((r) => r.status === 'rejected'),
        })
    })
    return () => ctl.abort()
  }, [key, reload])
  return {
    pages: state?.key === key ? state.pages : [],
    items: state?.key === key ? state.items : [],
    selections: state?.key === key ? state.selections : [],
    failed: state?.key === key && state.failed,
    retry: () => bump((x) => x + 1),
  }
}

// Fetch only the selected batches of this conversation when the photographer
// opens the disclosure. Temporary pixels stay out of persisted planning data.
export function ShotPreviews({
  ids,
  sources,
}: {
  ids: string[]
  sources: NonNullable<ShotResearch['sources']>
}) {
  const conversation = useContext(StudyConversation)
  const blocks = useAgentRuns(
    useShallow((state) => {
      const matches = Object.keys(state.runs).flatMap((id) => {
        const run = shownRun(state, id)
        return conversation && run && !run.outdated && run.run.conversation_id === conversation
          ? completed(run.blocks, ['preview_web_images', 'select_references'])
          : []
      })
      const selected = matches.filter(
        (b) => b.payload.tool_key === 'select_references' && ids.includes(String(b.payload.step_id)),
      )
      const runs = new Set(selected.map((b) => b.run_id))
      for (const source of sources) if (source.run) runs.add(source.run)
      return matches.filter(
        (b) => selected.includes(b) || (runs.has(b.run_id) && b.payload.tool_key === 'preview_web_images'),
      )
    }),
  )
  const { items, selections } = useStudies(blocks, true)
  const [active, set] = useState<Reference>()
  const picks = ids.flatMap((id) => {
    const s = selections.find((t) => t.selection_id === id)
    if (!s || s.purpose === 'character') return []
    return chosenGroups(items, [s]).get(s.purpose) ?? []
  })
  const visible = picks.filter(
    (r) =>
      r.image && sources.some((s) => s.block === r.block && s.number === r.number && s.purpose === r.purpose),
  )
  return (
    <section aria-label="本镜参考图" className="rs-samples">
      {sources.map((s, i) => {
        const t = picks.find(
          (p) =>
            p.purpose === s.purpose &&
            p.number === s.number &&
            (s.block ? p.block === s.block && p.run === s.run : p.use === s.use && p.source === s.host),
        )
        return (
          <div key={i} className="rs-sample">
            {t?.image && (
              <button
                type="button"
                aria-label={'查看' + purposeLabels[s.purpose] + '参考 ' + s.number}
                title={s.use}
                onClick={() => set(t)}
              >
                <Tile item={t} />
              </button>
            )}
            <div>
              <small>
                {purposeLabels[s.purpose]}　{s.host === 'xiaohongshu.com' ? '小红书' : s.host} · #{s.number}
              </small>
              <p>{s.use}</p>
              {t && !t.image && (
                <small>
                  临时预览已过期{' '}
                  {t.page && (
                    <a href={t.page} target="_blank" rel="noopener noreferrer">
                      查看来源 ↗
                    </a>
                  )}
                </small>
              )}
            </div>
          </div>
        )
      })}
      {active && (
        <ReferenceDialog
          items={[active, ...visible.filter((t) => t.id !== active.id && t.purpose === active.purpose)]}
          canvas=""
          readOnly
          close={() => set(undefined)}
        />
      )}
    </section>
  )
}
function Tile({ item }: { item: Reference }) {
  return (
    <span
      className="vs-tile"
      role="img"
      aria-label={'参考 ' + item.number + (item.region ? ' 局部' : '')}
      style={
        item.image
          ? {
              backgroundImage: 'url(' + item.image + ')',
              backgroundSize: item.size,
              backgroundPosition: item.position,
            }
          : undefined
      }
    >
      {!item.image && (item.unseen ? '#' + item.number : item.available ? '临时图已过期' : '未取到图')}
    </span>
  )
}
function Source({ item }: { item: Reference }) {
  return (
    <div className="vs-source">
      {item.page ? (
        <a href={item.page} rel="noopener noreferrer" target="_blank">
          {item.source === 'xiaohongshu.com' ? '小红书 · 原帖' : item.source}
          <ArrowUpRight size={13} />
        </a>
      ) : (
        item.source
      )}
      {item.author && <small>{item.author}</small>}
      {item.region && <small>局部</small>}
    </div>
  )
}
type OutfitEdit = {
  current: string[]
  originals: Record<string, string>
  change: (refs: string[], keys: Record<string, string>) => void
}
function ReferenceDialog({
  edit,
  social,
  items,
  canvas,
  readOnly,
  close,
}: {
  edit?: OutfitEdit
  social?: boolean
  items: Reference[]
  canvas: string
  readOnly: boolean
  close: () => void
}) {
  const room = useContext(RoomContext)
  const [active, choose] = useState(items.find((r) => r.image)?.id)
  const [picked, pick] = useState<Reference[]>(() =>
    edit?.current.length
      ? edit.current.flatMap((id) => {
          const item = items.find((t) => edit.originals[t.key] === id)
          return item ? [item] : []
        })
      : social
        ? []
        : items.filter((r) => r.selection && r.image),
  )
  const [busy, saving] = useState(false)
  const [message, say] = useState('')
  const [placed, mark] = useState<string[]>([])
  const [renewed, refreshImage] = useState<Record<string, string>>({})
  const gallery = items.map((t) =>
    renewed[t.key]
      ? { ...t, image: renewed[t.key], region: undefined, size: 'contain', position: 'center' }
      : t,
  )
  const item = gallery.find((t) => t.id === active) ?? gallery[0]
  if (!item) return null
  const selected = picked.some((t) => t.key === item.key)
  const another =
    picked.length > 0 &&
    (picked[0].purpose !== item.purpose || (!item.purpose && picked[0].block !== item.block))
  const renew = async () => {
    const account = currentAccount()
    const currentCanvas = room.current?.host.canvas.id
    if (!account || busy || !currentCanvas || (canvas && currentCanvas !== canvas)) return
    saving(true)
    say('')
    try {
      const { image } = await send<{ image: string }>(
        account,
        '/' + version + '/reference-preview',
        JSON.stringify({
          canvas: currentCanvas,
          run: item.run,
          block: item.block,
          indices: [item.number - 1],
        }),
        crypto.randomUUID(),
      )
      if (currentAccount() !== account) return
      refreshImage((prev) => ({ ...prev, [item.key]: 'data:image/jpeg;base64,' + image }))
      say('已从原站重新读取，画面可能与调研时不同。')
    } catch {
      say('原图暂时不可用，请核对来源。')
    } finally {
      saving(false)
    }
  }
  const save = async () => {
    const account = currentAccount(),
      host = room.current?.host
    if (!account || !host || host.canvas.id !== canvas || host.agentState) {
      say('请在原画布完成当前委托后再导入。')
      return
    }
    if (!picked.length || busy || readOnly) return
    saving(true)
    say('')
    try {
      const revisions: Record<string, string> = { ...edit?.originals }
      const pending = picked.filter((t) => !revisions[t.key])
      let successCount = 0
      for (const block of new Set(pending.map((x) => x.block))) {
        if (room.current?.host.canvas.id !== canvas || currentAccount() !== account) return
        const batch = pending.filter((x) => x.block === block).sort((a, b) => a.number - b.number)
        const rec = await send<{
          items: { node_id?: string; content_revision_id?: string; status: string }[]
        }>(
          account,
          path,
          JSON.stringify({
            canvas,
            run: batch[0].run,
            block,
            indices: batch.map((r) => r.number - 1),
            purpose: batch[0].purpose,
          }),
          crypto.randomUUID(),
        )
        if (room.current?.host.canvas.id !== canvas || currentAccount() !== account) return
        host.refresh()
        const keys = batch.filter((_, i) => rec.items[i]?.status === 'imported').map((x) => x.key)
        successCount += keys.length
        if (edit)
          batch.forEach((t, i) => {
            const hit = rec.items[i]
            if (hit?.status === 'imported' && hit.content_revision_id)
              revisions[t.key] = hit.content_revision_id
          })
        else {
          mark((prev) => [...prev, ...keys])
          pick((prev) => prev.filter((t) => !keys.includes(t.key)))
        }
      }
      if (edit) {
        if (picked.some((t) => !revisions[t.key])) {
          say('部分原图未能导入，已保留原草稿。请重新选图。')
          return
        }
        const known = new Set(items.map((t) => edit.originals[t.key]).filter(Boolean))
        const ids = [
          ...new Set([
            ...picked.map((t) => revisions[t.key]),
            ...edit.current.filter((id) => !known.has(id)),
          ]),
        ]
        if (ids.length > 9) {
          say('最多 9 张，请先精简。')
          return
        }
        edit.change(ids, revisions)
        close()
        return
      }
      say(
        successCount === picked.length
          ? '已将 ' + successCount + ' 张原图加入画布，可撤销。'
          : '已导入 ' + successCount + ' 张，部分原图不可用。',
      )
    } catch {
      say('导入失败，请检查原图来源和画布权限。')
    } finally {
      saving(false)
    }
  }
  return (
    <ReviewDialog label="视觉参考" close={close}>
      <div className="vs-reader">
        <div className="vs-display">
          <Tile item={item} />
        </div>
        <div className="vs-index">
          <div className="vs-info">
            <Source item={item} />
            {item.use && <p className="vs-note">助手推荐 · {item.use}</p>}
            <h3>{item.name}</h3>
            {socialStudio && item.source === 'xiaohongshu.com' && (
              <div className="vs-photo-actions">
                {!renewed[item.key] && (
                  <button type="button" disabled={busy} onClick={() => void renew()}>
                    {busy ? '读取中…' : item.image ? '查看清晰图' : '从原站预览'}
                  </button>
                )}
                {!readOnly && item.image && mention(item) && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      if (!room.current || room.current.host.agentState) return
                      const hint = mention(item)
                      close()
                      room.current.follow(
                        hint + ' 请先按这个编号复看，保留已确认的其他条件。我想调整的是',
                        'shoot-set',
                        false,
                      )
                    }}
                  >
                    用这张讨论
                  </button>
                )}
                {readOnly && message && <small role="status">{message}</small>}
              </div>
            )}
            {!item.image && !readOnly && item.source !== 'xiaohongshu.com' && (
              <button type="button" disabled={busy} onClick={() => void renew()}>
                重新查看原图
              </button>
            )}
          </div>
          <div className="vs-sources">
            {[...new Set(items.map((r) => r.block))].map((id, i) => {
              const group = gallery.filter((r) => r.block === id)
              const missing = social ? [] : group.filter((r) => !r.image)
              return (
                <section key={id}>
                  <strong>
                    {item.purpose ? purposeLabels[item.purpose] + ' · ' : ''}
                    {group[0].query ?? '第 ' + (i + 1) + ' 组'}
                  </strong>
                  <div className="vs-grid">
                    {group
                      .filter((r) => social || r.image)
                      .map((r) => (
                        <button
                          type="button"
                          key={r.id}
                          aria-pressed={r.id === item.id}
                          title={'#' + r.number + ' ' + r.name}
                          aria-label={'第 ' + r.number + ' 张 ' + r.name}
                          onClick={() => {
                            choose(r.id)
                            say('')
                          }}
                        >
                          <Tile item={r} />
                          {social && r.image && <small className="vs-rank">{r.number}</small>}
                          {picked.some((x) => x.key === r.key) && <Check size={15} />}
                        </button>
                      ))}
                  </div>
                  {missing.length > 0 && (
                    <details className="vs-unavailable">
                      <summary>{missing.length} 张暂不可见</summary>
                      {missing.map((r) => (
                        <button
                          type="button"
                          key={r.id}
                          onClick={() => {
                            choose(r.id)
                            say('')
                          }}
                        >
                          {r.number} · {r.source}
                          {r.region ? ' · 局部' : ''}
                        </button>
                      ))}
                    </details>
                  )}
                </section>
              )
            })}
          </div>
          {!readOnly && (
            <footer>
              <small role="status">
                {message ||
                  (another
                    ? '请先处理已选组，或取消选择。'
                    : item.purpose
                      ? '同用途最多 4 张，按原图导入。'
                      : '同组最多选 4 张，局部按原图导入。')}
              </small>
              <div>
                <button
                  type="button"
                  disabled={
                    busy ||
                    (!item.image && !selected) ||
                    another ||
                    placed.includes(item.key) ||
                    (!selected && picked.length >= 4)
                  }
                  onClick={() => {
                    pick(pickReference(picked, item))
                    say('')
                  }}
                >
                  {selected ? <Check size={14} /> : <Plus size={14} />}
                  {placed.includes(item.key) ? '已加入' : selected ? '取消选中' : '选中这张'}
                </button>
                <button
                  type="button"
                  className="sr-accent"
                  disabled={busy || !picked.length}
                  onClick={() => void save()}
                >
                  {busy
                    ? '正在导入…'
                    : (edit ? '用于三视图' : '加入画布') + (picked.length ? ' · ' + picked.length : '')}
                </button>
              </div>
            </footer>
          )}
        </div>
      </div>
    </ReviewDialog>
  )
}
export function Research({
  blocks,
  readOnly,
  canvas,
  running,
  hideCharacter,
}: ResultProps & { hideCharacter?: boolean }) {
  const rows = completed(blocks, ['preview_web_images', 'select_references'])
  const social = socialStudio ? completed(blocks, ['search_social']) : []
  if (social.length)
    return (
      <SocialLog
        rows={[...social, ...rows]}
        canvas={canvas.id}
        readOnly={readOnly || !!running}
        running={!!running}
        web={
          completed(blocks, ['search_images']).length > 0 ? (
            <Tray
              rows={rows}
              canvas={canvas.id}
              webOnly
              hideCharacter={hideCharacter}
              readOnly={readOnly || !!running}
            />
          ) : null
        }
      />
    )
  return rows.length ? (
    <Tray
      hideCharacter={hideCharacter}
      key={rows[0].id}
      rows={rows}
      canvas={canvas.id}
      readOnly={readOnly || !!running}
    />
  ) : null
}
function Tray({
  webOnly,
  rows,
  canvas,
  readOnly,
  hideCharacter,
}: {
  rows: AgentBlock[]
  canvas: string
  readOnly: boolean
  hideCharacter?: boolean
  webOnly?: boolean
}) {
  const { ref, near } = useNearViewport<HTMLDivElement>()
  const [open, show] = useState<string>()
  const { items, selections, failed, retry } = useStudies(rows, near || !!open)
  const groups = referenceGroups(
    webOnly ? items.filter((i) => i.source !== 'xiaohongshu.com') : items,
    selections,
  ).filter((g) => !hideCharacter || g.purpose !== 'character')
  return (
    <div className="vs-tray" ref={ref}>
      {!items.length && !failed && (
        <button type="button" onClick={() => show('unfiled')}>
          视觉参考
        </button>
      )}
      {groups.map(({ purpose, picks, items: group }) => {
        const key = purpose ?? 'unfiled'
        const total = new Set(group.filter((i) => i.available).map((i) => i.key)).size
        const preview = picks.length ? picks : group.filter((i) => i.image && !i.region).slice(0, 4)
        const title = purpose ? purposeLabels[purpose] + '参考' : '视觉参考'
        return (
          <div className="vs-section" key={key}>
            <button type="button" onClick={() => show(key)} aria-label={'浏览' + title}>
              <span>
                <Images size={15} />
                {title}
                <small>
                  {picks.length
                    ? '助手推荐 ' + picks.length + ' / ' + total
                    : total
                      ? total + ' 张候选'
                      : '仅来源'}
                </small>
                <ChevronRight size={16} />
              </span>
              {picks.length ? (
                <span className="vs-chosen">
                  {preview.map((t) => (
                    <span key={t.id}>
                      <Tile item={t} />
                      <span>{t.use}</span>
                    </span>
                  ))}
                </span>
              ) : (
                preview.length > 0 && (
                  <span className="vs-contact">
                    {preview.map((t) => (
                      <Tile key={t.id} item={t} />
                    ))}
                  </span>
                )
              )}
            </button>
            {open === key && (
              <ReferenceDialog
                items={group}
                canvas={canvas}
                readOnly={readOnly}
                close={() => show(undefined)}
              />
            )}
          </div>
        )
      })}
      {failed && (
        <button type="button" onClick={retry}>
          重读参考记录
        </button>
      )}
    </div>
  )
}

// The board and trial retain independent identities. A new audition cannot
// silently replace a selected reference with a different search result.
export function ReferenceCompare({
  conversation,
  canvas,
  selected,
  onChange,
}: {
  conversation?: string
  canvas: ResultProps['canvas']
  selected?: Reference
  onChange: (value?: Reference) => void
}) {
  const blocks = useAgentRuns(
    useShallow((state) =>
      Object.keys(state.runs).flatMap((id) => {
        const v = shownRun(state, id)
        return conversation && v && v.run.conversation_id === conversation && !v.outdated
          ? completed(v.blocks, ['preview_web_images', 'select_references'])
          : []
      }),
    ),
  )
  const { items: allItems, selections } = useStudies(blocks.slice(-16), true)
  const groups = chosenGroups(allItems, selections)
  const leads = [...(groups.get('pose') ?? []), ...(groups.get('composition') ?? [])]
  const items = [
    ...leads,
    ...allItems.filter(
      (t) =>
        (!t.purpose || t.purpose === 'pose' || t.purpose === 'composition') &&
        !leads.some((i) => i.id === t.id),
    ),
  ]
  const nodes = canvas.nodes
    .filter(
      (n) =>
        n.metadata.type_key === 'core.image' &&
        n.status.content_state !== 'unavailable' &&
        n.content?.kind === 'image' &&
        n.data.content_revision_id === n.content.id,
    )
    .slice(-10)
  const thumbs = useThumbnails(nodes.map((n) => n.content))
  const local: Reference[] = nodes.flatMap((n, i) => {
    const key = n.data.content_revision_id
    if (!key || !thumbs[key]) return []
    return [
      {
        id: 'node/' + n.id + '/' + key,
        key,
        node: n.id,
        block: '',
        run: '',
        source: '画布 · ' + (n.metadata.title || '参考图'),
        page: '',
        name: n.metadata.title || '画布参考',
        number: i + 1,
        available: true,
        image: thumbs[key],
        position: 'center',
        size: 'contain',
      },
    ]
  })
  const list = [...items.filter((r) => r.image), ...local]
  const [manual, setManual] = useState(false)
  const first = leads.find((t) => t.image)
  useEffect(() => {
    if (!manual && !selected && first) onChange(first)
  }, [first, manual, onChange, selected])
  if (!list.length) return null
  const item = list.find((r) => r.id === selected?.id)
  return (
    <div className="vs-compare">
      <div className="vs-strip">
        <button
          type="button"
          aria-pressed={!item}
          onClick={() => {
            setManual(true)
            onChange()
          }}
        >
          只看试摆
        </button>
        {list.map((r) => (
          <button
            type="button"
            key={r.id}
            title={r.node ? r.source : r.source + ' · ' + r.name}
            aria-label={
              r.node ? r.source : '外部参考 ' + r.number + ' ' + r.source + (r.region ? ' 局部' : '')
            }
            className={r.node ? 'vs-node' : ''}
            onClick={() => {
              setManual(true)
              onChange(r)
            }}
            aria-pressed={r === item}
          >
            <Tile item={r} />
          </button>
        ))}
      </div>
      {item && (
        <figure className="vs-pinned">
          <Tile item={item} />
          <figcaption>
            <Source item={item} />
            {item.use && <small>{item.use}</small>}
          </figcaption>
        </figure>
      )}
    </div>
  )
}

export function OutfitOptions({
  r,
  canvas,
  ids,
  locked,
  change,
}: {
  r: RoleResearch
  canvas: ResultProps['canvas']
  ids: string[]
  locked: boolean
  change: (ids: string[]) => void
}) {
  const [open, show] = useState(false)
  const [added, remember] = useState<Record<string, string>>({})
  const blocks = useAgentRuns(
    useShallow((state) => {
      const run = r.turn && shownRun(state, r.turn)
      if (!run || run.outdated) return []
      const source =
        r.selection &&
        Object.keys(state.runs)
          .map((k) => shownRun(state, k))
          .find(
            (v) =>
              v &&
              !v.outdated &&
              v.run.conversation_id === run.run.conversation_id &&
              v.blocks.some((b) => b.payload.step_id === r.selection),
          )
      return completed((source || run).blocks, ['preview_web_images', 'select_references'])
    }),
  )
  const { items, selections, failed } = useStudies(blocks, open)
  const group = referenceGroups(items, selections).find((g) => g.purpose === 'character')
  if (!blocks.length || (!r.webInputs && !r.selection)) return null
  const manual = Object.fromEntries(items.filter((t) => t.revision).map((t) => [t.key, t.revision!]))
  const selected = selections.find((s) => s.selection_id === r.selection)
  const mapping = r.selectionInputs
  const mapped =
    selected && mapping && selected.items.length === mapping.length
      ? Object.fromEntries(selected.items.map((v, i) => [v.block + '/' + v.number, mapping[i]]))
      : {}
  const originals = Object.fromEntries(
    Object.entries({ ...manual, ...mapped, ...r.webInputs, ...added }).filter(([, id]) =>
      visibleImage(canvas.nodes, id),
    ),
  )
  return (
    <>
      <button type="button" disabled={locked} onClick={() => show(!open)}>
        {open && !group ? '取消查看' : '调整选图'}
      </button>
      {open && !group && <small>{failed || items.length ? '参考记录不可用' : '正在读取…'}</small>}
      {open && group && (
        <ReferenceDialog
          canvas={canvas.id}
          close={() => show(false)}
          readOnly={locked}
          items={group.items.map((item) => ({
            ...item,
            use: r.referenceUses?.[originals[item.key]] ?? item.use,
          }))}
          edit={{
            current: ids,
            originals,
            change: (next, keys) => {
              remember(keys)
              change(next)
            },
          }}
        />
      )}
    </>
  )
}

function SocialLog({
  rows,
  canvas,
  readOnly,
  running,
  web,
}: {
  rows: AgentBlock[]
  canvas: string
  readOnly: boolean
  running: boolean
  web: React.ReactNode
}) {
  const [active, show] = useState('')
  const { ref, near } = useNearViewport<HTMLDivElement>()
  const { pages, items, selections, failed, retry } = useStudies(rows, near || !!active)
  const unique = pages.filter((p, i) => pages.findIndex((x) => x.search_id === p.search_id) === i)
  const sets = unique.map((page) => ({ page, photos: socialGallery(page, items, selections) }))
  const chosen = sets.find((g) => g.page.search_id === active)
  const selected = new Set(
    sets.flatMap(({ page, photos }) =>
      photos.filter((r) => r.selection).map((r) => page.items[r.number - 1].image_id),
    ),
  )
  return (
    <div className="vs-log" ref={ref}>
      <details>
        <summary>
          <Images size={15} />
          小红书调研
          <span>
            {unique.length ? unique.length + ' 组' : ''}
            {selected.size ? ' · 推荐 ' + selected.size + ' 张' : running ? ' 查阅中' : ''}
          </span>
          <ChevronRight size={14} />
        </summary>
        {failed && (
          <button type="button" onClick={retry}>
            部分参考不可用 · 重读记录
          </button>
        )}
        {sets.map(({ page, photos }) => {
          const visible = photos.filter((r) => r.available)
          const picks = photos.filter((r) => r.selection)
          const samples = [...picks, ...visible.filter((r) => !r.selection)]
            .filter((r) => r.image)
            .slice(0, 4)
          return (
            <button
              key={page.search_id}
              type="button"
              disabled={!photos.length}
              onClick={() => show(page.search_id)}
              className="vs-query"
            >
              <strong>{page.query}</strong>
              <span>
                {photos.length
                  ? photos.length +
                    ' 张 · 看过 ' +
                    visible.length +
                    ' 张' +
                    (picks.length ? ' · 推荐 ' + picks.length + ' 张' : '')
                  : '未找到图片'}
              </span>
              {samples.length > 0 && (
                <span className="vs-contact">
                  {samples.map((r) => (
                    <span key={r.id} data-chosen={!!r.selection}>
                      <Tile item={r} />
                    </span>
                  ))}
                </span>
              )}
            </button>
          )
        })}
        {web}
      </details>
      {chosen && (
        <ReferenceDialog
          social
          items={chosen.photos}
          canvas={canvas}
          readOnly={readOnly}
          close={() => show('')}
        />
      )}
    </div>
  )
}
