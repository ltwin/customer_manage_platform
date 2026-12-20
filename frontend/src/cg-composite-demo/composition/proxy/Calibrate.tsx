import { useContext, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { X, ScanLine, Sparkles, Undo2 } from 'lucide-react'
import { BufferGeometry, BufferAttribute } from 'three'
import { EditorContext } from '../../agent/host.ts'
import type { CompositionTools } from '../useComposition.ts'
import { Tile } from '../subject/Controls.tsx'
import { Spin } from '../subject/VolumePanel.tsx'
import { changePart } from './geometry.ts'
import { registerPairs, relief, type Pair } from './landmarks.ts'
import { identityPose, type Part } from './model.ts'
import { componentName } from './component.ts'
import { workGeometry } from './repair.ts'

type Props = { c: CompositionTools; part: Part; index: number; editable?: boolean }
type Point = [number, number]
type Step = 'original' | 'fit' | 'current' | 'pairs'
export function Calibrate(props: Props) {
  const [visible, show] = useState(false)
  return (
    <>
      <button className="cx-wide" onClick={() => show(true)}>
        <ScanLine />
        模型对照与特征点
      </button>
      {visible && (
        <Compare
          {...props}
          close={() => {
            show(false)
            requestAnimationFrame(props.c.focus)
          }}
        />
      )}
    </>
  )
}
function Compare({ c, index, part, editable, close }: Props & { close: () => void }) {
  const host = useContext(EditorContext)
  const el = useRef<HTMLDialogElement>(null)
  const image = c.entry!.image!,
    owner = c.active!
  const [source] = useState(part)
  const [mode, setMode] = useState<Step>(editable ? 'pairs' : 'current')
  const [pairs, setPairs] = useState<Pair[]>([])
  const [point, mark] = useState<Point>()
  const [error, fail] = useState('')
  const [radius, reach] = useState(0.18)
  const [preview, test] = useState(false)
  useLayoutEffect(() => {
    el.current?.showModal()
  }, [])
  const solution = useMemo(() => {
    if (!pairs.length) return {}
    try {
      return { next: registerPairs(source, image.bounds, pairs, radius) }
    } catch (err) {
      return { message: err instanceof Error ? err.message : '无法校正' }
    }
  }, [source, image, pairs, radius])
  const stale = source !== part && editable
  const shown = useMemo(
    () =>
      mode === 'fit'
        ? { ...source, pose: identityPose, pins: [], placement: undefined }
        : mode === 'pairs' && preview && solution.next
          ? solution.next
          : source,
    [mode, preview, source, solution],
  )
  const mesh = useMemo(() => {
    if (mode === 'pairs') return
    if (mode !== 'original') return workGeometry(shown, image.bounds)
    const g = new BufferGeometry(),
      asset = source.asset.topology?.root ?? source.asset
    g.setAttribute('position', new BufferAttribute(asset.points, 3))
    g.setIndex(new BufferAttribute(asset.indices, 1))
    g.computeVertexNormals()
    g.computeBoundingBox()
    return g
  }, [mode, source, image, shown])
  const photo = useMemo(() => relief([shown], image, 920), [shown, image])
  const pairsMode = mode === 'pairs'
  const aspect = image.bounds.width / image.bounds.height
  const buttons = [
    ['original', '原始网格'],
    ['fit', '初始配准'],
    ['current', '当前修形'],
    ['pairs', '特征点校正'],
  ] as const
  function pane(left: boolean) {
    const tile = left ? photo : image.pixels
    return (
      <section>
        <div
          className="px-landmark-target"
          style={{ aspectRatio: aspect, width: 'min(100cqw, calc(100cqh * ' + aspect + '))' }}
          data-next={left ? !point : !!point}
          onClick={(e) => {
            if (preview || stale) return
            const r = e.currentTarget.getBoundingClientRect()
            const x = (e.clientX - r.left) / r.width,
              y = (e.clientY - r.top) / r.height
            fail('')
            if (
              !tile
                .getContext('2d')!
                .getImageData(Math.floor(x * tile.width), Math.floor(y * tile.height), 1, 1).data[3]
            )
              return fail('请点在可见形体上')
            if (left) mark([x, y])
            else if (point) {
              setPairs([...pairs, [...point, x, y]])
              mark(undefined)
            }
          }}
        >
          <Tile pixels={tile} label={left ? '模型特征视图' : '照片特征视图'} />
          {pairs.map(([u, v, x, y], i) => (
            <b
              key={i}
              style={{
                left: 100 * (left && !preview ? u : x) + '%',
                top: 100 * (left && !preview ? v : y) + '%',
              }}
            >
              {i + 1}
            </b>
          ))}
          {left && point && (
            <b style={{ left: 100 * point[0] + '%', top: 100 * point[1] + '%' }}>{pairs.length + 1}</b>
          )}
        </div>
      </section>
    )
  }
  return (
    <dialog
      className="px-dialog px-landmarks"
      ref={el}
      aria-label="代理配准"
      onCancel={close}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <div className="px-hd">
        <strong>{componentName(part)}</strong>
        <div className="cx-segment">
          {buttons.map(([key, text]) =>
            key !== 'pairs' || editable ? (
              <button aria-pressed={mode === key} key={key} onClick={() => setMode(key)}>
                {text}
              </button>
            ) : null,
          )}
        </div>
        <button aria-label="关闭配准" onClick={close}>
          <X />
        </button>
      </div>
      <div className="px-landmark-grid">
        <div>
          <small>
            {pairsMode
              ? preview
                ? '校正后'
                : '① 当前模型'
              : buttons.find((b) => b[0] === mode)?.[1] + ' · 拖动旋转'}
          </small>
          {mesh ? <Spin mesh={mesh} compare /> : pane(true)}
        </div>
        <div>
          <small>{pairsMode ? '② 照片对应点' : '原片'}</small>
          {pairsMode ? (
            pane(false)
          ) : (
            <section>
              <Tile pixels={image.pixels} label="原片对照" />
            </section>
          )}
        </div>
      </div>
      {pairsMode ? (
        <footer>
          <small role="status">
            {stale
              ? '该部件已改变，请关闭后重新检查'
              : error ||
                solution.message ||
                (preview
                  ? '请检查周围形体是否变形过大。采用后可撤销。'
                  : point
                    ? '点击右图相同的位置'
                    : '先点左图的结构特征，再点右图相同部位。可标多个点，原位点可保护临近区域。')}
          </small>
          <div className="px-hd">
            <button
              onClick={() => {
                test(false)
                fail('')
                if (point) mark(undefined)
                else setPairs(pairs.slice(0, -1))
              }}
              disabled={!point && !pairs.length}
            >
              <Undo2 />
              退一点 · {pairs.length}
            </button>
            <label>
              范围{' '}
              <input
                type="range"
                min="2"
                max="80"
                value={Math.round(radius * 100)}
                onChange={(e) => reach(+e.target.value / 100)}
              />{' '}
              {Math.round(radius * 100)}%
            </label>
            {host && (
              <button
                disabled={stale}
                onClick={() => {
                  close()
                  host.open(
                    '请用 proxy_features 检查选中主体「' +
                      owner.name +
                      '」的部件 ' +
                      (index + 1) +
                      '，找原片与模型内可确认的对应特征点。用 adjust_proxy 的 landmarks 提出局部校正并给我看前后对比。不确定的点请跳过。',
                  )
                }}
              >
                <Sparkles />
                请助手校对
              </button>
            )}
            <button
              disabled={!solution.next || !!point}
              aria-pressed={preview}
              onClick={() => test(!preview)}
            >
              {preview ? '看原版' : '试看校正'}
            </button>
            <button
              className="cx-primary"
              disabled={!!point || stale || !solution.next || !preview}
              onClick={() => {
                if (stale || !solution.next) return
                c.patch([owner.id], (e) => changePart(e, index, () => solution.next!), '校正内部特征点')
                close()
              }}
            >
              采用校正
            </button>
          </div>
        </footer>
      ) : (
        <small>
          {mode === 'original' ? '原始文件坐标，未经配准。' : '当前部件在裁片空间中的形状。'}{' '}
          轮廓重合率不能代表内部结构吻合。
        </small>
      )}
    </dialog>
  )
}
