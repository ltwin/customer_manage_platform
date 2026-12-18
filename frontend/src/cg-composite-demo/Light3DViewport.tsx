import { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { Box, Check, RotateCw, Sparkles } from 'lucide-react'
import { loadDemoImage } from './vfxCompositeMath.ts'

export type Light3DPropKind = 'cone-photo' | 'cyber-barrier' | 'hex-pedestal'

export type Light3DCommitPayload = {
  layerName: string
  propName: string
  focalMm: number
  dofBlurPx: number
  rgbaCanvas: HTMLCanvasElement
  depthDataUrl: string
  normalDataUrl: string
}

export type Light3DRefPayload = {
  name: string
  thumbDataUrl: string
}

type Props = {
  width: number
  height: number
  plateSnapshotUrl: string | null
  busy: boolean
  onCancel: () => void
  onSendAsReference: (payload: Light3DRefPayload) => void
  onCommitLayer: (payload: Light3DCommitPayload) => void
}

const PROP_CHOICES: readonly { id: Light3DPropKind; label: string; badge: string }[] = [
  { id: 'cone-photo', label: '蓝白前景反光锥', badge: '虚焦前散景' },
  { id: 'cyber-barrier', label: '赛博警示路障', badge: '真 3D 网格' },
  { id: 'hex-pedestal', label: '六角金属地台', badge: '真 3D 网格' },
]

function buildCyberBarrier(): THREE.Group {
  const g = new THREE.Group()
  const bodyMat = new THREE.MeshStandardMaterial({ color: 0xdce4ee, roughness: 0.34, metalness: 0.45 })
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x22262e, roughness: 0.55, metalness: 0.65 })
  const glowMat = new THREE.MeshStandardMaterial({
    color: 0x4db8ff,
    emissive: 0x2e9dff,
    emissiveIntensity: 1.4,
    roughness: 0.2,
  })

  const base = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.24, 0.72), darkMat)
  base.position.y = 0.12
  g.add(base)

  const leftLeg = new THREE.Mesh(new THREE.BoxGeometry(0.22, 1.15, 0.22), darkMat)
  leftLeg.position.set(-0.76, 0.68, 0)
  const rightLeg = leftLeg.clone()
  rightLeg.position.x = 0.76
  g.add(leftLeg, rightLeg)

  const panel = new THREE.Mesh(new THREE.BoxGeometry(2.05, 0.54, 0.16), bodyMat)
  panel.position.set(0, 0.96, 0)
  g.add(panel)

  const stripe = new THREE.Mesh(new THREE.BoxGeometry(1.92, 0.12, 0.19), glowMat)
  stripe.position.set(0, 0.96, 0)
  g.add(stripe)

  const topCap = new THREE.Mesh(new THREE.BoxGeometry(2.08, 0.08, 0.2), darkMat)
  topCap.position.set(0, 1.26, 0)
  g.add(topCap)
  return g
}

function buildHexPedestal(): THREE.Group {
  const g = new THREE.Group()
  const metalMat = new THREE.MeshStandardMaterial({ color: 0x525864, roughness: 0.32, metalness: 0.82 })
  const bevelMat = new THREE.MeshStandardMaterial({ color: 0x282c34, roughness: 0.45, metalness: 0.7 })
  const seamMat = new THREE.MeshStandardMaterial({
    color: 0x72d6ff,
    emissive: 0x39b6ff,
    emissiveIntensity: 1.2,
    roughness: 0.2,
  })

  const offsets: [number, number, number][] = [
    [0, 0, 0],
    [1.06, 0, 0],
    [-1.06, 0, 0],
    [0.53, 0, 0.92],
    [-0.53, 0, 0.92],
    [0.53, 0, -0.92],
    [-0.53, 0, -0.92],
  ]
  for (const [x, y, z] of offsets) {
    const h = x === 0 && z === 0 ? 0.26 : 0.2
    const hex = new THREE.Mesh(new THREE.CylinderGeometry(0.56, 0.6, h, 6), metalMat)
    hex.position.set(x, y + h / 2, z)
    g.add(hex)
    const rim = new THREE.Mesh(new THREE.CylinderGeometry(0.61, 0.61, 0.04, 6), bevelMat)
    rim.position.set(x, y + 0.02, z)
    g.add(rim)
  }
  const coreRing = new THREE.Mesh(new THREE.CylinderGeometry(0.62, 0.62, 0.04, 6), seamMat)
  coreRing.position.set(0, 0.25, 0)
  g.add(coreRing)
  return g
}

export function Light3DViewport({
  width,
  height,
  plateSnapshotUrl,
  busy,
  onCancel,
  onSendAsReference,
  onCommitLayer,
}: Props) {
  const [propKind, setPropKind] = useState<Light3DPropKind>('cone-photo')
  const [plateOpacity, setPlateOpacity] = useState(72)
  const [focalMm, setFocalMm] = useState(50)
  const [dofBlur, setDofBlur] = useState(5.5)
  const [scale, setScale] = useState(1.0)
  const [rotY, setRotY] = useState(24)
  const [posNorm, setPosNorm] = useState<{ x: number; y: number }>({ x: 0.15, y: 0.8 })
  const [edgeBg, setEdgeBg] = useState<'plate' | 'black' | 'white'>('plate')
  const [shadowOn, setShadowOn] = useState(true)

  const stageRef = useRef<HTMLDivElement>(null)
  const threeHostRef = useRef<HTMLCanvasElement>(null)
  const coneCanvasRef = useRef<HTMLCanvasElement>(null)
  const coneImgRef = useRef<HTMLImageElement | null>(null)
  const threeRef = useRef<{
    renderer: THREE.WebGLRenderer
    scene: THREE.Scene
    camera: THREE.PerspectiveCamera
    root: THREE.Group
    grid: THREE.GridHelper
    propGroup: THREE.Group | null
  } | null>(null)

  const dragRef = useRef<{ pointerId: number; startX: number; startY: number; origX: number; origY: number } | null>(null)

  // 初始化透明背景 Three.js 渲染器
  useEffect(() => {
    const canvas = threeHostRef.current
    if (!canvas) return
    const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, preserveDrawingBuffer: true })
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    renderer.setSize(width, height, false)
    renderer.setClearColor(0x000000, 0)
    renderer.toneMapping = THREE.ACESFilmicToneMapping
    renderer.toneMappingExposure = 1.15

    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(32, width / height, 0.1, 100)
    camera.position.set(0, 2.2, 6.4)
    camera.lookAt(0, 0.5, 0)

    const hemi = new THREE.HemisphereLight(0xdcebff, 0x1a1e28, 1.3)
    const key = new THREE.DirectionalLight(0xeef6ff, 2.2)
    key.position.set(3.5, 6.2, 4.5)
    const rim = new THREE.DirectionalLight(0x52b8ff, 1.4)
    rim.position.set(-4.2, 3.0, -3.5)
    scene.add(hemi, key, rim)

    const grid = new THREE.GridHelper(14, 24, 0x5c9be0, 0x3a3e48)
    grid.position.y = 0
    ;(grid.material as THREE.Material).transparent = true
    ;(grid.material as THREE.Material).opacity = 0.42
    scene.add(grid)

    const root = new THREE.Group()
    scene.add(root)

    threeRef.current = { renderer, scene, camera, root, grid, propGroup: null }

    void loadDemoImage('/cg-demo-assets/fg-cone.png').then((img) => {
      coneImgRef.current = img
      drawConeOverlay()
    })

    return () => {
      renderer.dispose()
      threeRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [width, height])

  // 切换真实 3D 模型网格
  useEffect(() => {
    const ctx = threeRef.current
    if (!ctx) return
    if (ctx.propGroup) {
      ctx.root.remove(ctx.propGroup)
      ctx.propGroup = null
    }
    if (propKind === 'cyber-barrier') {
      const mesh = buildCyberBarrier()
      ctx.root.add(mesh)
      ctx.propGroup = mesh
      setPosNorm({ x: 0.24, y: 0.78 })
    } else if (propKind === 'hex-pedestal') {
      const mesh = buildHexPedestal()
      ctx.root.add(mesh)
      ctx.propGroup = mesh
      setPosNorm({ x: 0.44, y: 0.82 })
      setDofBlur(0.5)
    } else {
      setPosNorm({ x: 0.15, y: 0.8 })
      setDofBlur(5.5)
    }
  }, [propKind])

  const drawConeOverlay = () => {
    const c = coneCanvasRef.current
    const img = coneImgRef.current
    if (!c) return
    const ctx = c.getContext('2d')!
    ctx.clearRect(0, 0, width, height)
    if (propKind !== 'cone-photo' || !img) return

    const drawW = Math.round(256 * scale)
    const drawH = Math.round(drawW * (img.height / img.width))
    const cx = posNorm.x * width
    const cy = posNorm.y * height
    const left = cx - drawW / 2
    const top = cy - drawH / 2

    if (shadowOn) {
      ctx.save()
      ctx.filter = `blur(${Math.max(4, dofBlur + 5)}px)`
      ctx.fillStyle = 'rgba(0, 0, 0, 0.62)'
      ctx.beginPath()
      ctx.ellipse(cx + 8, top + drawH - 14, drawW * 0.46, drawH * 0.075, 0, 0, Math.PI * 2)
      ctx.fill()
      ctx.restore()
    }

    ctx.save()
    if (dofBlur > 0.2) ctx.filter = `blur(${dofBlur.toFixed(1)}px)`
    ctx.drawImage(img, left, top, drawW, drawH)
    ctx.restore()
  }

  // 每当姿态、焦距、位置或底色变动时重绘 Three.js + 写实反光锥
  useEffect(() => {
    const t = threeRef.current
    if (!t) return
    // 35mm 全画幅等效垂直视场角转换
    const fov = 2 * Math.atan(24 / (2 * focalMm)) * (180 / Math.PI)
    t.camera.fov = fov
    t.camera.updateProjectionMatrix()
    t.grid.visible = edgeBg === 'plate'

    if (t.propGroup) {
      const worldX = (posNorm.x - 0.5) * 6.8
      const worldZ = (posNorm.y - 0.65) * 5.2
      t.propGroup.position.set(worldX, 0, worldZ)
      t.propGroup.scale.setScalar(scale)
      t.propGroup.rotation.y = (rotY * Math.PI) / 180
    }
    t.renderer.render(t.scene, t.camera)
    drawConeOverlay()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [propKind, focalMm, dofBlur, scale, rotY, posNorm, edgeBg, shadowOn])

  const capturePasses = (): { rgbaCanvas: HTMLCanvasElement; depthDataUrl: string; normalDataUrl: string } => {
    const out = document.createElement('canvas')
    out.width = width
    out.height = height
    const octx = out.getContext('2d')!

    const depthC = document.createElement('canvas')
    depthC.width = width
    depthC.height = height
    const dctx = depthC.getContext('2d')!

    const normC = document.createElement('canvas')
    normC.width = width
    normC.height = height
    const nctx = normC.getContext('2d')!

    if (propKind === 'cone-photo' && coneCanvasRef.current) {
      octx.drawImage(coneCanvasRef.current, 0, 0)
      // 生成匹配该前景锥位置的深度/法线随行通道预览
      dctx.fillStyle = '#121216'
      dctx.fillRect(0, 0, width, height)
      const tmpD = document.createElement('canvas')
      tmpD.width = width
      tmpD.height = height
      const td = tmpD.getContext('2d')!
      td.drawImage(coneCanvasRef.current, 0, 0)
      td.globalCompositeOperation = 'source-in'
      td.fillStyle = '#f2f2f6'
      td.fillRect(0, 0, width, height)
      dctx.drawImage(tmpD, 0, 0)

      nctx.fillStyle = '#7c82f4'
      nctx.fillRect(0, 0, width, height)
      const tmpN = document.createElement('canvas')
      tmpN.width = width
      tmpN.height = height
      const tn = tmpN.getContext('2d')!
      tn.drawImage(coneCanvasRef.current, 0, 0)
      tn.globalCompositeOperation = 'source-in'
      const grad = tn.createLinearGradient(posNorm.x * width - 120, 0, posNorm.x * width + 120, 0)
      grad.addColorStop(0, '#5ae0d8')
      grad.addColorStop(0.5, '#8c94ff')
      grad.addColorStop(1, '#f384b8')
      tn.fillStyle = grad
      tn.fillRect(0, 0, width, height)
      nctx.drawImage(tmpN, 0, 0)
    } else if (threeRef.current) {
      const t = threeRef.current
      const prevGrid = t.grid.visible
      t.grid.visible = false

      // 1. 透明美感图（含实时浅景深虚化）
      t.renderer.render(t.scene, t.camera)
      octx.save()
      if (dofBlur > 0.2) octx.filter = `blur(${dofBlur.toFixed(1)}px)`
      octx.drawImage(t.renderer.domElement, 0, 0, width, height)
      octx.restore()

      // 2. 真实 Three.js 深度通道（MeshDepthMaterial）
      const depthMat = new THREE.MeshDepthMaterial()
      t.scene.overrideMaterial = depthMat
      t.renderer.setClearColor(0x0c0c10, 1)
      t.renderer.render(t.scene, t.camera)
      dctx.drawImage(t.renderer.domElement, 0, 0, width, height)
      depthMat.dispose()

      // 3. 真实 Three.js 法线通道（MeshNormalMaterial）
      const normMat = new THREE.MeshNormalMaterial()
      t.scene.overrideMaterial = normMat
      t.renderer.setClearColor(0x7c82f4, 1)
      t.renderer.render(t.scene, t.camera)
      nctx.drawImage(t.renderer.domElement, 0, 0, width, height)
      normMat.dispose()

      // 恢复正常渲染
      t.scene.overrideMaterial = null
      t.renderer.setClearColor(0x000000, 0)
      t.grid.visible = prevGrid
      t.renderer.render(t.scene, t.camera)
    }

    return {
      rgbaCanvas: out,
      depthDataUrl: depthC.toDataURL('image/jpeg', 0.82),
      normalDataUrl: normC.toDataURL('image/jpeg', 0.82),
    }
  }

  const handleCommit = () => {
    const label = PROP_CHOICES.find((p) => p.id === propKind)?.label ?? '3D 道具'
    const passes = capturePasses()
    onCommitLayer({
      layerName: `${label}（3D）`,
      propName: label,
      focalMm,
      dofBlurPx: dofBlur,
      ...passes,
    })
  }

  const handleSendRef = () => {
    const label = PROP_CHOICES.find((p) => p.id === propKind)?.label ?? '3D 道具'
    const passes = capturePasses()
    // 合成带暗底缩略图方便在参考栏清晰辨识
    const thumb = document.createElement('canvas')
    thumb.width = 256
    thumb.height = 256
    const tctx = thumb.getContext('2d')!
    tctx.fillStyle = '#14151a'
    tctx.fillRect(0, 0, 256, 256)
    tctx.drawImage(passes.rgbaCanvas, 0, 0, width, height, 0, 42, 256, 170)
    onSendAsReference({
      name: `${label} · 3D参考`,
      thumbDataUrl: thumb.toDataURL('image/png'),
    })
  }

  const fStopLabel =
    dofBlur >= 7 ? 'f/1.4 强虚焦' : dofBlur >= 4 ? 'f/1.8 柔焦' : dofBlur >= 1.5 ? 'f/2.8 轻虚' : 'f/8 清晰'

  return (
    <div className="vfx-3d-overlay" aria-label="轻度 3D 道具视口">
      {/* 顶部清爽控制条 */}
      <div className="vfx-3d-toolbar">
        <div className="vfx-3d-group">
          {PROP_CHOICES.map((p) => (
            <button
              key={p.id}
              type="button"
              className={`vfx-chip-btn ${propKind === p.id ? 'is-active' : ''}`}
              onClick={() => setPropKind(p.id)}
            >
              <Box size={14} />
              <span>{p.label}</span>
            </button>
          ))}
        </div>

        <div className="vfx-3d-group">
          <label className="vfx-slider-inline">
            <span>照片底图</span>
            <input type="range" min={0} max={100} value={plateOpacity} onChange={(e) => setPlateOpacity(Number(e.target.value))} />
            <span className="vfx-mono">{plateOpacity}%</span>
          </label>
          <label className="vfx-slider-inline">
            <span>焦距</span>
            <input type="range" min={24} max={85} step={1} value={focalMm} onChange={(e) => setFocalMm(Number(e.target.value))} />
            <span className="vfx-mono">{focalMm}mm</span>
          </label>
          <label className="vfx-slider-inline">
            <span>景深虚化</span>
            <input type="range" min={0} max={10} step={0.5} value={dofBlur} onChange={(e) => setDofBlur(Number(e.target.value))} />
            <span>{fStopLabel}</span>
          </label>
          <label className="vfx-slider-inline">
            <span>大小</span>
            <input type="range" min={55} max={145} value={Math.round(scale * 100)} onChange={(e) => setScale(Number(e.target.value) / 100)} />
            <span className="vfx-mono">{Math.round(scale * 100)}%</span>
          </label>
          {propKind !== 'cone-photo' && (
            <label className="vfx-slider-inline">
              <RotateCw size={13} />
              <input type="range" min={-180} max={180} value={rotY} onChange={(e) => setRotY(Number(e.target.value))} />
              <span className="vfx-mono">{rotY}°</span>
            </label>
          )}
        </div>
      </div>

      {/* 居中 3:2 3D-叠-2D 舞台 */}
      <div className="vfx-3d-stage-wrap">
        <div
          ref={stageRef}
          className={`vfx-3d-frame is-bg-${edgeBg}`}
          style={{ aspectRatio: `${width} / ${height}` }}
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId)
            dragRef.current = { pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, origX: posNorm.x, origY: posNorm.y }
          }}
          onPointerMove={(e) => {
            const d = dragRef.current
            if (!d || d.pointerId !== e.pointerId || !stageRef.current) return
            const rect = stageRef.current.getBoundingClientRect()
            setPosNorm({
              x: Math.max(0.06, Math.min(0.94, d.origX + (e.clientX - d.startX) / rect.width)),
              y: Math.max(0.18, Math.min(0.92, d.origY + (e.clientY - d.startY) / rect.height)),
            })
          }}
          onPointerUp={() => {
            dragRef.current = null
          }}
        >
          {edgeBg === 'plate' && plateSnapshotUrl && (
            <img
              src={plateSnapshotUrl}
              alt="当前 2D 合成底图"
              draggable={false}
              className="vfx-3d-plate"
              style={{ opacity: plateOpacity / 100 }}
            />
          )}
          <canvas
            ref={threeHostRef}
            width={width}
            height={height}
            className="vfx-3d-canvas"
            style={{
              filter: propKind !== 'cone-photo' && dofBlur > 0.2 ? `blur(${dofBlur.toFixed(1)}px)` : undefined,
            }}
          />
          <canvas ref={coneCanvasRef} width={width} height={height} className="vfx-3d-canvas" />
          <div className="vfx-3d-drag-hint">直接在画面拖动道具对准透视 · 落图后自动保留深度与法线随行通道</div>
        </div>
      </div>

      {/* 底部清爽双通道落图栏 */}
      <div className="vfx-3d-footer">
        <div className="vfx-3d-group">
          <span className="vfx-muted">边缘检查：</span>
          <div className="vfx-seg">
            <button type="button" className={edgeBg === 'plate' ? 'is-active' : ''} onClick={() => setEdgeBg('plate')}>原图</button>
            <button type="button" className={edgeBg === 'black' ? 'is-active' : ''} onClick={() => setEdgeBg('black')}>黑底</button>
            <button type="button" className={edgeBg === 'white' ? 'is-active' : ''} onClick={() => setEdgeBg('white')}>白底</button>
          </div>
          {propKind === 'cone-photo' && (
            <label className="vfx-check-inline">
              <input type="checkbox" checked={shadowOn} onChange={(e) => setShadowOn(e.target.checked)} />
              <span>包含接触阴影</span>
            </label>
          )}
        </div>

        <div className="vfx-3d-group">
          <button type="button" className="btn is-ghost" onClick={onCancel}>返回 2D</button>
          <button type="button" className="btn" disabled={busy} onClick={handleSendRef}>
            <Sparkles size={14} /> 送入 AI 参考栏
          </button>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={handleCommit}>
            <Check size={14} /> {busy ? '正在生成真实图层…' : '放回 2D 图层'}
          </button>
        </div>
      </div>
    </div>
  )
}
