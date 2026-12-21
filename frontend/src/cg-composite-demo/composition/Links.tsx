import { useCallback, useContext, useState } from 'react'
import { EditorContext } from '../agent/host.ts'
import {
  ChevronDown,
  Sparkles,
  ArrowRight,
  CirclePause,
  Link2,
  RefreshCw,
  Snowflake,
  Unlink2,
} from 'lucide-react'
import { Sheet } from '../ReferenceTray.tsx'
import type { UpdateComparison } from './document.ts'
import { LayerMenu, type MenuAnchor } from '../../creative-image/ui/LayerMenu.tsx'
import type { PreviousPass } from './delivery.ts'
import { blockedReason, linkSummary, type SyncScope, type LinkMode } from './passGraph.ts'
import type { CompositionTools } from './useComposition.ts'
import './links.css'

const modes = { live: '已关联', frozen: '冻结' }
function visibilityLabel(row: PreviousPass) {
  if (row.hidden) return { layer: '已隐藏', group: '所在组隐藏', clip: '剪贴基底隐藏' }[row.hidden]
  return row.autoHidden ? '空通道 · 自动恢复' : undefined
}

type Refresh = (scope: SyncScope | 'compare') => void
export function LinkActions({
  summary,
  disabled,
  refresh,
  inspect,
}: {
  summary: ReturnType<typeof linkSummary>
  disabled: boolean
  refresh: Refresh
  inspect: () => void
}) {
  const { changed, hidden, ready, all } = summary
  const [anchor, setAnchor] = useState<MenuAnchor>()
  const close = useCallback(() => setAnchor(undefined), [])
  const showMenu = (trigger: HTMLElement) => {
    const rect = trigger.getBoundingClientRect()
    setAnchor(anchor ? undefined : { kind: 'panel', id: null, trigger, x: rect.left, y: rect.bottom + 5 })
  }
  const visibleLabel = '更新可见图层（' + ready + '）'
  const allLabel = '更新全部关联图层（' + all + '）'
  return (
    <>
      <button
        className={'lk-access' + (changed ? ' pending' : '')}
        aria-label="3D 图层联动"
        title={
          changed
            ? changed + ' 层有变化，其中 ' + hidden + ' 层隐藏。查看关联详情'
            : '查看来源、对比更新与管理关联'
        }
        onClick={inspect}
      >
        <Link2 size={14} />
        {changed ? '场景有更新' : '场景图层'}
        {!!changed && <span className="lk-count">{changed}</span>}
      </button>
      {all > 0 && (
        <div className="lk-split">
          {!!ready && (
            <button
              className="vf-primary"
              disabled={disabled}
              title={visibleLabel}
              onClick={() => refresh('visible')}
            >
              更新图层
            </button>
          )}
          <button
            aria-label="选择更新范围"
            title={ready ? '选择更新范围' : '只剩隐藏层可更新，请选择范围'}
            aria-expanded={!!anchor}
            aria-haspopup="menu"
            className="vf-primary"
            disabled={disabled}
            onClick={(e) => showMenu(e.currentTarget)}
          >
            {!ready && '更新范围'}
            <ChevronDown size={14} />
          </button>
          {anchor && (
            <LayerMenu
              anchor={anchor}
              menuLabel="更新范围"
              close={close}
              sections={[
                [
                  { label: visibleLabel, disabled: disabled || !ready, run: () => refresh('visible') },
                  {
                    label: allLabel,
                    disabled: disabled || !all,
                    reason: '包含隐藏层，保留显示状态，跳过冻结和受保护图层',
                    run: () => refresh('all'),
                  },
                ],
                [{ label: '查看关联详情', run: inspect }],
              ]}
            />
          )}
        </div>
      )}
    </>
  )
}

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
      title={[
        '图层联动',
        visibilityLabel(row),
        modes[mode],
        blockedReason(row),
        row.pending?.length && '待同步',
        row.pending?.join('、'),
      ]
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
  refresh: Refresh
}) {
  const host = useContext(EditorContext)
  const [advanced, setAdvanced] = useState(false)
  const { needRebuild, ready, changed, hidden, all } = linkSummary(rows)
  const priority = (row: PreviousPass) => (row.id === focus ? 2 : row.pending?.length ? 1 : 0)
  const ordered = [...rows].sort((a, b) => priority(b) - priority(a))
  return (
    <Sheet title="3D 图层联动" close={close}>
      <div className="lk-summary">
        <span>
          {needRebuild
            ? '引擎已切换，请回场景重新分层'
            : changed
              ? [changed + ' 层有变化', hidden && hidden + ' 层已隐藏', '默认更新 ' + ready + ' 层']
                  .filter(Boolean)
                  .join(' · ')
              : '当前没有待更新的图层'}
        </span>
        <button aria-pressed={advanced} onClick={() => setAdvanced(!advanced)}>
          管理关联
        </button>
      </div>
      {!!hidden && (
        <div className="lk-hint">默认跳过隐藏层。更新隐藏层会保留隐藏状态，像素副本不受影响。</div>
      )}
      {!ordered.length && <p>当前没有可管理的场景图层。</p>}
      <div className="lk-table">
        {ordered.map((row) => {
          const mode = row.mode ?? 'live'
          const stop = blockedReason(row)
          const reason = row.pending?.join('、')
          const hint = [
            visibilityLabel(row),
            mode === 'frozen' && '已冻结',
            stop,
            reason ? '待同步 · ' + reason : !stop && (mode === 'frozen' ? '可单独更新' : '已关联'),
          ]
            .filter(Boolean)
            .join(' · ')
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
                title={row.hidden ? '仅更新这一层，保持隐藏' : '仅刷新这一层，保留当前联动方式'}
                onClick={() => refresh({ layer: row.id })}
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
                '请只检查图层联动。' +
                  (hidden ? '列出哪些层已隐藏和待更新，说明默认更新会跳过哪些层。' : '') +
                  (ready
                    ? '对比可见层更新前后的完整成片，告诉我具体哪些地方值得修。'
                    : '根据关联状态说明原因。') +
                  '保留原稿，不更改可见性，不更新图层，不生成。',
              )
            }}
          >
            <Sparkles size={13} />
            问助手
          </button>
        )}
        <button
          disabled={needRebuild || !ready || disabled}
          title="仅对比默认更新的可见图层"
          onClick={() => refresh('compare')}
        >
          预览更新
        </button>
        {all > ready && (
          <button
            disabled={disabled}
            className={ready ? undefined : 'vf-primary'}
            onClick={() => refresh('all')}
          >
            更新全部关联图层（{all}）
          </button>
        )}
        {(!!ready || !all) && (
          <button disabled={!ready || disabled} className="vf-primary" onClick={() => refresh('visible')}>
            <RefreshCw size={13} />
            {hidden ? '更新可见图层（' + ready + '）' : '更新图层'}
          </button>
        )}
      </div>
    </Sheet>
  )
}
export function UpdateMenu({ c }: { c: CompositionTools }) {
  const changed = c.updates.filter((i) => i.changes.length)
  const { ready, all, hidden } = c.summary
  const disabled = c.engineChanged || c.blocked || !!c.reviewing
  const ordered = [...changed, ...c.updates.filter((i) => !i.changes.length)]
  return (
    <div className="lk-plan">
      <strong>
        {c.engineChanged
          ? '引擎已切换 · 请重新分层'
          : changed.length
            ? '待同步 · ' + changed.length + ' 层' + (hidden ? '（隐藏 ' + hidden + ' 层）' : '')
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
                  {[visibilityLabel(p), frozen && '冻结', item.blocked, item.changes.join('、') || '已同步']
                    .filter(Boolean)
                    .join(' · ')}
                </small>
              </div>
              {item.blocked ? (
                <CirclePause size={13} />
              ) : item.changes.length ? (
                <button
                  className="lk-once"
                  disabled={disabled}
                  aria-label={'更新一次 · ' + p.name}
                  title="只更新这一层并返回 2D，保留显示与冻结状态"
                  onClick={() => void c.syncLinks({ layer: p.id })}
                >
                  <RefreshCw size={13} />
                </button>
              ) : frozen ? (
                <Snowflake size={13} />
              ) : (
                <Link2 size={13} />
              )}
            </div>
          )
        })}
      </div>
      <small>
        {hidden ? '默认跳过隐藏层。更新全部关联图层也会保留隐藏状态。' : '新增通道请从分层输出设置重新回传。'}
        冻结、锁定和独立像素层不参与批量更新。
      </small>
      <button
        disabled={!ready || disabled}
        title="仅对比默认更新的可见图层"
        onClick={() => void c.compareLinks()}
      >
        预览更新
      </button>
      {all > ready && (
        <button
          className={ready ? undefined : 'cx-primary'}
          disabled={disabled}
          onClick={() => void c.syncLinks('all')}
        >
          更新全部关联图层（{all}）<ArrowRight />
        </button>
      )}
      {(!!ready || !all) && (
        <button className="cx-primary" disabled={!ready || disabled} onClick={() => void c.syncLinks()}>
          {hidden ? '更新可见图层（' + ready + '）' : '同步改动并返回 2D'} <ArrowRight />
        </button>
      )}
    </div>
  )
}
