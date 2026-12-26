import { useEffect, useRef, useState } from 'react'
import { SlidersHorizontal } from 'lucide-react'
import { readScene, commandScene } from '../creative-scene/api.ts'
import { expectedUnits } from '../creative-scene/state/intents.ts'
import { currentAccount } from '../creative-canvas/editor/api.ts'
import { atMarker } from '../shootdemo/data.ts'
import { prepareAttached } from '../creative-scene/rig/attachmentRuntime.ts'
import { drawing } from '../shootdemo/draw.ts'
import { Preview } from '../shootdemo/Preview.tsx'
import { useExposure } from '../shootdirector/useExposure.ts'
import { ReviewDialog } from '../shootroom/Proof.tsx'
import type { Frame } from '../shootdirector/data.ts'
import { exposureTake } from './exposure.ts'

type Result = ReturnType<typeof exposureTake> & { ev: number; operation: string; at: string }
function FrameCheck({ source, caption }: { source: Frame; caption: string }) {
  const meter = useExposure(source)
  return (
    <figure>
      <Preview doc={source.doc} id={source.marker.id} lit />
      <figcaption>{caption}</figcaption>
      <small>
        {meter ? ['全图中位 ' + meter.middle, meter.regions].filter(Boolean).join(' · ') : '正在核对亮度…'}
      </small>
    </figure>
  )
}

type Props = { frame: Frame; select: (id: string) => void }
function Study({ frame, select, close }: Props & { close: () => void }) {
  const { doc, marker } = frame
  const initial = atMarker(doc, marker.id)!.frame.render.exposure_ev
  const [value, adjust] = useState(initial)
  const [ready, show] = useState<Result>()
  const [error, warn] = useState('')
  const [busy, save] = useState(false)
  const pending = useRef(false)
  const account = currentAccount()
  const [held] = useState(account)
  const current = ready?.ev === value ? ready : undefined
  useEffect(() => {
    warn('')
    if (value === initial) return
    let active = true
    const timer = setTimeout(() => {
      void (async () => {
        const study = exposureTake(doc, marker, value)
        await prepareAttached(study.preview)
        if (!active) return
        await drawing(study.preview, study.marker.id, 'lit')
        if (active)
          show({ ...study, ev: value, operation: crypto.randomUUID(), at: new Date().toISOString() })
      })().catch((e) => {
        if (active) warn((e as Error).message)
      })
    }, 450)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [doc, marker, initial, value])
  const store = async () => {
    if (!current || pending.current || !account || account !== held) return
    pending.current = true
    save(true)
    warn('')
    const accept = () => {
      close()
      select(doc.id + '/' + current.marker.id)
    }
    try {
      const fresh = await readScene(doc.id)
      if (fresh.scene.timeline.markers.some((m) => m.id === current.marker.id)) {
        accept()
        return
      }
      if (fresh.revision !== doc.revision) throw Error('布景已有修改。请关闭预演，核对新版本。')
      const expected = Object.fromEntries(
        current.operations.flatMap((op) => expectedUnits(op, doc)).map((k) => [k, doc.unit_revs[k] ?? null]),
      )
      await commandScene(account, doc.id, current.operation, current.at, {
        expected,
        operations: current.operations,
      })
      accept()
    } catch (e) {
      warn((e as Error).message || '未能确认，请重试')
    } finally {
      save(false)
      pending.current = false
    }
  }
  return (
    <ReviewDialog
      label="曝光对照"
      close={() => {
        if (!busy) close()
      }}
    >
      <div className="ss-ev">
        <section>
          <FrameCheck source={frame} caption={'原版　' + initial.toFixed(1) + ' EV'} />
          {current ? (
            <FrameCheck
              source={{ ...frame, doc: current.preview, marker: current.marker }}
              caption={'预演　' + value.toFixed(1) + ' EV'}
            />
          ) : (
            <div className="ss-ev-wait">
              {initial === value ? '调整曝光，和原版并排看' : '准备实时 GI 预览…'}
            </div>
          )}
        </section>
        <div className="ss-ev-bar">
          <label>
            曝光补偿
            <input
              type="range"
              min={Math.max(-10, Math.floor(initial - 4))}
              max={Math.min(10, Math.ceil(initial + 4))}
              step={0.1}
              value={value}
              aria-label="曝光补偿 EV"
              disabled={busy}
              onChange={(e) => adjust(e.target.valueAsNumber)}
            />
            <output>{value.toFixed(1)} EV</output>
          </label>
          <button disabled={busy || initial === value} onClick={() => adjust(initial)}>
            还原
          </button>
          <button className="sr-accent" disabled={busy || !current} onClick={() => void store()}>
            {busy ? '正在保存…' : '另存备选'}
          </button>
        </div>
        {error ? (
          <p role="alert">{error}</p>
        ) : (
          <small>仅调整这一镜的曝光。另存会在时间轴增加同机位备选，保留原版与已收录的分镜。</small>
        )}
      </div>
    </ReviewDialog>
  )
}
export function ExposureStudy({ frame, select }: Props) {
  const [locked, hold] = useState<Frame>()
  if (frame.doc.scene.environment.sky.kind === 'physical' && !locked) return null
  return (
    <>
      <button type="button" onClick={() => hold(frame)}>
        <SlidersHorizontal size={14} />
        试曝光
      </button>
      {locked && <Study frame={locked} select={select} close={() => hold(undefined)} />}
    </>
  )
}
