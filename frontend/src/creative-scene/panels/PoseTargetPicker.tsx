import { useState } from 'react'
import type { SceneObject } from '../api.ts'
import { checkPoseCompatibility, type PoseSnapshot, type PoseTarget } from '../pose/library.ts'
import { PoseDialog } from './PoseDialog.tsx'

export function PoseTargetPicker({ title, pose, objects, getTarget, initialMirror, onApply, onClose }: {
  title: string; pose: PoseSnapshot; objects: readonly SceneObject[]
  getTarget(id: string): PoseTarget; initialMirror: boolean
  onApply(id: string, mirror: boolean): void; onClose(): void
}) {
  const [query, setQuery] = useState('')
  const [chosen, setChosen] = useState<string>()
  const humanoid = pose.rig_kind === 'humanoid'
  const [mirror, setMirror] = useState(humanoid && initialMirror)
  const rows = objects.filter((o) => (o.name || '未命名物件').toLowerCase().includes(query.trim().toLowerCase()))
    .map((o) => {
      const target = getTarget(o.id)
      return { o, target, match: checkPoseCompatibility(pose, target, { mirror }) }
    }).sort((a, b) => Number(b.match.compatible) - Number(a.match.compatible) ||
      Number(!!b.target.rig) - Number(!!a.target.rig))
  const compatible = rows.filter(({ match }) => match.compatible)
  const active = compatible.find(({ o }) => o.id === chosen) ?? compatible[0]
  const apply = () => { if (active) onApply(active.o.id, mirror) }
  return <PoseDialog title="套用到角色" onClose={onClose}>
    <div className="cc-pose-picker" onKeyDown={(e) => {
      if (e.nativeEvent.isComposing || e.key === 'Escape') return
      if (e.key === 'Enter' && (e.target instanceof HTMLInputElement && e.target.type === 'search')) {
        e.preventDefault()
        apply()
      }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
      e.preventDefault()
      const index = active ? compatible.indexOf(active) : -1
      const next = compatible[Math.max(0, Math.min(compatible.length - 1, index + (e.key === 'ArrowDown' ? 1 : -1)))]
      if (next) {
        setChosen(next.o.id)
        e.currentTarget.querySelector(`[data-target="${CSS.escape(next.o.id)}"]`)?.scrollIntoView({ block: 'nearest' })
        if (e.target instanceof HTMLButtonElement && e.target.dataset.target)
          e.currentTarget.querySelector<HTMLButtonElement>(`[data-target="${CSS.escape(next.o.id)}"]`)?.focus({ preventScroll: true })
      }
    }}>
      <p className="cc-pose-note">{title}</p>
      <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="搜索目标角色" placeholder="搜索目标角色" data-autofocus />
      <label className="cc-pose-check"><input type="checkbox" checked={mirror} disabled={!humanoid} onChange={(e) => setMirror(e.target.checked)} />左右镜像套用 {!humanoid && <small>仅标准人形姿态支持</small>}</label>
      <div className="cc-pose-targets" role="group" aria-label="场景物件">
        {rows.map(({ o, match }) => <button type="button" className="cc-pose-target" key={o.id} data-target={o.id}
          aria-pressed={o.id === active?.o.id} aria-disabled={!match.compatible} tabIndex={match.compatible ? 0 : -1}
          onClick={() => { if (match.compatible) setChosen(o.id) }}
          onDoubleClick={() => { if (match.compatible) onApply(o.id, mirror) }}
          onKeyDown={(e) => { if (match.compatible && e.key === 'Enter') { e.preventDefault(); onApply(o.id, mirror) } }}>
          <span>{o.name || '未命名物件'}</span><small>{match.reason ?? `可套用 · ${match.affectedBones} 根骨骼`}</small>
        </button>)}
        {!rows.length && <p className="cc-pose-note" role="status">没有匹配的场景物件</p>}
      </div>
      <footer><button type="button" className="btn" onClick={onClose}>取消</button>
        <button type="button" className="btn btn-primary" disabled={!active} onClick={apply}>套用姿态</button></footer>
    </div>
  </PoseDialog>
}
