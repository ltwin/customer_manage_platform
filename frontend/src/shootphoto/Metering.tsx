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
              set({ ...edit, optics: { ...optics, exposure_mode: 'manual', [id]: Number(e.target.value) } })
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

// A display-referred readout. Sample the returned JPEG only, never the clay
// frame or the letterboxing around it. It is not a meter for incident light.
export function Histogram({ url }: { url: string }) {
  const [data, set] = useState('')
  useEffect(() => {
    const image = new Image()
    image.onload = () => {
      const canvas = document.createElement('canvas')
      canvas.width = image.naturalWidth
      canvas.height = image.naturalHeight
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      ctx.drawImage(image, 0, 0)
      const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data
      const buckets = new Uint32Array(96)
      for (let i = 0; i < pixels.length; i += 4) {
        const y = pixels[i] * 0.2126 + pixels[i + 1] * 0.7152 + pixels[i + 2] * 0.0722
        buckets[Math.floor((y * 96) / 256)]++
      }
      const max = Math.max(1, ...buckets)
      set(
        'M0 40 ' +
          [...buckets].map((n, x) => 'L' + x + ' ' + (40 - (38 * n) / max).toFixed(1)).join(' ') +
          ' L96 40Z',
      )
    }
    image.src = url
    return () => {
      image.onload = null
    }
  }, [url])
  return (
    <div className="ph-hist" title="摄影机画面的亮度分布（预览 JPEG）">
      <svg viewBox="0 0 96 40" preserveAspectRatio="none" aria-label="取景亮度直方图">
        <path d="M24 0V40M48 0V40M72 0V40M0 20H96" stroke="#42464e" strokeWidth=".65" fill="none" />
        <path d={data} fill="#e2e4e9" fillOpacity=".82" />
      </svg>
    </div>
  )
}
