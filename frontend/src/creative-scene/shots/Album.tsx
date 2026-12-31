import { DarkroomSelect } from '../components/DarkroomSelect.tsx'
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import {
  Archive,
  ArchiveRestore,
  Camera,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Ellipsis,
  Film,
  Focus,
  Globe,
  GripVertical,
  ImageDown,
  LoaderCircle,
  RefreshCcw,
  Star,
  X,
} from 'lucide-react'
import { fromDocument, refOf, type Shot } from './address.ts'
import { shotOperation, shotPreview, shotVersion } from './api.ts'
import type { Album } from './useAlbum.ts'
import './album.css'

const num = (i: number) => String(i + 1).padStart(2, '0')
const stop = (e: { stopPropagation: () => void }) => e.stopPropagation()
const meta = (s: Shot) =>
  s.missing ? '请重新指定机位' : s.aspect + ' · ' + Number(s.focal_mm.toFixed(1)) + ' mm'
const description = (s: Shot) => s.title + ' · ' + meta(s) + ' · 第 ' + s.frame + ' 帧'

// A mouse action in the strip should not swallow the next G, X or Cmd-Z.
// Keyboard navigation and form controls inside the modal still take focus.
function retainViewport(event: React.MouseEvent) {
  const el = event.target as Element
  if (el.closest('button') && !el.closest('dialog.sa-dialog,.sa-tile')) event.preventDefault()
}
let previewQueue = Promise.resolve()
function queue<T>(signal: AbortSignal, task: () => Promise<T>) {
  const pending = previewQueue.then(() => {
    signal.throwIfAborted()
    return task()
  })
  previewQueue = pending.then(
    () => {},
    () => {},
  )
  return pending
}

function Proof({ album, shot, original = false }: { album: Album; shot: Shot; original?: boolean }) {
  const tile = useRef<HTMLDivElement>(null)
  const [photo, show] = useState('')
  const [attempt, retry] = useState(0)
  const [error, fail] = useState('')
  const {
    id,
    port: { stage, thumbnail },
    writable,
  } = album
  const revision = original ? '1' : shot.revision
  const { id: shotID, generation, preview_ready: ready } = shot
  const missing = !original && shot.missing
  useEffect(() => {
    const node = tile.current!
    const ctrl = new AbortController()
    const signal = ctrl.signal
    const target = { id: shotID, generation }
    let started = false
    const work = async () => {
      try {
        if (ready || original) {
          try {
            const img = await shotPreview(id, target, revision, signal)
            if (!signal.aborted) show(img)
            return
          } catch (e) {
            if (!original || (e as { status?: number }).status !== 404) throw e
          }
        }
        if (!thumbnail) throw Error('未连接预览')
        const img = await queue(signal, async () => {
          const doc = await shotVersion(id, target, revision, signal)
          signal.throwIfAborted()
          return thumbnail(doc, stage, signal)
        })
        if (signal.aborted) return
        show(img)
        if (!original && writable) {
          await shotOperation(id, {
            action: 'preview',
            source: { shot_id: shotID, generation, revision },
            preview: img,
          })(signal)
        }
      } catch (e) {
        if (!signal.aborted) fail(e instanceof Error ? e.message : '未能获取预览')
      }
    }
    let timer = 0
    const observer = new IntersectionObserver(([entry]) => {
      clearTimeout(timer)
      if (entry.isIntersecting && !started && !missing)
        timer = window.setTimeout(
          () => {
            started = true
            void work()
          },
          ready || original ? 0 : 350,
        )
    })
    observer.observe(node)
    return () => {
      clearTimeout(timer)
      observer.disconnect()
      ctrl.abort()
    }
  }, [id, shotID, revision, ready, generation, original, stage, missing, attempt, thumbnail, writable])
  return (
    <div className="sa-proof" ref={tile}>
      {missing ? (
        <span>机位已移除</span>
      ) : error ? (
        <button
          type="button"
          className="sa-retry"
          title={error}
          onClick={(e) => {
            stop(e)
            fail('')
            retry(attempt + 1)
          }}
        >
          <RefreshCcw />
          重试
        </button>
      ) : photo ? (
        <img src={photo} draggable={false} alt={shot.title + (original ? ' · 原拍' : ' · 构图')} />
      ) : (
        <LoaderCircle className="sa-spin" />
      )}
    </div>
  )
}

type Panel = { mode: 'manage' } | { mode: 'details' | 'original'; id: string }

function Sheet({ title, children, close }: { title: string; children: ReactNode; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const d = dialog.current!
    d.showModal()
    return () => d.close()
  }, [])
  return (
    <dialog
      ref={dialog}
      className="sa-dialog"
      data-select-root=""
      aria-label={title}
      data-scene-commands=""
      onClick={stop}
      onPointerDown={stop}
      onKeyDown={stop}
      onCancel={(e) => {
        e.preventDefault()
        stop(e)
        close()
      }}
    >
      <header>
        <h2>{title}</h2>
        <button aria-label="关闭" onClick={close}>
          <X />
        </button>
      </header>
      {children}
    </dialog>
  )
}

function Management({ album: a, close }: { album: Album; close: () => void }) {
  const [pass, setPass] = useState<import('../host/exportShots.ts').ExportPass>('clay')
  const legacy = a.doc?.scene.timeline.markers ?? []
  return (
    <Sheet title="管理分镜" close={close}>
      <section>
        <h3>摄影分镜 · {a.items.length}</h3>
        {a.items.map((s, i) => (
          <div key={s.id} className="sa-line">
            <button
              className="sa-go"
              disabled={!!a.busy}
              onClick={() => {
                close()
                void a.open(s)
              }}
            >
              <b>{num(i)}</b>
              <span>{s.title}</span>
              <small>{meta(s)}</small>
            </button>
            {a.port.favorite && (
              <button
                aria-label={'收藏 ' + s.title}
                disabled={s.missing}
                onClick={() => {
                  close()
                  a.port.favorite?.(s)
                }}
              >
                <Star />
              </button>
            )}
            <button
              title="移至已归档"
              aria-label={'归档 ' + s.title}
              disabled={!!a.busy || !a.writable}
              onClick={() => {
                close()
                a.change({ action: 'archive', shot_id: s.id }, '已归档，可从管理分镜恢复')
              }}
            >
              <Archive />
            </button>
          </div>
        ))}
        {!a.items.length && <p>拍摄一镜后会出现在这里。主世界和各镜可以分别编辑。</p>}
        {a.items.length > 0 && a.port.exportShots && (
          <div className="sa-line">
            <DarkroomSelect
              ariaLabel="分镜输出"
              value={pass}
              options={[
                { value: 'clay', label: '白模' },
                { value: 'line', label: '线稿' },
                { value: 'lit', label: '材质光照' },
              ]}
              onChange={setPass}
            />
            <button
              className="sa-action"
              disabled={!!a.busy || !!a.port.cancelExport}
              onClick={() => {
                close()
                a.port.exportShots?.(a.items, pass)
              }}
            >
              <ImageDown />
              整组导出到画布
            </button>
          </div>
        )}
      </section>
      {!!legacy.length && (
        <section>
          <h3>动画时间标记</h3>
          <p>从第 {a.doc?.revision} 版建立独立分镜，保留原动画和时间标记。</p>
          {legacy.map((m, i) => {
            const ok = a.doc?.scene.objects.some((o) => o.camera && o.id === m.camera_object_id)
            const exists = a.items.find(
              (s) =>
                s.marker_id === m.id &&
                s.source.shot_id === (a.doc?.shot_id ?? 'main') &&
                s.source.revision === a.doc?.revision,
            )
            return (
              <div key={m.id} className="sa-line">
                <span>{m.name || '标记 ' + num(i)}</span>
                <small>第 {m.frame} 帧</small>
                <button
                  disabled={!!a.busy || !ok || !a.writable}
                  onClick={() => {
                    close()
                    if (exists) void a.open(exists)
                    else void a.convert(m.id)
                  }}
                >
                  {exists ? '打开已有分镜' : ok ? '建立独立分镜' : '机位已移除'}
                </button>
              </div>
            )
          })}
        </section>
      )}
      {!!a.archived.length && (
        <section>
          <h3>已归档</h3>
          {a.archived.map((s) => (
            <div key={s.id} className="sa-line">
              <span>{s.title}</span>
              <button
                disabled={!!a.busy || !a.writable}
                onClick={() => {
                  close()
                  a.change({ action: 'unarchive', shot_id: s.id }, '分镜已恢复')
                }}
              >
                <ArchiveRestore />
                恢复
              </button>
            </div>
          ))}
        </section>
      )}
    </Sheet>
  )
}

function Details({
  album: a,
  shot: s,
  original,
  close,
}: {
  album: Album
  shot: Shot
  original: boolean
  close: () => void
}) {
  const [name, setName] = useState(s.title)
  const [history, setHistory] = useState(original)
  const [confirm, ask] = useState(false)
  const d = a.doc
  const isActive = a.active?.id === s.id
  const [cam, bind] = useState(s.camera_object_id)
  const cameras = d?.scene.objects.filter((o) => o.camera) ?? []
  const save = () => {
    if (!name.trim() || !a.writable) return
    if (name.trim() !== s.title)
      a.change({ action: 'rename', shot_id: s.id, title: name.trim() }, '已更新名称')
    close()
  }
  const reorder = (dir: number) => {
    move(a, s.id, a.items.findIndex((v) => v.id === s.id) + dir)
    close()
  }
  return (
    <Sheet title={history ? '原拍 · 只读' : '分镜设置'} close={close}>
      <div className="sa-large">
        <Proof key={history ? 'original' : s.revision} album={a} shot={s} original={history} />
        <small>
          {history
            ? '第 1 版 · ' +
              (s.source.shot_id === 'main' ? '主世界' : '来源分镜') +
              '第 ' +
              s.source.revision +
              ' 版'
            : description(s)}
          　·　白模构图
        </small>
      </div>
      {history ? (
        <footer>
          <button
            onClick={() => {
              setHistory(false)
              ask(false)
            }}
          >
            返回当前版
          </button>
          {isActive && a.writable && s.revision !== '1' && (
            <button
              className="sa-action"
              onClick={() => {
                if (!confirm) return ask(true)
                close()
                void a.restoreOriginal()
              }}
            >
              {confirm ? '确认恢复并保留历史' : '恢复为原拍'}
            </button>
          )}
        </footer>
      ) : (
        <>
          <section>
            <div className="sa-line">
              <input
                aria-label="分镜名称"
                maxLength={80}
                value={name}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) save()
                }}
              />
              <button disabled={!name.trim() || !a.writable} onClick={save}>
                <Check />
                保存名称
              </button>
            </div>
            {isActive && (
              <div className="sa-line">
                <DarkroomSelect
                  ariaLabel="指定取景机"
                  value={cam}
                  options={[
                    ...(s.missing
                      ? [{ value: s.camera_object_id, label: '原机位已移除', disabled: true }]
                      : []),
                    ...cameras.map((o) => ({ value: o.id, label: o.name || '摄像机' })),
                  ]}
                  onChange={bind}
                />
                <button
                  disabled={
                    !a.writable ||
                    !cameras.some((o) => o.id === cam) ||
                    (cam === s.camera_object_id && a.port.frame === s.frame)
                  }
                  onClick={() => {
                    close()
                    a.change(
                      { action: 'reframe', source: refOf(s), camera_object_id: cam, frame: a.port.frame },
                      '取景已更新',
                    )
                  }}
                >
                  <Focus />
                  设为取景 · 第 {a.port.frame} 帧
                </button>
              </div>
            )}
          </section>
          <footer>
            <button onClick={() => setHistory(true)}>回看原拍</button>
            <button onClick={() => reorder(-1)} disabled={!a.writable || a.items[0] === s}>
              <ChevronLeft />
              前移
            </button>
            <button onClick={() => reorder(1)} disabled={!a.writable || a.items.at(-1) === s}>
              后移
              <ChevronRight />
            </button>
            <button
              disabled={!a.writable || s.missing}
              onClick={() => {
                close()
                a.change(
                  { action: 'copy', source: refOf(s), title: (s.title + ' · 副本').slice(0, 80) },
                  '已复制分镜',
                )
              }}
            >
              <Copy />
              复制
            </button>
            {a.port.favorite && (
              <button
                disabled={s.missing}
                onClick={() => {
                  close()
                  a.port.favorite?.(s)
                }}
              >
                <Star />
                收藏
              </button>
            )}
            <button
              disabled={!a.writable}
              onClick={() => {
                close()
                a.change({ action: 'archive', shot_id: s.id }, '已归档，可从管理分镜恢复')
              }}
            >
              <Archive />
              归档
            </button>
          </footer>
        </>
      )}
    </Sheet>
  )
}

function move(a: Album, id: string, to: number) {
  const order = a.items.map((s) => s.id)
  const from = order.indexOf(id)
  if (!a.writable || a.busy || from < 0 || to < 0 || to >= order.length || to === from) return
  order.splice(from, 1)
  order.splice(to, 0, id)
  a.change({ action: 'reorder', order }, '已调整分镜顺序')
}

function Panels({ album, panel, close }: { album: Album; panel?: Panel; close: () => void }) {
  if (!panel) return null
  if (panel.mode === 'manage') return <Management album={album} close={close} />
  const shot = album.items.find((s) => s.id === panel.id)
  return shot ? (
    <Details album={album} shot={shot} original={panel.mode === 'original'} close={close} />
  ) : null
}

export function ShotTarget({
  album: a,
  take,
  blocked,
  manage,
}: {
  album: Album
  take: () => void
  blocked?: boolean
  manage?: () => void
}) {
  const [open, show] = useState(false)
  const [panel, setPanel] = useState<Panel>()
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const menuID = useId()
  const pendingFocus = useRef<'current' | 'first' | 'last' | null>(null)
  function focusItem(way: 'current' | 'first' | 'last' | 'next' | 'previous') {
    const options = Array.from(
      root.current?.querySelectorAll<HTMLButtonElement>('.sa-menu [role="menuitem"]:not(:disabled)') ?? [],
    )
    if (!options.length) return
    const active = options.findIndex((b) => b === document.activeElement)
    const current = options.findIndex((b) => b.getAttribute('aria-current') === 'true')
    const i =
      way === 'first'
        ? 0
        : way === 'last'
          ? options.length - 1
          : way === 'current'
            ? Math.max(0, current)
            : way === 'next'
              ? (active + 1) % options.length
              : active < 0
                ? options.length - 1
                : (active + options.length - 1) % options.length
    options[i].focus()
  }
  useLayoutEffect(() => {
    if (open && pendingFocus.current) focusItem(pendingFocus.current)
    pendingFocus.current = null
  }, [open])
  const active = a.active
  const missing = a.stale || active?.missing
  useEffect(() => {
    if (!open) return
    const close = (e: Event) => {
      if (!root.current?.contains(e.target as Node)) show(false)
    }
    window.addEventListener('pointerdown', close, true)
    window.addEventListener('focusin', close, true)
    return () => {
      window.removeEventListener('pointerdown', close, true)
      window.removeEventListener('focusin', close, true)
    }
  }, [open])
  const selected = a.items.find((s) => s.id === a.note?.open)
  return (
    <div
      className="sa-top"
      data-scene-commands=""
      ref={root}
      onMouseDown={retainViewport}
      onKeyDown={(e) => {
        if (open && e.key === 'Escape') {
          e.preventDefault()
          show(false)
          trigger.current?.focus()
        } else if (
          (open || e.target === trigger.current) &&
          ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)
        ) {
          e.preventDefault()
          if (open)
            focusItem(
              e.key === 'Home'
                ? 'first'
                : e.key === 'End'
                  ? 'last'
                  : e.key === 'ArrowDown'
                    ? 'next'
                    : 'previous',
            )
          else {
            pendingFocus.current =
              e.key === 'Home' ? 'first' : e.key === 'End' || e.key === 'ArrowUp' ? 'last' : 'current'
            show(true)
          }
        }
        stop(e)
      }}
    >
      <button
        type="button"
        className="sa-target"
        ref={trigger}
        aria-label="切换编辑对象"
        aria-haspopup="menu"
        aria-controls={open ? menuID : undefined}
        aria-expanded={open}
        data-active={!!active}
        data-missing={!!missing}
        onClick={(e) => {
          if (!open && !e.detail) pendingFocus.current = 'current'
          show(!open)
        }}
      >
        {active ? <Film /> : <Globe />}
        <span>{a.stale ? '已归档' : (active?.title ?? '主世界')}</span>
        <ChevronDown />
      </button>
      {open && (
        <div id={menuID} className="sa-menu" role="menu" aria-label="编辑对象">
          <small>正在编辑</small>
          {[undefined, ...a.items].map((s, i) => (
            <button
              role="menuitem"
              key={s?.id ?? 'main'}
              aria-current={s?.id === a.doc?.shot_id && !a.stale}
              disabled={blocked}
              onClick={() => {
                show(false)
                void a.open(s)
              }}
            >
              {s ? <b>{num(i - 1)}</b> : <Globe />}
              <span>{s?.title ?? '主世界'}</span>
              {s?.id === a.doc?.shot_id && !a.stale && <Check />}
            </button>
          ))}
          <hr />
          <button
            role="menuitem"
            disabled={blocked || !a.writable || !!a.busy}
            onClick={() => {
              show(false)
              take()
            }}
          >
            <Camera />
            {a.takeLabel}
          </button>
          {active && (
            <button
              role="menuitem"
              disabled={blocked}
              onClick={() => {
                show(false)
                setPanel({ mode: 'details', id: active.id })
              }}
            >
              <Focus />
              分镜设置
            </button>
          )}
          {active && (
            <button
              role="menuitem"
              disabled={blocked}
              onClick={() => {
                show(false)
                setPanel({ mode: 'original', id: active.id })
              }}
            >
              <RefreshCcw />
              回看原拍
            </button>
          )}
          <button
            role="menuitem"
            disabled={blocked}
            onClick={() => {
              show(false)
              manage?.()
              setPanel({ mode: 'manage' })
            }}
          >
            <Film />
            管理分镜
          </button>
        </div>
      )}
      {a.port.drafts ? (
        <div className="sa-feedback">
          动画修改未记录<button onClick={a.port.record}>记录关键帧</button>
          <button onClick={a.port.discard}>放弃</button>
        </div>
      ) : a.busy ? (
        <div role="status" className="sa-feedback">
          <LoaderCircle className="sa-spin" />
          {a.busy === 'open' ? '切换中' : '正在保存'}
        </div>
      ) : a.note || a.error || missing ? (
        <div role="status" className="sa-feedback">
          {a.note?.message || a.error || (a.stale ? '此镜已归档或重新开放，请切换现场' : '取景机已移除')}
          {a.port.cancelExport && <button onClick={a.port.cancelExport}>取消导出</button>}
          {a.note?.retry && <button onClick={a.note.retry}>重试</button>}
          {selected && <button onClick={() => void a.open(selected)}>打开 {selected.title}</button>}
          {a.error && <button onClick={() => void a.refresh()}>刷新</button>}
          {a.stale && <button onClick={() => void a.open()}>回主世界</button>}
          {active?.missing && (
            <button onClick={() => setPanel({ mode: 'details', id: active.id })}>指定机位</button>
          )}
          {a.note && (
            <button aria-label="关闭提示" onClick={() => a.announce(undefined)}>
              <X />
            </button>
          )}
        </div>
      ) : null}
      <Panels album={a} panel={panel} close={() => setPanel(undefined)} />
    </div>
  )
}

export function ShotStrip({
  album: a,
  blocked,
  take,
}: {
  album: Album
  blocked?: boolean
  take?: () => void
}) {
  const [panel, setPanel] = useState<Panel>()
  const [hover, drag] = useState('')
  const list = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const strip = list.current
    const el = strip?.querySelector<HTMLElement>('[data-selected="true"]')
    if (strip && el) {
      const x = el.offsetLeft
      if (x < strip.scrollLeft) strip.scrollLeft = x
      else if (x + el.offsetWidth > strip.clientWidth + strip.scrollLeft)
        strip.scrollLeft = x + el.offsetWidth - strip.clientWidth
    }
  }, [a.key, a.serial])
  return (
    <div className="sa-strip" data-scene-commands="" onMouseDown={retainViewport} onKeyDown={stop}>
      <button
        className="sa-home"
        aria-pressed={!a.doc?.shot_id}
        disabled={blocked}
        onClick={() => void a.open()}
      >
        <Globe />
        主世界
      </button>
      <div
        className="sa-list"
        ref={list}
        onWheel={(e) => {
          if (!e.deltaX && e.deltaY) e.currentTarget.scrollLeft += e.deltaY
        }}
      >
        {a.items.map((s, i) => (
          <div
            key={s.id}
            className="sa-tile"
            data-selected={a.active?.id === s.id}
            data-drop={hover === s.id}
            draggable={a.writable && !blocked}
            onDragStart={(e) => {
              e.dataTransfer.setData('application/x-scene-shot', s.id)
              e.dataTransfer.effectAllowed = 'move'
            }}
            onDragEnd={() => drag('')}
            onDragOver={(e) => {
              if (e.dataTransfer.types.includes('application/x-scene-shot')) {
                e.preventDefault()
                drag(s.id)
              }
            }}
            onDrop={(e) => {
              e.preventDefault()
              drag('')
              move(a, e.dataTransfer.getData('application/x-scene-shot'), i)
            }}
            onContextMenu={(e) => {
              e.preventDefault()
              stop(e)
              if (!blocked) setPanel({ mode: 'details', id: s.id })
            }}
          >
            <Proof key={s.revision} album={a} shot={s} />
            <button
              type="button"
              aria-label={'编辑 ' + s.title}
              disabled={blocked}
              title={description(s) + ' · 白模构图'}
              className="sa-edit"
              onClick={() => void a.open(s)}
            >
              <span>
                <b>{num(i)}</b>
                {s.title}
              </span>
              <small>{meta(s)}</small>
            </button>
            <button
              aria-label={s.title + ' 设置'}
              className="sa-more"
              disabled={blocked}
              onClick={() => setPanel({ mode: 'details', id: s.id })}
            >
              <Ellipsis />
            </button>
            <GripVertical className="sa-grip" />
          </div>
        ))}
        {!a.items.length && (
          <span className="sa-empty">
            {!a.ready ? '正在读取分镜…' : '拍下当前现场，之后可在每一镜单独调整。'}
          </span>
        )}
      </div>
      <div className="sa-actions">
        {take && (
          <button
            type="button"
            className="sa-action"
            disabled={blocked || !a.writable || !!a.busy}
            onClick={take}
          >
            <Camera />
            {a.takeLabel}
          </button>
        )}
        <button onClick={() => setPanel({ mode: 'manage' })} disabled={blocked || !!a.busy}>
          <Film />
          管理分镜
        </button>
      </div>
      <Panels album={a} panel={panel} close={() => setPanel(undefined)} />
    </div>
  )
}

// The selected version can still contain markers that no longer exist in
// today's scene. This command never restores or modifies either timeline.
export function HistoryShot({
  album: a,
  revision,
  scene,
  leave,
}: {
  album: Album
  revision: string
  scene: import('../api.ts').Scene
  leave: () => void
}) {
  const [picked, choose] = useState('')
  const markers = scene.timeline.markers
  const marker = markers.find((m) => m.id === picked) ?? markers[0]
  const doc = a.doc
  if (!marker || !doc) return null
  const hasCamera = scene.objects.some((o) => o.id === marker.camera_object_id && o.camera)
  const blocked = !a.writable || !!a.busy || !hasCamera || a.port.session.hasUnsaved() || a.port.drafts
  return (
    <div className="sa-old">
      <DarkroomSelect
        ariaLabel="历史时间标记"
        value={marker.id}
        onChange={choose}
        options={markers.map((m, i) => ({
          value: m.id,
          label: (m.name || '时间标记 ' + num(i)) + ' · 第 ' + m.frame + ' 帧',
        }))}
      />
      <button
        className="btn"
        disabled={blocked}
        onClick={() => {
          const source = { ...fromDocument(doc), revision }
          leave()
          a.change(
            { action: 'convert', source, marker_id: marker.id, title: marker.name },
            '已从第 ' + revision + ' 版建立独立分镜',
          )
        }}
      >
        {hasCamera ? '从此版本建立独立分镜' : '此版本缺少机位'}
      </button>
    </div>
  )
}
