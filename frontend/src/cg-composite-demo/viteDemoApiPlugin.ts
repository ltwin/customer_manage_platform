import { createTripoBridge } from './tripoBridge.ts'
import { visionBridge } from './camera/visionBridge.ts'
import { assistantProxy, editorService } from './agent/devServer.ts'
import { projectStarter } from './starter.ts'
import crypto from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'
import type { Connect, Plugin } from 'vite'
import { applyDemoSceneOps, makeBlankSceneDoc, makeInitialSceneDoc } from './demoSceneData.ts'
import { createRunningHubDemoBridge } from './runninghubLiveBridge.ts'
import { DEMO_DOC_ID, DEMO_SCENE_ID } from './demoIds.ts'

/**
 * 纯内存本地 Demo 中间件（仅 dev 模式生效，严格只处理演示图像文档 `doc_cg_composite_demo`
 * 与演示 3D 空间文档 `doc_cg_composite_scene` 及 `/__cg-demo/*`）。
 * 让真实 `ImageEditor` 与真实 `SceneEditor` 在免登录/不触碰后端数据库的情况下 100% 完整运行。
 */

export { DEMO_DOC_ID, DEMO_SCENE_ID }
export const DEMO_BASE_REV_ID = 'crev_cg_demo_base'

type AnyObj = Record<string, any>

interface RevisionRecord {
  revision: string
  title: string
  created_at: string
  changed_units: string[]
  annotated_units: string[]
  removed_units: string[]
  unit_revs: Record<string, string>
  image: AnyObj
}

function readBodyBuffer(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

async function readJson(req: IncomingMessage): Promise<AnyObj> {
  const buf = await readBodyBuffer(req)
  if (!buf.length) return {}
  return JSON.parse(buf.toString('utf8')) as AnyObj
}

function sendJson(res: ServerResponse, status: number, body: unknown) {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(body))
}

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T
}

function makeInitialDoc(opts: {
  docId?: string
  title?: string
  width?: number
  height?: number
  plateRevId?: string
} = {}): { doc: AnyObj; revisions: RevisionRecord[] } {
  const now = new Date().toISOString()
  const width = Math.max(64, Math.round(opts.width ?? 1200))
  const height = Math.max(64, Math.round(opts.height ?? 800))
  const plateRevId = opts.plateRevId ?? DEMO_BASE_REV_ID
  const docId = opts.docId ?? DEMO_DOC_ID
  const image: AnyObj = {
    schema_version: 1,
    canvas: {
      width,
      height,
      ppi: 72,
      color_space: 'srgb',
      bit_depth: 8,
    },
    source_origin: {
      initial_content_revision_id: plateRevId,
      source_width: width,
      source_height: height,
      source_ppi: 72,
    },
    layers: [],
  }
  const unit_revs: Record<string, string> = { canvas: '1', layers: '1' }
  const doc: AnyObj = {
    id: docId,
    title: opts.title ?? '漫展半合成 · 暗顶场照',
    type_key: 'layered_image',
    content_revision_id: `crev_cg_demo_doc_${Date.now()}`,
    revision: '1',
    unit_revs,
    trashed_at: null,
    created_at: now,
    updated_at: now,
    image,
  }
  const revisions: RevisionRecord[] = [
    {
      revision: '1',
      title: '初始化图像文档',
      created_at: now,
      changed_units: ['*'],
      annotated_units: [],
      removed_units: [],
      unit_revs: clone(unit_revs),
      image: clone(image),
    },
  ]
  return { doc, revisions }
}

function applyOperations(state: AnyObj, ops: AnyObj[], nextRev: string, unitRevs: Record<string, string>) {
  const changed = new Set<string>()
  const removed = new Set<string>()
  const next = clone(state)
  const find = (id: string) => next.layers.find((l: AnyObj) => l.id === id)

  const applyPlacements = (placements?: AnyObj[]) => {
    if (!placements) return
    for (const p of placements) {
      const target = find(p.id)
      if (!target || target.locked_all || target.locked_position) continue
      target.parent_id = p.parent_id ?? null
      target.order = p.order
      changed.add(`layer:${target.id}`)
    }
    if (placements.length) changed.add('layers')
  }

  for (const op of ops) {
    if (op.op === 'reparent_layers') {
      applyPlacements(op.layers)
    } else if (op.op === 'add_layers') {
      for (const layer of op.layers ?? []) {
        if (!find(layer.id)) {
          next.layers.push(clone(layer))
        }
        changed.add(`layer:${layer.id}`)
        changed.add(`layer:${layer.id}:pixels`)
        if (layer.mask) changed.add(`layer:${layer.id}:mask`)
      }
      applyPlacements(op.placements)
      changed.add('layers')
    } else if (op.op === 'update_layers') {
      for (const patch of op.layers ?? []) {
        const target = find(patch.id)
        if (!target) continue
        for (const [k, v] of Object.entries(patch)) {
          if (k === 'id' || v === undefined) continue
          if (k === 'mask_properties' && target.mask && typeof v === 'object' && v !== null) {
            target.mask = { ...target.mask, ...(v as AnyObj) }
            changed.add(`layer:${target.id}:mask`)
          } else {
            target[k] = clone(v)
          }
        }
        changed.add(`layer:${target.id}`)
      }
    } else if (op.op === 'duplicate_layers') {
      for (const spec of op.layers ?? []) {
        const src = find(spec.source_id)
        if (!src) continue
        const dup = clone(src)
        dup.id = spec.id
        dup.parent_id = spec.parent_id ?? null
        dup.order = spec.order
        dup.name = `${src.name} 副本`
        next.layers.push(dup)
        changed.add(`layer:${dup.id}`)
        changed.add(`layer:${dup.id}:pixels`)
        if (dup.mask) changed.add(`layer:${dup.id}:mask`)
      }
      applyPlacements(op.placements)
      changed.add('layers')
    } else if (op.op === 'remove_layers') {
      const drop = new Set<string>(op.ids ?? [])
      next.layers = next.layers.filter((l: AnyObj) => !drop.has(l.id))
      for (const id of drop) {
        removed.add(`layer:${id}`)
        removed.add(`layer:${id}:pixels`)
        removed.add(`layer:${id}:mask`)
        delete unitRevs[`layer:${id}`]
        delete unitRevs[`layer:${id}:pixels`]
        delete unitRevs[`layer:${id}:mask`]
      }
      applyPlacements(op.placements)
      changed.add('layers')
    } else if (op.op === 'merge_layers') {
      const drop = new Set<string>(op.ids ?? [])
      next.layers = next.layers.filter((l: AnyObj) => !drop.has(l.id))
      for (const id of drop) {
        removed.add(`layer:${id}`)
        removed.add(`layer:${id}:pixels`)
        removed.add(`layer:${id}:mask`)
      }
      if (op.layer) {
        next.layers.push(clone(op.layer))
        changed.add(`layer:${op.layer.id}`)
        changed.add(`layer:${op.layer.id}:pixels`)
      }
      changed.add('layers')
    } else if (op.op === 'set_layer_pixels') {
      const target = find(op.id)
      if (target) {
        target.manifest_root_id = op.manifest_root_id
        if (op.pixel_bounds) target.pixel_bounds = clone(op.pixel_bounds)
        if (op.transform_source) target.transform_source = clone(op.transform_source)
        else delete target.transform_source
        changed.add(`layer:${target.id}`)
        changed.add(`layer:${target.id}:pixels`)
      }
    } else if (op.op === 'set_mask_pixels') {
      const target = find(op.id)
      if (target) {
        if (!target.mask) {
          target.mask = { manifest_root_id: op.manifest_root_id, enabled: true, inverted: false, density: 1, feather: 0 }
        } else {
          target.mask.manifest_root_id = op.manifest_root_id
        }
        changed.add(`layer:${target.id}`)
        changed.add(`layer:${target.id}:mask`)
      }
    } else if (op.op === 'set_layer_mask') {
      const target = find(op.id)
      if (target) {
        target.mask = op.mask ? clone(op.mask) : undefined
        changed.add(`layer:${target.id}`)
        changed.add(`layer:${target.id}:mask`)
      }
    } else if (op.op === 'resize_canvas') {
      if (op.canvas) next.canvas = clone(op.canvas)
      const sx = op.shift_x ?? 0
      const sy = op.shift_y ?? 0
      if (sx || sy) {
        for (const l of next.layers) {
          if (l.kind === 'pixel') {
            l.offset_x = (l.offset_x ?? 0) + sx
            l.offset_y = (l.offset_y ?? 0) + sy
            changed.add(`layer:${l.id}`)
          }
        }
      }
      changed.add('canvas')
    }
  }

  for (const u of changed) {
    unitRevs[u] = nextRev
  }
  return {
    nextState: next,
    changed_units: [...changed],
    removed_units: [...removed],
  }
}

export function cgCompositeDemoApi(editor?: ReturnType<typeof editorService>): Plugin {
  let state = makeInitialDoc()
  let sceneState = makeInitialSceneDoc()
  // worktree 目录位于 <repoRoot>/.worktrees/<name>/frontend，向上找含 .env 的主仓库根
  const repoRoot = path.resolve(process.cwd(), '../../..')
  const vision = visionBridge(path.resolve(import.meta.dirname, 'camera/PhotoVision.swift'))
  const nb3Bridge = createRunningHubDemoBridge({ repoRoot })
  const tripo = createTripoBridge(repoRoot)
  const service = editor ?? editorService(repoRoot)
  const assistant = assistantProxy(service.connect, () => state.doc.id)
  const tilesByKey = new Map<string, string>() // hash:format:wxh -> tile_id
  const tileBytes = new Map<string, Buffer>()  // tile_id -> raw wire bytes
  const pendingTileUploads = new Map<string, { key: string; tileId: string; bytes?: Buffer }>()
  const manifests = new Map<string, AnyObj>()
  const genericUploads = new Map<string, AnyObj>()
  const genericUploadBytes = new Map<string, Buffer>()
  const customPlates = new Map<string, { bytes: Buffer; mime: string }>()
  let lastExportFile: { bytes: Buffer; mime: string; name: string } | null = null
  let seqCounter = 1
  let plateCounter = 1

  const resetAll = () => {
    state = makeInitialDoc()
    sceneState = makeInitialSceneDoc()
  }

  const handler: Connect.NextHandleFunction = async (req, res, next) => {
    const rawUrl = req.url ?? ''
    const urlObj = new URL(rawUrl, 'http://localhost')
    const pathname = urlObj.pathname
    const method = (req.method ?? 'GET').toUpperCase()

    try {
      if (await assistant(req, res, pathname)) return
      if (await vision.handle(req, res, pathname)) return
      if (await tripo(req, res, pathname, method)) return
      if (pathname === '/__cg-demo/subject/plan') return sendJson(res, 410, { error: '请通过画布创作助手调整主体' })
      // 0. 真实 RunningHub NB3 / Nano Banana / GPT-2.6 本地调用桥
      if (await nb3Bridge.handleRequest(req, res, pathname, method)) {
        return
      }

      // 1. 重置或加载自定义底图（支持拖入任意照片自由创作 & 切入漫展分步教程）
      if (pathname === '/__cg-demo/align-starter' && method === 'POST') {
        const { sceneId, area } = await readJson(req)
        const scene = sceneState.doc.scene
        const block = scene.objects.find((o: AnyObj) => o.id === 'sobj_CgFreeStarterBlock01')
        if (!block || sceneId !== sceneState.doc.id || sceneState.doc.revision !== '1' ||
            !area || ![area.x, area.y, area.width, area.height].every(Number.isFinite)) {
          return sendJson(res, 409, { error: '场景已改变' })
        }
        const {width,height}=state.doc.image.canvas
        const fit=projectStarter(area,width,height)
        block.transform.position=fit.position
        block.primitive.params=fit.params
        sceneState.revisions[0].scene=clone(scene)
        return sendJson(res, 200, {ok:true})
      }
      if (pathname === '/__cg-demo/reset' && method === 'POST') {
        resetAll()
        return sendJson(res, 200, { ok: true, revision: state.doc.revision })
      }
      if (pathname === '/__cg-demo/load-plate' && method === 'POST') {
        const body = await readJson(req)
        const stamp = `${++plateCounter}_${Date.now()}`
        const docId = `${DEMO_DOC_ID}_${stamp}`
        const sceneId = `${DEMO_SCENE_ID}_${stamp}`
        if (body.mode === 'tutorial') {
          state = makeInitialDoc({ docId })
          sceneState = makeInitialSceneDoc()
          sceneState.doc.id = sceneId
          return sendJson(res, 200, {
            ok: true,
            mode: 'tutorial',
            docId,
            sceneId,
            plateUrl: '/cg-demo-assets/base-plate.jpg',
            width: 1200,
            height: 800,
            revision: state.doc.revision,
          })
        }
        const dataUrl = typeof body.dataUrl === 'string' ? body.dataUrl : ''
        const m = /^data:(image\/(?:png|jpeg|jpg|webp));base64,(.+)$/i.exec(dataUrl)
        if (!m) {
          return sendJson(res, 400, { error: '请提供 PNG / JPEG / WebP 图片数据' })
        }
        const mime = m[1]!.toLowerCase().replace('jpg', 'jpeg')
        const bytes = Buffer.from(m[2]!, 'base64')
        const width = Math.max(64, Math.min(4096, Math.round(Number(body.width) || 1200)))
        const height = Math.max(64, Math.min(4096, Math.round(Number(body.height) || 800)))
        const title =
          typeof body.title === 'string' && body.title.trim()
            ? body.title.trim().slice(0, 60)
            : '自由创作画布'
        const plateRevId = `crev_cg_user_plate_${stamp}`
        // 仅保留最近 6 张自定义底图防止内存堆积
        if (customPlates.size >= 6) {
          const oldest = customPlates.keys().next().value
          if (oldest) customPlates.delete(oldest)
        }
        customPlates.set(plateRevId, { bytes, mime })
        state = makeInitialDoc({ docId, title, width, height, plateRevId })
        sceneState = makeBlankSceneDoc(width, height, `${title} · 3D 空间`)
        sceneState.doc.id = sceneId
        return sendJson(res, 200, {
          ok: true,
          mode: 'free',
          docId,
          sceneId,
          plateUrl: `/__cg-demo/plate/${encodeURIComponent(plateRevId)}`,
          width,
          height,
          title,
          revision: state.doc.revision,
        })
      }
      if (pathname.startsWith('/__cg-demo/plate/') && method === 'GET') {
        const revId = decodeURIComponent(pathname.slice('/__cg-demo/plate/'.length))
        const plate = customPlates.get(revId)
        if (!plate) {
          res.statusCode = 404
          res.end()
          return
        }
        res.statusCode = 200
        res.setHeader('Content-Type', plate.mime)
        res.setHeader('Cache-Control', 'no-store')
        res.end(plate.bytes)
        return
      }

      // 2. 分块直传 PUT 与读取 GET（供主线程与 Web Worker TileWorkerPool 同时访问）
      if (pathname.startsWith('/__cg-demo/tile-upload/') && method === 'PUT') {
        const uploadId = decodeURIComponent(pathname.slice('/__cg-demo/tile-upload/'.length))
        const entry = pendingTileUploads.get(uploadId)
        const bytes = await readBodyBuffer(req)
        if (entry) entry.bytes = bytes
        res.statusCode = 200
        res.end()
        return
      }
      if (pathname.startsWith('/__cg-demo/tiles/') && method === 'GET') {
        const tileId = decodeURIComponent(pathname.slice('/__cg-demo/tiles/'.length))
        const bytes = tileBytes.get(tileId)
        if (!bytes) {
          res.statusCode = 404
          res.end()
          return
        }
        res.statusCode = 200
        res.setHeader('Content-Type', 'application/octet-stream')
        res.setHeader('Cache-Control', 'public, max-age=3600')
        res.end(bytes)
        return
      }

      // 3. 通用上传 PUT（供预览图与导出图暂存）与最近导出下载
      if (pathname.startsWith('/__cg-demo/gen-upload/') && method === 'PUT') {
        const uploadId = decodeURIComponent(pathname.slice('/__cg-demo/gen-upload/'.length))
        const bytes = await readBodyBuffer(req)
        genericUploadBytes.set(uploadId, bytes)
        res.statusCode = 200
        res.end()
        return
      }
      if (pathname === '/__cg-demo/last-export' && method === 'GET') {
        if (!lastExportFile) {
          res.statusCode = 404
          res.end()
          return
        }
        res.statusCode = 200
        res.setHeader('Content-Type', lastExportFile.mime)
        res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(lastExportFile.name)}"`)
        res.end(lastExportFile.bytes)
        return
      }

      // 4. 仅拦截演示图像/3D场景文档及配套 tile/manifest/upload API，绝不干扰正常业务请求
      const activeDocId = String(state.doc.id || DEMO_DOC_ID)
      const activeSceneId = String(sceneState.doc.id || DEMO_SCENE_ID)
      const docPrefix = pathname.startsWith(`/api/v1/creative/documents/${activeDocId}`)
        ? `/api/v1/creative/documents/${activeDocId}`
        : pathname.startsWith(`/api/v1/creative/documents/${DEMO_DOC_ID}`)
          ? `/api/v1/creative/documents/${DEMO_DOC_ID}`
          : null
      const scenePrefix = pathname.startsWith(`/api/v1/creative/documents/${activeSceneId}`)
        ? `/api/v1/creative/documents/${activeSceneId}`
        : pathname.startsWith(`/api/v1/creative/documents/${DEMO_SCENE_ID}`)
          ? `/api/v1/creative/documents/${DEMO_SCENE_ID}`
          : null
      const isDemoDocRoute = Boolean(docPrefix)
      const isDemoSceneRoute = Boolean(scenePrefix)
      const isTileOrManifestRoute =
        pathname.startsWith('/api/v1/creative/image-tiles/') ||
        pathname.startsWith('/api/v1/creative/image-manifests')
      const isMediaTicketRoute = pathname === '/api/v1/creative/media-access-tickets'
      const isUploadsRoute = pathname.startsWith('/api/v1/creative/uploads')
      const isMeRoute = pathname === '/api/v1/me'
      const isDemoAuthHeader = req.headers.authorization === 'Bearer cg_demo_token'

      if (isMeRoute && method === 'GET' && isDemoAuthHeader) {
        return sendJson(res, 200, {
          id: 'acct_cg_demo',
          email: 'studio@eurika.local',
          display_name: '暗房合成演示',
          role: 'owner',
          created_at: state.doc.created_at,
        })
      }

      // 演示账号下资产库/场景作业空响应，防止 SceneEditor 侧栏或底部面板触发后端 401
      if (isDemoAuthHeader && pathname === '/api/v1/creative/assets' && method === 'GET') {
        return sendJson(res, 200, { items: [], next_cursor: null })
      }
      if (isDemoAuthHeader && pathname === '/api/v1/creative/scene-jobs/claim' && method === 'POST') {
        return sendJson(res, 200, { job: null })
      }

      if (isDemoSceneRoute && scenePrefix) {
        const sub = pathname.slice(scenePrefix.length)
        if ((sub === '' || sub === '/') && method === 'GET') {
          return sendJson(res, 200, clone(sceneState.doc))
        }
        if (sub === '/scene-jobs' && method === 'GET') {
          return sendJson(res, 200, { items: [] })
        }
        if (sub === '/commands' && method === 'POST') {
          const body = await readJson(req)
          const payload = body.payload ?? {}
          const ops: AnyObj[] = payload.operations ?? []
          const nextRev = String(Number(sceneState.doc.revision) + 1)
          const applied = applyDemoSceneOps(sceneState.doc, ops, nextRev, sceneState.revisions)
          sceneState.doc = applied.nextDoc
          sceneState.revisions.unshift({
            revision: nextRev,
            title: payload.title || ops.map((o) => o.op).join(', ') || `3D 编辑 #${nextRev}`,
            created_at: sceneState.doc.updated_at,
            changed_units: applied.changed_units,
            annotated_units: [],
            removed_units: applied.removed_units,
            unit_revs: clone(sceneState.doc.unit_revs),
            scene: clone(sceneState.doc.scene),
          })
          return sendJson(res, 200, {
            revision: nextRev,
            changed_units: applied.changed_units,
            annotated_units: [],
            removed_units: applied.removed_units,
            reset_required: false,
          })
        }
        if (sub === '/revisions' && method === 'GET') {
          return sendJson(res, 200, {
            items: sceneState.revisions.map((r) => ({
              revision: r.revision,
              actor_kind: 'account',
              run_id: null,
              restored_from: null,
              changed_units: r.changed_units,
              annotated_units: r.annotated_units,
              removed_units: r.removed_units,
              title: r.title,
              created_at: r.created_at,
            })),
            next_cursor: null,
          })
        }
        if (sub.startsWith('/revisions/') && method === 'GET') {
          const rev = decodeURIComponent(sub.slice('/revisions/'.length))
          const rec = sceneState.revisions.find((r) => r.revision === rev) ?? sceneState.revisions[0]!
          return sendJson(res, 200, {
            revision: rec.revision,
            title: rec.title,
            actor_kind: 'account',
            run_id: null,
            restored_from: null,
            changed_units: rec.changed_units,
            annotated_units: rec.annotated_units,
            removed_units: rec.removed_units,
            unit_revs: clone(rec.unit_revs),
            created_at: rec.created_at,
            view: { scene: clone(rec.scene), models: {}, images: {}, hdris: {} },
          })
        }
        if (sub === '/restore' && method === 'POST') {
          const body = await readJson(req)
          const targetRev = String(body.payload?.revision ?? '1')
          const rec = sceneState.revisions.find((r) => r.revision === targetRev) ?? sceneState.revisions[0]!
          const nextRev = String(Number(sceneState.doc.revision) + 1)
          const now = new Date().toISOString()
          sceneState.doc.revision = nextRev
          sceneState.doc.scene = clone(rec.scene)
          sceneState.doc.unit_revs = clone(rec.unit_revs)
          sceneState.doc.updated_at = now
          return sendJson(res, 200, {
            revision: nextRev,
            changed_units: ['*'],
            annotated_units: [],
            removed_units: [],
            reset_required: true,
          })
        }
      }

      if (isMediaTicketRoute && method === 'POST') {
        const body = await readJson(req)
        if (body.content_revision_id === DEMO_BASE_REV_ID) {
          return sendJson(res, 200, {
            url: '/cg-demo-assets/base-plate.jpg',
            expires_at: new Date(Date.now() + 3600_000).toISOString(),
            mime: 'image/jpeg',
            byte_size: 116088,
          })
        }
        if (typeof body.content_revision_id === 'string' && customPlates.has(body.content_revision_id)) {
          const plate = customPlates.get(body.content_revision_id)!
          return sendJson(res, 200, {
            url: `/__cg-demo/plate/${encodeURIComponent(body.content_revision_id)}`,
            expires_at: new Date(Date.now() + 3600_000).toISOString(),
            mime: plate.mime,
            byte_size: plate.bytes.length,
          })
        }
        return next()
      }

      if (isDemoDocRoute && docPrefix) {
        const sub = pathname.slice(docPrefix.length)
        if ((sub === '' || sub === '/') && method === 'GET') {
          return sendJson(res, 200, clone(state.doc))
        }
        if (sub === '/image-jobs' && method === 'GET') {
          // watchEditorJobs 每次聚焦都读取一次快照。NB3 候选由独立的 /__cg-demo/nb3/jobs 跟踪。
          return sendJson(res, 200, { jobs: [] })
        }
        if (sub === '/image-jobs/claim' && method === 'POST') {
          return sendJson(res, 200, { job: null })
        }
        if (sub === '/image-import' && method === 'POST') {
          res.statusCode = 404
          res.end()
          return
        }
        if (sub === '/commands' && method === 'POST') {
          const body = await readJson(req)
          const payload = body.payload ?? {}
          const ops: AnyObj[] = payload.operations ?? []
          const nextRev = String(Number(state.doc.revision) + 1)
          const unitRevs = clone(state.doc.unit_revs)
          const applied = applyOperations(state.doc.image, ops, nextRev, unitRevs)
          const now = new Date().toISOString()
          state.doc.revision = nextRev
          state.doc.unit_revs = unitRevs
          state.doc.image = applied.nextState
          state.doc.updated_at = now
          state.revisions.unshift({
            revision: nextRev,
            title: payload.title || ops.map((o) => o.op).join(', ') || `编辑 #${nextRev}`,
            created_at: now,
            changed_units: applied.changed_units,
            annotated_units: [],
            removed_units: applied.removed_units,
            unit_revs: clone(unitRevs),
            image: clone(applied.nextState),
          })
          return sendJson(res, 200, {
            revision: nextRev,
            changed_units: applied.changed_units,
            annotated_units: [],
            removed_units: applied.removed_units,
            reset_required: false,
          })
        }
        if (sub === '/revisions' && method === 'GET') {
          return sendJson(res, 200, {
            items: state.revisions.map((r) => ({
              revision: r.revision,
              actor_kind: 'account',
              run_id: null,
              restored_from: null,
              changed_units: r.changed_units,
              annotated_units: r.annotated_units,
              removed_units: r.removed_units,
              title: r.title,
              created_at: r.created_at,
            })),
            next_cursor: null,
          })
        }
        if (sub.startsWith('/revisions/') && method === 'GET') {
          const rev = decodeURIComponent(sub.slice('/revisions/'.length))
          const rec = state.revisions.find((r) => r.revision === rev) ?? state.revisions[0]!
          return sendJson(res, 200, {
            revision: rec.revision,
            title: rec.title,
            actor_kind: 'account',
            run_id: null,
            restored_from: null,
            changed_units: rec.changed_units,
            annotated_units: rec.annotated_units,
            removed_units: rec.removed_units,
            unit_revs: clone(rec.unit_revs),
            created_at: rec.created_at,
            view: { layered_image: clone(rec.image) },
          })
        }
        if (sub === '/restore' && method === 'POST') {
          const body = await readJson(req)
          const targetRev = String(body.payload?.revision ?? '1')
          const rec = state.revisions.find((r) => r.revision === targetRev) ?? state.revisions[0]!
          const nextRev = String(Number(state.doc.revision) + 1)
          const now = new Date().toISOString()
          const nextUnits: Record<string, string> = { canvas: nextRev, layers: nextRev }
          for (const l of rec.image.layers ?? []) {
            nextUnits[`layer:${l.id}`] = nextRev
            nextUnits[`layer:${l.id}:pixels`] = nextRev
            if (l.mask) nextUnits[`layer:${l.id}:mask`] = nextRev
          }
          state.doc.revision = nextRev
          state.doc.unit_revs = nextUnits
          state.doc.image = clone(rec.image)
          state.doc.updated_at = now
          state.revisions.unshift({
            revision: nextRev,
            title: `恢复至第 ${targetRev} 版`,
            created_at: now,
            changed_units: ['*'],
            annotated_units: [],
            removed_units: [],
            unit_revs: clone(nextUnits),
            image: clone(rec.image),
          })
          return sendJson(res, 200, {
            revision: nextRev,
            changed_units: ['*'],
            annotated_units: [],
            removed_units: [],
            reset_required: true,
          })
        }
        if (sub === '/image-preview' && method === 'POST') {
          return sendJson(res, 200, {
            applied: true,
            current_rendered_revision: state.doc.revision,
          })
        }
        if (sub === '/image-inputs' && method === 'POST') {
          return sendJson(res, 200, {
            input_id: `inp_${crypto.randomUUID().slice(0, 12)}`,
            expires_at: new Date(Date.now() + 3600_000).toISOString(),
          })
        }
        if (sub === '/image-protections' && method === 'POST') {
          return sendJson(res, 200, {
            seq: String(++seqCounter),
            revision: state.doc.revision,
          })
        }
        if (sub === '/image-exports' && method === 'POST') {
          const body = await readJson(req)
          const uploadId = body.payload?.upload_id
          const upMeta = genericUploads.get(uploadId)
          const bytes = genericUploadBytes.get(uploadId)
          if (bytes) {
            lastExportFile = {
              bytes,
              mime: upMeta?.mime ?? 'image/png',
              name: upMeta?.file_name ?? '漫展半合成-成片.png',
            }
          }
          return sendJson(res, 200, {
            node_id: `node_export_${Date.now()}`,
            change_id: `chg_${Date.now()}`,
            content_revision_id: `crev_export_${Date.now()}`,
            data_revision: state.doc.revision,
          })
        }
      }

      // 5. 分块查重、上传、结算、读票据与 Manifest（仅在演示账号调用时拦截）
      const isDemoAuth = req.headers.authorization === 'Bearer cg_demo_token'
      if (isDemoAuth && isTileOrManifestRoute) {
        if (pathname === '/api/v1/creative/image-tiles/lookup' && method === 'POST') {
          const body = await readJson(req)
          const items = (body.items ?? []).map((it: AnyObj) => {
            const key = `${it.tile_hash}:${it.pixel_format}:${it.width}x${it.height}`
            const existing = tilesByKey.get(key)
            return existing ? { status: 'ready', tile_id: existing } : { status: 'missing' }
          })
          return sendJson(res, 200, { items, source_formats: [] })
        }
        if (pathname === '/api/v1/creative/image-tiles/uploads' && method === 'POST') {
          const body = await readJson(req)
          const reqItems: AnyObj[] = body.payload?.items ?? []
          const origin = `http://${req.headers.host || 'localhost:5178'}`
          const items = reqItems.map((it) => {
            const key = `${it.tile_hash}:${it.pixel_format}:${it.width}x${it.height}`
            const existing = tilesByKey.get(key)
            if (existing) return { status: 'ready', tile_id: existing }
            const upload_id = `tup_${crypto.randomUUID().slice(0, 12)}`
            const tileId = `tile_${crypto.randomUUID().slice(0, 16)}`
            pendingTileUploads.set(upload_id, { key, tileId })
            return {
              status: 'uploading',
              upload_id,
              part: {
                part_number: 1,
                url: `${origin}/__cg-demo/tile-upload/${encodeURIComponent(upload_id)}`,
                method: 'PUT',
                headers: {},
                expires_at: new Date(Date.now() + 3600_000).toISOString(),
              },
            }
          })
          return sendJson(res, 200, { items })
        }
        if (pathname === '/api/v1/creative/image-tiles/uploads/complete' && method === 'POST') {
          const body = await readJson(req)
          const ids: string[] = body.payload?.upload_ids ?? []
          const items = ids.map((uid) => {
            const entry = pendingTileUploads.get(uid)
            if (entry && entry.bytes) {
              tilesByKey.set(entry.key, entry.tileId)
              tileBytes.set(entry.tileId, entry.bytes)
              pendingTileUploads.delete(uid)
              return { status: 'ready', tile_id: entry.tileId }
            }
            const fallbackId = entry?.tileId ?? `tile_${uid}`
            return { status: 'ready', tile_id: fallbackId }
          })
          return sendJson(res, 200, { items })
        }
        if (pathname === '/api/v1/creative/image-tiles/read-tickets' && method === 'POST') {
          const body = await readJson(req)
          const origin = `http://${req.headers.host || 'localhost:5178'}`
          const items = (body.tile_ids ?? []).map((tile_id: string) => ({
            tile_id,
            url: `${origin}/__cg-demo/tiles/${encodeURIComponent(tile_id)}`,
            expires_at: new Date(Date.now() + 3600_000).toISOString(),
          }))
          return sendJson(res, 200, { items })
        }
        if (pathname === '/api/v1/creative/image-manifests' && method === 'POST') {
          const body = await readJson(req)
          const manifest_id = `m2_${crypto.randomBytes(16).toString('hex')}`
          let baseSlots: AnyObj[] = []
          if (body.base_manifest_id && manifests.has(body.base_manifest_id)) {
            baseSlots = clone(manifests.get(body.base_manifest_id)!.tiles ?? [])
          }
          const byCoord = new Map<string, AnyObj>()
          for (const s of baseSlots) byCoord.set(`${s.tx},${s.ty}`, s)
          for (const r of body.remove ?? []) byCoord.delete(`${r.tx},${r.ty}`)
          for (const p of body.put ?? []) byCoord.set(`${p.tx},${p.ty}`, p)
          const mergedTiles = [...byCoord.values()].sort((a, b) => (a.ty !== b.ty ? a.ty - b.ty : a.tx - b.tx))
          manifests.set(manifest_id, {
            tile_edge: body.tile_edge ?? 512,
            pixel_format: body.pixel_format ?? 'rgba8',
            bounds: body.bounds,
            tiles: mergedTiles,
          })
          return sendJson(res, 200, { manifest_id })
        }
        if (pathname === '/api/v1/creative/image-manifests/batch-get' && method === 'POST') {
          const body = await readJson(req)
          const out: Record<string, AnyObj> = {}
          for (const id of body.manifest_ids ?? []) {
            if (manifests.has(id)) out[id] = clone(manifests.get(id)!)
          }
          return sendJson(res, 200, { manifests: out })
        }
      }

      // 6. 演示账号的预览/导出通用上传会话
      if (isDemoAuth && isUploadsRoute) {
        const origin = `http://${req.headers.host || 'localhost:5178'}`
        if (pathname === '/api/v1/creative/uploads' && method === 'POST') {
          const body = await readJson(req)
          const p = body.payload ?? {}
          const id = `up_${crypto.randomUUID().slice(0, 12)}`
          const session = {
            id,
            state: 'uploading',
            revision: '1',
            part_count: 1,
            part_size: Math.max(1024 * 1024, p.size ?? 1024 * 1024),
            file_name: p.file_name ?? 'export.png',
            mime: p.mime ?? 'image/png',
          }
          genericUploads.set(id, session)
          return sendJson(res, 200, session)
        }
        const mGet = pathname.match(/^\/api\/v1\/creative\/uploads\/([^/]+)$/)
        if (mGet && method === 'GET') {
          const id = decodeURIComponent(mGet[1]!)
          const s = genericUploads.get(id)
          if (s) return sendJson(res, 200, s)
        }
        const mParts = pathname.match(/^\/api\/v1\/creative\/uploads\/([^/]+)\/part-authorizations$/)
        if (mParts && method === 'POST') {
          const id = decodeURIComponent(mParts[1]!)
          return sendJson(res, 200, {
            parts: [
              {
                part_number: 1,
                url: `${origin}/__cg-demo/gen-upload/${encodeURIComponent(id)}`,
                method: 'PUT',
                headers: {},
                expires_at: new Date(Date.now() + 3600_000).toISOString(),
              },
            ],
          })
        }
        const mComp = pathname.match(/^\/api\/v1\/creative\/uploads\/([^/]+)\/complete$/)
        if (mComp && method === 'POST') {
          const id = decodeURIComponent(mComp[1]!)
          const s = genericUploads.get(id)
          if (s) {
            s.state = 'ready'
            s.revision = '2'
            return sendJson(res, 200, s)
          }
        }
      }

      next()
    } catch (err) {
      sendJson(res, 500, {
        error: { code: 'demo_internal', message: err instanceof Error ? err.message : '演示接口异常' },
      })
    }
  }

  return {
    name: 'cg-composite-demo-api',
    configureServer(server) {
      server.httpServer?.once('close', service.dispose)
      server.httpServer?.once('close', vision.dispose)
      server.middlewares.use(handler)
    },
  }
}
