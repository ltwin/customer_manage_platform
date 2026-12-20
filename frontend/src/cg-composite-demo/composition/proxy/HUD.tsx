import { useRef, useState } from 'react'
import { Boxes, GripHorizontal, PictureInPicture2, X, Maximize2, Minimize2 } from 'lucide-react'
import type { EvaluatedScene } from '../../../creative-scene/api.ts'
import type { CompositionTools } from '../useComposition.ts'
import { CompositionOverlay, type LiveTransform } from '../Overlay.tsx'
import type { ViewMode } from '../renderer.ts'
import { componentName } from './component.ts'

export function ProxyHUD({
  c,
  scene,
  live,
  pip,
  free,
}: {
  c: CompositionTools
  scene: EvaluatedScene
  live: LiveTransform[]
  pip: boolean
  free: boolean
}) {
  const [large, size] = useState(false)
  const [pass, setPass] = useState<ViewMode>('composite')
  const [corner, move] = useState({ right: 12, bottom: 14 })
  const drag = useRef<{ x: number; y: number } | undefined>(undefined)
  if (!c.frame || !c.cameraID || c.work || c.draw || c.mask || (!free && !c.editing)) return null
  const aspect = c.frame.width / c.frame.height
  const h = Math.min(large ? 312 : 172, (large ? 392 : 238) / aspect),
    width = h * aspect
  const plate = free && c.preview && c.mode === 'plate'
  return (
    <>
      {c.editing && (
        <aside className="px-hud cx" aria-label="代理编辑工具">
          <strong>
            <Boxes />
            {c.linked?.name ?? (c.part ? componentName(c.part) : '几何代理')}
            {c.part?.locked ? ' · 已锁定' : !c.part?.enabled && c.part ? ' · 停用' : ''}
          </strong>
          {!c.linked && c.part && (
            <div className="cx-row">
              <button
                aria-pressed={c.xray}
                title="半透明检查"
                onClick={() => {
                  c.setXray(!c.xray)
                  c.inspect('guides')
                }}
              >
                半透明
              </button>
              <button
                aria-pressed={c.reference}
                onClick={() => {
                  c.setReference(!c.reference)
                  c.inspect('guides')
                }}
              >
                参考片
              </button>
              <button
                aria-pressed={c.isolate}
                aria-label="隔离选中部件"
                onClick={() => {
                  c.setIsolate(!c.isolate)
                  c.inspect('guides')
                }}
              >
                隔离
              </button>
            </div>
          )}
          {c.selectionID && (
            <button
              title="聚焦部件 · 句号键"
              onClick={() => {
                c.framePart(c.selectionID!)
                c.focus()
              }}
            >
              聚焦
            </button>
          )}
          <button onClick={c.exitProxy} title="Tab ← 返回物体模式">
            退出代理
          </button>
        </aside>
      )}
      {pip ? (
        <aside
          className="px-monitor cx"
          aria-label="合成镜头小窗"
          style={{
            right: 'min(' + corner.right + 'px, max(4px, 100% - ' + (width + 12) + 'px))',
            bottom: 'min(' + corner.bottom + 'px, max(6px, 100% - ' + (h + 42) + 'px))',
            width: Math.max(172, width + 2),
          }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <header
            onPointerDown={(e) => {
              if ((e.target as Element).closest('button,select')) return
              e.currentTarget.setPointerCapture(e.pointerId)
              drag.current = { x: e.clientX + corner.right, y: e.clientY + corner.bottom }
            }}
            onLostPointerCapture={() => {
              drag.current = undefined
            }}
            onPointerMove={(e) => {
              if (!drag.current) return
              const el = e.currentTarget.parentElement!,
                parent = el.parentElement!
              move({
                right: Math.max(
                  6,
                  Math.min(parent.clientWidth - el.offsetWidth - 6, drag.current.x - e.clientX),
                ),
                bottom: Math.max(
                  6,
                  Math.min(parent.clientHeight - el.offsetHeight - 6, drag.current.y - e.clientY),
                ),
              })
            }}
          >
            <GripHorizontal />
            <select
              aria-label="小窗通道"
              disabled={plate}
              value={plate ? 'plate' : pass}
              onChange={(e) => {
                setPass(e.target.value as ViewMode)
                c.focus()
              }}
            >
              <option value="composite">合成镜头</option>
              <option value="shadows">阴影</option>
              <option value="lights">受光</option>
              <option value="plate">原片</option>
              <option value="guides">代理校对</option>
            </select>
            <button
              aria-label={large ? '缩小镜头小窗' : '放大镜头小窗'}
              onClick={() => {
                size(!large)
                c.focus()
              }}
            >
              {large ? <Minimize2 /> : <Maximize2 />}
            </button>
            <button
              aria-label="关闭镜头小窗"
              onClick={() => {
                c.setPip(false)
                if (plate) c.inspect('composite')
                c.focus()
              }}
            >
              <X />
            </button>
          </header>
          <section style={{ height: h }}>
            <CompositionOverlay
              c={c}
              scene={scene}
              cameraId={c.cameraID}
              box={{ left: (Math.max(170, width) - width) / 2, top: 0, width, height: h }}
              live={live}
              showOverlays={false}
              monitor={plate ? 'plate' : pass}
            />
          </section>
        </aside>
      ) : (
        !c.pip && (
          <aside className="px-open-monitor cx">
            <button
              onClick={() => {
                c.setPip(true)
                c.focus()
              }}
            >
              <PictureInPicture2 />
              镜头小窗
            </button>
          </aside>
        )
      )}
    </>
  )
}
