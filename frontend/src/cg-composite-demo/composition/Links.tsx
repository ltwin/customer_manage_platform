import { useContext, useState } from 'react'
import { EditorContext } from '../agent/host.ts'
import { Sparkles, ArrowRight, CirclePause, Link2, RefreshCw, Snowflake, Unlink2 } from 'lucide-react'
import { Sheet } from '../ReferenceTray.tsx'
import type { UpdateComparison } from './document.ts'
import { linkSummary } from './linkedLayers.ts'
import type { PreviousPass } from './delivery.ts'
import { canSync, type LinkMode } from './passGraph.ts'
import type { CompositionTools } from './useComposition.ts'
import './links.css'

const modes = { live: '已关联', frozen: '冻结' }
export function LinkChip({ row, open }: { row: PreviousPass; open: () => void }) {
  const mode = row.mode ?? 'live'
  const Icon =
    mode === 'frozen'
      ? Snowflake
      : row.protection || row.locked || row.issue
        ? CirclePause
        : row.pending?.length
          ? RefreshCw
          : Link2
  return (
    <button
      type="button"
      className={'vfx-layer-chip lk-chip is-' + mode + (row.pending?.length ? ' pending' : '')}
      title={['图层联动', modes[mode], row.protection ?? row.issue, row.pending?.join('、')]
        .filter(Boolean)
        .join(' · ')}
      aria-label={'图层联动 · ' + row.name}
      onClick={(ev) => {
        ev.stopPropagation()
        open()
      }}
    >
      <Icon size={12} />
    </button>
  )
}

export function ComparisonSheet({
  comparison,
  valid,
  close,
  apply,
}: {
  comparison: UpdateComparison
  valid: boolean
  close: () => void
  apply: () => void
}) {
  const [position, setPosition] = useState(50)
  const { before, after, result } = comparison
  return (
    <Sheet title="预览场景更新" close={close}>
      <div className="lk-wipe">
        <img src={after} alt="更新后的合成预览" draggable={false} />
        <img
          src={before}
          alt="当前 2D 原稿"
          draggable={false}
          style={{ clipPath: 'inset(0 ' + (100 - position) + '% 0 0)' }}
        />
        {position > 16 && <span>原稿</span>}
        {position < 84 && <span className="lk-after">更新预览</span>}
        {position > 0 && position < 100 && <div style={{ left: position + '%' }} />}
        <input
          type="range"
          aria-label="拖动对比原稿与更新"
          value={position}
          min={0}
          max={100}
          onChange={(e) => setPosition(Number(e.target.value))}
        />
      </div>
      <div className="lk-foot">
        <button aria-pressed={position === 100} onClick={() => setPosition(100)}>
          原稿
        </button>
        <button aria-pressed={position === 50} onClick={() => setPosition(50)}>
          左右对比
        </button>
        <button aria-pressed={position === 0} onClick={() => setPosition(0)}>
          更新后
        </button>
        <span>
          {valid
            ? result.layers.length
              ? result.layers.length + ' 层有变化 · 尚未写入'
              : '像素没有变化'
            : '原稿已修改，请重新预览'}
        </span>
        <button onClick={close}>保留原稿</button>
        <button disabled={!valid} className="vf-primary" onClick={apply}>
          {result.layers.length ? '应用更新' : '标记为最新'}
        </button>
      </div>
    </Sheet>
  )
}
export function LinkInspector({
  rows,
  focus,
  setMode,
  rasterize,
  refresh,
  close,
  disabled,
}: {
  rows: PreviousPass[]
  focus: string
  disabled: boolean
  close: () => void
  setMode: (id: string, mode: LinkMode) => void
  rasterize: (id: string) => void
  refresh: (id: string) => void
}) {
  const host = useContext(EditorContext)
  const [advanced, setAdvanced] = useState(false)
  const { needRebuild, ready, changed } = linkSummary(rows)
  const priority = (row: PreviousPass) => (row.id === focus ? 2 : row.pending?.length ? 1 : 0)
  const ordered = [...rows].sort((a, b) => priority(b) - priority(a))
  return (
    <Sheet title="3D 图层联动" close={close}>
      <div className="lk-summary">
        <span>
          {needRebuild
            ? '引擎已切换，请回场景重新分层'
            : ready
              ? ready + ' 层可更新，保留蒙版与混合设置'
              : changed
                ? '关联层已保护或需重新分层'
                : '当前没有待更新的图层'}
        </span>
        <button aria-pressed={advanced} onClick={() => setAdvanced(!advanced)}>
          管理关联
        </button>
      </div>
      {!ordered.length && <p>当前没有可管理的场景图层。</p>}
      <div className="lk-table">
        {ordered.map((row) => {
          const mode = row.mode ?? 'live'
          const stop = row.locked ? '图层已锁定' : (row.protection ?? row.issue)
          const reason = row.pending?.join('、')
          const hint =
            stop ??
            (reason
              ? (mode === 'frozen' ? '已冻结' : '待同步') + ' · ' + reason
              : mode === 'frozen'
                ? '保持当前版本，可单独更新'
                : row.receipt?.vacant
                  ? '当前无贡献，等待恢复'
                  : '已关联')
          return (
            <div className={'lk-entry' + (row.id === focus ? ' current' : '')} key={row.id}>
              <div>
                <b title={row.name}>{row.name}</b>
                <small title={hint} className={stop || reason ? 'warning' : ''}>
                  {hint}
                </small>
              </div>
              {advanced && (
                <select
                  disabled={disabled || row.locked}
                  value={mode}
                  aria-label={row.name + ' · 联动方式'}
                  onChange={(ev) => setMode(row.id, ev.target.value as LinkMode)}
                >
                  {Object.entries(modes).map(([k, name]) => (
                    <option value={k} key={k}>
                      {name}
                    </option>
                  ))}
                </select>
              )}
              {advanced && (
                <button
                  disabled={disabled || row.locked}
                  title="原地栅格化…"
                  aria-label={'原地栅格化 · ' + row.name}
                  onClick={() => rasterize(row.id)}
                >
                  <Unlink2 size={13} />
                </button>
              )}
              <button
                aria-label={'更新一次 · ' + row.name}
                disabled={disabled || !reason || needRebuild || !!stop}
                title="仅刷新这一层，保留当前联动方式"
                onClick={() => refresh(row.id)}
              >
                <RefreshCw size={13} />
              </button>
            </div>
          )
        })}
      </div>
      <div className="lk-foot">
        {host && (
          <button
            className="lk-assist"
            title="将问题带到助手输入框，确认后再发送"
            onClick={() => {
              close()
              host.open(
                '请只检查图层联动。看一下场景更新前后的完整合成，告诉我具体哪些地方值得修。保留原稿，不更新图层，不生成。',
              )
            }}
          >
            <Sparkles size={13} />
            问助手
          </button>
        )}
        <button disabled={needRebuild || !ready || disabled} onClick={() => refresh('compare')}>
          预览更新
        </button>
        <button
          disabled={needRebuild || !ready || disabled}
          className="vf-primary"
          onClick={() => refresh('all')}
        >
          <RefreshCw size={13} />
          更新图层
        </button>
      </div>
    </Sheet>
  )
}
export function UpdateMenu({ c }: { c: CompositionTools }) {
  const changed = c.updates.filter((i) => i.changes.length)
  const ready = changed.filter(canSync)
  const ordered = [...changed, ...c.updates.filter((i) => !i.changes.length)]
  return (
    <div className="lk-plan">
      <strong>
        {c.engineChanged
          ? '引擎已切换 · 请重新分层'
          : ready.length
            ? '待同步 · ' + ready.length + ' 层'
            : changed.length
              ? '保留已保护的图层'
              : '没有待更新的图层'}
      </strong>
      <div className="lk-steps">
        {ordered.map((item) => {
          const p = item.pass
          const frozen = p.mode === 'frozen'
          return (
            <div key={p.id}>
              <div>
                <b>{p.name}</b>
                <small>
                  {[item.blocked ?? (frozen ? '冻结' : ''), item.changes.join('、') || '已同步']
                    .filter(Boolean)
                    .join(' · ')}
                </small>
              </div>
              {item.blocked ? (
                <CirclePause size={13} />
              ) : frozen ? (
                <Snowflake size={13} />
              ) : item.changes.length ? (
                <RefreshCw size={13} />
              ) : (
                <Link2 size={13} />
              )}
            </div>
          )
        })}
      </div>
      <small>
        只同步已关联的图层。新增物件、灯光或调整分组后，可从分层输出设置重新回传。冻结与手修以 2D 为准。
      </small>
      <button
        disabled={c.engineChanged || !ready.length || c.blocked || !!c.reviewing}
        onClick={() => void c.compareLinks()}
      >
        预览更新
      </button>
      <button
        className="cx-primary"
        disabled={c.engineChanged || !ready.length || c.blocked || !!c.reviewing}
        onClick={() => void c.syncLinks()}
      >
        同步改动并返回 2D <ArrowRight />
      </button>
    </div>
  )
}
