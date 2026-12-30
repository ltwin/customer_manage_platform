import { meterStudio } from '../../shootbinding/version.ts'
import { FlashDial } from './FlashDial.tsx'
import { Calibration } from './Calibration.tsx'
import { flashSource, rated, stepOf, godox, matchingCalibration, setupKey } from './flash.ts'
import { memo, useRef, useState } from 'react'
import { ChevronRight, FileUp, ArrowUpRight, Octagon, CircleDot } from 'lucide-react'
import { DarkroomSelect } from '../components/DarkroomSelect.tsx'
import {
  fitted,
  gels,
  heads,
  kitFor,
  kitLabel,
  modifierName,
  modifiers,
  opticOf,
  optics,
  plain,
  type Kit,
  type AreaSpec,
} from './catalog.ts'
import { distribution, ordinate } from './photometry.ts'
import { importIes, maxIesBytes } from './ies.ts'
import './fixtures.css'

type Props = {
  light: AreaSpec
  disabled?: boolean
  onChange: (next: Kit) => void
  measures?: string
  gallery?: boolean
  saveKit?: () => void
  applyEverywhere?: () => void
  shotCount?: number
}
const mountOptions = [
  ...(meterStudio
    ? ([
        { value: 'ad200', label: heads.ad200 },
        { value: 'ad400pro', label: heads.ad400pro },
      ] as const)
    : []),
  { value: 'studio', label: '常亮灯' },
  { value: 'flash', label: '闪光灯 · 模拟' },
  { value: 'storm80c', label: 'STORM 80c' },
  { value: 'nova', label: 'NOVA II 1×1' },
] as const
const choices = Object.keys(gels) as (keyof typeof gels)[]
const Plot = memo(function Plot({ d }: { d: ReturnType<typeof distribution> }) {
  const peak = Math.max(
    ...Array.from({ length: 36 }, (_, i) =>
      Math.max(...Array.from({ length: 91 }, (_, j) => ordinate(d, j, i * 10))),
    ),
  )
  const path = (plane: number) =>
    Array.from({ length: 181 }, (_, i) => {
      const a = ((i - 90) * Math.PI) / 180
      const r = (ordinate(d, Math.abs(i - 90), plane + (i < 90 ? 180 : 0)) / Math.max(1e-8, peak)) * 76
      return (i ? 'L' : 'M') + (90 + Math.sin(a) * r).toFixed(2) + ' ' + (6 + Math.cos(a) * r).toFixed(2)
    }).join(' ')
  return (
    <div className="fx-plot">
      <svg viewBox="0 0 180 88" role="img" aria-label="配光曲线，横向和纵向截面">
        <g stroke="currentColor" strokeWidth=".55" fill="none" opacity=".32">
          {[19, 38, 57, 76].map((r) => (
            <path key={r} d={`M${90 - r} 6a${r} ${r} 0 0 0 ${r * 2} 0`} />
          ))}
          {[-90, -60, -30, 0, 30, 60, 90].map((a) => (
            <path key={a} d={`M90 6v76`} transform={`rotate(${a} 90 6)`} />
          ))}
        </g>
        <path
          d={path(0)}
          fill="var(--fx-accent)"
          fillOpacity=".13"
          stroke="var(--fx-accent)"
          strokeWidth="1.7"
        />
        <path d={path(90)} fill="none" stroke="#9ad8ff" strokeDasharray="3 3" strokeWidth="1.2" />
      </svg>
      <small>C0 · C90　半峰全宽约 {d.halfPeak}°</small>
    </div>
  )
})

export function FixtureControls({
  light,
  disabled = false,
  onChange,
  measures,
  gallery,
  applyEverywhere,
  saveKit,
  shotCount,
}: Props) {
  const kit = fitted(light)
  const m = opticOf(kit)
  const [open, expand] = useState(false)
  const [confirm, ask] = useState(false)
  const [error, fail] = useState('')
  const file = useRef<HTMLInputElement>(null)
  const [pending, preview] = useState<Kit>()
  const input = (
    <input
      ref={file}
      type="file"
      hidden
      accept=".ies"
      aria-label="IES 配光文件"
      disabled={disabled}
      onChange={async (e) => {
        const el = e.currentTarget
        const f = el.files?.[0]
        el.value = ''
        if (!f) return
        fail('')
        preview(undefined)
        try {
          if (f.size > maxIesBytes) throw Error('请选择 4 MB 以内的 IES 文件')
          const profile = importIes(await f.text(), f.name)
          preview({ head: 'custom', modifier: 'custom', profile })
        } catch (e) {
          fail(e instanceof Error ? e.message : '无法读取配光文件')
        }
      }}
    />
  )
  const apply = (next: Kit) => {
    preview(undefined)
    fail('')
    ask(false)
    onChange(matchingCalibration(next))
  }
  const importAction = (
    <button className="fx-upload" type="button" onClick={() => file.current?.click()} disabled={disabled}>
      <FileUp size={13} />
      导入 IES
    </button>
  )
  const reader = (
    <>
      {input}
      {error && <small role="alert">{error}</small>}
      {pending?.profile && (
        <div className="fx-import">
          <strong>{pending.profile.label}</strong>
          <small>前半球峰值 {Number(pending.profile.peak_cd.toPrecision(5))} cd · 相对输出</small>
          <Plot d={distribution(pending)} />
          <div>
            <button type="button" onClick={() => preview(undefined)}>
              取消
            </button>
            <button type="button" className="fx-primary" disabled={disabled} onClick={() => apply(pending)}>
              套用配光
            </button>
          </div>
        </div>
      )}
    </>
  )
  if (!kit || !m)
    return (
      <div className="fx-panel">
        <div className="fx-actions">
          <button
            type="button"
            className="fx-mount"
            disabled={disabled}
            onClick={() => apply(kitFor('octa'))}
          >
            <Octagon size={13} />
            装配摄影灯
          </button>
          {importAction}
        </div>
        {reader}
      </div>
    )
  const lens = modifiers.filter((id) => (optics[id].heads as string[]).includes(kit.head))
  const setHead = (head: Kit['head']) => {
    if (head === 'custom' || head === 'none') return
    if (rated(kit) || head === 'ad200' || head === 'ad400pro') {
      const modifier = (m.heads as string[]).includes(head)
        ? kit.modifier
        : head === 'storm80c'
          ? 'storm_bare'
          : head === 'nova'
            ? 'nova_diffuser'
            : 'reflector'
      const next: Kit = { head, modifier, gel: kit.gel }
      if (modifier === kit.modifier) {
        next.grid = kit.grid
        next.cloth = kit.cloth
      }
      if (rated(next) && rated(kit)) next.flash_thirds = Math.max(godox[next.head].min, stepOf(kit))
      apply(next)
      return
    }
    if ((m.heads as string[]).includes(head)) {
      apply({ ...kit, head })
      return
    }
    apply(
      kitFor(head === 'storm80c' ? 'storm_bare' : head === 'nova' ? 'nova_diffuser' : 'octa', {
        ...kit,
        head,
      }),
    )
  }
  const source = rated(kit)
    ? flashSource(kit)
    : kit.profile
      ? '导入 IES'
      : m.profile
        ? '厂商 IES'
        : '模拟配光'
  const grid = kit.grid ?? 0
  const cloth = kit.cloth ?? m.cloth[0]
  return (
    <div className="fx-panel" data-fixture={kit.modifier}>
      <div className="fx-row">
        <span>灯头</span>
        <DarkroomSelect
          ariaLabel="摄影灯头"
          disabled={disabled}
          value={kit.head}
          options={kit.profile ? [...mountOptions, { value: 'custom', label: '自定义 IES' }] : mountOptions}
          onChange={setHead}
        />
      </div>
      <div className="fx-row">
        <span>附件</span>
        {kit.profile ? (
          <strong title={kit.profile.label}>{kit.profile.label}</strong>
        ) : (
          <DarkroomSelect
            ariaLabel="控光附件"
            disabled={disabled}
            value={kit.modifier}
            options={lens.map((id) => ({ value: id, label: modifierName(kit.head, id) }))}
            onChange={(next) => {
              if (next !== 'none' && next !== 'custom' && next !== kit.modifier) apply(kitFor(next, kit))
            }}
          />
        )}
      </div>
      {m.grids.length > 0 && (
        <div className="fx-row">
          <span>栅格</span>
          <div className="fx-segments" role="group" aria-label="蜂巢栅格">
            {[0, ...m.grids].map((deg) => (
              <button
                type="button"
                key={deg}
                disabled={disabled}
                aria-pressed={grid === deg}
                onClick={() => apply({ ...kit, grid: deg as Kit['grid'] })}
              >
                {deg === 1 ? '配套' : deg ? deg + '°' : '无'}
              </button>
            ))}
          </div>
        </div>
      )}
      {m.cloth.length > 0 && (
        <div className="fx-row">
          <span>柔光布</span>
          <div className="fx-segments" role="group" aria-label="柔光布">
            {[...m.cloth].sort().map((n) => (
              <button
                type="button"
                key={n}
                disabled={disabled}
                aria-pressed={cloth === n}
                onClick={() => apply({ ...kit, cloth: n as Kit['cloth'] })}
              >
                {kit.head === 'nova' ? n + ' 档' : n === 0 ? '无' : n === 1 ? '单层' : '双层'}
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="fx-row">
        <span>色片</span>
        <div className="fx-gels" role="group" aria-label="色片">
          {choices.map((id) => (
            <button
              type="button"
              key={id}
              aria-pressed={(kit.gel ?? 'clear') === id}
              disabled={disabled}
              title={gels[id][0]}
              aria-label={id === 'clear' ? '移除色片' : gels[id][0] + '色片'}
              onClick={() => apply({ ...kit, gel: id })}
            >
              <i style={{ background: gels[id][1] }} />
            </button>
          ))}
        </div>
      </div>
      {rated(kit) && <FlashDial kit={kit} set={apply} disabled={disabled} />}
      {rated(kit) && (
        <Calibration key={setupKey(kit)} kit={kit} apply={apply} disabled={disabled} save={saveKit} />
      )}
      <button type="button" className="fx-more" aria-expanded={open} onClick={() => expand(!open)}>
        <ChevronRight size={13} />
        {source}
        <span>{measures}</span>
      </button>
      {open && (
        <div className="fx-extra">
          <Plot d={distribution(kit)} />
          <small>
            {kit.profile
              ? '导入前半球峰值 ' + Number(kit.profile.peak_cd.toPrecision(5)) + ' cd，按相对输出预演。'
              : m.profile
                ? '爱图仕 · ' + heads[kit.head] + '，实测角度分布，发光尺寸近似。'
                : rated(kit)
                  ? '普通同步。原厂 GN 只对应标准罩或指定直管。布、栅格及近场光形为模拟。'
                  : '通用器材采用模拟配光，亮度用于相对比较。'}
            {kit.gel && kit.gel !== 'clear' ? ' 色片为模拟透射。' : ''}
          </small>
          <div className="fx-actions">
            {importAction}
            {gallery && (
              <a
                href={meterStudio ? '/v37-plates/index.html#shape' : '/v36-plates/index.html'}
                target="_blank"
                rel="noreferrer"
              >
                同光位试灯
                <ArrowUpRight size={12} />
              </a>
            )}
          </div>
          {applyEverywhere &&
            (confirm ? (
              <div className="fx-import" role="group" aria-label="同步装配">
                <small>
                  将这盏灯的灯头、附件与色片应用到全部 {shotCount} 镜，替换它的换装关键帧。灯位与开关不变。
                  {rated(kit) && '闪光档位也会同步。'}
                </small>
                <div>
                  <button type="button" onClick={() => ask(false)}>
                    取消
                  </button>
                  <button
                    type="button"
                    className="fx-primary"
                    disabled={disabled}
                    onClick={() => {
                      ask(false)
                      applyEverywhere()
                    }}
                  >
                    同步到全部分镜
                  </button>
                </div>
              </div>
            ) : (
              <button type="button" disabled={disabled} className="fx-convert" onClick={() => ask(true)}>
                全场沿用这套装配…
              </button>
            ))}
          <button
            type="button"
            className="fx-convert"
            disabled={disabled}
            title={'卸下' + kitLabel(kit) + '，恢复基准面光源'}
            onClick={() => apply(plain)}
          >
            <CircleDot size={12} />
            卸下器材，恢复普通面光
          </button>
        </div>
      )}
      {reader}
    </div>
  )
}
