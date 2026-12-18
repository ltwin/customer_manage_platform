import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowRight, BookOpen, Box, ImagePlus, Layers, Sparkles, Upload } from 'lucide-react'

export type PreparedPlate = {
  title: string
  width: number
  height: number
  dataUrl: string
}

/** 将创作者拖入/粘贴/选择的任意本地图片规整为画布底图（保留原始纵横比，最长边上限 1600px） */
export async function prepareImageFileForPlate(file: File): Promise<PreparedPlate> {
  const rawUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('读取图片文件失败'))
    reader.readAsDataURL(file)
  })
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image()
    el.onload = () => resolve(el)
    el.onerror = () => reject(new Error('无法解码图片格式'))
    el.src = rawUrl
  })
  const natW = img.naturalWidth || img.width || 1200
  const natH = img.naturalHeight || img.height || 800
  const maxSide = 1600
  const scale = Math.min(1, maxSide / Math.max(natW, natH))
  const width = Math.max(64, Math.round((natW * scale) / 2) * 2)
  const height = Math.max(64, Math.round((natH * scale) / 2) * 2)

  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')!
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(img, 0, 0, width, height)

  // PNG 较小则保真留存，否则编码高质量 JPEG，兼顾 WebGPU 切片速度与 NB3 8MiB 上限
  const isPng = file.type === 'image/png'
  let dataUrl = isPng ? canvas.toDataURL('image/png') : canvas.toDataURL('image/jpeg', 0.93)
  if (dataUrl.length > 5_500_000) {
    dataUrl = canvas.toDataURL('image/jpeg', 0.9)
  }

  const rawTitle = (file.name || '').replace(/\.[^.]+$/, '').trim()
  const title = rawTitle && rawTitle !== 'image' ? rawTitle : '自由创作画布'
  return { title, width, height, dataUrl }
}

function firstImageFromTransfer(dt: DataTransfer | null): File | null {
  if (!dt) return null
  if (dt.items && dt.items.length > 0) {
    for (const item of Array.from(dt.items)) {
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const f = item.getAsFile()
        if (f) return f
      }
    }
  }
  if (dt.files && dt.files.length > 0) {
    for (const f of Array.from(dt.files)) {
      if (f.type.startsWith('image/')) return f
    }
  }
  return null
}

export function VfxStartScreen(props: {
  busy: boolean
  error: string | null
  onPickPhoto: (file: File) => void
  onStartTutorial: () => void
}) {
  const [dragging, setDragging] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const dragDepthRef = useRef(0)

  const handleFile = useCallback(
    (file: File | null) => {
      if (!file || props.busy) return
      props.onPickPhoto(file)
    },
    [props],
  )

  // 启动屏全局支持 ⌘V 直接粘贴剪贴板图片开画
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const file = firstImageFromTransfer(e.clipboardData)
      if (!file) return
      e.preventDefault()
      handleFile(file)
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [handleFile])

  return (
    <div
      className={`vfx-start-screen ${dragging ? 'is-dragging' : ''}`}
      onDragEnter={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        dragDepthRef.current += 1
        setDragging(true)
      }}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
      }}
      onDragLeave={() => {
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
        if (dragDepthRef.current === 0) setDragging(false)
      }}
      onDrop={(e) => {
        e.preventDefault()
        dragDepthRef.current = 0
        setDragging(false)
        handleFile(firstImageFromTransfer(e.dataTransfer))
      }}
    >
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0] ?? null
          e.target.value = ''
          handleFile(f)
        }}
      />

      {/* 极简暗房顶栏 */}
      <header className="vfx-start-header">
        <div className="vfx-start-brand">
          <Sparkles size={15} className="vfx-icon-amber" />
          <span>Eurika · CG 合成创作台</span>
        </div>
        <button
          type="button"
          className="vfx-start-head-btn"
          disabled={props.busy}
          onClick={props.onStartTutorial}
        >
          <BookOpen size={14} />
          <span>漫展半合成分步教程</span>
        </button>
      </header>

      {/* 居中主舞台：核心拖图开画卡 + 下方分步交互教程卡 */}
      <main className="vfx-start-main">
        <div className="vfx-start-wrap">
          <div
            className="vfx-start-dropzone"
            role="button"
            tabIndex={0}
            aria-label="拖入或选择一张本地照片开始创作"
            onClick={() => {
              if (!props.busy) fileRef.current?.click()
            }}
            onKeyDown={(e) => {
              if ((e.key === 'Enter' || e.key === ' ') && !props.busy) {
                e.preventDefault()
                fileRef.current?.click()
              }
            }}
          >
            <div className="vfx-start-icon-ring">
              <ImagePlus size={26} />
            </div>
            <h1 className="vfx-start-title">
              {props.busy ? '正在准备画布与 3D 空间…' : '拖入一张照片开始创作'}
            </h1>
            <p className="vfx-start-sub">
              支持任意比例 JPG / PNG / WebP，也可以直接 <strong>⌘V</strong> 粘贴截图。
              进来后可直接一句话整图精修、用套索框选局部生成，或切进 3D 空间搭粗模定透视。
            </p>

            <div className="vfx-start-actions">
              <button
                type="button"
                className="btn btn-primary vfx-start-primary"
                disabled={props.busy}
                onClick={(e) => {
                  e.stopPropagation()
                  fileRef.current?.click()
                }}
              >
                <Upload size={14.5} />
                <span>选择本地照片</span>
              </button>
            </div>

            <div className="vfx-start-caps">
              <span><Layers size={13} /> 2D 非破坏分层</span>
              <span><Box size={13} /> 3D 空间透视与虚化</span>
              <span><Sparkles size={13} /> 实机 NB3 蒙版重绘</span>
            </div>
          </div>

          {props.error && (
            <div className="vfx-start-error" role="alert">
              {props.error}
            </div>
          )}

          {/* 教程入口：按需进入，一步步交互式引导完成一次完整半合成创作 */}
          <section className="vfx-start-tutorial-card" aria-label="分步交互教程">
            <img
              src="/cg-demo-assets/base-plate.jpg"
              alt="漫展半合成教程示例"
              className="vfx-start-tutorial-thumb"
            />
            <div className="vfx-start-tutorial-body">
              <div className="vfx-start-tutorial-meta">
                <span className="vfx-start-tutorial-badge">分步交互教程 · 5 步</span>
                <span className="vfx-start-tutorial-hint">新手推荐 · 约 2 分钟</span>
              </div>
              <h2 className="vfx-start-tutorial-title">漫展场照半合成实战引导</h2>
              <p className="vfx-start-tutorial-desc">
                用预置场照与 3D 粗模，跟着实时步骤卡片走完「3D 定透视 → 参考图灯箱 → NB3 局部生成拆层 → 3D 物理虚焦前景」完整闭环。
              </p>
            </div>
            <button
              type="button"
              className="vfx-start-tutorial-btn"
              disabled={props.busy}
              onClick={props.onStartTutorial}
            >
              <span>开始教程</span>
              <ArrowRight size={14} />
            </button>
          </section>
        </div>
      </main>

      <div className="vfx-start-drag-veil" aria-hidden="true">
        <div className="vfx-start-drag-pill">
          <Upload size={18} />
          <span>松手导入照片，立即进入创作台</span>
        </div>
      </div>
    </div>
  )
}
