import { useRef, useState } from 'react'
import { ChevronLeft, Check, Library, Plus, X } from 'lucide-react'
import { CharacterImage } from './CharacterFields.tsx'
import {
  allViews,
  viewGroups,
  characterViewLabel,
  characterViews,
  missingViews,
  setViews,
  sourceNames,
  styleNames,
  type CharacterStyle,
  type CardImages,
  type View,
} from './character.ts'
import LibraryPicker from './LibraryPicker.tsx'
import './styles.css'

export function AppearanceNotes({
  source,
  value,
  update,
}: {
  source: string
  value: string
  update: (next: string) => void
}) {
  const lines = Array.from(
    new Set(
      source
        .match(/[^。！？\r\n]+[。！？]?/gu)
        ?.map((s) => s.trim())
        .filter(Boolean),
    ),
  )
  if (!lines.length) return null
  return (
    <div className="al-appearance-notes">
      <b>从研究中摘录</b>
      <small>选入可长期复用的造型特征。出镜者和现场道具规格留在本次项目。</small>
      {lines.map((line) => {
        const selected = value.includes(line)
        const next = [value.trimEnd(), line].filter(Boolean).join('\n')
        return (
          <button
            type="button"
            key={line}
            disabled={selected || next.length > 2000}
            onClick={() => update(next)}
          >
            {selected ? <Check size={14} /> : <Plus size={14} />}
            <span>{line}</span>
          </button>
        )
      })}
    </div>
  )
}

export type PictureOption = { id: string; title: string; url?: string }
export function StyleGroups({
  card,
  change,
  choices = [],
  upload,
  locked,
}: {
  card: CardImages
  change: (patch: CardImages) => void
  choices?: PictureOption[]
  upload?: (file: File, add: (ids: string[]) => void) => void
  locked: boolean
}) {
  const local = useRef<HTMLInputElement>(null)
  const [active, select] = useState<CharacterStyle>(
    () => card.view_style ?? (card.views.length ? 'unclassified' : 'cel'),
  )
  const [picking, pick] = useState<View['view']>()
  const [focus, set] = useState('')
  const groups = viewGroups(card)
  const main = groups[0]
  const displayed = groups.find((g) => g.style === active)
  const items = displayed?.views ?? []
  const current = items.find((v) => v.content_revision_id === focus) ?? items[0]
  const ids = new Set(allViews(card).map((v) => v.content_revision_id))
  const add = (inputs: string[], view: View['view']) => {
    const selected = Array.from(new Set(inputs))
      .filter((id) => !ids.has(id))
      .slice(0, 4 - items.length)
    if (!selected.length) return
    change(
      setViews(card, active, [
        ...items,
        ...selected.map((content_revision_id) => ({ content_revision_id, view })),
      ]),
    )
    set(selected[0])
    pick(undefined)
  }
  const update = (patch: Partial<View>) =>
    change(
      setViews(
        card,
        active,
        items.map((item) => (item === current ? { ...item, ...patch } : item)),
      ),
    )
  const tabs = (Object.keys(styleNames) as CharacterStyle[]).filter(
    (k) => k !== 'unclassified' || groups.some((g) => g.style === k && g.views.length),
  )
  const available = choices.filter((c) => !ids.has(c.id))
  return (
    <fieldset disabled={locked} className="al-style-editor">
      <legend>造型参考</legend>
      <div className="al-styles" role="group" aria-label="参考画风">
        {tabs.map((style) => (
          <button
            type="button"
            key={style}
            aria-pressed={style === active}
            onClick={() => {
              select(style)
              set('')
            }}
          >
            {styleNames[style]} <small>{groups.find((g) => g.style === style)?.views.length ?? 0}</small>
          </button>
        ))}
      </div>
      <div className="al-style-row">
        <small>{missingViews(items)}</small>
        {items.length > 0 &&
          (main.style === active ? (
            <span>
              <Check size={13} />
              默认组
            </span>
          ) : (
            <button type="button" onClick={() => change(setViews(card, active, items, true))}>
              设为默认
            </button>
          ))}
      </div>
      {active === 'unclassified' && items.length > 0 && (
        <label>
          标记这一组的画风
          <select
            className="input"
            value=""
            onChange={(e) => {
              const style = e.target.value as CharacterStyle
              if (!style) return
              change({
                view_style: main.style === active ? style : main.style,
                views: main.views,
                style_groups: card.style_groups?.map((g) =>
                  g.style === active ? { style, views: g.views } : g,
                ),
              })
              select(style)
            }}
          >
            <option value="">保留现状</option>
            {tabs
              .filter((k) => k !== active && !groups.some((g) => g.style === k))
              .map((k) => (
                <option key={k} value={k}>
                  {styleNames[k]}
                </option>
              ))}
          </select>
        </label>
      )}
      <div className="al-style-film">
        {items.map((item, i) => (
          <button
            key={item.content_revision_id}
            type="button"
            aria-label={characterViewLabel(item.view) + ' · ' + (i + 1)}
            aria-pressed={item === current}
            onClick={() => set(item.content_revision_id)}
          >
            <CharacterImage id={item.content_revision_id} label={characterViewLabel(item.view)} />
            <small>
              {characterViewLabel(item.view)}
              {main.style === active && !i ? ' · 封面' : ''}
            </small>
          </button>
        ))}
        {items.length < 4 &&
          (upload ? (
            <>
              <button type="button" className="al-style-add" onClick={() => local.current?.click()}>
                <Plus size={19} />
                本地上传
              </button>
              <input
                type="file"
                aria-label="上传造型参考"
                ref={local}
                hidden
                accept="image/png,image/jpeg,image/webp"
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  e.target.value = ''
                  if (file) upload(file, (ids) => add(ids, 'other'))
                }}
              />
            </>
          ) : (
            <button className="al-style-add" type="button" onClick={() => pick('other')}>
              <Plus size={19} />
              添加参考图
            </button>
          ))}
      </div>
      {current && (
        <div className="al-style-current">
          <label>
            视角
            <select
              aria-label="当前图视角"
              className="input"
              value={current.view}
              onChange={(e) => update({ view: e.target.value as View['view'] })}
            >
              {characterViews.map((v) => (
                <option key={v.value} value={v.value}>
                  {v.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            来源
            <select
              aria-label="当前图来源"
              className="input"
              value={current.provenance ?? 'unknown'}
              onChange={(e) => update({ provenance: e.target.value as View['provenance'] })}
            >
              {Object.entries(sourceNames).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          <input
            className="input"
            aria-label="当前图备注"
            placeholder="参考范围、缺失视角或出处"
            value={current.note ?? ''}
            maxLength={200}
            onChange={(e) => update({ note: e.target.value })}
          />
          <div className="al-style-row">
            <button
              type="button"
              disabled={current === items[0]}
              onClick={() => change(setViews(card, active, [current, ...items.filter((v) => v !== current)]))}
            >
              <ChevronLeft size={13} />
              移到首张
            </button>
            <button
              type="button"
              onClick={() => {
                change(
                  setViews(
                    card,
                    active,
                    items.filter((v) => v !== current),
                  ),
                )
                set('')
              }}
            >
              <X size={13} />
              移除此图
            </button>
          </div>
        </div>
      )}
      {items.length < 4 && (
        <div className="al-style-row al-style-angles">
          {upload && (
            <button type="button" onClick={() => pick('other')}>
              <Library size={13} />
              从资产库选图
            </button>
          )}
          {!upload && (
            <>
              {(['front', 'side', 'back', 'turnaround'] as const)
                .filter((k) => !items.some((v) => v.view === k))
                .map((k) => (
                  <button key={k} type="button" onClick={() => pick(k)}>
                    <Library size={13} />
                    {characterViewLabel(k)}
                  </button>
                ))}
            </>
          )}
        </div>
      )}
      {!!available.length && items.length < 4 && (
        <details open={items.length === 0}>
          <summary>从当前画布选图</summary>
          <div className="al-style-film">
            {available.map((c) => (
              <button
                type="button"
                key={c.id}
                onClick={() => add([c.id], 'other')}
                aria-label={'使用 ' + c.title}
              >
                <CharacterImage id={c.id} label={c.title} />
                <small>{c.title}</small>
              </button>
            ))}
          </div>
        </details>
      )}
      {!upload && (
        <small>
          每组最多 4 张，可先保存单一视角。默认组的首张是封面。常规画布引用只用默认组，分镜渲染可逐镜选图。
        </small>
      )}
      {picking && (
        <LibraryPicker
          title={'添加' + styleNames[active] + '参考'}
          kind="image"
          note="只会加入当前画风。"
          confirm="添加"
          max={4 - items.length}
          accept={(a) => a.kind === 'image' && !ids.has(a.content_revision_id)}
          onPick={(a) =>
            add(
              a.map((v) => v.content_revision_id),
              picking,
            )
          }
          onClose={() => pick(undefined)}
        />
      )}
    </fieldset>
  )
}

export function ViewGallery({
  card,
  active,
  onSelect,
}: {
  card: CardImages
  active: number
  onSelect?: (i: number) => void
}) {
  const groups = viewGroups(card)
  let start = 0
  const rows = groups.map((g) => {
    const offset = start
    start += g.views.length
    return { ...g, offset }
  })
  const group = rows.find((g) => active >= g.offset && active < g.offset + g.views.length) ?? rows[0]
  return (
    <section className="v-sec">
      <header>参考图</header>
      {(!!card.view_style || groups.length > 1) && (
        <>
          <div className="al-styles" role="group" aria-label="查看画风">
            {rows.map((g) => (
              <button
                type="button"
                key={g.style}
                aria-pressed={group === g}
                onClick={() => onSelect?.(g.offset)}
              >
                {styleNames[g.style]}
              </button>
            ))}
          </div>
          <small>
            {missingViews(group.views)}
            {group.offset === 0 ? ' · 默认组' : ''}
          </small>
        </>
      )}
      <div className="v-character-views">
        {group.views.map((v, i) => {
          const index = group.offset + i,
            label = characterViewLabel(v.view) + (index ? '' : ' · 封面')
          return (
            <figure key={v.content_revision_id}>
              <button
                className="v-character-thumb"
                type="button"
                aria-label={'查看参考图：' + label}
                aria-pressed={index === active}
                onClick={() => onSelect?.(index)}
              >
                <CharacterImage id={v.content_revision_id} label={characterViewLabel(v.view)} />
              </button>
              <figcaption>
                {label}
                {v.provenance && <div>{sourceNames[v.provenance]}</div>}
                {v.note && <div>{v.note}</div>}
              </figcaption>
            </figure>
          )
        })}
      </div>
    </section>
  )
}
