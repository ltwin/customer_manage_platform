import { researchedRole } from '../shootgeneration/role.ts'
import { generationDemo, version as studioVersion } from '../shootbinding/version.ts'
import { useRef, useState } from 'react'
import { Check, Library, Plus, ChevronLeft } from 'lucide-react'
import type { DocumentHost } from '../creative-canvas/editor/documentExtension.ts'
import {
  currentAccount,
  read,
  send,
  type CanvasNode,
  type Asset,
  type Content,
} from '../creative-canvas/editor/api.ts'
import {
  AppearanceNotes,
  StyleGroups,
  type PictureOption,
} from '../creative-canvas/assets/CharacterStyles.tsx'
import { CharacterImage } from '../creative-canvas/assets/CharacterFields.tsx'
import LibraryPicker from '../creative-canvas/assets/LibraryPicker.tsx'
import {
  characterOf,
  styleNames,
  viewGroups,
  allViews,
  setViews,
  type Character,
} from '../creative-canvas/assets/character.ts'
import StudioDialog from '../creative-canvas/editor/StudioDialog.tsx'
import { ImageBatch, SourceList } from '../shootroom/StudySources.tsx'
import { type Research, type Batch, suggestedCard, canvasImages, linkTo } from '../shootroom/study.ts'
import { addReference, forNode, usableCard, cardCommands, reuseCard, projectCards } from './characters.ts'
import { illustration, exampleFile } from './illustration.ts'
import { titleOf, fetchCanvas } from '../shootexpo/data.ts'
import './cards.css'

type Props = {
  host: DocumentHost
  data: Research
  close: () => void
  sample?: boolean
  ready: (node: CanvasNode, continueWork: boolean, direction?: CanvasNode) => void
}
type Imported = {
  items: { node_id?: string; content_revision_id?: string; status: string; page_url?: string }[]
}
export function ProjectCards({ host, data: r, sample, close, ready }: Props) {
  const canvas = host.canvas.id
  const account = currentAccount()!
  const nodes = projectCards(host.canvas.nodes)
  const selected = nodes.find((n) => n.id === r.cardNode) ?? nodes.find((n) => host.selection.includes(n.id))
  const [list, showList] = useState(!!nodes.length && !r.cardNode)
  const [base, edit] = useState<CanvasNode | undefined>(() => (r.cardNode ? selected : undefined))
  const [picker, open] = useState(false)
  const initial = () => ({
    ...(generationDemo ? researchedRole(r) : suggestedCard(r)),
    name: r.name.slice(0, 60),
    variant: r.variant.slice(0, 40),
  })
  const [draft, set] = useState<Character>(() => characterOf(base?.content) ?? initial())
  const [images, put] = useState<PictureOption[]>([])
  const [file, also] = useState(false)
  const [resume, continueWith] = useState(generationDemo ? !!r.after : !!r.resume)
  const directions = (r.directions ?? []).flatMap((id) =>
    host.canvas.nodes.filter((n) => n.id === id && n.metadata.type_key === 'core.text'),
  )
  const [direction, pick] = useState(directions.length === 1 ? directions[0].id : '')
  const [refreshStyle, reload] = useState(0)
  const [busy, working] = useState('')
  const [warning, problem] = useState('')
  const [pending, pin] = useState<CanvasNode>()
  const locked = !!busy
  const flight = useRef(false)
  const post = useRef(cardCommands(account, canvas))
  const placement = useRef(new Map<string, ReturnType<typeof reuseCard>>())
  const options = [...new Map([...canvasImages(host.canvas.nodes), ...images].map((n) => [n.id, n])).values()]
  const full = usableCard(draft)
  const matches = nodes.filter((n) => !r.name || characterOf(n.content)?.name === r.name)
  const choose = async (label: string, fn: () => Promise<void>) => {
    if (flight.current) return
    flight.current = true
    working(label)
    problem('')
    try {
      await fn()
    } catch (e) {
      problem(e instanceof Error ? e.message : '操作未完成，请重新核对。')
    } finally {
      flight.current = false
      working('')
    }
  }
  const start = (n?: CanvasNode) =>
    void choose('读取画布卡…', async () => {
      let content = n?.content
      if (n?.content?.truncated && n.data.content_revision_id)
        content = await read<Content>('/content-revisions/' + n.data.content_revision_id)
      if (n && !characterOf(content)) throw Error('角色卡已不可用')
      edit(n)
      set(characterOf(content) ?? initial())
      also(false)
      showList(false)
    })
  const fileCard = (node: CanvasNode) => post.current({ canvas, ...forNode(node), file: true })
  const done = (n: CanvasNode) => {
    host.refresh()
    ready(
      n,
      resume,
      directions.find((d) => d.id === direction),
    )
  }
  const create = () =>
    void choose(file ? '保存画布卡与资产…' : '保存画布卡…', async () => {
      const node = pending ?? (await post.current({ canvas, ...(base ? forNode(base) : {}), card: draft }))
      if (file || pending) {
        pin(node)
        try {
          await fileCard(node)
        } catch {
          host.refresh()
          throw Error('画布卡已保存。入库结果待核对，可单独重试入库。')
        }
      }
      done(node)
    })
  const reuse = (a: Asset) => {
    open(false)
    void choose('核对角色卡…', async () => {
      const run = placement.current.get(a.content_revision_id) ?? reuseCard(account, canvas, a)
      placement.current.set(a.content_revision_id, run)
      done(await run())
    })
  }
  function getWeb(batch: Batch, marked: number[]) {
    void choose('核对所选图与来源…', async () => {
      const receipt = await send<Imported>(
        account,
        '/' + studioVersion + '/reference-choice',
        JSON.stringify({ canvas, run: batch.run, block: batch.block, indices: marked.map((i) => i - 1) }),
        crypto.randomUUID(),
      )
      const fresh = await fetchCanvas(canvas)
      const added: PictureOption[] = receipt.items.flatMap((i) => {
        const n = fresh.nodes.find(
          (x) => x.id === i.node_id && x.data.content_revision_id === i.content_revision_id,
        )
        return i.status === 'imported' && i.content_revision_id && n
          ? [{ id: i.content_revision_id, title: n.metadata.title || '已选参考', url: linkTo(i.page_url) }]
          : []
      })
      if (!added.length) throw Error('暂时无法导入这组图。可从画布选图或本地上传。')
      host.refresh()
      put((prev) => [...prev, ...added])
      const style = draft.view_style ?? (r.style === 'unclassified' ? 'unclassified' : r.style)
      const unique = new Set(allViews(draft).map((v) => v.content_revision_id))
      const next = added.filter((i) => !unique.has(i.id)).slice(0, 4 - draft.views.length)
      if (next.length) {
        const patch = setViews(draft, style, [
          ...draft.views,
          ...next.map((v) => ({
            content_revision_id: v.id,
            view: 'other' as const,
            provenance: 'unknown' as const,
          })),
        ])
        reload((n) => n + 1)
        set({
          ...draft,
          ...patch,
          source_urls: [
            ...new Set([...next.map((x) => x.url ?? ''), ...(draft.source_urls ?? [])].filter(Boolean)),
          ].slice(0, 10),
        })
      }
      if (added.length !== marked.length) problem('部分图片未能导入，请核对现有参考。')
    })
  }
  if (picker)
    return (
      <LibraryPicker
        title="复用已有角色卡"
        kind="character"
        note="使用选定修订，后续画布修改不会自动写回资产。"
        confirm="放到画布"
        max={1}
        accept={(a) => a.kind === 'character' && !a.unavailable}
        onPick={(a) => {
          if (a[0]) reuse(a[0])
        }}
        onClose={() => open(false)}
      />
    )
  const lookup = (
    <button type="button" disabled={locked} className="btn" onClick={() => open(true)}>
      <Library size={14} />
      从库中选卡
    </button>
  )
  const follow = (generationDemo ? r.after : r.resume) && (
    <label className="ss-check">
      <input
        type="checkbox"
        checked={resume}
        disabled={locked}
        onChange={(e) => continueWith(e.target.checked)}
      />
      {generationDemo && r.after === 'idea' ? '建卡后聊创意' : '继续原分镜委托'}
    </label>
  )
  return (
    <StudioDialog
      title={list ? '画布角色卡' : base ? '修改画布卡' : '确认造型'}
      onClose={close}
      closeDisabled={locked}
      overlayClassName="sr-character-overlay ss-card-overlay"
    >
      <div className="sr-character-body ss-card-body">
        <div className="sr-character-scroll">
          {list ? (
            <section>
              <div className="ss-line">
                <h3>{r.name ? '核对 ' + r.name + ' 的造型' : '本项目的造型'}</h3>
                {lookup}
              </div>
              {matches.length === 0 && <p>本项目没有同名角色，可以选用其他造型或新建。</p>}
              {nodes.map((node) => {
                const card = characterOf(node.content)!
                const stored = node.character?.asset_id && !node.character.latest_revision_id
                return (
                  <div key={node.id} className="ss-existing">
                    <CharacterImage id={card.views[0].content_revision_id} label={card.name} />
                    <div>
                      <b>
                        {card.name}　{card.variant}
                      </b>
                      <small>
                        {viewGroups(card)
                          .map((g) => styleNames[g.style] + ' ' + g.views.length)
                          .join(' · ')}
                      </small>
                      <small>
                        {stored
                          ? '已存入资产库'
                          : node.character?.latest_revision_id
                            ? '库中已有更新'
                            : '仅在画布'}{' '}
                        · 版本 {node.version_summary?.main_ordinal ?? 1}
                      </small>
                      <div className="inline-actions">
                        <button type="button" className="btn" disabled={locked} onClick={() => start(node)}>
                          编辑画布卡
                        </button>
                        {!node.character?.asset_id && (
                          <button
                            type="button"
                            className="btn"
                            disabled={locked}
                            onClick={() =>
                              void choose('正在入库…', async () => {
                                await fileCard(node)
                                host.refresh()
                              })
                            }
                          >
                            存入资产库
                          </button>
                        )}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={locked}
                      className="btn"
                      onClick={() =>
                        void choose('确认修订…', async () => {
                          const present = projectCards((await fetchCanvas(canvas)).nodes).find(
                            (x) =>
                              x.id === node.id &&
                              x.data.content_revision_id === node.data.content_revision_id,
                          )
                          if (!present) throw Error('画布卡已有改动，请重新选择。')
                          done(present)
                        })
                      }
                    >
                      {resume ? '选用并继续' : r.name ? '用这张' : '定位'}
                    </button>
                  </div>
                )
              })}
            </section>
          ) : (
            <>
              <section>
                <div className="ss-line">
                  <h3>{base ? '本次调整不改资产库' : r.ip || '本次拍摄'}</h3>
                  {nodes.length ? (
                    <button className="btn" disabled={locked || !!pending} onClick={() => showList(true)}>
                      <ChevronLeft size={13} />
                      已有角色卡
                    </button>
                  ) : (
                    !pending && lookup
                  )}
                </div>
                {(r.facts || r.missing || r.sources.length > 0 || r.performance) && (
                  <details className="ss-facts">
                    <summary>设定、演绎与来源</summary>
                    <p>{r.facts}</p>
                    <p>{r.performance}</p>
                    {r.missing && <small>待核对　{r.missing}</small>}
                    <SourceList r={r} />
                  </details>
                )}
              </section>
              <fieldset disabled={locked || !!pending} className="ss-identity">
                <label>
                  角色名
                  <input
                    className="input"
                    placeholder="角色名"
                    value={draft.name}
                    maxLength={60}
                    onChange={(e) => set({ ...draft, name: e.target.value })}
                  />
                </label>
                <label>
                  版本说明
                  <input
                    className="input"
                    placeholder="形态或服装"
                    value={draft.variant ?? ''}
                    maxLength={40}
                    onChange={(e) => set({ ...draft, variant: e.target.value })}
                  />
                </label>
                <label>
                  外貌描述
                  <textarea
                    aria-label="外貌描述"
                    className="input"
                    placeholder="能辨认这套造型的特征"
                    value={draft.appearance}
                    rows={2}
                    maxLength={2000}
                    onChange={(e) => set({ ...draft, appearance: e.target.value })}
                  />
                </label>
                {!generationDemo && !base && r.appearance && (
                  <details className="ss-excerpts">
                    <summary>查看助手的造型笔记</summary>
                    <AppearanceNotes
                      source={r.appearance}
                      value={draft.appearance}
                      update={(appearance) => set({ ...draft, appearance })}
                    />
                  </details>
                )}
              </fieldset>
              {!generationDemo && sample && !base && !draft.views.length && (
                <div className="ss-character-sample">
                  <img src={illustration} alt="本地服装示意图" />
                  <div>
                    <p>示例服装 · 正面</p>
                    <small>本地绘制的创作改编，仅供体验。正式拍摄请换成已核对的参考。</small>
                  </div>
                  <button
                    disabled={locked}
                    className="btn"
                    onClick={() =>
                      void choose('添加本地示意图…', async () => {
                        const item = await addReference(canvas, await exampleFile())
                        put((prev) => [...prev, item])
                        reload((n) => n + 1)
                        set((old) => ({
                          ...old,
                          appearance: old.appearance.trim()
                            ? old.appearance
                            : '示意造型，棕色长发和高耸的长耳，深色长外套配浅蓝领口与白色内搭。',
                          ...setViews(
                            old,
                            'cel',
                            [
                              {
                                view: 'front',
                                provenance: 'interpretation',
                                content_revision_id: item.id,
                                note: '自绘服装示意，仅供体验',
                              },
                            ],
                            true,
                          ),
                        }))
                        host.refresh()
                      })
                    }
                  >
                    使用示意图
                  </button>
                </div>
              )}
              {!!r.batches.length && !base && (
                <details open={!sample && !draft.views.length} className="ss-facts">
                  <summary>检索候选 · 核对后导入画布</summary>
                  {r.batches.map((b) => (
                    <ImageBatch key={b.block} batch={b} disabled={locked || !!pending} save={getWeb} />
                  ))}
                </details>
              )}
              <StyleGroups
                key={(base?.id ?? 'new') + '/' + refreshStyle}
                card={draft}
                choices={options}
                locked={locked || !!pending}
                change={(patch) => set((old) => ({ ...old, ...patch }))}
                upload={(file, add) =>
                  void choose('上传到画布…', async () => {
                    const item = await addReference(canvas, file)
                    put((prev) => [...prev, item])
                    add([item.id])
                    host.refresh()
                  })
                }
              />
            </>
          )}
        </div>
        <footer className="ss-role-footer">
          {resume && directions.length > 0 && (
            <label className="ss-choice">
              分镜方向
              <select
                disabled={locked}
                className="input"
                value={direction}
                onChange={(e) => pick(e.target.value)}
              >
                <option value="">按原委托继续</option>
                {directions.map((n) => (
                  <option key={n.id} value={n.id}>
                    {titleOf(n)}
                  </option>
                ))}
              </select>
            </label>
          )}
          {busy || warning ? (
            <p role="status">{busy || warning}</p>
          ) : !list && !full ? (
            <small>
              {draft.name.trim() && draft.appearance.trim()
                ? '请选一张能辨认造型的主图，细节可以后补。'
                : '填写角色名、外貌并选择造型主图。'}
            </small>
          ) : null}
          <div className="ss-line">
            {list ? (
              <>
                {follow ?? <span />}
                <button disabled={locked} type="button" className="btn btn-primary" onClick={() => start()}>
                  <Plus size={14} />
                  新建画布卡
                </button>
              </>
            ) : pending ? (
              <>
                <button disabled={locked} type="button" className="btn" onClick={() => done(pending)}>
                  保留画布卡
                </button>
                <button disabled={locked} type="button" className="btn btn-primary" onClick={create}>
                  重试入库
                </button>
              </>
            ) : (
              <>
                <div className="inline-actions">
                  <label className="ss-check">
                    <input
                      type="checkbox"
                      checked={file}
                      disabled={locked}
                      onChange={(e) => also(e.target.checked)}
                    />
                    同时存入资产库
                  </label>
                  {follow}
                </div>
                <button type="button" className="btn btn-primary" onClick={create} disabled={!full || locked}>
                  <Check size={15} />
                  {resume ? '建卡并继续' : base ? '保存画布卡' : '在画布建卡'}
                </button>
              </>
            )}
          </div>
        </footer>
      </div>
    </StudioDialog>
  )
}
