import { useContext, useState } from 'react'
import { EditorContext } from './agent/host.ts'
import {
  ArrowUp,
  Box,
  ChevronDown,
  ChevronUp,
  Eye,
  Lasso,
  Scan,
  SlidersHorizontal,
  Sparkles,
  X,
  RotateCcw,
  Check,
  Blend,
  ShieldCheck,
} from 'lucide-react'
import { Sheet } from './ReferenceTray.tsx'
import type { Engine, Submission, useCandidates } from './useCandidates.ts'
import type { Binding, CropMode } from './vfxTypes.ts'

type Controls = {
  refCount: number
  prompt: string
  setPrompt: (s: string) => void
  local: boolean
  target: Binding
  continuing: boolean
  engine: Engine
  setEngine: (s: Engine) => void
  model: string
  setModel: (s: string) => void
  count: number
  setCount: (n: number) => void
  resolution: '1k' | '2k'
  setResolution: (s: '1k' | '2k') => void
  simple: boolean
  setSimple: (v: boolean) => void
  crop: CropMode
  setCrop: (v: CropMode) => void
  canEditFull: boolean
  split: boolean
  setSplit: (v: boolean) => void
  settings: boolean
  setSettings: (v: boolean) => void
  generation: ReturnType<typeof useCandidates>
  prepare: (allowUnmasked?: boolean) => Promise<void>
  busyCommit: boolean
  ready: boolean
  stale: boolean
  resized: boolean
  showBefore: boolean
  setShowBefore: (v: boolean) => void
  activeScheme: 'c1' | 'c2' | 'blend'
  setActiveScheme: (v: 'c1' | 'c2' | 'blend') => void
  compBrushActive: boolean
  setCompBrushActive: (v: boolean) => void
  compBrushTarget: 'c1' | 'c2'
  setCompBrushTarget: (v: 'c1' | 'c2') => void
  adopt: () => Promise<void>
  sample: boolean
  onDrop: (files: File[]) => void
  onLasso: () => void
  onRect: () => void
  onClear: () => void
  onFree: () => void
}
export function VfxComposerDock(p: Controls) {
  const host = useContext(EditorContext)
  const { generation: g, local, target, engine, model } = p
  const [drag, setDrag] = useState(false)
  const settingsLabel =
    engine === 'local'
      ? '本地调光'
      : engine === 'sample'
        ? '示例回放'
        : model === 'nano-banana-3'
          ? 'NB3'
          : g.models.find((m) => m.id === model)?.label.split(' ')[0]
  const refs = p.refCount
  const askForMask = !!host && p.canEditFull && engine === 'cloud'
  const scope = local ? '选区' : p.canEditFull && engine === 'cloud' ? '待框选' : '整图'
  const title = target.id === 'free' ? scope : target.name + ' · ' + scope
  const locked = g.running || p.busyCommit
  const review = g.result
  return (
    <>
      {g.failure && (
        <div className="vf-feedback" role="alert">
          <span>{g.failure}</span>
          <button aria-label="关闭提醒" onClick={() => g.setFailure('')}>
            <X size={14} />
          </button>
        </div>
      )}
      {review ? (
        <div className="vf-bar vf-review">
          <strong>
            {p.stale
              ? p.resized
                ? '画幅已改 · 等比居中，置入后可移动'
                : '原稿已改 · 仅新增图层，保留现有内容'
              : (review.take.replaceIds.length ? '重摆 · ' : '') +
                review.take.source +
                ' · ' +
                (review.take.masks ? (review.take.split ? '估计分层' : '局部补片') : '整图')}
          </strong>
          <>
            {review.urls.map((url, i) => (
              <button
                key={url.slice(-18) + i}
                aria-pressed={p.activeScheme === (i ? 'c2' : 'c1')}
                onClick={() => {
                  p.setActiveScheme(i ? 'c2' : 'c1')
                  p.setCompBrushActive(false)
                  p.setShowBefore(false)
                }}
              >
                候选 {i + 1}
              </button>
            ))}
            {!!review.urls[0] && !!review.urls[1] && !p.resized && review.take.source !== '示例回放' && (
              <button
                title="在相同位置刷入另一版，轮廓不一致时请单独采用"
                onClick={() => {
                  p.setCompBrushActive(true)
                  p.setCompBrushTarget(p.compBrushActive && p.compBrushTarget === 'c2' ? 'c1' : 'c2')
                  p.setActiveScheme('blend')
                  p.setShowBefore(false)
                }}
                aria-pressed={p.compBrushActive}
              >
                <Blend size={14} />
                {p.compBrushActive ? '刷入 ' + (p.compBrushTarget === 'c2' ? '2' : '1') : '拼合'}
              </button>
            )}
            <button aria-pressed={p.showBefore} onClick={() => p.setShowBefore(!p.showBefore)}>
              <Eye size={14} />
              改前
            </button>
          </>
          {g.running ? (
            <button onClick={g.stop}>停止后续</button>
          ) : (
            <>
              <button
                disabled={locked}
                onClick={() => {
                  g.discard()
                  p.setShowBefore(false)
                  p.setCompBrushActive(false)
                }}
              >
                <RotateCcw size={14} />
                返回修改
              </button>
              <button
                className="vf-primary"
                disabled={locked || !p.ready || p.showBefore}
                onClick={() => void p.adopt()}
              >
                <Check size={14} />
                {p.busyCommit ? '写入中' : p.stale ? '独立置入' : '采用为新层'}
              </button>
            </>
          )}
        </div>
      ) : g.running ? (
        <div className="vf-bar vf-review">
          <span className="vf-live" />
          {g.status}
          <button onClick={g.stop}>停止排队</button>
        </div>
      ) : p.simple ? (
        <button className="vf-mini" onClick={() => p.setSimple(false)}>
          <Sparkles size={14} />
          展开创作栏 <ChevronUp size={13} />
        </button>
      ) : (
        <form
          className={'vf-bar' + (drag ? ' dragging' : '')}
          onDragOver={(e) => {
            e.preventDefault()
            e.stopPropagation()
            setDrag(true)
          }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => {
            e.preventDefault()
            e.stopPropagation()
            setDrag(false)
            p.onDrop(Array.from(e.dataTransfer.files))
          }}
          onSubmit={(e) => {
            e.preventDefault()
            if (!p.ready || locked) return
            if (askForMask) host.open(p.prompt.trim())
            else void p.prepare()
          }}
        >
          <div className="vf-row">
            <button type="button" title="选择局部范围" onClick={p.onLasso}>
              <Lasso size={15} />
              套索
            </button>
            <button type="button" title="矩形选框，按住 Shift 加选，Alt 减选" onClick={p.onRect}>
              <Scan size={14} />
              框选
            </button>
            <span className="vf-line" />
            <strong className="vf-scope" title={title}>
              {target.guide && <Box size={13} />}
              {title}
            </strong>
            {local && (
              <button type="button" aria-label="清除选区" onClick={p.onClear}>
                <X size={13} />
              </button>
            )}
            {target.id !== 'free' && (
              <button type="button" onClick={p.onFree} title="保留选区，解除物件与 3D 引导">
                切回纯 2D
              </button>
            )}
            <div className="vf-space" />
            {host && !askForMask && (
              <button
                className="ca-shortcut"
                type="button"
                aria-label="问助手"
                title="把指令和当前范围带到创作助手"
                onClick={() =>
                  host.open(
                    p.prompt.trim() ||
                      (local
                        ? '用 NB3 只修改当前选区，保留其他区域。我希望'
                        : '请检查当前画面，先提出修改建议。'),
                  )
                }
              >
                <Sparkles size={13} /> <span>问助手</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => p.setSettings(true)}
              aria-label="生成设置"
              title="选择模型、发送范围与候选张数"
            >
              <SlidersHorizontal size={13} />
              {settingsLabel} {engine === 'cloud' ? p.resolution.toUpperCase() : ''} · {p.count} 张
              <ChevronDown size={13} />
            </button>
            <button type="button" aria-label="收起输入框" onClick={() => p.setSimple(true)}>
              <ChevronDown size={14} />
            </button>
          </div>
          <div className="vf-row">
            <textarea
              aria-label="创作指令"
              rows={1}
              value={p.prompt}
              onChange={(e) => p.setPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  e.currentTarget.form?.requestSubmit()
                }
              }}
              placeholder={
                target.guide
                  ? '说明这个物件的外观、质感或光影…'
                  : p.continuing
                    ? '继续修改这一版，旧图层保留…'
                    : local
                      ? '只改选区，例如补齐发丝，保留原有发色与光向…'
                      : p.canEditFull && engine === 'cloud'
                        ? '先框选一处或多处，或写下需求让助手帮你画蒙版…'
                        : '描述想要的画面，或先圈选局部再修改…'
              }
            />
            {refs > 0 && <small>{refs} 张参考</small>}
            <button
              key={askForMask ? 'ask' : 'preview'}
              className="vf-primary"
              type="submit"
              disabled={!p.ready || locked || (!askForMask && engine === 'cloud' && !p.prompt.trim())}
              title={
                !p.ready
                  ? '等待图层保存'
                  : askForMask
                    ? '带着需求打开助手，可请助手圈选。发送前可以修改。'
                    : '预览本次修改'
              }
            >
              {askForMask && <Sparkles size={14} />}
              {locked
                ? '处理中'
                : askForMask
                  ? '问助手'
                  : engine === 'cloud'
                    ? '预览发送'
                    : engine === 'local'
                      ? '试调光'
                      : '看示例'}
              {!askForMask && <ArrowUp size={15} />}
            </button>
          </div>
        </form>
      )}
      {p.settings && (
        <Sheet title="生成设置" close={() => p.setSettings(false)}>
          <div className="vf-options">
            <label>
              生成方式
              <select
                value={engine}
                onChange={(e) =>
                  p.setEngine(
                    e.target.value === 'cloud' ? 'cloud' : e.target.value === 'local' ? 'local' : 'sample',
                  )
                }
              >
                <option value="cloud">RunningHub · 云端生成</option>
                <option value="local">本地调光 · 检查范围</option>
                {p.sample && <option value="sample">漫展示例 · 预设结果</option>}
              </select>
            </label>
            {engine === 'cloud' ? (
              <>
                <label>
                  模型
                  <select value={model} onChange={(e) => p.setModel(e.target.value)}>
                    {g.models.map((m) => (
                      <option key={m.id} value={m.id} disabled={local && !m.supportsNativeMask}>
                        {m.label}
                        {m.supportsNativeMask ? '' : ' · 仅整图'}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  生成尺寸
                  <select
                    value={p.resolution}
                    onChange={(e) => p.setResolution(e.target.value === '2k' ? '2k' : '1k')}
                  >
                    <option value="1k">1K</option>
                    <option value="2k">2K</option>
                  </select>
                </label>
                {local && (
                  <label>
                    发送底图
                    <select value={p.crop} onChange={(e) => p.setCrop(e.target.value as CropMode)}>
                      <option value="auto">局部优先 · 附全图参考</option>
                      <option value="full">全幅底图 · 只写入蒙版</option>
                      <option value="crop">仅发送局部裁片与周边</option>
                    </select>
                  </label>
                )}
                {p.canEditFull && (
                  <>
                    <small>场照默认按蒙版改图。整图重绘可能改变主体和原片细节。</small>
                    <button
                      type="button"
                      disabled={!p.prompt.trim() || !p.ready || locked}
                      onClick={() => {
                        p.setSettings(false)
                        void p.prepare(true)
                      }}
                    >
                      仅本次预览无蒙版整图重绘
                    </button>
                  </>
                )}
                {!g.online && <p role="alert">未检测到 RunningHub 凭据，可用本地调光测试选区。</p>}
              </>
            ) : (
              <p>
                {engine === 'local'
                  ? '仅对当前合成提亮，第二版压暗。可检查蒙版、图层和改稿，不解析指令。'
                  : '使用预置街灯与信标样片，不消耗模型额度。'}
              </p>
            )}
            <label>
              候选数量
              <select value={p.count} onChange={(e) => p.setCount(+e.target.value)}>
                <option value="1">1 张</option>
                <option value="2">2 张</option>
              </select>
            </label>
            {local && (
              <label>
                尝试分离物件与估计影
                <input type="checkbox" checked={p.split} onChange={(e) => p.setSplit(e.target.checked)} />
              </label>
            )}
            {local && (
              <small>人像和发丝精修建议使用默认局部补片。估计分层适合新增道具，分离后外观可能不同。</small>
            )}
          </div>
          <button className="vf-primary" onClick={() => p.setSettings(false)}>
            完成
          </button>
        </Sheet>
      )}
    </>
  )
}

export function ReviewRequest({
  job,
  close,
  send,
  valid,
}: {
  job: Submission
  close: () => void
  send: () => void
  valid: boolean
}) {
  const r = job.request!
  const t = job.take
  const [zoom, setZoom] = useState('')
  const files = [
    { name: t.crop ? '实际裁片' : '全幅合成', url: r.baseImageDataUrl },
    ...(r.maskImageDataUrl ? [{ name: '白色可改', url: r.maskImageDataUrl }] : []),
    ...(r.overview ? [{ name: '全图参考', url: r.overview.dataUrl }] : []),
    ...(r.structure3D
      ? [
          { name: '构图', url: r.structure3D.clayDataUrl },
          { name: '深度', url: r.structure3D.depthDataUrl },
          ...(r.structure3D.lightingDataUrl
            ? [{ name: '场景光影', url: r.structure3D.lightingDataUrl }]
            : []),
        ]
      : []),
    ...r.references.map((ref, i) => ({
      name: ref.name + ' ' + (t.references[i]?.ref.view || ''),
      url: ref.dataUrl,
    })),
  ]
  return (
    <Sheet title="确认本次云端生成" close={close}>
      <div className="vf-send">
        <strong>
          <ShieldCheck size={15} />
          {t.target.name} · {t.masks ? '局部写入' : '整图生成'} · {t.source} · {r.resolution.toUpperCase()}
        </strong>
        <p>{t.prompt}</p>
        {!!t.replaceIds.length && (
          <p>重摆预览已排除此物件的 {t.replaceIds.length} 个旧图层。采用时会隐藏旧层，可撤销。</p>
        )}
        <div className="vf-files">
          {files.map((f, i) => (
            <button key={i} onClick={() => setZoom(zoom === f.url ? '' : f.url)}>
              <img src={f.url} alt={f.name} />
              {f.name}
            </button>
          ))}
        </div>
        {zoom && <img className="vf-lightbox" alt="发送预览" src={zoom} onClick={() => setZoom('')} />}
        <p>
          上方 {files.length} 张图与指令将发送到 RunningHub。
          {r.overview
            ? '局部裁片附全图缩略参考，只写回白色区域。'
            : t.crop
              ? '只发送裁片和所列引导，不附全图。'
              : t.masks
                ? '可观察整幅画面，本地按蒙版回填。'
                : r.blank
                  ? ''
                  : '本次未使用蒙版，整图都会重绘。'}
          生成 {r.count} 张，按服务商实际用量计费。
        </p>
        {!valid && <p role="alert">文档已修改，请返回重新预览。</p>}
      </div>
      <div className="vf-row">
        <button onClick={close}>返回修改</button>
        <button disabled={!valid} className="vf-primary" onClick={send}>
          确认发送并生成 <ArrowUp size={15} />
        </button>
      </div>
    </Sheet>
  )
}
