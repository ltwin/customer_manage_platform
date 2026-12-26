import { useState } from 'react'
import type { CanvasNode } from '../creative-canvas/editor/api.ts'
import type { SceneDocument } from '../creative-scene/api.ts'
import { atMarker, newShot, type Shot, type Board } from './data.ts'
import { edition, editionName, sameEdition } from './editions.ts'
import { Dialog } from './Elements.tsx'
import { ModeImage, Modes, type TakeView } from './ShotModes.tsx'
import { ShotImage } from './Sequence.tsx'

type Props = {
  shot: Shot
  board: Board
  nodes: CanvasNode[]
  sources: Record<string, SceneDocument>
  mode: TakeView
  apply: (changes: Partial<Shot>, mode: TakeView) => void
}
export function SourcePicker({ shot, board, nodes, sources, mode, apply }: Props) {
  const [choice, choose] = useState<{ next: Shot; base: Shot; name: string }>()
  const [compare, switchMode] = useState<TakeView>('clay')
  const [seen, displayed] = useState('')
  const current = shot.scene ? shot.scene + '@' + shot.marker : ''
  const scenes = nodes.flatMap((n) => {
    const doc = sources[n.data.document_id + '@']
    return n.metadata.type_key === 'core.scene' && doc ? [{ n, doc }] : []
  })
  const images = nodes.filter((n) => n.data.content_revision_id && n.content?.kind === 'image')
  const active = scenes.some(({ doc }) => doc.id === shot.scene && atMarker(doc, shot.marker))
  const select = (value: string) => {
    if (value === current) return
    displayed('')
    switchMode(mode)
    const img = images.find((n) => n.id === value)
    if (img) {
      const still = img.data.content_revision_id!
      if (still !== shot.still)
        choose({ next: { ...newShot(shot.name), still }, base: shot, name: img.metadata.title || '画布图片' })
      return
    }
    const [scene, marker] = value.split('@')
    const doc = sources[scene + '@']
    const data = atMarker(doc, marker)
    if (!data || !doc) return
    if (data.problem) return
    switchMode(mode === 'still' ? (data.frame.render.mode === 'lit' ? 'lit' : 'clay') : mode)
    const next = { ...newShot(shot.name, scene, marker), adopted: doc.revision, facts: data.facts }
    choose({
      base: shot,
      next,
      name: data.m.name + ' · v' + doc.revision + ' · ' + data.camera.camera!.focal_mm + ' mm',
    })
  }
  const next = choice?.next,
    source = next?.scene ? sources[next.scene + '@'] : undefined
  const key = next?.id + '/' + compare
  const nameOf = (v: TakeView) => (v === 'lit' ? '光影' : v === 'still' ? '成图' : '结构')
  const original = shot.marker && compare !== 'still' ? compare : mode
  const conflict =
    !!choice &&
    (!sameEdition(choice.base, shot) ||
      choice.base.id !== shot.id ||
      shot.protected ||
      (next?.scene
        ? source?.revision !== next.adopted
        : !images.some((n) => n.data.content_revision_id === next?.still)))
  return (
    <>
      <label>
        分镜来源
        <select
          aria-label="分镜来源"
          value={current}
          disabled={shot.protected}
          onChange={(e) => select(e.currentTarget.value)}
        >
          <option value="" disabled={!!current}>
            {shot.still ? '已采用图片' : shot.reference ? '使用视觉参考' : '未绑定 3D 机位'}
          </option>
          {images.length > 0 && (
            <optgroup label="画布图片">
              {images.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.metadata.title || '画布图片'}
                </option>
              ))}
            </optgroup>
          )}
          {scenes.map(({ doc, n }) => (
            <optgroup key={n.id} label={n.metadata.title}>
              {doc.scene.timeline.markers
                .filter((m) => atMarker(doc, m.id))
                .map((m) => (
                  <option key={m.id} disabled={!!atMarker(doc, m.id)?.problem} value={doc.id + '@' + m.id}>
                    {m.name || '未命名'} · {m.frame} 帧
                  </option>
                ))}
            </optgroup>
          ))}
          {shot.scene && !active && <option value={current}>来源待核对</option>}
        </select>
      </label>
      {choice && next && (
        <Dialog title={'替换「' + shot.name + '」的画面'} close={() => choose(undefined)}>
          {next.marker && <Modes mode={compare} change={switchMode} />}
          <div className="v13-compare">
            <figure>
              {shot.marker ? (
                <ModeImage shot={shot} scene={sources[shot.scene + '@' + shot.adopted]} mode={original} />
              ) : (
                <ShotImage shot={shot} board={board} sources={sources} />
              )}
              <figcaption>
                原稿 · {shot.marker ? nameOf(original) + ' · v' + shot.adopted : editionName(shot)}
              </figcaption>
            </figure>
            <figure
              key={key}
              onLoadCapture={(e) => {
                if (e.target instanceof HTMLImageElement && e.target.naturalWidth > 0) displayed(key)
              }}
            >
              {next.marker ? (
                <ModeImage shot={next} scene={source} mode={compare} />
              ) : (
                <ShotImage shot={next} board={board} sources={{}} />
              )}
              <figcaption>
                备选 · {next.marker ? nameOf(compare) : '图片'} · {choice.name}
              </figcaption>
            </figure>
          </div>
          <p>
            {conflict
              ? '原稿或备选有变化，请关闭后重新选择。'
              : '保留镜号、口令、现场顺序和拍摄记录。旧版可在修改记录取回。'}
          </p>
          {next.marker && compare === 'lit' && <p>确认时同时固定这张试灯图，现场单沿用光影版。</p>}
          <div className="v8-line">
            <button onClick={() => choose(undefined)}>保留原稿</button>
            <button
              className="primary"
              disabled={!!conflict || seen !== key}
              onClick={() => {
                apply(edition(next), next.marker ? compare : 'still')
                choose(undefined)
              }}
            >
              确认替换
            </button>
          </div>
        </Dialog>
      )}
    </>
  )
}
