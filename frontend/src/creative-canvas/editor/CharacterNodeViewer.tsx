import { useEffect, useRef, useState } from 'react'
import { ApiError } from '../../api/transport.ts'
import { CharacterImage } from '../assets/CharacterFields.tsx'
import {
  characterOf,
  characterViewLabel,
  characterViewerSlides,
} from '../assets/character.ts'
import MediaViewer from '../viewer/MediaViewer.tsx'
import * as api from './api.ts'

function safeExternalURL(raw: string): string | null {
  try {
    const parsed = new URL(raw)
    if (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      !parsed.username &&
      !parsed.password
    ) {
      return parsed.href
    }
    return null
  } catch {
    return null
  }
}

/** 画布角色卡节点查看浮窗：展示节点上固定的版本快照，不改动节点本身。 */
export default function CharacterNodeViewer({
  node,
  disabled,
  onUpdateVersion,
  onEditCharacter,
  onClose,
}: {
  node: api.CanvasNode
  disabled: boolean
  onUpdateVersion?: (nodeID: string, revisionID: string) => void
  onEditCharacter?: (asset: api.Asset) => void
  onClose: () => void
}) {
  const character = characterOf(node.content)
  const revisionKey = node.content?.id ?? node.id
  const slides = characterViewerSlides(character)
  const [slideState, setSlideState] = useState<{
    revisionKey: string
    index: number
  }>({ revisionKey, index: 0 })
  const [loadingEdit, setLoadingEdit] = useState(false)
  const [editError, setEditError] = useState('')
  const editAbortRef = useRef<AbortController | null>(null)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      editAbortRef.current?.abort()
      editAbortRef.current = null
    }
  }, [])

  const assetID = node.character?.asset_id
  useEffect(() => {
    editAbortRef.current?.abort()
    editAbortRef.current = null
    setLoadingEdit(false)
    setEditError('')
  }, [node.id, assetID])

  if (!character) return null

  const slideIndex =
    slides.length > 0 && slideState.revisionKey === revisionKey
      ? Math.max(0, Math.min(slides.length - 1, slideState.index))
      : 0
  const activeSlide = slides[slideIndex]
  const canPrev = slides.length > 1 && slideIndex > 0
  const canNext = slides.length > 1 && slideIndex < slides.length - 1
  const countLabel = activeSlide
    ? `${slideIndex + 1} / ${slides.length} · ${activeSlide.label}`
    : '0 / 0'
  const prevLabel = slides.length > 1 ? '上一张' : undefined
  const nextLabel = slides.length > 1 ? '下一张' : undefined

  const identity = [character.ip?.name, character.work, character.variant]
    .filter(Boolean)
    .join(' · ')
  const latestRevisionID = node.character?.latest_revision_id
  const hasUpdate = Boolean(
    latestRevisionID &&
      onUpdateVersion &&
      !disabled &&
      node.capabilities.actions.includes('update_character'),
  )
  const canEdit = Boolean(assetID && onEditCharacter && !disabled)
  const showFoot = hasUpdate || canEdit || Boolean(editError)

  async function handleEdit() {
    if (!assetID || !onEditCharacter || disabled || loadingEdit) return
    editAbortRef.current?.abort()
    const controller = new AbortController()
    editAbortRef.current = controller
    setLoadingEdit(true)
    setEditError('')
    try {
      let asset = await api.read<api.Asset>(
        `/assets/${encodeURIComponent(assetID)}`,
        controller.signal,
      )
      if (controller.signal.aborted || !mountedRef.current) return
      if (asset.deleted_at) {
        setEditError('原角色卡已移入回收站，请先在资产库恢复后再编辑')
        return
      }
      if (asset.kind !== 'character' || asset.unavailable) {
        setEditError('原角色卡当前不可用，无法打开编辑')
        return
      }
      if (asset.content?.truncated && !asset.unavailable) {
        const content = await api.read<api.Content>(
          `/content-revisions/${encodeURIComponent(asset.content_revision_id)}`,
          controller.signal,
        )
        if (controller.signal.aborted || !mountedRef.current) return
        asset = { ...asset, content }
      }
      onEditCharacter(asset)
    } catch (error) {
      if (controller.signal.aborted || !mountedRef.current) return
      if (
        error instanceof ApiError &&
        (error.status === 404 || error.code === 'not_found')
      ) {
        setEditError('原角色卡已删除，仅可查看画布上的历史快照')
      } else {
        setEditError(
          error instanceof Error ? error.message : '暂时无法读取角色卡详情',
        )
      }
    } finally {
      if (editAbortRef.current === controller) editAbortRef.current = null
      if (mountedRef.current) setLoadingEdit(false)
    }
  }

  return (
    <MediaViewer
      item={{
        id: node.id,
        kind: 'character',
        title: character.name || node.metadata.title || '角色卡',
        content: node.content,
        unavailable: node.status.content_state === 'unavailable',
      }}
      index={0}
      count={1}
      characterSlide={activeSlide}
      canPrev={canPrev}
      canNext={canNext}
      countLabel={countLabel}
      prevLabel={prevLabel}
      nextLabel={nextLabel}
      blocked={false}
      loading={false}
      error=""
      onRetry={() => {}}
      onStep={(delta) => {
        if (slides.length <= 1) return
        setSlideState({
          revisionKey,
          index: Math.max(0, Math.min(slides.length - 1, slideIndex + delta)),
        })
      }}
      onClose={onClose}
      onRate={() => {}}
      label="查看角色卡"
      panel={
        <>
          <div className="v-body">
            <span className="v-kind">
              角色卡 · 共 {character.views.length} 张参考图
            </span>
            <h2 className="v-title">{character.name}</h2>
            {node.metadata.title && node.metadata.title !== character.name && (
              <dl className="v-rows">
                <dt>节点名称</dt>
                <dd>{node.metadata.title}</dd>
              </dl>
            )}
            {latestRevisionID && (
              <p className="v-note" role="status">
                当前画布节点停留在历史版本，资产库已有更新版本。
              </p>
            )}
            {node.character && !assetID && (
              <p className="v-note">
                当前仅展示画布上保留的角色卡快照，原资产已移入回收站或移除。
              </p>
            )}
            <section className="v-sec">
              <header>外貌描述</header>
              <p className="v-character-appearance">{character.appearance}</p>
              {identity && <small>{identity}</small>}
              {!!character.aliases?.length && (
                <small>别名 · {character.aliases.join('、')}</small>
              )}
            </section>
            <section className="v-sec">
              <header>参考图</header>
              <div className="v-character-views">
                {character.views.map((view, index) => {
                  const caption = `${characterViewLabel(view.view)}${index === 0 ? ' · 封面' : ''}`
                  return (
                    <figure key={`${view.content_revision_id}:${index}`}>
                      <button
                        type="button"
                        className="v-character-thumb"
                        aria-label={`查看参考图：${caption}`}
                        aria-pressed={slideIndex === index}
                        onClick={() => setSlideState({ revisionKey, index })}
                      >
                        <CharacterImage
                          id={view.content_revision_id}
                          label={characterViewLabel(view.view)}
                        />
                      </button>
                      <figcaption>
                        {caption}
                        {view.note && <div>{view.note}</div>}
                      </figcaption>
                    </figure>
                  )
                })}
              </div>
            </section>
            {!!character.sources.length && (
              <section className="v-sec">
                <header>原始素材</header>
                <div className="v-character-views">
                  {character.sources.map((source, index) => {
                    const slideIdx = character.views.length + index
                    return (
                      <figure key={`${source.content_revision_id}:${index}`}>
                        <button
                          type="button"
                          className="v-character-thumb"
                          aria-label={`查看原始素材 ${index + 1}`}
                          aria-pressed={slideIndex === slideIdx}
                          onClick={() =>
                            setSlideState({ revisionKey, index: slideIdx })
                          }
                        >
                          <CharacterImage
                            id={source.content_revision_id}
                            label={`原始素材 ${index + 1}`}
                          />
                        </button>
                        <figcaption>原始素材 {index + 1}</figcaption>
                      </figure>
                    )
                  })}
                </div>
              </section>
            )}
            {(character.origin ||
              character.attribution ||
              !!character.source_urls?.length) && (
              <section className="v-sec">
                <header>来源备注</header>
                {character.origin && (
                  <small>
                    {character.origin === 'original' ? '原创' : '作品衍生'}
                  </small>
                )}
                {character.attribution && (
                  <p className="v-character-appearance">
                    {character.attribution}
                  </p>
                )}
                {character.source_urls?.map((url, index) => {
                  const safe = safeExternalURL(url)
                  return safe ? (
                    <a
                      key={`${url}:${index}`}
                      href={safe}
                      target="_blank"
                      rel="noreferrer"
                    >
                      来源链接 {index + 1}
                    </a>
                  ) : (
                    <span key={`${url}:${index}`} className="v-note">
                      {url}
                    </span>
                  )
                })}
              </section>
            )}
          </div>
          {showFoot && (
            <div className="v-foot">
              {editError && (
                <p className="v-note v-trashed" role="alert">
                  {editError}
                </p>
              )}
              {hasUpdate && (
                <button
                  type="button"
                  className="btn btn-primary wide"
                  onClick={() => onUpdateVersion!(node.id, latestRevisionID!)}
                >
                  更新角色卡版本
                </button>
              )}
              {canEdit && (
                <button
                  type="button"
                  className={hasUpdate ? 'btn wide' : 'btn btn-primary wide'}
                  disabled={loadingEdit}
                  onClick={() => void handleEdit()}
                >
                  {loadingEdit ? '正在读取…' : '编辑角色卡'}
                </button>
              )}
            </div>
          )}
        </>
      }
    />
  )
}
