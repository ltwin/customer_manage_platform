import { authoredObject } from '../creative-scene/rig/tracking.ts'
import { fieldSheet, saveFieldSheet } from './fieldSheet.ts'
import { RoomReading } from './RoomReading.tsx'
import { Download, Crosshair, Lightbulb, ChevronRight } from 'lucide-react'
import { useStudio, canMove } from './session.ts'
import { useAssets } from './audition.ts'
import { targets } from './useMeter.ts'
import { fLabel, solvePower, stops } from '../creative-scene/fixtures/incident.ts'
import { rated, powerLabel, photoMode } from '../creative-scene/fixtures/flash.ts'
import { withObject } from './spatial.ts'
import './incident.css'

export function IncidentPanel() {
  const s = useStudio()
  const { settings, change, reading: m, hasActor } = s.meter
  const { showing } = useAssets()
  const picked = s.current
  const l = picked?.light,
    kit = l?.fixture
  const fit = s.meter.view === 'mixed' && picked && m && rated(kit) ? solvePower(m, picked.id, kit) : null
  const sorted = m?.rows.filter((row) => row.h > 0).sort((a, b) => b.h - a.h)
  const choose = () => {
    if (!picked || !l || !rated(kit) || !fit || fit.step === undefined) return
    s.set(withObject(s.edit, { ...authoredObject(picked), light: { ...l, fixture: { ...kit, flash_thirds: fit.step } } }))
  }
  return (
    <div className="ex-meter" aria-label="入射测光">
      <div className="ex-line">
        <select
          aria-label="测光位置"
          value={settings.target}
          onChange={(e) =>
            change({ ...settings, target: e.target.value as keyof typeof targets, picking: false })
          }
        >
          {Object.entries(targets)
            .filter(([k]) => k !== 'custom' || settings.custom)
            .map(([k, t]) => (
              <option key={k} value={k} disabled={!hasActor && k !== 'custom'}>
                {t}
              </option>
            ))}
        </select>
        <select
          aria-label="受光面朝向"
          value={m?.toward === s.b.shot.camera_object_id ? '' : (m?.toward ?? '')}
          onChange={(e) => change({ ...settings, aim: e.target.value })}
        >
          <option value="">朝相机</option>
          {m?.rows
            .filter((r) => r.distance !== null)
            .map((r) => (
              <option key={r.id} value={r.id}>
                朝{r.name}
              </option>
            ))}
        </select>
        <button
          type="button"
          aria-pressed={!!settings.picking}
          aria-label="在影棚取点"
          title="在三维影棚选取固定测光点"
          disabled={showing}
          onClick={() => change({ ...settings, picking: !settings.picking })}
        >
          <Crosshair size={14} />
        </button>
      </div>
      {settings.picking && <p role="status">点击影棚表面取点，或再按准星取消。</p>}
      {!m && <p>选择人物，或用准星在影棚取点。</p>}
      {m && (
        <>
          {m.reason ? (
            <div className="ex-bound">
              {m.reason}
              {s.edit.optics.exposure_mode !== 'photo' && (
                <button
                  type="button"
                  disabled={showing}
                  onClick={() =>
                    s.set({
                      ...s.edit,
                      optics: {
                        ...s.edit.optics,
                        ...photoMode(s.edit.optics, s.scene.environment.sky.kind === 'physical'),
                      },
                    })
                  }
                >
                  启用摄影曝光
                </button>
              )}
            </div>
          ) : (
            <div className="ex-read" aria-live="polite" aria-label="综合测光">
              <span>
                <small>直射估算</small>
                <strong>{fLabel(m.aperture)}</strong>
              </span>
              <span>
                <small>当前偏差</small>
                <b>{m.offset === null ? '无入射光' : stops(m.offset)}</b>
              </span>
              <span>
                <small>闪光占比</small>
                <b>{m.total > 0 ? (100 * m.share).toFixed(0) + '%' : '—'}</b>
              </span>
            </div>
          )}
          <div className="ex-split" aria-hidden="true">
            <i style={{ width: m.share * 100 + '%' }} />
          </div>
          <div className="ex-rows">
            {m.rows.map((row) => (
              <button
                type="button"
                className="ex-lamp"
                key={row.id}
                aria-pressed={row.id === picked?.id}
                onClick={() => s.select(row.id)}
                title={[row.model, row.modifier, row.source, row.scaled ? '灯面缩放，估算' : '']
                  .filter(Boolean)
                  .join(' · ')}
              >
                <Lightbulb size={13} />
                <span>{row.name}</span>
                <small>{row.distance !== null ? row.distance.toFixed(2) + ' m' : ''}</small>
                <small>{row.step !== null && row.on ? powerLabel(row.step) : ''}</small>
                <b>
                  {!row.on ? '已关' : row.occluded ? '遮挡' : row.h === 0 ? '背光' : fLabel(row.aperture)}
                </b>
              </button>
            ))}
            {s.meter.view !== 'pulse' && <RoomReading m={m} />}
          </div>
          {sorted && sorted.length > 1 && m.ratio !== null && (
            <div className="ex-ratio" title={sorted[0].name + ' 对 ' + sorted[1].name}>
              最亮两灯相差 {m.ratio.toFixed(1)} 档 ·{' '}
              {(2 ** m.ratio).toLocaleString('zh', { maximumFractionDigits: 1 })} ∶ 1
            </div>
          )}
          {fit &&
            !m.reason &&
            picked &&
            (fit.step === undefined ? (
              <div className="ex-bound">{fit.error}</div>
            ) : (
              <button
                type="button"
                className="ex-fit"
                disabled={
                  showing || !!s.solo || !canMove(s, picked) || fit.step === (kit?.flash_thirds ?? -15)
                }
                onClick={choose}
              >
                <span>
                  {fit.step === (kit?.flash_thirds ?? -15)
                    ? '已匹配最近档位'
                    : '匹配 f/' + m.f + ' · ' + powerLabel(fit.step)}
                </span>
                <ChevronRight size={14} />
              </button>
            ))}
          <small className="ex-note">
            {s.meter.view === 'mixed' ? '直射估算' : s.meter.view === 'pulse' ? '只测闪光' : '只测环境'} ·
            平面 C250 · 盒体中心遮挡
            <br />
            反弹、模型遮挡与雾请看 GI 画面
          </small>
        </>
      )}
    </div>
  )
}

export function FieldExport() {
  const s = useStudio()
  const { settings, view, reading } = s.meter
  const { showing } = useAssets()
  if (!reading || view !== 'mixed' || s.solo || showing) return null
  return (
    <button
      type="button"
      aria-label="导出本镜灯位单"
      title="导出本镜灯位单 · 可打印"
      className="ex-download"
      onClick={() => {
        const shot = s.b.shot
        saveFieldSheet(
          fieldSheet(s.scene, shot.camera_object_id, shot.name || '试拍', targets[settings.target], reading),
          shot.frame,
        )
      }}
    >
      <Download size={14} />
    </button>
  )
}
