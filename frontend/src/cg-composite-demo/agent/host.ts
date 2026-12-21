import { Vision, compareShots, type VisualSource } from './vision.ts'
import { createContext, useContext, useLayoutEffect } from 'react'
import { bool, choice, keys, reason, string, type Args } from './args.ts'

export type View = '2d' | '3d'
export type Call = { id: string; run: string; step: string; batch: string; tool: string; args: Args }
export type Receipt = { result: Args; preview?: string; share?: 'once' } | { error: string }
export type Prompt = {
  title: string
  detail?: string
  images?: { src: string; label: string }[]
  options: string[]
  freeText?: boolean
  paid?: boolean
  localEdit?: boolean
}
export type Permit = { call: Call; prompt: Prompt; answer: (value?: string) => void }
export type Mode = 'ask' | 'auto' | 'read'
export type Session = {
  host: EditorHost
  check: () => void
  confirm: (prompt: Prompt) => Promise<string>
  beforeWrite: () => Promise<void>
  signal: AbortSignal
  run: string
}
export type Kit = {
  ready: () => boolean
  version: string
  // Stable during candidate progress, changes on document edits.
  editVersion?: string
  label: string
  title?: (alias: string) => string | undefined
  scope: () => string
  describe: () => Args
  execute: (tool: string, args: Args, session: Session) => Promise<Args>
  sources?: string[]
  previewStamp?: (source: string, target?: string) => string | undefined
  picture: (source: string, target?: string, signal?: AbortSignal) => Promise<HTMLCanvasElement>
  receivedGuide?: (mask: HTMLCanvasElement) => boolean
  addFiles?: (files: File[]) => Promise<void>
}
type Answer = (call: Call, prompt: Prompt, signal: AbortSignal) => Promise<string>
const pause = () => new Promise((resolve) => setTimeout(resolve, 35))
export async function until<T>(fn: () => T | undefined, signal: AbortSignal, ms = 15000): Promise<T> {
  const end = Date.now() + ms
  do {
    signal.throwIfAborted()
    const value = fn()
    if (value !== undefined) return value
    await pause()
  } while (Date.now() < end)
  throw Error('工作台尚未确认完成，请重新读取当前状态，勿重复执行')
}

const descriptions: Record<string, string> = {
  place_image: '置入本机素材',
  switch_view: '切换工作视图',
  select_region: '调整选区',
  edit_layer: '调整图层',
  set_layer_link: '设置图层联动',
  prepare_layer: '准备图层',
  bind_reference: '更改设定图关联',
  make_candidate: '制作调光候选',
  review_candidate: '处理当前候选',
  match_camera: '调整相机与地面',
  extract_subjects: '检查并批量提取主体',
  paint_proxy_mask: '调整模型受光范围',
  add_element: '从素材提取图像元素',
  add_geometry: '搭建场景物件',
  edit_object: '调整物件',
  set_render_engine: '切换场景与合成渲染器',
  edit_light: '调整场景灯光',
  fit_volume: '拟合投影体积',
  set_proxy_view: '准备本机建模视图',
  generate_proxy: '生成视图或模型',
  resume_proxy: '恢复模型查询',
  apply_proxy: '采用模型代理',
  repair_proxy: '修正局部几何',
  add_proxy_part: '叠加基本体代理',
  adjust_proxy: '调整几何代理',
  set_shadow: '修改主体投影',
  set_normals: '修改受光法线',
  edit_light_group: '编辑灯组',
  inspect_lighting: '检查灯光贡献',
  paint_light_mask: '绘制局部补光保护',
  set_light: '关联灯光',
  set_receiver: '调整接影范围',
  set_gain: '调整主体补光',
  render_layers: '渲染并将通道回传到 2D',
  prepare_nb3_normal: '准备云端法线',
  export_artwork: '下载当前成片',
  apply_normal: '采用法线候选',
  send_structure: '回传物件结构与选区',
}
const scopeImages: Record<string, string> = {
  canvas: '2D 画布',
  update: '2D 成片 · 左原稿 / 右更新预览',
  selection: '选区内的像素',
  subject: '图像主体',
  proxy: '主体与模型轮廓差异',
  plate: '当前镜头的原始底图',
  alignment: '模型与可见主体匹配',
  influence: '手绘受光范围',
  shape: '模型表面法线',
  base: '贴图大结构',
  detail: '贴图相对细节',
  fused: '最终受光法线',
  ownership: '主体分区',
  depth: '机位深度',
  proof: '合成、匹配、补光与投影对照',
  proxy_features: '当前代理形体与原片对照',
  proxy_angles: '模型前侧后视图',
  proxy_views: '建模视图',
  reference: '设定图',
  candidate: '当前候选',
  composite: '场景合成',
  shadow: '阴影通道',
  lighting: '补光通道',
  indirect: '间接光通道',
  reflection: '反射通道',
}
export function preview(canvas: HTMLCanvasElement) {
  const out = document.createElement('canvas')
  const ratio = Math.min(1, 1024 / Math.max(canvas.width, canvas.height))
  out.width = Math.max(1, Math.round(canvas.width * ratio))
  out.height = Math.max(1, Math.round(canvas.height * ratio))
  const c = out.getContext('2d')!
  c.fillStyle = '#292d34'
  c.fillRect(0, 0, out.width, out.height)
  c.drawImage(canvas, 0, 0, out.width, out.height)
  return out.toDataURL('image/jpeg', 0.91)
}

class Skipped extends Error {}

type Note = { text: string; kind: 'done' | 'skipped' | 'error' }

function actionNote(call: Call, receipt: Receipt, kit?: Kit): Note | undefined {
  if ('error' in receipt) return { kind: 'error', text: receipt.error }
  const r = receipt.result
  if (r.status === 'skipped') return { kind: 'skipped', text: '已跳过，保留现状' }
  if (call.tool === 'ask_artist') return { kind: 'done', text: '已答复 · ' + r.answer }
  if (call.tool === 'view_artwork') {
    if (r.reused) return { kind: 'done', text: '本轮已有同一画面，未重复附图' }
    return { kind: 'done', text: '已读取 · ' + r.label }
  }
  if (!Object.hasOwn(descriptions, call.tool)) return
  let text = ''
  switch (call.tool) {
    case 'set_render_engine':
      text = '已切换至' + (r.engine === 'realtime_gi' ? '实时 GI' : '工作台')
      break
    case 'place_image':
      text = '已置入图层「' + r.name + '」'
      break
    case 'render_layers':
      text =
        r.passes === 'linked'
          ? '已原位同步 ' +
            (Array.isArray(r.layers) ? r.layers.length : 0) +
            ' 层' +
            (Array.isArray(r.retained) && r.retained.length ? ' · 保留 ' + r.retained.length + ' 层' : '') +
            (Array.isArray(r.hiddenRetained) && r.hiddenRetained.length
              ? '（隐藏 ' + r.hiddenRetained.length + ' 层）'
              : '')
          : '已向 2D 回传 ' + (Array.isArray(r.layers) ? r.layers.length + ' 个图层' : '图层')
      break
    case 'make_candidate':
      text = '候选已就绪，等待采用'
      break
    case 'review_candidate':
      text = r.discarded ? '已放弃候选' : '已采用为独立图层'
      break
    case 'bind_reference':
      text = r.linked ? '已关联 ' + r.reference + ' → ' + r.target + ' · ' + r.viewName : '已解除关联'
      break
    case 'export_artwork':
      text = '已请求下载 PNG'
      break
    case 'send_structure':
      text =
        '已回传结构、深度' +
        (r.lighting ? '和光影' : '') +
        (r.keptSelection ? ' · 已保留原选区' : ' · 已按轮廓选区')
      break
    case 'generate_proxy':
    case 'resume_proxy':
      text = '模型代理 · ' + r.status
      break
    case 'apply_proxy':
      text = '采用模型 · 轮廓重合 ' + r.overlap + '%'
      break
    case 'prepare_nb3_normal':
      text = '法线已就绪，等待采用'
      break
    case 'apply_normal':
      text = '已采用主体法线'
      break
    case 'repair_proxy':
      text =
        '部件 ' +
        call.args.part +
        ' · ' +
        ({ trim: '已隐藏局部面', restore: '已恢复隐藏面', split: '已拆出新部件' }[String(call.args.action)] ??
          '已修形')
      break
    case 'extract_subjects':
      text = '已分别添加 ' + (Array.isArray(r.subjects) ? r.subjects.length : 0) + ' 个主体'
      break
    case 'add_element':
      text = '已添加「' + (kit?.title?.(String(r.subject)) ?? r.subject) + '」'
      break
    case 'add_geometry':
      text = Array.isArray(r.created)
        ? (call.args.kind === 'studio' ? '影棚' : '场景') + ' · 新增 ' + r.created.length + ' 个物件'
        : '已添加物件'
      break
    case 'switch_view':
      text = r.view === '3d' ? '已切到 3D 场景' : '已切回 2D 图层'
      break
    default:
      text = r.updated === false ? '已是当前设置' : kit ? detail(kit, call, true) : ''
  }
  if (!text) return
  if (r.workspaceChanged) text += ' · 已保留手动修改，后续需重新核对'
  return { kind: 'done', text }
}

function detail(kit: Kit, call: Call, receipt = false) {
  const a = call.args
  if (call.tool === 'switch_view')
    return a.view === '3d' ? '进入 3D 合成，沿用当前画面。' : '返回 2D，保留原图层。'
  if (call.tool === 'prepare_layer') {
    const label = (
      {
        paint: '新建绘画层',
        clip: '新建剪贴绘画层',
        copy: '复制并栅格化，保留原渲染版本',
        rasterize: '原地栅格化，切断场景关联。之后更新场景将跳过此层。',
        reissue: '渲染到新图层' + (a.hide_original ? '，隐藏原层' : '，保留原层显示状态'),
      } as Record<string, string>
    )[String(a.action)]
    return '「' + (kit.title?.(String(a.target)) ?? a.target) + '」 · ' + label
  }
  if (call.tool === 'set_layer_link') {
    const mode = a.mode === 'live' ? '动态关联' : '冻结'
    return '「' + (kit.title?.(String(a.target)) ?? a.target) + '」 · ' + mode
  }
  if (call.tool === 'set_render_engine')
    return (
      (a.engine === 'realtime_gi'
        ? '实时 GI · 透视预览 16 次采样，正式回传 64 次'
        : '工作台 · 直接光与材质') + '。已有图层暂不改变。'
    )
  if (call.tool === 'render_layers' && a.passes === 'linked') {
    if (a.target !== undefined)
      return '仅更新「' + (kit.title?.(String(a.target)) ?? a.target) + '」一次，保留隐藏或冻结状态。'
    return (
      (a.include_hidden ? '更新全部动态关联层，保持隐藏状态。' : '只更新可见动态关联层。') +
      '保留手修、冻结和独立层。'
    )
  }
  if (call.tool === 'render_layers')
    return (
      (a.channel
        ? '仅更新「' +
          (kit.title?.(String(a.channel)) ?? a.channel) +
          '」' +
          (a.subject ? '在「' + (kit.title?.(String(a.subject)) ?? a.subject) + '」上的' : '')
        : '保留旧版，回传') +
      (a.passes === 'shadows' ? '阴影' : a.passes === 'lights' ? '补光' : '场景的可见通道') +
      '。'
    )
  if (call.tool === 'select_region' && a.shape === 'protect')
    return '保护当前选区和已有保护区，仅允许修改其余画面。'
  if (call.tool === 'make_candidate')
    return (a.area === 'selection' ? '选区内' : '全画面') + ' · 只在本机改变光色，保留候选供比较。'
  if (call.tool === 'review_candidate')
    return a.action === 'insert'
      ? '将旧版候选作为新图层置入当前画布，不隐藏已有图层。'
      : a.action === 'apply'
        ? '将正在预览的候选写入独立图层，保留原图。'
        : '结束预览并放弃当前候选，保持原图不变。'
  const values: Record<string, string> = {
    lighting: '附带场景光影',
    keep_selection: '保留原选区',
    part: '部件',
    partCast: '部件投影',
    partShade: '部件受光结构',
    partBlock: '部件遮挡',
    grounded: '贴合支撑面',
    meshDepth: '网格深度',
    normals: '模型结构',
    fusion: '受光方式',
    spatial: '使用模型位置',
    detail: '贴图细节',
    detailScale: '分离尺度',
    fixed: '固定点',
    removePin: '移除控制点',
    pinIndex: '控制点编号',
    fringe: '补边投影',
    transmission: '边缘透光',
    realign: '重置并匹配',
    pin: '控制点',
    flipX: '翻转 X',
    flipY: '翻转 Y',
    occlusion: '自身遮光',
    radius: '半径',
    softness: '柔边',
    lights: '灯具',
    isolated: '仅看补光',
    action: '操作',
    name: '名称',
    intensity: '强度',
    color: '颜色',
    azimuth: '方位',
    elevation: '仰角',
    roll: '横滚',
    focal: '焦距',
    gain: '补光',
    depth: '厚度',
    roundness: '圆润',
    visible: '入镜',
    cast: '投影',
    receive: '接影',
    block: '遮挡',
    lit: '受光',
    opacity: '不透明度',
    reference: '素材',
    light: '灯光',
    subject: '主体',
    target: '目标',
    kind: '类型',
    placement: '放置',
    shape: '选区',
    source: '来源',
    operation: '方式',
    mode: '投影',
    intent: '用途',
    view: '视角',
    position: '位置',
    rotation: '旋转',
    size: '尺寸',
    scale: '缩放',
    estimate: '估计初值',
    pitch: '俯仰',
    yaw: '水平转角',
    altitude: '机高',
    height: '实物高度',
    camera_depth: '相机深度',
    fit: '尺寸',
    owner: '所属主体',
    receiver: '接影面',
    weight: '权重',
    enabled: '整体启用',
  }
  const labels: Record<string, string> = {
    auto: '自适应',
    photo: '贴图优先',
    model: '模型结构',
    manual: '自定结构',
    reset: '擦除范围',
    create: '新建',
    assign: '编组',
    update: '调整',
    remove: '移出',
    dissolve: '解散',
    protect: '保护',
    restore: '恢复',
    free: '独立摆放',
    relight: '原位补光',
    block: '原位遮挡',
    layer: '图层',
    reference: '参考图',
    flat: '平面',
    map: '法线贴图',
    silhouette: '轮廓估算',
    volume: '拟合体积',
    mesh: '模型代理',
    linked: '手工代理',
    card: '透明平面',
    off: '关',
    selection: '选区',
    point: '点选',
    portrait: '人像',
    rectangle: '矩形',
    polygon: '多边形',
    ellipse: '椭圆',
    clear: '清除',
    add: '加选',
    subtract: '减选',
    replace: '替换',
    ground: '地面',
    wall: '墙面',
    pillar: '立柱',
    box: '方块',
    stairs: '台阶',
    sphere: '球体',
    cylinder: '圆柱',
    studio: '影棚',
    directional: '方向光',
    area: '面光',
    spot: '聚光灯',
    contain: '适应画布',
    cover: '覆盖画布',
    native: '原尺寸',
  }
  function describe(key: string, value: unknown) {
    if (typeof value === 'boolean') return value ? '开' : '关'
    if (typeof value === 'number') {
      if (key === 'opacity') return Math.round(value * 100) + '%'
      if (['roll', 'yaw', 'pitch', 'elevation', 'azimuth'].includes(key)) return value + '°'
      if (key === 'focal') return value + ' mm'
      if (['height', 'camera_depth', 'altitude'].includes(key)) return value + ' m'
    }
    if (
      typeof value === 'string' &&
      ['reference', 'subject', 'target', 'receiver', 'owner', 'light'].includes(key)
    ) {
      const title = kit.title?.(value)
      if (title) return receipt ? title : title + ' (' + value + ')'
    }
    if (typeof value === 'string' && key !== 'name' && Object.hasOwn(labels, value))
      return key === 'kind' && value === 'point' ? '点光源' : labels[value]
    return String(value)
  }
  if (call.tool === 'edit_layer') values.visible = '显示'
  const parts = Object.entries(a)
    .filter(([k]) => Object.hasOwn(values, k))
    .map(([k, v]) =>
      receipt && ['target', 'subject', 'light', 'receiver'].includes(k)
        ? describe(k, v)
        : values[k] + ' ' + describe(k, v),
    )
  if (receipt) return parts.slice(0, 4).join(' · ')
  return [kit.label, ...parts].join(' · ')
}

// One per Shot. React publishes adapters only after a commit, so a tool never
// writes through a render that React subsequently abandoned.
export class EditorHost {
  readonly vision = new Vision()
  private sources() {
    if (!this.active) return []
    const sources =
      this.active.sources ?? (this.view === '2d' ? ['canvas'] : ['plate', 'composite', 'shadow', 'lighting'])
    return this.view === '3d' && this.image?.sources?.includes('reference')
      ? [...sources, 'reference']
      : sources
  }
  private stamp = ({ source, target }: VisualSource) => {
    const owner = source === 'reference' ? this.image : this.active
    if (!owner || !this.sources().includes(source)) return
    if (owner.previewStamp) return owner.previewStamp(source, target)
    return owner.version
  }
  // Local state sync before every model call, including after built-in
  // Skills which do not enter the editor command queue themselves.
  private previewSources() {
    return this.vision.getEnabled() ? this.sources() : []
  }
  context(run: string, available: string[] = []): Receipt {
    const sources = this.previewSources()
    return {
      result: {
        view: this.view,
        access: this.mode,
        sources,
        grants: this.vision.forTurn(run, available, this.stamp),
      },
    }
  }
  private slots = new Map<View, Kit>()
  private names = new Map<string, string>()
  private counts = new Map<string, number>()
  private tokens = new WeakMap<object, number>()
  private serial = 0
  private sequence = 0
  private editSequence = 0
  private lastEdit = ''
  private fingerprint = ''
  private subscribers = new Set<() => void>()
  private receipts = new Map<string, Promise<Receipt>>()
  private notes = new Map<string, Note>()
  getNote = (id: string) => this.notes.get(id)
  private label = ''
  private view: View = '2d'
  private trustedRun?: string
  private baselines = new Map<string, string>()
  private batch?: { run: string; id: string; base: string; latest: string }
  private rejected = new Set<string>()
  mode: Mode = 'ask'
  getLabel = () => this.label
  subscribe = (listener: () => void) => {
    this.subscribers.add(listener)
    return () => {
      this.subscribers.delete(listener)
    }
  }
  open: (draft?: string) => void = () => {}
  ask: Answer = async () => {
    throw Error('工作台已关闭')
  }
  id(prefix: string, nativeID: string) {
    if (nativeID === 'free') return 'free'
    const key = prefix + ':' + nativeID
    let name = this.names.get(key)
    if (!name) {
      const num = (this.counts.get(prefix) ?? 0) + 1
      this.counts.set(prefix, num)
      name = prefix + num
      this.names.set(key, name)
    }
    return name
  }
  token(o?: object | null) {
    if (!o) return 0
    const previous = this.tokens.get(o)
    if (previous) return previous
    this.tokens.set(o, ++this.serial)
    return this.serial
  }
  publish(view: View, kit?: Kit) {
    if (kit) this.slots.set(view, kit)
    else this.slots.delete(view)
    this.view = this.slots.has('3d') ? '3d' : '2d'
    const active = this.slots.get(this.view)
    const edit = JSON.stringify([
      this.view,
      ...(['2d', '3d'] as const).map((view) => {
        const editor = this.slots.get(view)
        return editor?.editVersion ?? editor?.version
      }),
    ])
    if (edit !== this.lastEdit) {
      this.editSequence++
      this.lastEdit = edit
    }
    const key = JSON.stringify([this.view, this.slots.get('2d')?.version, this.slots.get('3d')?.version])
    if (key !== this.fingerprint) {
      this.fingerprint = key
      this.sequence++
    }
    const label = active?.label ?? '正在读取作品'
    if (label !== this.label) {
      this.label = label
      for (const fn of this.subscribers) fn()
    }
  }
  get version() {
    return 'v' + this.sequence
  }
  get active() {
    return this.slots.get(this.view)
  }
  get image() {
    return this.slots.get('2d')
  }
  get scene() {
    return this.slots.get('3d')
  }
  scope = () => this.active?.scope() ?? '工作台载入中'
  setMode(mode: Mode) {
    this.mode = mode
    this.trustedRun = undefined
  }
  execute(call: Call, signal: AbortSignal, validate: () => Promise<boolean>) {
    if (call.tool === '__cg_context') {
      const ids = call.args.available
      return Promise.resolve(
        this.context(
          call.run,
          Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [],
        ),
      )
    }
    const existing = this.receipts.get(call.step)
    if (existing) return existing
    const receipt = this.dispatch(call, signal, validate)
      .catch(
        (e): Receipt =>
          e instanceof Skipped
            ? { result: { status: 'skipped', reason: e.message, version: this.version } }
            : { error: reason(e).slice(0, 500) },
      )
      .then((result) => {
        const note = actionNote(call, result, this.active)
        if (note) {
          this.notes.set(call.step, note)
          for (const fn of this.subscribers) fn()
        }
        return result
      })
    this.receipts.set(call.step, receipt)
    return receipt
  }
  delivered(call: Call, receipt: Receipt, accepted = true) {
    if ('preview' in receipt && receipt.preview) {
      if (!accepted) this.vision.remove(call.id)
      this.receipts.set(call.step, Promise.resolve({ error: '预览回执已处理，不重复上传' }))
    }
  }
  private async dispatch(
    call: Call,
    signal: AbortSignal,
    validate: () => Promise<boolean>,
  ): Promise<Receipt> {
    const { tool, args: a, run } = call
    const kit = await until(() => (this.active?.ready() ? this.active : undefined), signal)
    const version = this.version
    const check = () => {
      signal.throwIfAborted()
      if (this.version !== version || this.active?.ready() !== true)
        throw Error('作品、目标或选区已改变，未覆盖新稿。请重新读取并核对意图。')
    }
    const verify = async () => {
      if (!(await validate())) throw Error('操作已停止')
      check()
    }
    if (tool === 'read_workspace') {
      keys(a, 'observation')
      const observation = a.observation === undefined ? undefined : string(a, 'observation', 300)
      const state = kit.describe()
      this.baselines.set(run, version)
      return {
        result: {
          view: this.view,
          version,
          access: this.mode,
          ...state,
          visionEnabled: this.vision.getEnabled(),
          previewSources: this.previewSources(),
          viewed: this.vision.describe(run, this.stamp, observation),
        },
      }
    }
    // A later grant for other local operations cannot revive a skipped edit.
    const tag = JSON.stringify([
      run,
      tool,
      tool === 'view_artwork' ? [a.source, a.target] : (a.target ?? a.subject ?? a.source ?? a.question),
      a.reference,
      a.light,
      a.receiver,
      a.channel,
      a.lights,
    ])
    if (this.rejected.has(tag)) throw new Skipped('本轮已拒绝该项，请跳过')
    const confirm: Answer = async (current, prompt, abort) => {
      const answer = await this.ask(current, prompt, abort)
      if (!answer) {
        this.rejected.add(tag)
        throw new Skipped('创作者已跳过这一步。不要重复提议或换工具执行。')
      }
      if (current.tool === 'ask_artist') {
        // The artist may have added a missing asset while answering. A reply
        // isn't a write. Invalidate the old snapshot before any later edit.
        abort.throwIfAborted()
        if (!(await validate())) throw Error('操作已停止')
        if (version !== this.version) this.baselines.delete(run)
      } else await verify()
      return answer
    }
    const ask = (prompt: Prompt) => confirm(call, prompt, signal)
    if (tool === 'ask_artist') {
      keys(a, 'question', 'options')
      const options = a.options
      if (
        !Array.isArray(options) ||
        options.length < 1 ||
        options.length > 5 ||
        !options.every((x) => typeof x === 'string' && x.trim() && x.length <= 100)
      )
        throw Error('请提供 1 到 5 个简短选项')
      const answer = await ask({ title: string(a, 'question', 420), options, freeText: true })
      return {
        result: {
          answer,
          version: this.version,
          ...(version !== this.version ? { workspaceChanged: true, next: 'read_workspace' } : {}),
        },
      }
    }
    if (tool === 'view_artwork') {
      keys(a, 'source', 'target', 'reason', 'compare_previous')
      const checkAccess = this.vision.guard()
      const compare = a.compare_previous !== undefined && bool(a, 'compare_previous')
      string(a, 'reason', 400)
      const source = choice(a, 'source', Object.keys(scopeImages))
      const target = a.target === undefined ? undefined : string(a, 'target')
      if (
        target &&
        ['canvas', 'selection', 'update', 'plate', 'composite', 'shadow', 'indirect', 'reflection'].includes(
          source,
        )
      )
        throw Error('该范围不接收 target。需要单件图像时请用 reference 或 subject，不要扩大共享范围。')
      const owner = source === 'reference' ? this.image : kit
      const stamp = this.stamp({ source, target })
      if (!owner || stamp === undefined) {
        const next =
          this.view === '2d'
            ? '2D 当前成片用 canvas。仅需检查真实 3D 机位时，先用 switch_view 进入 3D 并重新读取工作区。'
            : '3D 机位用 composite。请核对预览类型与主体编号。'
        throw Error('当前视图不能提供 ' + source + '。' + next + '可用范围为 ' + this.sources().join('、'))
      }
      const scope = { source, target }
      if (this.vision.hasPending(run, scope, stamp, compare))
        return { result: { ...scope, version, reused: true } }
      const last = this.vision.last(run, scope)
      const cached = last?.stamp === stamp
      const pixels = cached ? last.pixels : preview(await owner.picture(source, target, signal))
      const before = compare && source !== 'update' ? this.vision.previous(run, scope, pixels) : undefined
      const data = before ? await compareShots(before.pixels, pixels) : pixels
      signal.throwIfAborted()
      checkAccess()
      if (this.stamp(scope) !== stamp) throw Error('读取期间画面已变化，请在编辑完成后回看当前版本。')
      const label = scopeImages[source] + (target ? ' · ' + (owner.title?.(target) ?? target) : '')
      this.vision.queue({
        ...scope,
        version,
        stamp,
        pixels,
        preview: data,
        id: call.id,
        step: call.step,
        run,
        label,
      })
      return {
        result: {
          ...scope,
          version,
          label,
          cached,
          previousVersion: before?.version,
          comparison: before
            ? '左侧为上次画面，右侧为当前画面'
            : compare
              ? '无不同的上次画面，仅附当前版本'
              : undefined,
        },
        preview: data,
        share: 'once',
      }
    }
    if (!Object.hasOwn(descriptions, tool)) throw Error('未注册的操作')
    // Only the verified siblings of one model response may share their
    // initial revision. A manual edit revokes it, even if the selection stays.
    const sibling =
      !!call.batch &&
      this.batch?.run === run &&
      this.batch.id === call.batch &&
      this.batch.base === a.version &&
      this.batch.latest === version
    if (this.baselines.get(run) !== version || (!sibling && a.version !== version))
      throw Error('作品版本已变化，先用 read_workspace 核对新版本和选中对象')
    if (this.mode === 'read') throw Error('当前仅分析，不允许修改或生成')
    const beforeWrite = async () => {
      await verify()
      if ((this.mode as Mode) === 'read') throw Error('创作者已切换为仅分析')
    }
    const cloud =
      tool === 'generate_proxy' ||
      tool === 'prepare_nb3_normal' ||
      (tool === 'make_candidate' && a.engine === 'nb3')
    if (tool === 'prepare_layer' && a.action === 'rasterize') {
      await ask({ title: '原地栅格化？', detail: detail(kit, call), options: ['切断关联并栅格化'] })
    } else if (
      !cloud &&
      tool !== 'export_artwork' &&
      tool !== 'apply_normal' &&
      tool !== 'apply_proxy' &&
      tool !== 'extract_subjects' &&
      tool !== 'repair_proxy' &&
      !(tool === 'adjust_proxy' && a.landmarks !== undefined) &&
      this.mode === 'ask' &&
      this.trustedRun !== run
    ) {
      const answer = await ask({
        title: tool === 'bind_reference' && a.remove === true ? '解除设定图关联' : descriptions[tool],
        detail: detail(kit, call),
        options: ['执行这一步', '本轮允许本机编辑'],
        localEdit: true,
      })
      if (answer === '本轮允许本机编辑') this.trustedRun = run
    }
    await beforeWrite()
    const session = { host: this, check, confirm: ask, beforeWrite, signal, run }
    const previousView = this.view
    const beforeJob = this.editSequence
    const waiting = cloud || tool === 'resume_proxy'
    const result = await kit.execute(tool, a, session)
    // Wait for the editor to publish its actual revision. The next tool must
    // never be based on an optimistic string supplied by the model.
    await pause()
    await until(() => (this.active?.ready() ? true : undefined), signal, 60000)
    // A completed job owns its candidate only. Never grant same-batch
    // permission for a manual revision published while it was in flight.
    if (waiting && beforeJob !== this.editSequence) {
      this.baselines.delete(run)
      this.batch = undefined
      this.trustedRun = undefined
      return {
        result: {
          ...result,
          version: this.version,
          view: this.view,
          workspaceChanged: true,
          next: 'read_workspace',
        },
      }
    }
    this.baselines.set(run, this.version)
    this.batch =
      previousView === this.view && !waiting
        ? { run, id: call.batch, base: sibling ? this.batch!.base : version, latest: this.version }
        : undefined
    return { result: { ...result, version: this.version, view: this.view } }
  }
}

export const EditorContext = createContext<EditorHost | null>(null)
export function useEditorKit(view: View, build: (host: EditorHost) => Kit | undefined) {
  const host = useContext(EditorContext)
  useLayoutEffect(() => {
    if (host) host.publish(view, build(host))
  })
  useLayoutEffect(() => () => host?.publish(view), [host, view])
}
