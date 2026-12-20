import { useEffect, useRef } from 'react'
import {
  Box,
  ChevronDown,
  ChevronRight,
  Boxes,
  Image,
  ScanLine,
  LockKeyhole,
  Eye,
  EyeOff,
} from 'lucide-react'
import type { SceneObject } from '../../../creative-scene/api.ts'
import type { CompositionTools } from '../useComposition.ts'
import { componentName } from './component.ts'
import { activeRig, changePart, enableModel } from './geometry.ts'

export function Disclosure({ open, onClick }: { open: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      className="px-disclose"
      aria-expanded={open}
      aria-label={open ? '折叠主体组件' : '展开主体组件'}
      onClick={(e) => {
        e.stopPropagation()
        onClick()
      }}
    >
      {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
    </button>
  )
}
export function ComponentRows({
  c,
  owner,
  depth,
  folded,
  fold,
}: {
  c: CompositionTools
  owner: SceneObject
  depth: number
  folded: boolean
  fold: () => void
}) {
  const id = owner.id,
    e = c.doc.entries[id],
    rig = e?.subject?.rig
  const links = c.objects.filter((o) => c.doc.entries[o.id]?.proxyFor === id)
  const focus = c.editing && c.active?.id === id
  const row = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (focus) row.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' })
  }, [focus, c.partIndex, folded])
  const inspect = (tab?: 'normal' | 'volume') => {
    if (c.editing) c.exitProxy()
    c.choose([id])
    c.openSubject(tab, [id])
    c.setInspector(true)
  }
  const disabled = c.locked(id) || c.unavailable
  return (
    <div className="px-tree" role="group" ref={row} style={{ marginLeft: 15 + depth * 14 }}>
      {e?.image && (
        <button onClick={() => inspect()}>
          <Image />
          图像与蒙版
        </button>
      )}
      {e?.subject?.map && (
        <button onClick={() => inspect('normal')}>
          <ScanLine />
          法线贴图
        </button>
      )}
      {e?.subject?.shape && (
        <button onClick={() => inspect('volume')}>
          <Boxes />
          轮廓体积
        </button>
      )}
      <div className="px-tree-item" data-active={focus}>
        {(rig || links.length > 0) && <Disclosure open={!folded} onClick={fold} />}
        <button
          disabled={disabled}
          title="进入代理模式 · Tab ↓"
          onClick={() => c.enterProxy(id)}
          aria-label={owner.name + ' · 几何代理'}
        >
          <Boxes />
          几何代理 <small>{(rig?.parts.length ?? 0) + links.length || '+'}</small>
        </button>
        {rig && (
          <button
            disabled={disabled}
            aria-label="切换几何代理"
            aria-pressed={!!activeRig(e)}
            title="切换整组对合成的贡献"
            onClick={() => c.patch([id], (item) => enableModel(item, !activeRig(item)), '切换几何代理')}
          >
            {activeRig(e) ? <Eye /> : <EyeOff />}
          </button>
        )}
      </div>
      {!folded &&
        links.map((o) => (
          <div
            className="px-tree-item px-tree-part"
            role="treeitem"
            aria-level={depth + 3}
            key={o.id}
            aria-selected={focus && c.linked?.id === o.id}
          >
            <button
              disabled={disabled}
              title={'编辑引用 · ' + o.name}
              onClick={() => c.enterProxy(id, undefined, o.id)}
            >
              <Box />
              <span>{o.name}</span>
            </button>
          </div>
        ))}
      {!folded &&
        rig?.parts.map((part, i) => (
          <div
            key={part.id ?? i}
            className="px-tree-item px-tree-part"
            role="treeitem"
            aria-level={depth + 3}
            aria-selected={focus && !c.linked && i === c.partIndex}
            data-muted={!part.enabled}
          >
            <button title={componentName(part)} onClick={() => c.enterProxy(id, i)} disabled={disabled}>
              <Box />
              <span>{componentName(part)}</span>
              {part.locked && <LockKeyhole />}
            </button>
            <button
              aria-label={'启停部件 ' + (i + 1)}
              aria-pressed={part.enabled}
              disabled={disabled || (part.enabled && rig.parts.filter((p) => p.enabled).length === 1)}
              title="启停部件，保留形状"
              onClick={() =>
                c.patch(
                  [id],
                  (item) => changePart(item, i, (p) => ({ ...p, enabled: !p.enabled })),
                  '切换代理部件',
                )
              }
            >
              {part.enabled ? <Eye /> : <EyeOff />}
            </button>
          </div>
        ))}
    </div>
  )
}
