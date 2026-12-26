import { useEffect, useState } from 'react'
import { ArrowUpRight, Camera, Pin, PersonStanding, Sun, Layers } from 'lucide-react'
import { type Asset } from '../creative-canvas/editor/api.ts'
import { Photo } from './Library.tsx'
import { Dialog } from './Dialog.tsx'
import { attachment } from './assets.ts'
import { nativeFrame, type SourceFrame } from './bridge.ts'
import type { Take } from './frame.ts'

export type Use = 'pose' | 'lens' | 'light' | 'all'
type Props = {
  asset: Asset
  close: () => void
  use: (take: Take, kind: Use) => void
  pin: () => void
  place: (source?: SourceFrame) => void
  busy: boolean
  problem: string
}
export function Recall({ asset, close, use, pin, place, busy, problem }: Props) {
  const [data, set] = useState<{ take?: Take; native?: SourceFrame; note?: string }>()
  useEffect(() => {
    let alive = true
    async function read() {
      const meta = await attachment(asset)
      if (meta?.source) {
        const native = await nativeFrame(meta.source)
        return { native, take: native.preview }
      }
      return { take: meta?.take }
    }
    void read().then(
      (value) => {
        if (alive) set(value)
      },
      (e) => {
        if (alive) set({ note: (e as Error).message })
      },
    )
    return () => {
      alive = false
    }
  }, [asset])
  const t = data?.take,
    n = data?.native
  return (
    <Dialog name="复用分镜" close={close} busy={busy}>
      <div className="pr-recall">
        <div className="pr-proof">
          <Photo asset={asset} large />
        </div>
        <div>
          <h3>{asset.title}</h3>
          <small>
            {!data
              ? '读取结构…'
              : t
                ? (n ? '3D 场景 v' + n.d.revision : '预演') + '　·　' + t.lens.mm + ' mm　' + t.lens.aspect
                : '仅图片参考'}
          </small>
          {asset.description && <p>{asset.description}</p>}
          {data?.note && <p className="pr-alert">来源无法还原，仍可使用图片。{data.note}</p>}
          <fieldset disabled={busy} className="pr-uses">
            {t && !n && (
              <button className="pr-key" onClick={() => use(t, 'all')}>
                <Layers />
                载入完整分镜
              </button>
            )}
            {n && (
              <button className="pr-key" onClick={() => place(n)}>
                <Layers />
                复制此帧到画布
              </button>
            )}
            {t && (!n || n.actor) && (
              <button onClick={() => use(t, 'pose')}>
                <PersonStanding />
                只借姿态
              </button>
            )}
            {t && (!n || n.canBorrowLens) && (
              <button onClick={() => use(t, 'lens')}>
                <Camera />
                只借机位
              </button>
            )}
            {t && (!n || n.studioLights) && (
              <button onClick={() => use(t, 'light')}>
                <Sun />
                只借用光
              </button>
            )}
            <button onClick={pin}>
              <Pin />
              钉在取景框旁
            </button>
            <button onClick={() => place()}>
              <ArrowUpRight />
              图片加入画布
            </button>
          </fieldset>
          {n && !n.canBorrowLens && <small>此机位含特殊变换，可复制完整场景查看。</small>}
          {n && !n.studioLights && <small>完整灯组保留在原场景中。预演只能借用可还原的双平行光。</small>}
          {t && <small>试用时保留原收藏。请重新确认本次造型和实物道具。</small>}
          {problem && (
            <p role="alert" className="pr-failure">
              {problem}
            </p>
          )}
        </div>
      </div>
    </Dialog>
  )
}
