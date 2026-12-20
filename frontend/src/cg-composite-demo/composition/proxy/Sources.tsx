import { useEffect, useRef, useState } from 'react'
import { Box, Cloud, Download, FileBox, ImagePlus, Plus, ScanLine, Shuffle, Sparkles, X } from 'lucide-react'
import { solids, type Solid } from './repair.ts'
import { ViewSheet } from './ViewSheet.tsx'
import { reason } from '../../agent/args.ts'
import type { CompositionTools } from '../useComposition.ts'
import { Tile } from '../subject/Controls.tsx'
import {
  details,
  defaultFaces,
  quality,
  directions,
  tripoPath,
  viewNames,
  type Detail,
  type Direction,
  type Views,
} from './cloud.ts'
import { crop, planFor, viewImage, type Step } from './requests.ts'

type Props = { c: CompositionTools; onError: (s: string) => void }
function Sources({ c, onError }: Props) {
  const e = c.entry!,
    image = e.image!,
    id = c.active!.id,
    jobs = c.proxies!
  const draft = jobs.drafts[id],
    views = draft?.views ?? {}
  const view = useRef<HTMLInputElement>(null),
    file = useRef<HTMLInputElement>(null)
  const targets = useRef<HTMLDivElement>(null)
  const inspect = () => targets.current?.scrollIntoView({ block: 'center' })
  const layout = useRef<Direction | 'sheet' | 'three'>('front')
  const [notes, describe] = useState('')
  const [guide, include] = useState(false)
  const [faces, select] = useState<Detail>(() => jobs.presets.get(id) ?? defaultFaces)
  const [ticket, setTicket] = useState('')
  const [ready, setReady] = useState<boolean>()
  const [reading, busy] = useState(false)
  const count = directions.filter((k) => views[k]).length
  const refs = c.modelRefs
  useEffect(() => {
    const ctrl = new AbortController()
    void fetch(tripoPath + '/status', { signal: ctrl.signal })
      .then((r) => r.json())
      .then((s) => setReady(!!s.ready))
      .catch(() => {
        if (!ctrl.signal.aborted) setReady(false)
      })
    return () => ctrl.abort()
  }, [])
  useEffect(() => {
    if (!draft?.message || !count) return
    const frame = requestAnimationFrame(inspect)
    return () => cancelAnimationFrame(frame)
  }, [draft?.message, count])
  function choose(which: typeof layout.current) {
    layout.current = which
    view.current?.click()
  }
  function stage(step: Step) {
    try {
      onError('')
      jobs.prepare(
        id,
        e,
        planFor(step, image, views, faces, step === 'nb3' ? { notes, guides: guide && !!count } : undefined),
      )
    } catch (err) {
      onError(reason(err))
    }
  }
  function update(next: Views) {
    try {
      onError('')
      jobs.setViews(id, e, next)
    } catch (err) {
      onError(reason(err))
    }
  }
  async function load(f: Blob, which: typeof layout.current) {
    try {
      busy(true)
      const incoming = await viewImage(f, which)
      update(which === 'three' || which === 'sheet' ? incoming : { ...views, ...incoming })
    } catch (err) {
      onError(reason(err))
    } finally {
      busy(false)
    }
  }
  async function references() {
    try {
      busy(true)
      const data: Views = {}
      for (const ref of refs) {
        const image = ref.original ?? (await (await fetch(ref.thumb)).blob())
        const key =
          ref.view === '三视图'
            ? 'three'
            : ref.view === '背面'
              ? 'back'
              : ref.view === '侧面'
                ? data.left
                  ? 'right'
                  : 'left'
                : 'front'
        Object.assign(data, await viewImage(image, key))
      }
      update(data)
    } catch (err) {
      onError(reason(err))
    } finally {
      busy(false)
    }
  }
  function open(target: { sample: true } | { file: File }) {
    onError('')
    void jobs.execute(id, e, target).catch((err) => onError(reason(err)))
  }
  return (
    <>
      <input
        hidden
        ref={file}
        aria-label="选择代理 GLB"
        type="file"
        accept=".glb,model/gltf-binary"
        onChange={(ev) => {
          const f = ev.target.files?.[0]
          ev.target.value = ''
          if (f) open({ file: f })
        }}
      />
      <input
        hidden
        ref={view}
        aria-label="选择建模视图"
        type="file"
        accept="image/png,image/jpeg,image/webp"
        onChange={(ev) => {
          const f = ev.target.files?.[0]
          ev.target.value = ''
          if (f) void load(f, layout.current)
        }}
      />
      <div className="px-local">
        <div className="px-source">
          <Tile pixels={image.pixels} label="当前主体裁片" />
        </div>
        <div>
          <strong>几何代理</strong>
          <small>保留原片，只借用模型形状</small>
          <button onClick={() => file.current?.click()} disabled={reading}>
            <FileBox />
            导入 GLB
          </button>
        </div>
      </div>
      {!c.editing && (
        <button className="cx-wide" onClick={() => c.enterProxy()}>
          在场景编辑代理 · Tab ↓
        </button>
      )}
      {c.editing && (
        <div className="px-solids">
          {(Object.keys(solids) as Solid[]).map((k) => (
            <button key={k} onClick={() => c.addSolid(k)}>
              <Plus />
              {solids[k]}
            </button>
          ))}
        </div>
      )}
      {(image.source.title === 'LUNE' || e.subject?.map?.label.includes('实测样片')) && (
        <button className="cx-wide" onClick={() => open({ sample: true })}>
          <Box />
          试用 Tripo 实测模型 · 本机
        </button>
      )}
      <div className="px-block">
        <div className="cx-row sx-title">
          <strong>
            <Cloud />
            云端建模
          </strong>
          <small>{ready === false ? 'Tripo 未配置' : ready ? 'Tripo · H3.1' : '检查配置…'}</small>
        </div>
        <label className="cx-select">
          面数上限
          <select
            aria-label="模型面数上限"
            value={faces}
            onChange={(ev) => {
              const n = Number(ev.target.value) as Detail
              jobs.presets.set(id, n)
              select(n)
            }}
          >
            {details.map((n) => (
              <option value={n} key={n}>
                {quality(n).label} · {n / 10000} 万面
              </option>
            ))}
          </select>
        </label>
        <small>
          单图 / 多视图建模 · 预计 {quality(faces).credits} 积分
          {quality(faces).ultra ? '，含 Ultra 几何增强' : ''}。补图另计。
        </small>
        <button className="cx-primary" disabled={!ready || reading} onClick={() => stage('single')}>
          从当前裁片单图建模
        </button>
        <button className="px-jump" onClick={inspect}>
          用三视图或补图建模 ↓
        </button>
        {faces > 100000 && <small>高面数会增加本机解码、显存占用与预览时间。原网格完整保留。</small>}
      </div>
      <div className="px-block px-targets" ref={targets}>
        <div className="cx-row sx-title">
          <strong>
            <ScanLine />
            多视图
          </strong>
          {count > 0 ? (
            <button onClick={() => update({})} disabled={reading}>
              清空视图
            </button>
          ) : (
            <small>至少 2 个方向</small>
          )}
        </div>
        <div className="px-views">
          {directions.map((k) => (
            <div key={k}>
              <button
                className="px-view"
                disabled={reading}
                aria-label={'选择' + viewNames[k] + '视图'}
                onClick={() => choose(k)}
              >
                {views[k] ? <img src={views[k]} alt={viewNames[k]} /> : <Plus />}
                <span>
                  {viewNames[k]}
                  {k === 'front' ? ' *' : ''}
                </span>
              </button>
              {views[k] && (
                <button
                  aria-label={'移除' + viewNames[k]}
                  className="px-remove"
                  disabled={reading}
                  onClick={() => {
                    const next = { ...views }
                    delete next[k]
                    update(next)
                  }}
                >
                  <X />
                </button>
              )}
            </div>
          ))}
        </div>
        {!!count && (
          <ViewSheet
            images={directions.flatMap((k) => (views[k] ? [{ src: views[k]!, label: viewNames[k] }] : []))}
          />
        )}
        {!!count && (
          <div className="cx-row cx-equal">
            <button
              disabled={reading || !(views.left || views.right)}
              onClick={() => update({ ...views, left: views.right, right: views.left })}
            >
              <Shuffle />
              交换左右
            </button>
            <details className="px-save">
              <summary>保存视图</summary>
              {directions.map(
                (k) =>
                  views[k] && (
                    <a href={views[k]} key={k} download={k + '.png'}>
                      <Download />
                      {viewNames[k]}
                    </a>
                  ),
              )}
            </details>
          </div>
        )}
        <div className="cx-row cx-equal">
          <button onClick={() => update({ ...views, front: crop(image) })} disabled={reading}>
            原片作正面
          </button>
          <button onClick={() => choose('three')} disabled={reading} title="按等宽的正面、左侧、背面拆分">
            <ImagePlus />
            横排三视图
          </button>
        </div>
        {refs.length > 0 && (
          <button className="cx-wide" disabled={reading} onClick={() => void references()}>
            读取物件设定图 · {refs.length}
          </button>
        )}
        <small>横排图按正、左、背等分。补图后请核对朝向、遮挡和姿态。</small>
        {!!draft?.previousViews && (
          <button className="cx-wide" onClick={() => jobs.swapViews(id, e)}>
            与补图前的视图交换
          </button>
        )}
        <details className="px-prompt">
          <summary>NB3 补图要求{notes || guide ? ' · 已编辑' : ''}</summary>
          <textarea
            aria-label="补全说明"
            rows={3}
            maxLength={600}
            value={notes}
            onChange={(ev) => describe(ev.target.value)}
            placeholder="例如，补全被遮挡的右轮，保持左侧把手位置。"
          />
          {!!count && (
            <label className="cx-check">
              <input type="checkbox" checked={guide} onChange={(ev) => include(ev.target.checked)} />
              同时参考上方 {count} 张视图
            </label>
          )}
          <small>仅在确认 NB3 补图后发送。视图布局固定，背面和被挡部分属于推断。</small>
        </details>
        <div className="cx-row cx-equal">
          <button disabled={!ready || reading} onClick={() => stage('views')}>
            <Sparkles />
            Tripo 补图
          </button>
          <button disabled={reading} onClick={() => stage('nb3')}>
            <Sparkles />
            NB3 补图
          </button>
        </div>
        {draft?.message && <p>{draft.message}</p>}
        <button
          disabled={!ready || !views.front || count < 2 || reading}
          className="cx-primary"
          onClick={() => stage('multi')}
        >
          用 {count} 张视图建模
        </button>
      </div>
      <details className="px-block">
        <summary>凭任务号找回 Tripo 结果</summary>
        <input
          type="text"
          aria-label="Tripo 任务号"
          placeholder="填写已有任务号"
          maxLength={64}
          value={ticket}
          onChange={(ev) => setTicket(ev.target.value)}
        />
        <button
          className="cx-wide"
          disabled={!ready || reading || !ticket.trim()}
          onClick={() => {
            onError('')
            void jobs.execute(id, e, { taskId: ticket.trim() }).catch((err) => onError(reason(err)))
          }}
        >
          找回已有结果
        </button>
        <small>只查询当前账号的建模或补图结果，不重新计费。视图结果会替换上方视图。过期文件无法恢复。</small>
      </details>
      <small>本机导入不上传。每次云端调用前单独确认素材和费用。</small>
    </>
  )
}
export default Sources
