import { useState, useEffect } from 'react'
import type { Frame } from './data.ts'
import { studioDemo } from '../shootbinding/version.ts'
import { sampleBytes, type Sampled } from '../shootstudio/spot.ts'
import { lightStatus } from '../shootstudio/light.ts'
import { drawing } from '../shootdemo/draw.ts'
import { meterImage } from '../shootdemo/meter.ts'

export function useExposure(frame?: Frame) {
  const [sample, save] = useState<{ key: string; value: Sampled }>()
  const key = frame ? [frame.doc.id, frame.doc.revision, frame.marker.id].join('/') : ''
  useEffect(() => {
    if (!frame) return
    let active = true
    void drawing(frame.doc, frame.marker.id, 'lit')
      .then(async ({ image, renderCapability }) => {
        if (!studioDemo) return meterImage(image)
        const sample = await sampleBytes(frame.doc, frame.marker.id, image).catch(() => meterImage(image))
        return sample ? { ...sample, lighting: lightStatus(renderCapability).label } : undefined
      })
      .then((value) => {
        if (active && value) save({ key, value })
      })
      .catch(() => {
        /* A failed preview reports its own error. */
      })
    return () => {
      active = false
    }
  }, [frame, key])
  return sample?.key === key ? sample.value : undefined
}
