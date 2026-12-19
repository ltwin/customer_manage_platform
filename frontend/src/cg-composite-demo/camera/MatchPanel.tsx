import { Aperture, Check, Eye, Grid2X2, Lock, LockOpen, RefreshCw, Sparkles, Undo2, X } from 'lucide-react'
import type { ObjectUpdate } from '../../creative-scene/api.ts'
import { clamp, initGuides, type Lens } from './match.ts'
import type { MatchPanelState } from './useMatch.ts'
import './match.css'

const fields = [
  ['roll', '横滚', '°', -180, 180, 0.1],
  ['pitch', '俯仰', '°', -85, 85, 0.1],
  ['yaw', '水平朝向', '°', -180, 180, 0.1],
  ['focal', '焦距', 'mm', 8, 800, 0.1],
  ['altitude', '机高', 'm', 0.05, 100, 0.01],
  ['sensor', '传感器长边', 'mm', 1, 100, 0.1],
  ['cx', '主点 X', '%', -0.5, 1.5, 0.001],
  ['cy', '主点 Y', '%', -0.5, 1.5, 0.001],
] as const
const tips = {
  horizon: '拖中点调俯仰，两端调倾角。点地面定原点。',
  scale: '将绿线下端放在参照物的落地点，上端对齐正上方的顶点，填入已知高度。',
  lines: '让两条橙线沿一组平行地砖边缘，两条绿线沿垂直于它们的另一组边缘。',
  place: '点地面或拖动绿点，所选物件底部将贴地移动。',
}
export function MatchPanel({
  state: d,
  commit,
}: {
  state: MatchPanelState
  commit: (updates: ObjectUpdate[]) => boolean
}) {
  const lock = (key: keyof Lens, label: string) => (
    <button
      type="button"
      aria-pressed={!!d.locks[key]}
      title={d.locks[key] ? '解锁' + label : '锁定' + label}
      onClick={() => d.toggle(key)}
    >
      {d.locks[key] ? <Lock size={13} /> : <LockOpen size={13} />}
    </button>
  )
  const rows = fields.map(([k, label, unit, min, max, step]) => {
    const n = d.lens[k],
      factor = unit === '%' ? 100 : 1
    return (
      <div key={k} className="vm-param">
        <span>{label}</span>
        <input
          aria-label={label + '滑杆'}
          type="range"
          min={min}
          max={k === 'focal' ? Math.max(120, n) : k === 'altitude' ? Math.max(4, n) : max}
          step={step}
          value={n}
          disabled={d.locks[k]}
          onChange={(e) => d.editLens({ [k]: +e.target.value })}
        />
        <label>
          <input
            aria-label={label}
            key={n}
            type="number"
            min={min * factor}
            max={max * factor}
            step={step * factor}
            disabled={d.locks[k]}
            defaultValue={+(n * factor).toFixed(2)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur()
            }}
            onBlur={(e) => {
              const v = e.target.valueAsNumber
              if (Number.isFinite(v) && Math.abs(v - n * factor) > 0.00001) {
                const value = clamp(v / factor, min, max)
                d.editLens({ [k]: value })
                e.target.value = String(+(value * factor).toFixed(2))
              } else e.target.value = String(+(n * factor).toFixed(2))
            }}
          />
          {unit}
        </label>
        {lock(k, label)}
      </div>
    )
  })
  const cloud = () => {
    if (
      !window.confirm(
        '将当前合成画面的 JPEG 预览（最长 1024 像素）、机位、锁定项、物件名和指令发给 Krill 的 GPT-6.2 Sol，按服务商计费。只返回机位建议，不生成图片。确认发送？',
      )
    )
      return
    void d.estimate(true)
  }
  return (
    <aside className="vm-panel" aria-label="匹配照片">
      <header>
        <Aperture size={16} />
        匹配照片 <small>预览</small>
        <button title="放弃本次调整" onClick={d.close}>
          <X size={15} />
        </button>
      </header>
      <section>
        <div className="vm-status">
          <div className="vm-row">
            <strong>{d.loading ? '分析中' : '照片机位'}</strong>
            <button disabled={!!d.loading || !d.undo} onClick={d.undo} title="与上次估计、求解或标定前的参数互换">
              <Undo2 size={13} />
              切换前版
            </button>
            {d.loading ? (
              <button onClick={d.cancel}>停止</button>
            ) : (
              <button onClick={() => void d.estimate()}>
                <RefreshCw size={12} />
                本机估计
              </button>
            )}
          </div>
          <p role="status">{d.loading || d.note}</p>
        </div>
        <div className="vm-tabs">
          {(['horizon', 'scale', 'lines', 'place'] as const).map((tool, i) => (
            <button
              key={tool}
              disabled={tool === 'place' && !d.target}
              aria-pressed={tool === d.tool}
              onClick={() => d.revise({ tool })}
            >
              {['地平线', '标尺', '消失点', '落地'][i]}
            </button>
          ))}
        </div>
        <p>{tips[d.tool]}</p>
        {d.tool === 'scale' && (
          <div className="vm-row vm-tool">
            高度
            <input
              aria-label="参考高度"
              type="number"
              step=".01"
              min=".01"
              max="500"
              value={d.meters}
              onChange={(e) => d.revise({ meters: +e.target.value })}
            />{' '}
            m
            <button disabled={d.locks.altitude || d.meters <= 0 || d.meters > 500} onClick={d.calibrate}>
              校准机高
            </button>
          </div>
        )}
        {d.tool === 'lines' && (
          <div className="vm-row vm-tool">
            <button onClick={() => d.revise({ lines: initGuides(d.lens, d.size) })}>重置辅助线</button>
            <button onClick={d.solve}>求解透视</button>
          </div>
        )}
        {d.tool === 'place' && (
          <div className="vm-row vm-tool">
            <strong>{d.target?.name}</strong>
            <button disabled={!d.place} onClick={() => d.revise({ place: undefined })}>
              还原物件
            </button>
          </div>
        )}
        <div className="vm-row vm-grid">
          <button aria-pressed={d.grid} onClick={() => d.setGrid(!d.grid)}>
            <Grid2X2 size={13} />
            网格 · 0.5 m
          </button>
          <button aria-pressed={!!d.locks.anchor} onClick={() => d.toggle('anchor')}>
            {d.locks.anchor ? <Lock size={12} /> : <LockOpen size={12} />}原点
          </button>
          <button aria-pressed={d.compare} onClick={() => d.setCompare(!d.compare)}>
            <Eye size={13} />
            {d.compare ? '回预览' : '对比'}
          </button>
        </div>
        {d.place && d.tool !== 'place' && (
          <div className="vm-row vm-place">
            <strong>已指定物件落点</strong>
            <button onClick={() => d.revise({ tool: 'place' })}>移动</button>
            <button onClick={() => d.revise({ place: undefined })}>解除</button>
          </div>
        )}
        <div className="vm-label">
          相机参数 <span>锁定后保留该项</span>
        </div>
        {rows.slice(0, 5)}
        <details>
          <summary>画幅与偏心裁切</summary>
          {rows.slice(5)}
          <p>
            {d.size.width} × {d.size.height} · 等效 {+((d.lens.focal * 36) / d.lens.sensor).toFixed(1)} mm
          </p>
          {d.exif.focal && d.exif.focal >= 8 && (
            <button disabled={!!d.locks.focal} onClick={() => d.editLens({ focal: d.exif.focal })}>
              使用 EXIF 实际焦距 {d.exif.focal.toFixed(1)} mm
            </button>
          )}
        </details>
        <div className="vm-label">
          <Sparkles size={13} />
          视觉助手<span>云端 · 按次发送</span>
        </div>
        <textarea
          rows={2}
          aria-label="机位指令"
          placeholder="例如，降低机位，把物件放在立柱右后方"
          value={d.request}
          onChange={(e) => d.setRequest(e.target.value)}
          maxLength={600}
        />
        <button className="vm-send" disabled={!!d.loading || !d.cloud} onClick={cloud}>
          <Sparkles size={13} />
          {d.cloud ? '发送预览并分析…' : '未配置 Krill，可用本机估计'}
        </button>
      </section>
      <footer>
        {(d.warning || d.issue || d.compare) && (
          <p role="alert">{d.warning || d.issue || '正在查看调整前的机位'}</p>
        )}
        <div className="vm-row">
          <button onClick={d.close}>取消</button>
          <button
            className="vm-accept"
            disabled={!!d.issue || !!d.loading || d.compare}
            onClick={() => d.apply(commit)}
          >
            <Check size={14} />
            应用到场景
          </button>
        </div>
      </footer>
    </aside>
  )
}
