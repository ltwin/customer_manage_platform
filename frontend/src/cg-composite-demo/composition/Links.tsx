import { useContext } from 'react'
import { EditorContext } from '../agent/host.ts'
import { Sparkles, ArrowRight, CirclePause, Link2, RefreshCw, Snowflake, Unlink2 } from 'lucide-react'
import { Sheet } from '../ReferenceTray.tsx'
import type { PreviousPass } from './delivery.ts'
import { canSync, type LinkMode } from './passGraph.ts'
import type { CompositionTools } from './useComposition.ts'
import './links.css'

const modes = { live: '动态关联', frozen: '冻结', independent: '独立' }
export function LinkChip({ row, open }: { row: PreviousPass; open: () => void }) {
  const mode = row.mode ?? 'live'
  const Icon =
    mode === 'independent'
      ? Unlink2
      : mode === 'frozen'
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

type PolicyProps = { auto: boolean; setAuto: (v: boolean) => void }
function Policy({ auto, setAuto }: PolicyProps) {
  return (
    <div className="lk-policy">
      <span>回到 2D 时</span>
      <div role="group" aria-label="同步方式">
        <button aria-pressed={auto} onClick={() => setAuto(true)}>
          自动同步
        </button>
        <button aria-pressed={!auto} onClick={() => setAuto(false)}>
          按需更新
        </button>
      </div>
    </div>
  )
}
export function LinkInspector({
  rows,
  focus,
  auto,
  setAuto,
  setMode,
  refresh,
  close,
  disabled,
}: PolicyProps & {
  rows: PreviousPass[]
  focus: string
  disabled: boolean
  close: () => void
  setMode: (id: string, mode: LinkMode) => void
  refresh: (id: string) => void
}) {
  const host = useContext(EditorContext)
  const live = rows.filter((row) => row.mode === 'live' && !row.protection && !row.issue && !row.locked)
  const pending = live.filter((row) => row.pending?.length)
  const summary = rows.some((row) => row.pending?.length)
  const priority = (row: PreviousPass) => (row.id === focus ? 2 : row.pending?.length ? 1 : 0)
  const ordered = [...rows].sort((a, b) => priority(b) - priority(a))
  return (
    <Sheet title="3D 图层联动" close={close}>
      <Policy auto={auto} setAuto={setAuto} />
      <p>
        {auto
          ? '调整场景后，切回 2D 时只更新有变化的动态层。'
          : '切回 2D 保留当前画面。在这里或场景里手动同步。'}
        图层位置、蒙版和混合设置会保留。
      </p>
      <div className="lk-table">
        {ordered.map((row) => {
          const mode = row.mode ?? 'live'
          const stop = row.locked ? '图层已锁定' : (row.protection ?? row.issue)
          const reason = row.pending?.join('、')
          const hint =
            mode === 'independent'
              ? '已解除联动，保留当前像素'
              : (stop ??
                (reason
                  ? (mode === 'frozen' ? '已冻结' : '待同步') + ' · ' + reason
                  : mode === 'frozen'
                    ? '保持当前版本，可单独更新'
                    : row.receipt?.vacant
                      ? '当前无贡献，等待恢复'
                      : row.shadow
                        ? '随场景光影更新'
                        : row.key.startsWith('illumination:')
                          ? '随主体和关联灯更新'
                          : '随场景更新'))
          return (
            <div className={'lk-entry' + (row.id === focus ? ' current' : '')} key={row.id}>
              <div>
                <b title={row.name}>{row.name}</b>
                <small title={hint} className={(stop || reason) && mode !== 'independent' ? 'warning' : ''}>
                  {hint}
                </small>
              </div>
              <select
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
              <button
                aria-label={'更新一次 · ' + row.name}
                disabled={disabled || mode === 'independent' || !!stop}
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
        <small>
          {summary
            ? pending.length
              ? '有 ' + pending.length + ' 层待同步。'
              : '已保留冻结或手修层。'
            : '冻结层可单独刷新。'}
          独立层恢复关联前请核对手修。
        </small>
        {host && (
          <button
            className="lk-assist"
            title="将问题带到助手输入框，确认后再发送"
            onClick={() => {
              close()
              host.open(
                '请只检查图层联动。列出待同步和受保护的层，提示独立补片可能需要复核的地方。先给建议，保留当前画面，不执行编辑或生成。',
              )
            }}
          >
            <Sparkles size={13} />
            问助手
          </button>
        )}
        <button disabled={!live.length || disabled} className="vf-primary" onClick={() => refresh('all')}>
          <RefreshCw size={13} />
          同步动态层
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
      <Policy auto={c.link?.autoSync !== false} setAuto={(v) => c.link?.setAutoSync?.(v)} />
      <strong>
        {c.engineChanged
          ? '引擎已切换 · 请重新分层'
          : ready.length
            ? '待同步 · ' + ready.length + ' 层'
            : '动态层无需更新'}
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
        className="cx-primary"
        disabled={c.engineChanged || !ready.length || c.blocked || !!c.reviewing}
        onClick={() => void c.syncLinks()}
      >
        同步改动并返回 2D <ArrowRight />
      </button>
      <button onClick={() => c.skipSync()}>本次保留原图层，返回 2D</button>
    </div>
  )
}
