import { version } from '../shootbinding/version.ts'
import { useEffect, useRef, useState } from 'react'
import { Check, Library, Plus, UserRound } from 'lucide-react'
import { SourceList, ImageBatch } from './StudySources.tsx'
import type { DocumentHost } from '../creative-canvas/editor/documentExtension.ts'
import * as api from '../creative-canvas/editor/api.ts'
import { useCatalog } from '../creative-canvas/assets/useLibrary.ts'
import { blank, listPath } from '../creative-canvas/assets/query.ts'
import { projectPlacement } from '../creative-canvas/assets/operations.ts'
import {
  characterIdentity,
  characterOf,
  styleNames,
  viewGroups,
} from '../creative-canvas/assets/character.ts'
import { CharacterImage } from '../creative-canvas/assets/CharacterFields.tsx'
import CharacterDialog from '../creative-canvas/assets/CharacterDialog.tsx'
import LibraryPicker from '../creative-canvas/assets/LibraryPicker.tsx'
import StudioDialog from '../creative-canvas/editor/StudioDialog.tsx'
import { canvasImages, type Batch, type Research, roleTitle, sameOutfit, suggestedCard } from './study.ts'

type Props = { host: DocumentHost; data: Research; close: () => void; useHere: () => void }
type Downloaded = {
  items: { node_id?: string; content_revision_id?: string; status: string; page_url?: string }[]
}
type Image = { id: string; title: string; url?: string }

export function CharacterRoom({ host, data: r, close, useHere }: Props) {
  const [dialog, open] = useState<'new' | 'edit' | 'library' | 'supplement'>()
  const [editing, edit] = useState<api.Asset>()
  const [created, saved] = useState<api.Asset>()
  const [suggestions, suggest] = useState<api.Asset[]>([])
  const [imported, collect] = useState<Image[]>([])
  const [working, workingOn] = useState('')
  const [info, say] = useState('')
  const [searchProblem, warn] = useState(false)
  const inFlight = useRef(false)
  const placeOnce = useRef(new Map<string, ReturnType<typeof projectPlacement>>())
  const c = host.canvas
  const account = api.currentAccount()
  const { catalog } = useCatalog(0)
  const options = Array.from(new Map([...canvasImages(c.nodes), ...imported].map((x) => [x.id, x])).values())
  const nodes = c.nodes.filter((n) => n.metadata.type_key === 'core.character' && characterOf(n.content))
  useEffect(() => {
    let alive = true
    void api
      .read<api.AssetPage>(listPath({ ...blank(), kind: 'character', q: r.name }, 8))
      .then((page) => {
        if (alive) suggest(page.items.filter((i) => !i.deleted_at && !i.unavailable))
      })
      .catch(() => {
        if (alive) warn(true)
      })
    return () => {
      alive = false
    }
  }, [r.name])
  async function act(label: string, action: () => Promise<void>) {
    if (inFlight.current) return
    workingOn(label)
    say('')
    inFlight.current = true
    try {
      await action()
    } catch (e) {
      say(e instanceof Error ? e.message : '请求未完成，请重试')
    } finally {
      inFlight.current = false
      workingOn('')
    }
  }
  function download(batch: Batch, selected: number[]) {
    if (!account) return
    void act('正在验证并导入原图…', async () => {
      const receipt = await api.send<Downloaded>(
        account,
        '/' + version + '/reference-choice',
        JSON.stringify({
          canvas: c.id,
          run: batch.run,
          block: batch.block,
          indices: selected.map((x) => x - 1),
        }),
        crypto.randomUUID(),
      )
      const fresh = await api.read<api.Canvas>('/canvases/' + encodeURIComponent(c.id))
      const added = receipt.items.flatMap((item) => {
        const node = fresh.nodes.find(
          (n) => n.id === item.node_id && n.data.content_revision_id === item.content_revision_id,
        )
        return item.status === 'imported' && node && item.content_revision_id
          ? [{ id: item.content_revision_id, title: node.metadata.title || '所选参考', url: item.page_url }]
          : []
      })
      host.refresh()
      collect((prev) => Array.from(new Map([...prev, ...added].map((x) => [x.id, x])).values()))
      say(
        added.length
          ? '画布可用 ' +
              added.length +
              ' 张。请核对造型，建卡时从画布选图。' +
              (added.length < selected.length ? '部分图片未导入。' : '')
          : '已导入的参考已被移除，可从画布历史恢复。',
      )
    })
  }
  const readCard = async (id: string) => api.read<api.Asset>('/assets/' + encodeURIComponent(id))
  function supplement(asset: api.Asset) {
    open(undefined)
    void act('正在读取角色卡…', async () => {
      const fresh = await readCard(asset.id)
      if (!characterOf(fresh.content)) throw Error('暂时无法读取角色卡的内容')
      edit(fresh)
      open('edit')
    })
  }
  function place(asset: api.Asset) {
    if (!account) return
    open(undefined)
    void act('正在放入画布…', async () => {
      const id = asset.content_revision_id
      const fetchCanvas = () => api.read<api.Canvas>('/canvases/' + encodeURIComponent(c.id))
      const find = (canvas: api.Canvas) =>
        canvas.nodes.find(
          (n) => n.data.content_revision_id === id && n.metadata.type_key === 'core.character',
        )
      let node = find(await fetchCanvas())
      if (!node) {
        const key = asset.id + '/' + id
        const run = placeOnce.current.get(key) ?? projectPlacement(account, [asset], { canvas: c.id })
        placeOnce.current.set(key, run)
        await run()
        node = find(await fetchCanvas())
      }
      if (!node) throw Error('找不到所选修订。请核对画布历史或重新选卡。')
      host.refresh([node.id])
      close()
    })
  }
  if (!account) return null
  if (dialog === 'library' || dialog === 'supplement')
    return (
      <LibraryPicker
        title={dialog === 'library' ? '选择角色卡' : '选择要补充的角色卡'}
        note={
          dialog === 'library'
            ? '以当前修订放入画布，换画风不会改变原卡。'
            : '请核对作品与造型。只在保存后产生新修订。'
        }
        kind="character"
        max={1}
        confirm={dialog === 'library' ? '放到画布' : '编辑这张卡'}
        accept={(a) => a.kind === 'character' && !a.unavailable}
        onPick={(assets) => {
          if (assets[0]) {
            if (dialog === 'library') place(assets[0])
            else supplement(assets[0])
          }
        }}
        onClose={() => open(undefined)}
      />
    )
  if (dialog === 'new' || dialog === 'edit')
    return (
      <CharacterDialog
        account={account}
        catalog={catalog}
        asset={dialog === 'edit' ? editing : undefined}
        suggestion={
          dialog === 'new'
            ? suggestedCard(
                r,
                imported.map((x) => x.url ?? ''),
              )
            : undefined
        }
        appearanceNotes={r.appearance}
        draftScope={c.id}
        pictures={options}
        onClose={() => open(undefined)}
        onSaved={(result) => {
          open(undefined)
          void act('已保存，读取修订…', async () => {
            const asset = await readCard(result.asset_id)
            if (asset.content_revision_id !== result.content_revision_id)
              throw Error('卡片保存后又有变更，请核对资产库中的最新修订。')
            saved(asset)
            suggest((prev) => [asset, ...prev.filter((x) => x.id !== asset.id)])
            say(result.reused ? '沿用已有修订。' : '已保存到我的角色卡。现有画布引用仍保留原修订。')
          })
        }}
      />
    )
  const found = r.batches.length > 0
  const cards = [...new Map([...(created ? [created] : []), ...suggestions].map((a) => [a.id, a])).values()]
  const match = cards.find((a) => sameOutfit(r, a.character))
  return (
    <StudioDialog
      title={roleTitle(r) || '角色参考'}
      onClose={close}
      closeDisabled={!!working}
      overlayClassName="sr-character-overlay"
    >
      <div className="sr-character-body">
        <div className="sr-character-scroll">
          {r.name && (
            <section>
              {r.facts && (
                <p>
                  <b>资料要点</b>
                  {r.facts}
                </p>
              )}
              {r.appearance && (
                <p>
                  <b>造型依据</b>
                  {r.appearance}
                </p>
              )}
              <p>
                <b>本次演绎</b>
                {r.performance}
              </p>
              {r.missing && (
                <p>
                  <b>待核实</b>
                  {r.missing}
                </p>
              )}
            </section>
          )}
          {r.attempted && (
            <section>
              <h3>检索出处</h3>
              <SourceList r={r} />
              {(!r.sources.length || r.failed) && (
                <small>{r.failed ? '部分检索未成功，仍可先做白模。' : '暂无可核对的文字来源。'}</small>
              )}
              {found && (
                <>
                  <h3>造型候选</h3>
                  <small>预览会从原站读取图片，不入库。核对版本与使用权限后，每批可导入 4 张到画布。</small>
                  {r.batches.map((b) => (
                    <ImageBatch key={b.block} batch={b} disabled={!!working} save={download} />
                  ))}
                </>
              )}
            </section>
          )}
          {imported.length > 0 && (
            <div className="sr-room-thumbs">
              {imported.map((x) => (
                <CharacterImage id={x.id} label={x.title} key={x.id} />
              ))}
            </div>
          )}
          {nodes.length > 0 && (
            <section>
              <h3>画布中的造型</h3>
              {nodes.map((n) => {
                const card = characterOf(n.content)!
                return (
                  <div className="sr-room-asset" key={n.id}>
                    <CharacterImage id={card.views[0].content_revision_id} label={card.name} />
                    <span>
                      <b>
                        {card.name}　{card.variant}
                      </b>
                      <small>
                        {viewGroups(card)
                          .map((g) => styleNames[g.style] + ' ' + g.views.length)
                          .join(' · ')}
                      </small>
                    </span>
                    <button
                      disabled={!!working}
                      className="btn"
                      onClick={() => {
                        close()
                        host.focus?.([n.id], true)
                      }}
                    >
                      定位
                    </button>
                  </div>
                )
              })}
            </section>
          )}
          <section>
            <h3>{r.name ? '库中同名或相近的卡' : '最近的角色卡'}</h3>
            {searchProblem ? (
              <small>未能读取资产库。仍可从画布和已知设定继续。</small>
            ) : (
              !cards.length && <small>暂未找到可复用的卡。可以先做白模，随时回来补图。</small>
            )}
            {cards.map((a) => (
              <div key={a.id} className="sr-room-asset">
                <UserRound size={17} />
                <span>
                  <b>{a.character?.name || a.title}</b>
                  <small>{a.character ? characterIdentity(a.character) : ''}</small>
                </span>
                <button className="btn" disabled={!!working} onClick={() => supplement(a)}>
                  补充视图
                </button>
                <button className="btn" disabled={!!working} onClick={() => place(a)}>
                  {nodes.some((n) => n.data.content_revision_id === a.content_revision_id) ? (
                    <>
                      <Check size={12} />
                      在画布
                    </>
                  ) : (
                    '放到画布'
                  )}
                </button>
              </div>
            ))}
          </section>
        </div>
        <div className="sr-room-actions">
          {(working || info) && <div role="status">{working || info}</div>}
          {match && !created && <div className="sr-match">库中已有同名同造型，可在原卡上补画风或视角。</div>}
          <div>
            <button className="btn" disabled={!!working} onClick={() => open('library')}>
              <Library size={14} />
              从库中选
            </button>
            <button
              className="btn"
              disabled={!!working}
              onClick={() => (match ? supplement(match) : open('supplement'))}
            >
              {match ? '补充这张卡' : '补充已有卡'}
            </button>
            <button className="btn" disabled={!!working} onClick={() => open('new')}>
              <Plus size={14} />
              {match ? '另建造型' : '选图建卡'}
            </button>
            {r.name && (
              <button disabled={!!working} className="btn btn-primary" onClick={useHere}>
                仅本次采用
              </button>
            )}
          </div>
          <small>
            {r.name
              ? '仅本次采用会把演绎建议加入本项目的创意条件，可随时移除。'
              : '一套造型只需一张卡。可在卡内按画风补齐正面、侧面与背面。'}
          </small>
        </div>
      </div>
    </StudioDialog>
  )
}
