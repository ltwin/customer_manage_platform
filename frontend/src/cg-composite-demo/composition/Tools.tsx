import { EditorContext } from '../agent/host.ts'
import { useContext, useEffect, useRef, type ReactNode } from 'react'
import {
  Box,
  Camera,
  Check,
  ChevronDown,
  Columns2,
  Focus,
  ImagePlus,
  Layers,
  Lightbulb,
  Link2,
  MousePointer2,
  PanelLeft,
  Plus,
  Scan,
  SlidersHorizontal,
  Sun,
  Video,
  WandSparkles,
  X,
} from 'lucide-react'
import type { CompositionTools } from './useComposition.ts'
import { lightLabels } from '../../creative-scene/editing.ts'
import { surfaces } from './commands.ts'
import type { Split, ViewMode } from './renderer.ts'
import './composite.css'
import { UpdateMenu } from './Links.tsx'
import { OutputScope } from './LightControls.tsx'

function Menu({
  id,
  c,
  children,
  title,
  icon,
  right = false,
  split = false,
}: {
  id: string
  c: CompositionTools
  children: ReactNode
  title: string
  icon?: ReactNode
  right?: boolean
  split?: boolean
}) {
  const ref = useRef<HTMLDivElement>(null)
  const open = c.menu === id
  const setMenu = c.setMenu
  useEffect(() => {
    if (!open) return
    const outside = (e: Event) => {
      if (!ref.current?.contains(e.target as Node)) setMenu('')
    }
    window.addEventListener('pointerdown', outside, true)
    return () => window.removeEventListener('pointerdown', outside, true)
  }, [setMenu, open])
  return (
    <div
      ref={ref}
      className={'cx-pop' + (id === 'sync' ? ' lk-toggle' : id === 'engine' ? ' cx-engine' : '')}
    >
      <button aria-expanded={open} aria-label={title} title={title} onClick={() => c.setMenu(open ? '' : id)}>
        {icon}
        {!split && title}
        {id === 'sync' && !!c.summary.changed && (
          <span aria-hidden="true" className="lk-count">
            {c.summary.changed}
          </span>
        )}
        <ChevronDown />
      </button>
      {open && <div className={'cx-dropdown' + (right ? ' at-end' : '')}>{children}</div>}
    </div>
  )
}
export function QuickTools({
  c,
  match,
  canMatch,
}: {
  c: CompositionTools
  match: () => void
  canMatch: boolean
}) {
  const host = useContext(EditorContext)
  const picker = useRef<HTMLInputElement>(null)
  const extractPicker = useRef<HTMLInputElement>(null)
  return (
    <div className="cx-row cx-tools">
      <button onClick={match} disabled={!canMatch}>
        <Camera />
        匹配照片
      </button>
      <i />
      <input
        ref={extractPicker}
        type="file"
        aria-label="选择待提取照片"
        accept="image/png,image/jpeg,image/webp"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (file) void c.openFile(file)
        }}
      />
      <input
        ref={picker}
        type="file"
        aria-label="导入图像元素"
        accept="image/png,image/jpeg,image/webp"
        multiple
        hidden
        onChange={(e) => {
          const files = Array.from(e.target.files ?? [])
          e.target.value = ''
          void c.importImages(files)
        }}
      />
      <button onClick={() => picker.current?.click()} title="可多选 JPG、PNG、WebP，保留原图与透明度">
        <ImagePlus />
        导入元素
      </button>
      <div className="cx-pair cx-extract">
        <button
          disabled={!c.plate}
          onClick={() => c.extract(c.plate, c.link?.selection)}
          title="直接从当前底图或 2D 选区提取"
        >
          <WandSparkles />
          提取元素
        </button>
        <Menu c={c} id="source" title="从画布添加" icon={<span>来源</span>} split>
          <strong>提取主体</strong>
          <button disabled={!c.plate} onClick={() => c.extract(c.plate)}>
            <Scan />
            从当前底图提取
          </button>
          <button
            onClick={() => {
              c.setMenu('')
              extractPicker.current?.click()
            }}
          >
            <WandSparkles />
            从文件提取
          </button>

          {host && (
            <button
              onClick={() => {
                c.end()
                host.open(
                  '请检查底图里的可见主体和遮挡关系。根据创作需要用独立蒙版分开处理，让我先看裁片。暂不生成贴图或模型。',
                )
              }}
            >
              <Scan />
              请助手识别多个主体
            </button>
          )}
          <strong>2D 画布</strong>
          <button disabled={!c.link?.selection} onClick={() => c.extract(c.plate, c.link?.selection, false)}>
            <Scan />
            使用 2D 选区
          </button>
          {c.link?.layers?.map((l) => (
            <div key={l.id} className="cx-source-layer">
              <button
                title="整层置入"
                onClick={() => {
                  c.setMenu('')
                  void c.fromLayer(l.id, l.name)
                }}
              >
                <Layers />
                {l.name}
                {l.visible ? null : ' · 已隐藏'}
              </button>
              <button
                aria-label={'从图层提取 · ' + l.name}
                onClick={() => {
                  c.setMenu('')
                  void c.fromLayer(l.id, l.name, true)
                }}
              >
                提取
              </button>
            </div>
          ))}
          <small>可从已隐藏的图层取材，避免把原图叠加两次。来源更新后可手动刷新。</small>
          <button onClick={() => void c.sampleSubject()}>
            <Sun />
            试用实测法线 · LUNE
          </button>
          <small>程序绘制的瓶子与 NB3 估计法线，已保存在本机。</small>
        </Menu>
      </div>
      <button onClick={c.makeGround}>
        <Plus />
        接影地面
      </button>
      <Menu id="proxy" c={c} title="画代理" icon={<Box />}>
        <strong>在照片上标记</strong>
        {(['wall', 'pillar', 'stairs', 'box', 'ground'] as const).map((k) => (
          <button key={k} onClick={() => c.start(k)}>
            <MousePointer2 />
            {surfaces[k]}
          </button>
        ))}
        <small>底边与高度决定真实几何，可继续变换和编组。</small>
      </Menu>
      <Menu id="lights" c={c} title="灯光" icon={<Lightbulb />}>
        <strong>场景灯光</strong>
        {c.objects
          .filter((o) => o.light)
          .map((o) => (
            <button
              key={o.id}
              onClick={() => {
                c.end()
                c.choose([o.id])
                c.setInspector(true)
              }}
            >
              <Lightbulb />
              {o.name}
            </button>
          ))}
        <button onClick={() => c.start('aim')}>
          <Sun />
          从影子匹配光向
        </button>
        <strong>添加灯光</strong>
        {(['directional', 'point', 'spot', 'area'] as const).map((t) => (
          <button key={t} onClick={() => c.addLight(t)}>
            <Plus />
            {lightLabels[t]}
          </button>
        ))}
      </Menu>
      <button title="向当前场景加入立体背景墙、地面和两盏可编辑的灯" onClick={c.studio}>
        <Columns2 />
        搭建影棚
      </button>
      <button
        className="cx-has-auto"
        aria-pressed={c.inspector}
        onClick={() => c.setInspector(!c.inspector)}
        title="查看所选物件的合成属性"
      >
        <SlidersHorizontal />
        合成属性
      </button>
    </div>
  )
}
export function Output({
  c,
  pending,
  advanced,
}: {
  c: CompositionTools
  pending: boolean
  advanced: ReactNode
}) {
  const chooseScope = c.syncDefault && !c.summary.ready && c.summary.changed > 0
  return (
    <div className="cx-row cx-outputs">
      {c.updates.length > 0 && (
        <Menu c={c} right id="sync" title={'联动 · ' + c.summary.changed} icon={<Link2 />}>
          <UpdateMenu c={c} />
        </Menu>
      )}
      <Menu
        c={c}
        right
        id="engine"
        title={c.scene?.render.engine === 'realtime_gi' ? '实时 GI' : '工作台'}
        icon={<Sun />}
      >
        <strong>渲染引擎</strong>
        {(['workbench', 'realtime_gi'] as const).map((engine) => (
          <button
            key={engine}
            disabled={c.unavailable || c.blocked}
            aria-pressed={c.scene?.render.engine === engine}
            onClick={() => {
              c.setEngine(engine)
              if (engine === 'workbench' && (c.mode === 'reflection' || c.mode === 'indirect'))
                c.inspect('composite')
              c.setMenu('')
            }}
          >
            {engine === 'workbench' ? '工作台' : '实时 GI'}
            {c.scene?.render.engine === engine && <Check />}
          </button>
        ))}
        <small>与场景渲染设置同步。移动时先显示直接光，停下后更新材质与光照。</small>
        {c.scene?.render.engine === 'realtime_gi' && (
          <>
            <strong>检查光照</strong>
            {(['composite', 'indirect', 'reflection'] as const).map((mode) => (
              <button
                key={mode}
                aria-pressed={c.preview && c.mode === mode}
                onClick={() => {
                  c.end()
                  c.inspect(mode)
                  c.setMenu('')
                }}
              >
                {{ composite: '合成', indirect: '间接光', reflection: '反射' }[mode]}
              </button>
            ))}
            <small>透视预览 16 次采样，回传 64 次。间接光与反射按物件分层，单灯补光只更新直接光。</small>
          </>
        )}
      </Menu>
      <Menu c={c} right id="advanced" title="单件与 AI 选项" icon={<PanelLeft />}>
        {advanced}
      </Menu>
      <div className="cx-pair cx-output">
        <button
          disabled={pending || !!c.problem || !c.frame || !c.plate || !!c.panelOpen}
          title={
            c.work
              ? '请先完成视口修形'
              : c.syncDefault
                ? '只更新可见关联层。更新隐藏层请打开「联动」'
                : undefined
          }
          className="cx-primary"
          onClick={() => {
            if (chooseScope) c.setMenu('sync')
            else void c.send()
          }}
        >
          <Layers />
          {c.onlyShadows
            ? '回传阴影'
            : c.onlyLights
              ? c.target
                ? '更新指定补光'
                : '回传补光'
              : c.syncDefault
                ? chooseScope
                  ? c.summary.all
                    ? '选择更新范围'
                    : '查看关联详情'
                  : '更新 2D 图层'
                : '分层回传 2D'}
        </button>
        <Menu c={c} id="output" title="分层输出设置" right split>
          <strong>
            {c.scene?.render.engine === 'realtime_gi' ? '实时 GI · 分离间接光与反射' : '工作台 · 材质光照'}
          </strong>
          {c.engineChanged && <small>引擎已更换，完整回传会重新分层，旧版保留在 2D。</small>}
          <strong>
            画幅　{c.frame?.width} × {c.frame?.height}
          </strong>
          <label className="cx-check">
            <input
              type="checkbox"
              checked={c.onlyShadows}
              onChange={(e) => c.setOutput(e.target.checked ? 'shadows' : 'all')}
            />
            仅回传阴影
          </label>
          <label className="cx-check">
            <input
              type="checkbox"
              checked={c.onlyLights}
              onChange={(e) => c.setOutput(e.target.checked ? 'lights' : 'all')}
            />
            仅回传补光
          </label>
          <strong>光影通道</strong>
          {(
            [
              ['combined', '合并灯光'],
              ['light', '按灯光拆分'],
              ['group', '按灯组拆分'],
              ['object', '按投影物件拆分'],
            ] as [Split, string][]
          ).map(([k, n]) => (
            <button key={k} aria-pressed={c.split === k} onClick={() => c.setSplit(k)}>
              {c.split === k && <Check />}
              {n}
            </button>
          ))}
          {!!c.updates.length &&
            !c.onlyLights &&
            !c.onlyShadows &&
            c.split === (c.doc.split ?? 'combined') && (
              <label className="cx-check">
                <input type="checkbox" checked={c.rebuild} onChange={(e) => c.setRebuild(e.target.checked)} />
                重新分层回传
              </label>
            )}
          {c.syncDefault ? (
            <small>默认只更新可见关联层。包含隐藏层请打开「联动」。新增通道请选「重新分层回传」。</small>
          ) : (
            <>
              <OutputScope c={c} />
              <small>首次回传建立关联。重新分层或指定通道回传会隐藏旧版，可在 2D 撤销。</small>
            </>
          )}
        </Menu>
      </div>
    </div>
  )
}
export function CompositeViews({
  c,
  inCamera,
  toggle,
}: {
  c: CompositionTools
  inCamera: boolean
  toggle: () => void
}) {
  return (
    <div className="cx-row">
      <button
        aria-pressed={!inCamera}
        onClick={toggle}
        title={inCamera ? '自由旋转检查物件和灯光位置' : '返回照片机位'}
      >
        <Video />
        {inCamera ? '自由视角' : '照片机位'}
      </button>
      <div className="cx-segment">
        {(
          [
            ['composite', '合成'],
            ['guides', '代理'],
            ['shadows', '阴影'],
            ['lights', '受光'],
            ['plate', '原片'],
            ...(c.objects.some((o) => c.doc.entries[o.id]?.image)
              ? [
                  ['ownership', '分区'],
                  ['depth', '深度'],
                ]
              : []),
          ] as [ViewMode, string][]
        ).map(([k, title]) => (
          <button
            key={k}
            title={k === 'guides' ? '显示几何代理 · 选中主体后 Tab ↓ 编辑' : undefined}
            aria-pressed={!!c.preview && (c.work?.view ?? c.mode) === k}
            onClick={() => {
              if (!c.work || !['guides', 'composite', 'shadows', 'lights'].includes(k)) {
                c.end()
                c.inspect(k)
              } else c.setWork({ view: k as 'guides' | 'composite' | 'shadows' | 'lights' })
            }}
          >
            {k === 'composite' && <Focus />}
            {title}
          </button>
        ))}
      </div>
    </div>
  )
}
export function Status({ c }: { c: CompositionTools }) {
  return c.busy ? (
    <div role="status" className="cx cx-message">
      {c.busy}
      {c.signal && (
        <button onClick={c.cancel}>
          <X />
          取消
        </button>
      )}
    </div>
  ) : null
}
