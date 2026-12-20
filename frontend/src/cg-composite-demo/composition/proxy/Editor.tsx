import { useContext, useLayoutEffect } from 'react'
import { Check, LockKeyhole, LockKeyholeOpen, Pin, ScanLine, Sparkles, Trash2 } from 'lucide-react'
import { EditorContext } from '../../agent/host.ts'
import type { CompositionTools, ProxyWork } from '../useComposition.ts'
import { Adjust } from '../subject/Controls.tsx'
import { NormalMix } from '../subject/SourceControls.tsx'
import { cutRegion } from './repair.ts'
import { explanations } from './fusion.ts'
import { activePart, influence, partAt, putPin, setRig } from './edit.ts'
import type { Part, Rig } from './model.ts'

import { editors, isBrush, previews } from './editorState.ts'
type Props = { c: CompositionTools }
export function ProxyInspector({ c }: Props) {
  const host = useContext(EditorContext)
  // Switching channels can unmount a focused range or its launch button.
  // Restore only a lost focus; never capture typing in the canvas assistant.
  useLayoutEffect(() => {
    if (document.activeElement === document.body) c.focus()
  })
  const w = c.work!,
    entry = c.entry!,
    r = entry.subject!.rig!,
    id = w.owner
  const index = activePart(r, w.part),
    p = r.parts[index]
  const i = w.pin ?? -1,
    pin = p.pins[i]
  const mask = isBrush(w.tool)
  const cutting = w.tool === 'trim' || w.tool === 'split'
  const paired = entry.subject?.normal === 'map'
  const patch = (values: Partial<Rig>, label: string, merge?: string) =>
    c.patch([id], (e) => setRig(e, values), label, merge && id + ':' + index + ':' + merge)
  const shape = (next: Part, label: string, merge?: string) => patch(partAt(r, index, next), label, merge)
  const choose = (tool: ProxyWork['tool']) => {
    const brush = isBrush(tool)
    if (tool === 'trim' || tool === 'split')
      return c.setWork({ tool, pin: undefined, view: 'alignment', radius: 0.08 })
    c.setWork({
      tool,
      pin: undefined,
      radius: mask === brush ? w.radius : brush ? 0.07 : 0.16,
      view: brush && !mask ? 'influence' : tool === 'push' ? 'depth' : mask && !brush ? 'alignment' : w.view,
    })
  }
  const group = (tools: ProxyWork['tool'][]) => (
    <div className="cx-segment sx-tabs">
      {tools.map((t) => (
        <button
          key={t}
          disabled={t !== 'check' && !isBrush(t) && p.locked}
          aria-pressed={w.tool === t}
          onClick={() => choose(t)}
        >
          {editors[t][0]}
        </button>
      ))}
    </div>
  )
  const ask = () => {
    c.end()
    host?.open(
      '请检查所选主体的代理。先查看可见遮挡、模型匹配和当前受光，指出不一致和无法判断的区域。保留已锁定部件和手绘范围，先给出修改建议。',
    )
  }
  return (
    <>
      <div className="sx-head px-header">
        <strong title={c.active?.name}>
          <ScanLine /> {c.active?.name}
        </strong>
        <button onClick={c.end} className="sx-commit">
          <Check />
          完成
        </button>
      </div>
      <section className="sx-body px-work">
        <div className="px-cluster">
          <label className="cx-select">
            检查视图
            <select
              aria-label="检查视图"
              value={w.view}
              onChange={(ev) => c.setWork({ view: ev.target.value as ProxyWork['view'] })}
            >
              {Object.entries(previews).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          {w.view === 'alignment' && (
            <div className="px-key">
              {['吻合', '分歧', '缺失', '超出'].map((x) => (
                <span key={x}>{x}</span>
              ))}
            </div>
          )}
          <small>
            {w.view in explanations
              ? explanations[w.view as keyof typeof explanations]
              : '切换通道只影响当前预览。'}
          </small>
        </div>
        <div className="px-cluster">
          <div className="cx-row sx-title">
            <strong>局部修形</strong>
            <button
              aria-label={p.locked ? '解锁部件形状' : '锁定部件形状'}
              aria-pressed={!!p.locked}
              onClick={() => {
                shape({ ...p, locked: !p.locked }, p.locked ? '解锁部件' : '锁定部件')
                choose('check')
              }}
            >
              {p.locked ? <LockKeyhole /> : <LockKeyholeOpen />}
              {p.locked ? '已锁定' : '锁定形状'}
            </button>
          </div>
          {r.parts.length > 1 && (
            <label className="cx-select">
              当前部件
              <select
                aria-label="修形部件"
                value={index}
                onChange={(ev) => c.setWork({ part: Number(ev.target.value), pin: undefined, tool: 'check' })}
              >
                {r.parts.map(
                  (part, j) =>
                    part.enabled && (
                      <option key={j} value={j}>
                        {j + 1} · {part.asset.label}
                      </option>
                    ),
                )}
              </select>
            </label>
          )}
          {group(['check', 'warp', 'fixed', 'push'])}
          {!mask && <small>{editors[w.tool][1]}</small>}
          {cutting && (
            <Adjust
              label="选取半径"
              min={1}
              max={50}
              value={w.radius}
              change={(radius) => c.setWork({ radius })}
            />
          )}
          {w.tool !== 'check' && !mask && !cutting && !p.locked && (
            <>
              {pin && (
                <div className="cx-row sx-title">
                  <strong>
                    <Pin />
                    {pin.fixed ? '固定点' : '控制点'} {i + 1}
                  </strong>
                  <button
                    onClick={() => {
                      shape(putPin(p, i), '移除控制点')
                      c.setWork({ pin: undefined })
                    }}
                  >
                    <Trash2 />
                    移除
                  </button>
                </div>
              )}
              <Adjust
                label="影响半径"
                min={2}
                value={pin?.radius ?? w.radius}
                change={(radius) => {
                  c.setWork({ radius })
                  if (pin) shape(putPin(p, i, { ...pin, radius }), '调整影响半径', 'rad' + i)
                }}
              />
              {pin && !pin.fixed && (
                <Adjust
                  label="局部深度"
                  min={-100}
                  value={pin.dz}
                  change={(dz) => shape(putPin(p, i, { ...pin, dz }), '调整局部深度', 'dz' + i)}
                />
              )}
            </>
          )}
          <Adjust
            label="厚度比例"
            min={1}
            max={300}
            value={p.pose.depth}
            change={(depth) => {
              if (!p.locked) shape({ ...p, pose: { ...p.pose, depth } }, '调整厚度', 'depth')
            }}
            disabled={p.locked}
          />
        </div>
        <details className="px-cluster px-channels">
          <summary>部件参与 · {index + 1}</summary>
          {(
            [
              ['cast', '向外投影'],
              ['shade', '提供受光结构'],
              ['block', '遮挡和自身遮光'],
            ] as const
          ).map(([k, label]) => (
            <label key={k} className="cx-check">
              <input
                type="checkbox"
                aria-label={'部件' + label}
                disabled={p.locked}
                checked={p[k] !== false}
                onChange={() => shape({ ...p, [k]: p[k] === false }, '调整部件' + label)}
              />
              {label}
            </label>
          ))}
          <small>仍受主体的总开关控制。关闭受光结构后，该处可沿用图像法线。</small>
        </details>
        <details className="px-cluster px-repair" open={cutting || !!p.original || undefined}>
          <summary>局部拆分与隐藏</summary>
          {group(['trim', 'split'])}
          {p.original && (
            <button
              disabled={p.locked}
              onClick={() => c.patch([id], (e) => cutRegion(e, index, 'restore'), '恢复隐藏的三角面')}
            >
              恢复隐藏面
            </button>
          )}
          <small>可直接刷选紫色超出区域。会穿透前后面，拆分后可在原部件恢复隐藏面。</small>
        </details>
        {paired && (
          <div className="px-cluster">
            <div className="cx-row sx-title">
              <strong>手绘范围</strong>
              {!!r.influence?.length && (
                <button
                  aria-label="保护手绘范围"
                  aria-pressed={!!r.protectPaint}
                  onClick={() => patch({ protectPaint: !r.protectPaint }, '切换手绘保护')}
                >
                  {r.protectPaint ? <LockKeyhole /> : <LockKeyholeOpen />}
                  {r.protectPaint ? '助手只读' : '允许助手改画'}
                </button>
              )}
            </div>
            {group(['photo', 'model', 'reset'])}
            {mask && (
              <>
                <small>{editors[w.tool][1]}</small>
                <Adjust
                  label="画笔半径"
                  min={1}
                  max={50}
                  value={w.radius}
                  change={(radius) => c.setWork({ radius })}
                />
                <Adjust
                  label="画笔强度"
                  min={1}
                  value={w.opacity}
                  change={(opacity) => c.setWork({ opacity })}
                />
                <button
                  disabled={!r.influence?.length}
                  onClick={() => c.patch([id], (e) => influence(e, undefined, true), '清空手绘范围')}
                >
                  清空手绘范围
                </button>
              </>
            )}
          </div>
        )}
        <div className="px-cluster">
          <NormalMix c={c} />
          <Adjust
            label="自身遮光"
            value={r.occlusion}
            change={(occlusion) => patch({ occlusion }, '调整自身遮光', 'occlusion')}
          />
        </div>
        {host && (
          <button className="px-edit" onClick={ask}>
            <Sparkles />
            让助手检查这个主体
          </button>
        )}
      </section>
    </>
  )
}
