import { useState } from 'react'
import StudioDialog from '../../creative-canvas/editor/StudioDialog.tsx'
import type { MergeOriginMode, MergePlan } from './plan.ts'

export function MergeDialog({
  plan,
  busy,
  error,
  onConfirm,
  onClose,
}: {
  plan: MergePlan
  busy: boolean
  error: string
  onConfirm: (options: { name: string; originMode: MergeOriginMode }) => void
  onClose: () => void
}) {
  const [name, setName] = useState(plan.defaultName)
  const [originMode, setOriginMode] = useState<MergeOriginMode>('bottom-center')

  return (
    <StudioDialog title="合并模型" onClose={onClose}>
      <form
        className="cc-form"
        noValidate
        onKeyDown={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault()
          if (!busy) onConfirm({ name: name.trim() || plan.defaultName, originMode })
        }}
      >
        <p className="cc-scene-note">
          将合并 <strong>{plan.sources.length}</strong> 个几何物件为单个静态模型，原有材质槽将自动保留。
          {plan.survivors.length > 0 && `（${plan.survivors.length} 个未选中的子物件将自动改挂到合并模型下并保持世界位置）`}
        </p>

        <label className="cc-field">
          <span>名称</span>
          <input
            type="text"
            maxLength={80}
            value={name}
            disabled={busy}
            onChange={(e) => setName(e.target.value)}
          />
        </label>

        <fieldset className="cc-field" disabled={busy}>
          <legend>原点位置</legend>
          <label className="cc-scene-flag">
            <input
              type="radio"
              name="merge-origin"
              value="bottom-center"
              checked={originMode === 'bottom-center'}
              onChange={() => setOriginMode('bottom-center')}
            />
            <span>包围盒底面中心（默认）</span>
          </label>
          <label className="cc-scene-flag">
            <input
              type="radio"
              name="merge-origin"
              value="active"
              disabled={!plan.activeSource}
              checked={originMode === 'active'}
              onChange={() => setOriginMode('active')}
            />
            <span>
              沿用活动物件原点
              {plan.activeSource ? `（${plan.activeSource.name || '活动物件'}）` : '（需选中参与合并的活动几何物件）'}
            </span>
          </label>
        </fieldset>

        {error && (
          <p className="cc-error" role="alert">
            {error}
          </p>
        )}

        <div className="cc-dialog-actions">
          <button type="button" className="btn" disabled={busy} onClick={onClose}>
            取消
          </button>
          <button type="submit" className="btn btn-primary" autoFocus disabled={busy}>
            {busy ? '正在合并…' : '合并模型'}
          </button>
        </div>
      </form>
    </StudioDialog>
  )
}
