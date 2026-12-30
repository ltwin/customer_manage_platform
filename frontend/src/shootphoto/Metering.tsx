import { photoMode } from '../creative-scene/fixtures/flash.ts'
import { meterStudio } from '../shootbinding/version.ts'
import { meterFrame } from './meterFrame.ts'
import { useAssets } from './audition.ts'
import { useContext, useEffect, useState } from 'react'
import { cameraDefaults } from '../creative-scene/state/cameraDefaults.ts'
import { shutterLabel, shutterThirds, isoThirds } from '../creative-scene/world/exposure.ts'
import { fStopThirds } from '../creative-scene/cameraOptics.ts'
import { ratios } from '../shootpose/frame.ts'
import { StudioContext } from './session.ts'

export function CameraStrip() {
  const s = useContext(StudioContext)
  const { showing } = useAssets()
  if (!s) return
  const { edit, set, open, lockSize } = s
  const { take, optics } = edit,
    l = take.lens
  return (
    <div className="ph-cam-strip" aria-label="取景参数" inert={showing}>
      <label title="焦距">
        <select
          aria-label="取景焦距"
          value={l.mm}
          onChange={(e) => {
            const mm = Number(e.target.value)
            set({
              ...edit,
              take: {
                ...take,
                lens: { ...l, mm, distance: lockSize ? (mm * l.distance) / l.mm : l.distance },
              },
            })
          }}
        >
          {[...new Set([14, 24, 28, 35, 50, 85, 105, 135, 200, l.mm])]
            .sort((a, b) => a - b)
            .map((mm) => (
              <option value={mm} key={mm}>
                {+mm.toFixed(1)} mm
              </option>
            ))}
        </select>
      </label>
      {(['f_stop', 'shutter_s', 'iso'] as const).map((id, i) => (
        <label key={id} title={['光圈', '快门', 'ISO'][i]}>
          <select
            aria-label={['取景光圈', '取景快门', '取景 ISO'][i]}
            value={optics[id] ?? cameraDefaults[id]}
            onChange={(e) =>
              set({
                ...edit,
                optics: {
                  ...optics,
                  ...(meterStudio || optics.exposure_mode === 'photo'
                    ? photoMode(optics, s.scene.environment.sky.kind === 'physical')
                    : { exposure_mode: 'manual' }),
                  [id]: Number(e.target.value),
                },
              })
            }
          >
            {[...new Set([optics[id] ?? cameraDefaults[id], ...[fStopThirds, shutterThirds, isoThirds][i]])]
              .sort((a, b) => a - b)
              .map((n) => (
                <option key={n} value={n}>
                  {i === 1
                    ? shutterLabel(n).replace(/ s$/, n < 0.3 ? '' : 's')
                    : i === 0
                      ? 'ƒ/' + n
                      : 'ISO ' + n}
                </option>
              ))}
          </select>
        </label>
      ))}
      <label title="画幅">
        <select
          aria-label="取景画幅"
          value={l.aspect}
          onChange={(e) => set({ ...edit, take: { ...take, lens: { ...l, aspect: e.target.value } } })}
        >
          {[...new Set([...ratios, l.aspect])].map((t) => (
            <option key={t}>{t}</option>
          ))}
        </select>
      </label>
      <button onClick={() => open('camera')} className="ph-open-camera" title="在属性栏中编辑摄影机">
        更多
      </button>
    </div>
  )
}

export function Histogram({ url, path }: { url?: string; path?: string }) {
  const [data, set] = useState('')
  useEffect(() => {
    if (!url) return
    const image = new Image()
    image.onload = () => set(meterFrame(image))
    image.src = url
    return () => {
      image.onload = null
    }
  }, [url])
  return (
    <div className="ph-hist" title="摄影机画面的亮度分布">
      <svg viewBox="0 0 96 40" preserveAspectRatio="none" aria-label="取景亮度直方图">
        <path d="M24 0V40M48 0V40M72 0V40M0 20H96" stroke="#42464e" strokeWidth=".65" fill="none" />
        <path d={path ?? data} fill="#e2e4e9" fillOpacity=".82" />
      </svg>
    </div>
  )
}
