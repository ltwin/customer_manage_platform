import type { ConflictGroup } from '../state/sync.ts'

export function ConflictPrompt({ groups, trashed, preview, onReapply, onDiscard }: {
  groups: ConflictGroup[]; trashed: boolean; preview?: boolean
  onReapply: (id: string) => void; onDiscard: (id: string) => void
}) {
  if (!groups.length) return null
  return (
    <div className="cc-scene-conflicts" role="alert">
      {groups.map((g) => {
        const coupledCount = g.intents.filter((intent) => intent.coupledID).length
        const reapplyCount = g.intents.length - coupledCount
        return (
          <div key={g.id} className="cc-scene-conflict">
            <p>
              {g.message}
              {g.intents.length > 1 && `（连同后续 ${g.intents.length - 1} 处修改）`}
              {preview && g.kind !== 'invalid' && <small>请先切回实时画面后再处理冲突</small>}
              {g.kind !== 'invalid' && coupledCount > 0 && (
                <small>
                  {reapplyCount > 0
                    ? `其中 ${coupledCount} 次姿态套用已回退，重应用不会包含它们，请从姿态架重新套用`
                    : '该姿态套用已回退，请从姿态架重新套用'}
                </small>
              )}
            </p>
            <div>
              {g.kind !== 'invalid' && reapplyCount > 0 && (
                <button className="btn" disabled={trashed || preview} onClick={() => onReapply(g.id)}>
                  {g.deletes ? '仍然删除' : '重新应用我的修改'}
                </button>
              )}
              <button className="btn" onClick={() => onDiscard(g.id)}>
                放弃
              </button>
            </div>
          </div>
        )
      })}
    </div>
  )
}
