import { useEffect, useId, useRef, useState } from 'react'
import { CircleAlert, Info, TriangleAlert } from 'lucide-react'
import type { Mode } from '../modes/modes.ts'
import type { Scene } from '../api.ts'
import { formatPendingDraftLines, type NoticeLevel, type PendingDraftGroup } from '../state/sceneStore.ts'
import type { SaveStatus } from '../state/sync.ts'
import type { Device, DevicePreference } from '../input/navigation.ts'
import { DarkroomSelect } from '../components/DarkroomSelect.tsx'

const saveText: Record<SaveStatus, string> = {
  loading: '正在读取',
  saved: '已保存',
  saving: '保存中',
  offline: '离线，修改尚未保存',
  conflict: '有冲突待处理',
  readonly: '只读',
  missing: '场景已不存在',
}

export function SceneSavePill({ status }: { status: SaveStatus }) {
  return <span className={`cc-scene-save-pill is-${status}`}>{saveText[status]}</span>
}

export function StatusBar({
  mode = '', modeKind = mode.startsWith('姿态') ? 'pose' : mode ? 'edit' : 'object', hint, status, notice, noticeLevel = 'info', noticeSeq = 0, modal = false, device, devicePreference, guessedDevice, onDeviceChange, backendLabel, activity = '',
  playing, pendingDrafts = [], scene, readOnly, savingDrafts, onJumpDraftFrame, onCommitAllDrafts, onDiscardDraftGroup, onDiscardAllDrafts,
}: {
  mode?: string
  modeKind?: Mode
  hint: string
  status: SaveStatus
  notice: string
  noticeLevel?: NoticeLevel
  noticeSeq?: number
  modal?: boolean
  device: string
  devicePreference?: DevicePreference
  guessedDevice?: Device | null
  onDeviceChange?: (device: DevicePreference) => void
  backendLabel?: string
  activity?: string
  playing?: boolean
  pendingDrafts?: readonly PendingDraftGroup[]
  scene?: Scene
  readOnly?: boolean
  savingDrafts?: boolean
  onJumpDraftFrame?: (frame: number, bucketKey: string) => void
  onCommitAllDrafts?: () => void
  onDiscardDraftGroup?: (bucketKey: string, frame: number) => void
  onDiscardAllDrafts?: () => void
}) {
  const [open, setOpen] = useState(false)
  const draftID = useId()
  const draft = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const dialog = useRef<HTMLDivElement>(null)
  const hasDrafts = pendingDrafts.length > 0
  const frames = new Set(pendingDrafts.map((group) => group.frame)).size
  const items = pendingDrafts.reduce((count, group) => count + group.entries.length, 0)
  const review = pendingDrafts.some((group) => group.entries.some((entry) => entry.review))
  const blockedReason = readOnly ? '当前无法记录关键帧'
    : savingDrafts ? '正在保存关键帧，请稍候'
      : review ? '灯型已变更，请前往对应帧重新设置强度'
        : undefined

  useEffect(() => {
    if (!open) return
    if (!hasDrafts) {
      setOpen(false)
      return
    }
    dialog.current?.focus({ preventScroll: true })
    const outside = (e: PointerEvent) => {
      if (e.target instanceof Node && !draft.current?.contains(e.target)) setOpen(false)
    }
    window.addEventListener('pointerdown', outside, true)
    return () => window.removeEventListener('pointerdown', outside, true)
  }, [open, hasDrafts])

  const activeLevel = notice ? noticeLevel : undefined
  return (
    <footer
      className="cc-scene-status"
      data-notice-level={activeLevel}
      aria-live={activeLevel === 'error' ? 'assertive' : 'polite'}
    >
      {activeLevel && (
        <span key={noticeSeq} className={`cc-scene-status-beacon is-${activeLevel}`} aria-hidden="true" />
      )}
      {modeKind === 'object' ? <span className="cc-scene-mode-object" data-mode="object">物体模式</span>
        : <span className="cc-scene-mode" data-mode={modeKind} title={mode}>{mode}</span>}
      <span
        className={`cc-scene-hint${activeLevel ? ` is-notice is-${activeLevel}` : modal ? ' is-modal' : ''}`}
        data-notice-level={activeLevel}
        role={activeLevel ? (activeLevel === 'error' ? 'alert' : 'status') : undefined}
        title={notice || hint}
      >
        {activeLevel ? (
          <span key={noticeSeq} className={`cc-scene-notice-pill is-${activeLevel}`}>
            {activeLevel === 'error'
              ? <CircleAlert size={13} className="cc-scene-notice-icon" aria-hidden="true" />
              : activeLevel === 'warning'
                ? <TriangleAlert size={13} className="cc-scene-notice-icon" aria-hidden="true" />
                : <Info size={13} className="cc-scene-notice-icon" aria-hidden="true" />}
            <span className="cc-scene-notice-text">{notice}</span>
          </span>
        ) : (
          <span className="cc-scene-hint-text">{hint}</span>
        )}
      </span>
      {playing && <span className="cc-scene-playing-pill">播放中</span>}
      {hasDrafts && (
        <div className="cc-scene-draft" ref={draft} onKeyDown={(e) => {
          if (!open || e.key !== 'Escape') return
          e.preventDefault()
          e.stopPropagation()
          setOpen(false)
          trigger.current?.focus()
        }}>
          <button ref={trigger} type="button" className="cc-scene-draft-pill" aria-expanded={open}
            aria-haspopup="dialog" aria-controls={open ? draftID : undefined} onClick={() => setOpen(!open)}>
            未记录：{frames} 帧 · {items} 项
            {review && <TriangleAlert size={12} aria-label="有修改待确认" />}
          </button>
          {open && (
            <div ref={dialog} id={draftID} className="cc-scene-draft-popover cc-surface"
              role="dialog" aria-label="未记录修改清单" tabIndex={-1}>
              <div className="cc-scene-draft-list">
                {pendingDrafts.map((group) => (
                  <section className="cc-scene-draft-group" key={group.bucketKey}>
                    <header>
                      <strong>第 {group.frame} 帧</strong>
                      <span className="cc-scene-draft-actions">
                        <button type="button" className="btn" disabled={!onJumpDraftFrame} onClick={() => {
                          onJumpDraftFrame?.(group.frame, group.bucketKey)
                          setOpen(false)
                          trigger.current?.focus({ preventScroll: true })
                        }}>前往该帧</button>
                        <button type="button" className="btn" disabled={!onDiscardDraftGroup}
                          onClick={() => onDiscardDraftGroup?.(group.bucketKey, group.frame)}>放弃此帧</button>
                      </span>
                    </header>
                    <ul>
                      {group.entries.map((entry) => (
                        <li key={`${entry.id}|${entry.path}`}>
                          {entry.review && scene
                            ? formatPendingDraftLines([{ ...group, entries: [entry] }], scene, group.frame)[0]
                            : entry.label}
                          {entry.review && <span className="cc-scene-draft-warning">灯型变更 · 待确认</span>}
                        </li>
                      ))}
                    </ul>
                  </section>
                ))}
              </div>
              {blockedReason && <p className="cc-scene-draft-reason">{blockedReason}</p>}
              <footer>
                <button type="button" className="btn" disabled={!onDiscardAllDrafts} onClick={onDiscardAllDrafts}>放弃全部</button>
                <button type="button" className="btn btn-primary" disabled={!onCommitAllDrafts || !!blockedReason}
                  title={blockedReason} onClick={onCommitAllDrafts}>记录全部</button>
              </footer>
            </div>
          )}
        </div>
      )}
      <span className="cc-scene-device">
        {onDeviceChange && devicePreference ? (
          <DarkroomSelect
            size="sm"
            className="cc-scene-device-select"
            ariaLabel="导航设备"
            value={devicePreference}
            options={[
              { value: 'auto', label: `导航：${guessedDevice === 'trackpad' ? '触控板' : '鼠标'}（自动）` },
              { value: 'mouse', label: '导航：鼠标' },
              { value: 'trackpad', label: '导航：触控板' },
            ]}
            onChange={onDeviceChange}
          />
        ) : device}
      </span>
      {backendLabel && <span className="cc-scene-backend" title={backendLabel}>{backendLabel}</span>}
      {activity && <span className="cc-scene-activity">{activity}</span>}
      <span className={`cc-scene-save is-${status}`}>{saveText[status]}</span>
    </footer>
  )
}
