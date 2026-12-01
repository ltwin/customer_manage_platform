import { useCallback, useContext, useEffect, useRef, useState } from 'react'
import { LayoutGrid, Pencil, RotateCcw, Undo2 } from 'lucide-react'
import type { components } from '../../api/schema'
import { ApiError } from '../../api/transport.ts'
import { CharacterImage } from '../assets/CharacterFields.tsx'
import {
  characterIdentity,
  characterOf,
  characterViewLabel,
} from '../assets/character.ts'
import { conflict, operation } from '../assets/operations.ts'
import * as api from './api.ts'
import { text, type AgentBlock } from './agentBlocks.ts'
import { notifyCanvasInvalidate, onCanvasInvalidate } from './canvasEvents.ts'
import {
  AgentTurnContext,
  cachedStepDetail,
  characterCardControls,
  isReviseUndoExpired,
  parseCharacterToolResult,
  type CharacterAssetObservation,
  type CharacterToolReceipt,
  type CharacterUndoOutcome,
} from './agentRuns.ts'

function isNotFound(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.status === 404 || error.code === 'not_found')
  )
}

function isTrashedError(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.code === 'creative_asset_trashed' ||
      error.code === 'asset_trashed')
  )
}

function isConflictStatus(error: unknown): boolean {
  return (
    conflict(error) ||
    (error instanceof ApiError && error.status === 409 && !isTrashedError(error))
  )
}

/**
 * Character card rendered under create_character / revise_character tool rows.
 * Only renders when the block succeeded and step detail yields a confirmed
 * character receipt (never on unknown summaries).
 */
export function AgentCharacterCard({ block }: { block: AgentBlock }) {
  const toolKey = text(block.payload.tool_key)
  const [receipt, setReceipt] = useState<CharacterToolReceipt | null>(null)

  useEffect(() => {
    if (block.state !== 'succeeded') {
      setReceipt(null)
      return
    }
    let live = true
    void cachedStepDetail(block)
      .then((detail) => {
        if (!live) return
        setReceipt(parseCharacterToolResult(toolKey, detail.result))
      })
      .catch(() => {
        if (live) setReceipt(null)
      })
    return () => {
      live = false
    }
  }, [block, toolKey])

  if (block.state !== 'succeeded' || !receipt) return null
  return (
    <CharacterReceiptCard
      key={`${receipt.asset_id}:${receipt.revision}:${receipt.tool}`}
      receipt={receipt}
    />
  )
}

export function CharacterReceiptCard({
  receipt,
}: {
  receipt: CharacterToolReceipt
}) {
  const {
    account,
    canvas,
    taskReadOnly,
    onEditCharacter,
    onPlaceCharacter,
  } = useContext(AgentTurnContext)
  const readOnly = !!taskReadOnly || !!canvas?.archived
  const [observation, setObservation] = useState<CharacterAssetObservation>({
    kind: 'loading',
  })
  const [undoOutcome, setUndoOutcome] = useState<CharacterUndoOutcome>('idle')
  const [busy, setBusy] = useState<'edit' | 'place' | 'undo' | 'restore' | null>(
    null,
  )
  const [message, setMessage] = useState('')
  const isMountedRef = useRef(true)
  const refreshSeqRef = useRef(0)
  const refreshAbortRef = useRef<AbortController | null>(null)

  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
      refreshAbortRef.current?.abort()
      refreshAbortRef.current = null
    }
  }, [])

  const readCurrentAsset = useCallback(
    async (signal?: AbortSignal): Promise<CharacterAssetObservation> => {
      try {
        const asset = await api.read<api.Asset>(
          `/assets/${encodeURIComponent(receipt.asset_id)}`,
          signal,
        )
        if (asset.deleted_at)
          return { kind: 'trashed', revision: asset.revision, asset }
        if (asset.kind !== 'character' || asset.unavailable)
          return { kind: 'deleted' }
        return { kind: 'active', asset }
      } catch (error) {
        if (signal?.aborted) throw error
        if (isNotFound(error)) return { kind: 'deleted' }
        return {
          kind: 'error',
          message:
            error instanceof Error ? error.message : '角色卡状态暂时无法读取',
        }
      }
    },
    [receipt.asset_id],
  )

  const commitObservation = useCallback((next: CharacterAssetObservation) => {
    refreshAbortRef.current?.abort()
    refreshAbortRef.current = null
    refreshSeqRef.current++
    if (isMountedRef.current) setObservation(next)
  }, [])

  const refreshAsset = useCallback(
    async (
      options: { showLoading?: boolean } = {},
    ): Promise<CharacterAssetObservation | null> => {
      refreshAbortRef.current?.abort()
      const controller = new AbortController()
      refreshAbortRef.current = controller
      const seq = ++refreshSeqRef.current
      if (options.showLoading && isMountedRef.current) {
        setObservation({ kind: 'loading' })
      }
      try {
        const next = await readCurrentAsset(controller.signal)
        if (
          !isMountedRef.current ||
          controller.signal.aborted ||
          seq !== refreshSeqRef.current
        ) {
          return null
        }
        setObservation(next)
        return next
      } catch {
        return null
      } finally {
        if (refreshAbortRef.current === controller) {
          refreshAbortRef.current = null
        }
      }
    },
    [readCurrentAsset],
  )

  useEffect(() => {
    void refreshAsset()
    const off = onCanvasInvalidate(() => {
      void refreshAsset()
    })
    return () => {
      off()
      refreshAbortRef.current?.abort()
      refreshAbortRef.current = null
    }
  }, [refreshAsset])

  const controls = characterCardControls(receipt, observation, {
    readOnly,
    busy: busy !== null,
    undoOutcome,
  })
  const identity = characterIdentity(receipt.character)
  const cover = receipt.character.views[0]

  async function openEdit() {
    if (readOnly || busy) return
    setBusy('edit')
    setMessage('')
    try {
      const next = await refreshAsset()
      if (!isMountedRef.current || !next) return
      if (next.kind === 'active') onEditCharacter?.(next.asset)
    } finally {
      if (isMountedRef.current) setBusy(null)
    }
  }

  async function placeOnCanvas() {
    if (readOnly || busy || !onPlaceCharacter) return
    setBusy('place')
    setMessage('')
    try {
      const next = await refreshAsset()
      if (!isMountedRef.current || !next) return
      if (next.kind === 'active') {
        const placed = await onPlaceCharacter(next.asset)
        if (!isMountedRef.current) return
        setMessage(placed ? '已放到画布' : '未能放到画布，请重试')
      }
    } catch (error) {
      if (isMountedRef.current) {
        setMessage(
          error instanceof Error ? error.message : '未能放到画布，请重试',
        )
      }
    } finally {
      if (isMountedRef.current) setBusy(null)
    }
  }

  async function undoCard() {
    if (!account || readOnly || busy || controls.undoDisabled) return
    setBusy('undo')
    setMessage('')
    try {
      if (receipt.tool === 'create_character') {
        const result = await operation<
          components['schemas']['CreativeLibraryResult']
        >(account, `/assets/${encodeURIComponent(receipt.asset_id)}/trash`, {
          expected_revision: receipt.revision,
        } satisfies components['schemas']['CreativeAssetStatePayload'])()
        if (!isMountedRef.current) return
        setUndoOutcome('undone_create')
        commitObservation({ kind: 'trashed', revision: result.revision })
        notifyCanvasInvalidate()
        return
      }
      if (isReviseUndoExpired(receipt) || !receipt.previous_content_revision_id) {
        if (isMountedRef.current) setUndoOutcome('expired_revise')
        return
      }
      let previousContent: api.Content
      try {
        previousContent = await api.read<api.Content>(
          `/content-revisions/${encodeURIComponent(receipt.previous_content_revision_id)}`,
        )
      } catch (error) {
        if (isNotFound(error)) {
          if (isMountedRef.current) setUndoOutcome('expired_revise')
          return
        }
        throw error
      }
      if (!isMountedRef.current) return
      const previousCharacter = characterOf(previousContent)
      if (!previousCharacter) {
        setUndoOutcome('expired_revise')
        return
      }
      await operation<components['schemas']['CreativeAssetCreateResult']>(
        account,
        `/assets/${encodeURIComponent(receipt.asset_id)}/character-revisions`,
        {
          expected_revision: receipt.revision,
          character: previousCharacter,
        } satisfies components['schemas']['SaveCreativeCharacterRevisionRequest']['payload'],
      )()
      if (!isMountedRef.current) return
      setUndoOutcome('undone_revise')
      setMessage('已恢复到上一版本')
      await refreshAsset()
      if (isMountedRef.current) notifyCanvasInvalidate()
    } catch (error) {
      if (!isMountedRef.current) return
      if (isNotFound(error)) {
        commitObservation({ kind: 'deleted' })
      } else if (isTrashedError(error)) {
        await refreshAsset()
      } else if (isConflictStatus(error)) {
        setUndoOutcome(
          receipt.tool === 'create_character'
            ? 'conflict_create'
            : 'conflict_revise',
        )
        await refreshAsset()
      } else {
        setMessage(
          error instanceof Error ? error.message : '撤回未完成，请重试',
        )
      }
    } finally {
      if (isMountedRef.current) setBusy(null)
    }
  }

  async function restoreCard() {
    if (
      !account ||
      readOnly ||
      busy ||
      observation.kind !== 'trashed'
    )
      return
    setBusy('restore')
    setMessage('')
    try {
      await operation<components['schemas']['CreativeLibraryResult']>(
        account,
        `/assets/${encodeURIComponent(receipt.asset_id)}/restore`,
        {
          expected_revision: observation.revision,
        } satisfies components['schemas']['CreativeAssetStatePayload'],
      )()
      if (!isMountedRef.current) return
      setUndoOutcome('idle')
      setMessage('已恢复角色卡')
      await refreshAsset()
      if (isMountedRef.current) notifyCanvasInvalidate()
    } catch (error) {
      if (!isMountedRef.current) return
      if (isNotFound(error)) {
        commitObservation({ kind: 'deleted' })
      } else {
        const next = await refreshAsset()
        if (isMountedRef.current && next && next.kind !== 'active')
          setMessage(
            error instanceof Error ? error.message : '恢复未完成，请重试',
          )
      }
    } finally {
      if (isMountedRef.current) setBusy(null)
    }
  }

  return (
    <section
      className="cc-agent-char-card"
      aria-label={`角色卡：${receipt.title}`}
      data-asset={receipt.asset_id}
      data-tool={receipt.tool}
    >
      <div className="cc-agent-char-head">
        {cover && (
          <CharacterImage
            id={cover.content_revision_id}
            label={receipt.character.name}
            className="cc-agent-char-cover"
          />
        )}
        <div className="cc-agent-char-meta">
          <div className="cc-agent-char-title-row">
            <strong title={receipt.title}>{receipt.title}</strong>
            {controls.statusBadge && (
              <span className="cc-agent-char-badge" role="status">
                {controls.statusBadge}
              </span>
            )}
          </div>
          {identity && <p className="cc-agent-char-id">{identity}</p>}
          <p className="cc-agent-char-sub">
            {receipt.tool === 'create_character' ? '新建角色卡' : '更新角色卡'}
            {' · '}
            {receipt.character.view_count} 张参考图
          </p>
        </div>
      </div>

      <ul className="cc-agent-char-views" aria-label="角色卡参考图">
        {receipt.character.views.map((view, index) => (
          <li key={`${view.content_revision_id}:${index}`}>
            <CharacterImage
              id={view.content_revision_id}
              label={`${receipt.character.name} · ${characterViewLabel(view.view)}`}
              className="cc-agent-char-thumb"
            />
            <span>{characterViewLabel(view.view)}</span>
          </li>
        ))}
      </ul>

      <div className="cc-agent-char-actions">
        <button
          type="button"
          className="cc-agent-char-btn"
          disabled={!controls.canEdit || !onEditCharacter}
          onClick={() => void openEdit()}
        >
          <Pencil size={12} aria-hidden="true" />
          编辑
        </button>
        <button
          type="button"
          className="cc-agent-char-btn"
          disabled={!controls.canPlace || !onPlaceCharacter}
          onClick={() => void placeOnCanvas()}
        >
          <LayoutGrid size={12} aria-hidden="true" />
          放到画布
        </button>
        {controls.undoMode === 'undo' && (
          <button
            type="button"
            className="cc-agent-char-btn"
            disabled={controls.undoDisabled}
            onClick={() => void undoCard()}
          >
            <Undo2 size={12} aria-hidden="true" />
            {busy === 'undo' ? '正在撤回…' : '撤回'}
          </button>
        )}
        {controls.undoMode === 'restore' && (
          <button
            type="button"
            className="cc-agent-char-btn is-primary"
            disabled={controls.undoDisabled}
            onClick={() => void restoreCard()}
          >
            <RotateCcw size={12} aria-hidden="true" />
            {busy === 'restore' ? '正在恢复…' : '恢复'}
          </button>
        )}
      </div>

      {controls.conflictNotice && (
        <p className="cc-agent-char-notice" role="status">
          <span>{controls.conflictNotice}</span>
          {controls.showOpenEditAction && onEditCharacter && (
            <button
              type="button"
              className="cc-agent-link"
              disabled={busy !== null}
              onClick={() => void openEdit()}
            >
              打开编辑
            </button>
          )}
        </p>
      )}
      {observation.kind === 'error' && (
        <p className="cc-agent-char-notice" role="status">
          <span>{observation.message}</span>
          <button
            type="button"
            className="cc-agent-link"
            onClick={() => void refreshAsset({ showLoading: true })}
          >
            重试
          </button>
        </p>
      )}
      {message && (
        <p className="cc-agent-char-notice" role="status">
          {message}
        </p>
      )}
    </section>
  )
}
