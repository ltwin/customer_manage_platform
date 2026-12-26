import { useState } from 'react'
import { Check, ImagePlus, ZoomIn } from 'lucide-react'
import StudioDialog from '../creative-canvas/editor/StudioDialog.tsx'
import { CharacterImage } from '../creative-canvas/assets/CharacterFields.tsx'
import {
  styleNames,
  characterViews,
  type Character,
  type View,
} from '../creative-canvas/assets/character.ts'
import { canvasImages, type Research } from '../shootroom/study.ts'
import { SourceList } from '../shootroom/StudySources.tsx'
import type { CanvasNode } from '../creative-canvas/editor/api.ts'
import { addReference } from '../shootstudio/characters.ts'
import { targetStyles, targetStyle, type TargetStyle } from './role.ts'
import './role.css'

export function RoleDetails({
  role,
  data,
  apply,
  close,
}: {
  role: Character
  data: Research
  apply: (v: Character) => void
  close: () => void
}) {
  const [draft, edit] = useState(role)
  return (
    <StudioDialog title="核对造型资料" onClose={close} overlayClassName="sg-dialog">
      <form
        className="sg-form"
        onSubmit={(e) => {
          e.preventDefault()
          apply({
            ...draft,
            name: draft.name.trim(),
            variant: draft.variant?.trim(),
            appearance: draft.appearance.trim(),
          })
          close()
        }}
      >
        <div className="sg-fields">
          <label>
            角色名
            <input
              className="input"
              value={draft.name}
              maxLength={60}
              onChange={(e) => edit({ ...draft, name: e.target.value })}
            />
          </label>
          <label>
            服装版本
            <input
              className="input"
              value={draft.variant ?? ''}
              maxLength={40}
              onChange={(e) => edit({ ...draft, variant: e.target.value })}
            />
          </label>
        </div>
        <label>
          外貌与衣装
          <textarea
            aria-label="外貌与衣装"
            rows={5}
            className="input"
            value={draft.appearance}
            maxLength={2000}
            onChange={(e) => edit({ ...draft, appearance: e.target.value })}
          />
        </label>
        {data.missing && <p>待核对　{data.missing}</p>}
        {data.facts && <p>{data.facts}</p>}
        <SourceList r={data} />
        <div className="sg-actions">
          <button type="button" className="btn" onClick={close}>
            取消
          </button>
          <button
            className="btn btn-primary"
            type="submit"
            disabled={!draft.name.trim() || !draft.appearance.trim()}
          >
            <Check size={15} />
            更新草稿
          </button>
        </div>
      </form>
    </StudioDialog>
  )
}
export function StyleSwitch({
  style,
  choose,
  disabled,
}: {
  style: TargetStyle
  choose: (s: TargetStyle) => void
  disabled?: boolean
}) {
  return (
    <div className="sg-style" role="group" aria-label="设定图风格">
      {targetStyles.map((key) => (
        <button
          type="button"
          disabled={disabled}
          key={key}
          aria-pressed={style === key}
          onClick={() => choose(key)}
        >
          {styleNames[key]}
        </button>
      ))}
    </div>
  )
}
export function PhotoPicker({
  canvas,
  nodes,
  initial,
  close,
  save,
  sheet = false,
  style,
  exclude = [],
  useInChat = false,
}: {
  canvas: string
  nodes: CanvasNode[]
  initial?: string
  close: () => void
  useInChat?: boolean
  save: (id: string, style: TargetStyle, angle: View['view']) => Promise<void> | void
  sheet?: boolean
  style?: TargetStyle
  exclude?: string[]
}) {
  const [angle, select] = useState<View['view']>('turnaround')
  const [picked, pick] = useState(initial ?? '')
  const [kind, choose] = useState(targetStyle(style))
  const [lock, busy] = useState(false)
  const [warning, error] = useState('')
  const [added, uploaded] = useState<{ id: string; title: string }[]>([])
  const items = [
    ...new Map(
      [...canvasImages(nodes), ...added].filter((x) => !exclude.includes(x.id)).map((x) => [x.id, x]),
    ).values(),
  ]
  const run = async (fn: () => Promise<void>) => {
    if (lock) return
    busy(true)
    error('')
    try {
      await fn()
    } catch (e) {
      error((e as Error).message)
    } finally {
      busy(false)
    }
  }
  return (
    <StudioDialog
      title={sheet ? '选用已有造型图' : '选择画布参考图'}
      closeDisabled={lock}
      onClose={close}
      overlayClassName="sg-dialog"
    >
      <div className="sg-form">
        {sheet && (
          <>
            <label>
              图片视角
              <select
                aria-label="图片视角"
                className="input"
                value={angle}
                onChange={(e) => select(e.target.value as View['view'])}
                disabled={lock}
              >
                <option value="turnaround">三视图 · 正侧背同框</option>
                {characterViews
                  .filter((v) => v.value !== 'turnaround' && v.value !== 'detail')
                  .map((v) => (
                    <option value={v.value} key={v.value}>
                      {'单张 · ' + v.label}
                    </option>
                  ))}
              </select>
            </label>
            <p>
              {angle === 'turnaround'
                ? '请确认同一张图包含正、侧、背三个全身视角。'
                : '只保存选定视角，可在角色卡中补齐其余视角。'}
              选用已有图片不会发起生成。
            </p>
            <StyleSwitch style={kind} choose={choose} disabled={lock} />
          </>
        )}
        <div className="sg-grid">
          <label className="sg-file">
            <ImagePlus size={20} />
            添加到画布
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              disabled={lock}
              onChange={(e) => {
                const f = e.target.files?.[0]
                e.target.value = ''
                if (f)
                  void run(async () => {
                    const item = await addReference(canvas, f)
                    uploaded((rows) => [...rows, item])
                    pick(item.id)
                  })
              }}
            />
          </label>
          {items.map((n) => (
            <button
              key={n.id}
              type="button"
              aria-pressed={n.id === picked}
              disabled={lock}
              onClick={() => pick(n.id)}
            >
              <CharacterImage id={n.id} label={n.title} />
              <span>{n.title}</span>
            </button>
          ))}
        </div>
        {picked && (
          <div className="sg-image">
            <CharacterImage id={picked} label="已选图片" />
          </div>
        )}
        {warning && <p role="alert">{warning}</p>}
        <div className="sg-actions">
          <button className="btn" disabled={lock} onClick={close}>
            取消
          </button>
          <button
            className="btn btn-primary"
            disabled={lock || !picked || !items.some((i) => i.id === picked)}
            onClick={() =>
              void run(async () => {
                await save(picked, kind, angle)
                close()
              })
            }
          >
            {lock ? '正在处理…' : sheet ? '用这张图建卡' : useInChat ? '交助手核对服装' : '使用参考图'}
          </button>
        </div>
      </div>
    </StudioDialog>
  )
}
export function Photo({ id, label }: { id: string; label: string }) {
  const [show, expand] = useState(false)
  return (
    <>
      <div className="sg-photo">
        <CharacterImage id={id} label={label} />
        <button type="button" aria-label={'放大' + label} title={label} onClick={() => expand(true)}>
          <ZoomIn size={14} />
        </button>
      </div>
      {show && (
        <StudioDialog title={label} onClose={() => expand(false)} overlayClassName="sg-dialog sg-viewer">
          <div className="sg-image">
            <CharacterImage id={id} label={label} />
          </div>
        </StudioDialog>
      )}
    </>
  )
}
