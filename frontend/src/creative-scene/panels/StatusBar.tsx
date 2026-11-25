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

export function StatusBar({ mode = '', hint, status, notice, device, devicePreference, guessedDevice, onDeviceChange, backendLabel, activity = '' }: {
  mode?: string
  hint: string
  status: SaveStatus
  notice: string
  device: string
  devicePreference?: DevicePreference
  guessedDevice?: Device | null
  onDeviceChange?: (device: DevicePreference) => void
  backendLabel?: string
  activity?: string
}) {
  return (
    <footer className="cc-scene-status" aria-live="polite">
      {mode && <span className="cc-scene-mode" title={mode}>{mode}</span>}
      <span className="cc-scene-hint" title={notice || hint}>{notice || hint}</span>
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
