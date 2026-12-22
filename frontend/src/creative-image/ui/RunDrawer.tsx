import { useState } from 'react'
import { LocateFixed, RefreshCw, X } from 'lucide-react'
import { decideImageRun, type ImageRunPage, type ImageRunEntry, type ImageRunDecision } from '../api.ts'
import { decisionFor, runSummary } from '../state/runChanges.ts'

const states = { applied: '已应用', kept: '已保留', conflict: '有冲突', reverted: '已撤回', reapplied: '已重新应用', pending: '处理中' }
const reasons = {
  changed_by_others: '此处还有其他修改，无法单独剥离',
  restored_whole: '文档已整份恢复',
  hierarchy_not_restorable: '图层结构无法独立恢复',
  later_action: '与同轮其他改动关联，需按顺序处理',
  history_gap: '历史不完整',
}

export function RunDrawer({ width, account, plan, error, refresh, ready, layers, onLocate, onCompare, onReview, onSync, onClose }: {
  width: number
  account: string
  plan?: ImageRunPage
  error: string
  refresh: () => void
  ready: boolean
  layers: ReadonlySet<string>
  onLocate: (layer: string, mask: boolean) => void
  onCompare: (plan: ImageRunPage, key: string, label: string) => void
  onReview: (plan: ImageRunPage, entry: ImageRunEntry) => void
  onSync: () => void
  onClose: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const [confirm, setConfirm] = useState<ImageRunDecision>()
  const summary = plan && runSummary(plan)
  const hasPicture = plan?.entries.some(e => !e.units.includes('cg:materials'))
  const blocked = busy || !ready || !!error
  const apply = async (decision: ImageRunDecision) => {
    setBusy(true)
    setFailure('')
    setConfirm(undefined)
    try {
      await decideImageRun(account, plan!.document_id, decision)
    } catch (e) {
      setFailure(e instanceof Error ? e.message : '决定未确认，请核对清单')
    } finally {
      onSync()
      refresh()
      setBusy(false)
    }
  }
  const decide = (action: ImageRunDecision['action'], entry?: ImageRunEntry) => {
    if (!plan || blocked) return
    const decision = decisionFor(plan, action, entry?.key)
    if (entry) void apply(decision)
    else setConfirm(decision)
  }
  return <aside className="cc-image-drawer cc-image-run" style={{ width }} aria-label="本轮图像改动">
    <header className="cc-image-drawer-head">
      <h3>本轮改动</h3>
      <button type="button" className="btn is-icon" aria-label="刷新改动" onClick={refresh}><RefreshCw size={14} /></button>
      <button type="button" className="btn is-icon" aria-label="关闭改动" onClick={onClose}><X size={15} /></button>
    </header>
    {(error || failure) && <p role="alert">{error || failure}</p>}
    {!plan && !error && <p>正在读取…</p>}
    {plan && summary && <>
      <div className="cc-run-summary">
        <strong>{summary.applied} 项生效 · {summary.conflicts} 项冲突 · {plan.pending_count} 项处理中</strong>
        {!plan.truncated && !plan.undo_all && summary.conflicts > 0 && <span>整轮撤回已暂停，请逐项核对冲突。</span>}
        {plan.sealed && <span>本轮已停止写入</span>}
        {plan.truncated && <span>历史不完整，已暂停撤回和重新应用。</span>}
        {!ready && <span>请先完成当前编辑，待文档同步后再对比或处理。</span>}
        <div className="cc-run-buttons">
          {plan.undo_all && hasPicture && <button className="btn is-compact" disabled={blocked}
            onClick={() => onCompare(plan, 'all', '撤回本轮后')}>对比净影响</button>}
          {plan.before_revision && hasPicture && <button className="btn is-compact" disabled={blocked}
            title="包含这段时间内所有人的修改" onClick={() => onCompare(plan, 'before', '运行前版本 · 含期间所有人的差异')}>运行前版本</button>}
        </div>
      </div>
      <ol>
        {plan.entries.length === 0 && <li>本轮尚未改动这份文档。</li>}
        {plan.entries.map(e => {
          const id = e.target.layer_id
          const mask = e.units.some(u => u.endsWith(':mask'))
          const face = mask ? '蒙版' : e.units.some(u => u.endsWith(':pixels')) ? '像素' : '属性'
          const materials = e.units.includes('cg:materials')
          const label = materials ? '工程素材 · 画面不变' : e.change === 'added' ? '新增' : e.change === 'removed' ? '移除' : id ? face : '修改'
          const canApply = !blocked && !e.blocked && !!e.restore
          return <li key={e.key} data-run-key={e.key}>
            <div className="cc-run-label">
              <strong title={e.name}>{e.name}</strong><span data-state={e.status}>{states[e.status]}</span>
              {id && layers.has(id) && <button className="btn is-icon" aria-label={'定位到' + e.name} title="定位图层"
                onClick={() => onLocate(id, mask)}><LocateFixed size={14} /></button>}
            </div>
            <span className="cc-image-hint">{e.revision && '第 ' + e.revision + ' 版 · '}{label}</span>
            {e.blocked && <p>第 {e.blocked.revision} 版 · {reasons[e.blocked.reason]}</p>}
            {e.status !== 'pending' && <div className="cc-run-buttons">
              {e.blocked?.reason === 'changed_by_others' && !plan.truncated && e.units.length === 1 && id && layers.has(id) &&
                <button className="btn is-compact" disabled={blocked}
                  onClick={() => onReview(plan, e)}>处理冲突</button>}
              {e.status === 'reverted' ? <button className="btn is-compact" disabled={!canApply}
                onClick={() => decide('reapply', e)}>重新应用</button> : <>
                {!materials && <button className="btn is-compact" disabled={!canApply}
                  onClick={() => onCompare(plan, e.key, e.name + ' · 撤回第 ' + e.revision + ' 版后')}>对比</button>}
                {e.status !== 'kept' && <button className="btn is-compact" disabled={blocked || plan.truncated}
                  onClick={() => decide('keep', e)}>保留</button>}
                <button className="btn is-compact" disabled={!canApply} onClick={() => decide('revert', e)}>撤回</button>
              </>}
            </div>}
          </li>
        })}
      </ol>
      <footer className="cc-run-summary">
        {confirm && confirm.plan_id === plan.plan_id ? <>
          <span>{confirm.action === 'seal' ? '保留已写入的改动' :
            ({ keep: '保留', revert: '撤回', reapply: '重新应用' })[confirm.action] + ' ' + confirm.keys.length + ' 项改动'}
            {confirm.action === 'revert' && plan.entries.some(e => e.status === 'kept') && '（含已保留的改动）'}
            {(confirm.action === 'seal' || confirm.action === 'revert') && '，停止本轮后续写入'}。已导出的作品不受影响。</span>
          <div className="cc-run-buttons">
            <button className="btn is-compact" onClick={() => setConfirm(undefined)}>取消</button>
            <button className="btn is-compact" disabled={blocked} onClick={() => void apply(confirm)}>确认</button>
          </div>
        </> : <div className="cc-run-buttons">
          {summary.applied > 0 && !plan.truncated && <button className="btn is-compact" disabled={blocked}
            onClick={() => decide('keep')}>保留整轮</button>}
          {(plan.undo_all || (!summary.applied && plan.pending_count > 0)) &&
            <button className="btn is-compact" disabled={blocked || plan.truncated} onClick={() => decide('revert')}>撤回整轮</button>}
          {summary.reverted > 0 && <button className="btn is-compact" disabled={blocked || plan.truncated || !!summary.redoConflicts}
            onClick={() => decide('reapply')}>重新应用整轮</button>}
          {!plan.sealed && plan.pending_count > 0 && <button className="btn is-compact" disabled={blocked}
            onClick={() => decide('seal')}>仅停止写入</button>}
        </div>}
      </footer>
    </>}
  </aside>
}
