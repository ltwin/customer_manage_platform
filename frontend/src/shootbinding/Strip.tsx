import { useEffect, useRef } from 'react'
import { ChevronLeft, ChevronRight, Copy, Plus, Trash2, Clapperboard, ArrowUpRight } from 'lucide-react'
import { Studio } from '../shootpose/studio.ts'
import type { Version } from '../shootpose/history.ts'
import type { Body, BodyRig } from '../shootpose/body.ts'
import type { Take } from '../shootpose/frame.ts'
import { aspectOf } from '../creative-scene/cameraOptics.ts'
import { shotLimit, shotMode, shotNumber } from './sequence.ts'

type Props = {
  board: Version
  rigs: Record<Body, BodyRig>
  browse: (id?: string) => void
  add: () => void
  arrange: (op: 'earlier' | 'later' | 'remove') => void
  publish: () => void
}

// Use one small offscreen viewport for the entire strip. It always draws
// the shot camera, even while inspecting the pose from another angle.
export function Strip({ board, rigs, browse, add, arrange, publish }: Props) {
  const { shots, focusShot } = board
  const at = shots?.findIndex((s) => s.id === focusShot) ?? -1
  const cache = useRef(new WeakMap<Take, string>())
  const viewport = useRef<Studio | null>(null)
  const rail = useRef<HTMLDivElement>(null)
  useEffect(
    () => () => {
      viewport.current?.dispose()
      viewport.current = null
    },
    [],
  )
  useEffect(() => {
    if (!shots?.length) return
    const elements = rail.current?.querySelectorAll('img') ?? []
    let i = 0
    const update = () => {
      const s = shots[i],
        img = elements[i++]
      if (!img) return
      try {
        let src = cache.current.get(s.take)
        if (!src) {
          const canvas = (viewport.current ??= new Studio(document.createElement('canvas')))
          const a = aspectOf(s.take.lens.aspect)
          canvas.draw(
            rigs[s.take.body],
            s.take,
            Math.max(1, Math.round(164 * Math.min(a, 1))),
            Math.max(1, Math.round(164 * Math.min(1 / a))),
          )
          src = canvas.canvas.toDataURL('image/jpeg', 0.84)
          cache.current.set(s.take, src)
        }
        img.src = src
      } catch {
        img.hidden = true
      }
      if (i < shots.length) job = window.setTimeout(update, 24)
    }
    let job = window.setTimeout(update, 120)
    return () => window.clearTimeout(job)
  }, [shots, rigs])
  useEffect(() => {
    if (!rail.current) return
    const index = at >= 0 ? at : (shots?.length ?? 1) - 1
    rail.current.children[index]?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [at, shots?.length])
  return (
    <section className="gr-strip" aria-label="分镜条">
      {shots?.length ? (
        <>
          <button
            className="gr-draft"
            onClick={() => browse()}
            aria-pressed={!focusShot}
            title="回到未编入整组的草稿"
          >
            <Clapperboard />
            草稿
          </button>
          <div className="gr-rail" ref={rail}>
            {shots.map((s, i) => (
              <button
                className="gr-shot"
                key={s.id}
                aria-label={'第 ' + (i + 1) + ' 镜'}
                aria-pressed={s.id === focusShot}
                title={s.name + ' · ' + shotMode(s) + '，点选后直接修改这张分镜'}
                onClick={() => browse(s.id)}
              >
                <img alt="" />
                <span>
                  <b>{shotNumber(i)}</b>
                  {shotMode(s)}
                </span>
              </button>
            ))}
          </div>
          {at >= 0 && (
            <div className="gr-order">
              <button
                onClick={() => arrange('earlier')}
                title="前移此镜"
                aria-label="前移此镜"
                disabled={!at}
              >
                <ChevronLeft />
              </button>
              <button
                onClick={() => arrange('later')}
                title="后移此镜"
                aria-label="后移此镜"
                disabled={at === shots.length - 1}
              >
                <ChevronRight />
              </button>
              <button onClick={() => arrange('remove')} title="移除此镜，可撤销" aria-label="移除此镜">
                <Trash2 />
              </button>
            </div>
          )}
        </>
      ) : (
        <span className="gr-invite">
          <Clapperboard />
          把不同的动作、握法和机位编成一组
        </span>
      )}
      <button
        className="gr-add"
        aria-label={at < 0 ? '记录一镜' : '复制此镜'}
        title={
          shots?.length === shotLimit
            ? '每组最多 32 台机位'
            : at < 0
              ? '把草稿存为独立一镜，继续调整草稿'
              : '复制所选分镜，在副本上继续改'
        }
        disabled={shots?.length === shotLimit}
        onClick={add}
      >
        {at < 0 ? <Plus /> : <Copy />}
        <span>{at < 0 ? '记录一镜' : '复制此镜'}</span>
      </button>
      {!!shots?.length && (
        <button
          className="gr-publish"
          aria-label="整组加入画布"
          title="将已记录的分镜写入同一个 3D 场景"
          onClick={publish}
        >
          整组 · {shots.length}
          <ArrowUpRight />
        </button>
      )}
    </section>
  )
}
