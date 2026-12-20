import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Check, Download, Eye, EyeOff, LoaderCircle, Plus, Trash2, Undo2 } from 'lucide-react'
import type { CompositionTools } from '../useComposition.ts'
import { LockKeyhole, LockKeyholeOpen, MousePointer2 } from 'lucide-react'
import { reason } from '../../agent/args.ts'
import type { Entry } from '../document.ts'
import { LightingLink, NormalMix, SourceRow } from '../subject/SourceControls.tsx'
import { normalBalance, shadowShape } from '../subject/sourceState.ts'
import { editSubject } from '../subject/tools.ts'
import { Adjust } from '../subject/Controls.tsx'
import { Exchange } from './Parts.tsx'
import { replacePart } from './repair.ts'
import { Reference } from './Reference.tsx'
import { Calibrate } from './Calibrate.tsx'
import { Alignment } from './Alignment.tsx'
import { ViewSheet } from './ViewSheet.tsx'
import Sources from './Sources.tsx'
import { candidateFor, currentDraft, planImages, type Draft } from './requests.ts'
import { activeRig, enableModel, eyeFor, withPart } from './geometry.ts'
import type { Rig } from './model.ts'
import './proxy.css'

function saveModel(file: Blob, name: string) {
  const a = document.createElement('a')
  a.download = name.replace(/\.glb$/i, '') + '.glb'
  a.href = URL.createObjectURL(file)
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}
type Props = { c: CompositionTools }
function Elapsed({ started }: { started?: number }) {
  const [clock, tick] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => tick(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const s = Math.max(0, Math.floor((clock - (started ?? clock)) / 1000))
  return (
    <small>
      已用 {Math.floor(s / 60)} 分 {s % 60} 秒
    </small>
  )
}
function Status({ ticket: t }: { ticket?: { taskId?: string; credits?: number } }) {
  const [feedback, say] = useState('')
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(t!.taskId!)
      say('已复制')
    } catch {
      say('请选择下方任务号复制')
    }
  }
  return t?.taskId ? (
    <details className="px-ticket">
      <summary>Tripo · {t.credits !== undefined ? t.credits + ' 积分' : '任务记录'}</summary>
      <button onClick={() => void copy()}>{feedback || '复制任务号'}</button>
      <code>{t.taskId}</code>
    </details>
  ) : null
}
function Inspect({ c }: { c: CompositionTools }) {
  return (
    <div className="px-preview">
      <span>预览</span>
      <div className="cx-segment sx-tabs" role="group" aria-label="预览通道">
        {(
          [
            ['composite', '合成'],
            ['guides', '代理'],
            ['lights', '补光'],
            ['shadows', '阴影'],
          ] as const
        ).map(([k, title]) => (
          <button key={k} aria-pressed={c.preview && c.mode === k} onClick={() => c.show(k)}>
            {title}
          </button>
        ))}
      </div>
    </div>
  )
}

function Proposal({
  c,
  draft,
  cancel,
  fail,
}: Props & { draft: Draft; cancel: () => void; fail: (message: string) => void }) {
  const o = c.active!,
    id = o.id,
    entry = c.entry!
  const part = draft.candidate!,
    old = entry.subject?.rig
  const restore = draft.returnPart
  const held = old?.parts.some((p) => p.enabled && p.locked)
  const [append, add] = useState(restore === undefined && !!held)
  const make = (e: Entry) =>
    restore === undefined
      ? withPart(e, candidateFor(draft, e, part), eyeFor(c.objects, id, c.frame?.camera), append)
      : enableModel(replacePart(e, restore, candidateFor(draft, e, part)), true)
  const rig = useMemo(
    () =>
      (restore === undefined
        ? withPart(entry, part, eyeFor(c.objects, id, c.frame?.camera), append)
        : replacePart(entry, restore, part)
      ).subject!.rig!,
    [entry, part, c.objects, id, c.frame, append, restore],
  )
  const pickAdopted = () => c.choosePart(restore ?? rig.parts.length - 1)
  const commit = () => {
    try {
      if (c.locked(id)) return
      c.patch([id], make, append ? '叠加模型部件' : '采用模型代理')
      cancel()
      pickAdopted()
      c.inspect(c.editing ? 'guides' : 'composite')
    } catch (err) {
      fail(reason(err))
    }
  }
  function test() {
    if (c.reviewing) {
      c.end()
      c.show()
      return
    }
    c.show()
    c.setReview({
      base: c.doc,
      label: '模型代理候选',
      document: { ...c.doc, entries: { ...c.doc.entries, [id]: make(entry) } },
    })
  }
  return (
    <>
      <div className="cx-row sx-title">
        <strong>模型候选</strong>
        <small>{(part.asset.indices.length / 3).toLocaleString()} 面</small>
      </div>
      <small className="px-notice" role="status">
        {c.reviewing ? '试看中，尚未采用。' : '尚未启用。'}采用后自动开启模型代理，保留投影和灯光设置。
      </small>
      {restore !== undefined && <p>仅回装部件 {restore + 1}，不自动拟合。其他部件保持原样。</p>}
      {old && restore === undefined && (
        <div className="cx-segment sx-tabs">
          <button
            disabled={held}
            title={held ? '已锁定部件，请先解锁或叠加新部件' : undefined}
            aria-pressed={!append}
            onClick={() => {
              c.end()
              add(false)
            }}
          >
            替换并保留旧版
          </button>
          <button
            aria-pressed={append}
            onClick={() => {
              c.end()
              add(true)
            }}
          >
            叠加为部件
          </button>
        </div>
      )}
      {c.reviewing && <Inspect c={c} />}
      <div className="cx-row cx-equal">
        <button onClick={cancel}>放弃候选</button>
        <button aria-pressed={!!c.reviewing} onClick={test}>
          {c.reviewing ? '看原版' : '试看模型'}
        </button>
        <button onClick={commit} className="sx-commit">
          <Check />
          采用模型
        </button>
      </div>
      <Alignment c={c} rig={rig} index={restore ?? rig.parts.length - 1} />
      <p>
        {part.cue ? '配准参考了当前法线贴图的内部结构。' : ''}
        重合率仅衡量正面轮廓。请从侧面检查厚度、朝向和姿态，采用后仍可调整。
      </p>
    </>
  )
}
function ModelControls({
  c,
  rig,
  index,
  pick,
}: Props & { rig: Rig; index: number; pick: (i: number) => void }) {
  const { parts } = rig
  const e = c.entry!,
    o = c.active!,
    id = o.id
  const active = parts[index]
  const count = parts.filter((p) => p.enabled).length
  const patch = (values: Partial<Rig>, merge?: string) =>
    c.patch(
      [id],
      (entry) => editSubject(entry, { rig: { ...entry.subject!.rig!, ...values } }),
      '编辑几何代理',
      merge && id + ':mesh:' + merge,
    )
  function change(parts: Rig['parts']) {
    c.patch(
      [id],
      (entry) =>
        parts.length
          ? editSubject(entry, { rig: { ...entry.subject!.rig!, parts } })
          : editSubject(enableModel(entry, false), {
              rig: undefined,
              beforeModel: undefined,
              blendBySource: undefined,
            }),
      '管理几何代理',
    )
  }
  function toggle(i: number) {
    const next = parts.map((p, j) => (i === j ? { ...p, enabled: !p.enabled } : p))
    change(next)
    pick(next[i].enabled ? i : next.findIndex((p) => p.enabled))
  }
  function alone() {
    const next = editSubject(e, {
      rig: { ...rig, parts: parts.map((p, i) => ({ ...p, enabled: i === index })) },
    })
    c.show('guides')
    c.setReview({
      base: c.doc,
      label: '仅部件 ' + (index + 1),
      returnMode: c.mode,
      document: { ...c.doc, entries: { ...c.doc.entries, [id]: next } },
    })
  }
  const [target, setTarget] = useState(-1)
  const swap = parts[target]?.enabled ? target : parts.findIndex((p) => p.enabled)
  if (c.reviewing)
    return (
      <>
        <div className="px-notice" role="status">
          只看部件 {index + 1} · {active.asset.label}
          <br />
          当前为临时预览，其他部件的设置已保留。
        </div>
        <Inspect c={c} />
        <button
          className="cx-primary"
          onClick={() => {
            c.end()
          }}
        >
          返回全部部件
        </button>
        <Alignment c={c} rig={c.reviewing.document.entries[id].subject!.rig!} index={index} />
      </>
    )
  const enabled = !!activeRig(e)
  if (c.editing && c.linked)
    return (
      <button className="cx-wide" onClick={() => pick(index)}>
        返回模型部件
      </button>
    )
  return (
    <>
      <SourceRow c={c} source="mesh" detail />
      <div className="px-enter">
        {c.editing ? (
          <>
            <button disabled={active.locked || !active.placement} onClick={() => c.componentAction('reset')}>
              重置变换
            </button>
            <button onClick={() => c.componentAction('duplicate')} disabled={active.locked}>
              复制部件
            </button>
            <button onClick={c.openSource}>导入 / 生成</button>
          </>
        ) : (
          <button className="cx-primary" onClick={() => c.enterProxy(id, index)}>
            编辑代理 <kbd>Tab ↓</kbd>
          </button>
        )}
      </div>
      {c.editing && active.placement?.prior && (
        <small>之前的局部修形已随部件移动。重置变换可返回上一次局部修形。</small>
      )}
      {c.editing && (
        <>
          <label className="cx-select">
            部件名称
            <input
              aria-label="代理部件名称"
              key={(active.id ?? index) + ':' + (active.name ?? '')}
              maxLength={60}
              defaultValue={active.name ?? active.asset.label}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur()
              }}
              onBlur={(ev) => {
                const name = ev.target.value.trim()
                if (name && name !== (active.name ?? active.asset.label))
                  change(parts.map((p, i) => (i === index ? { ...p, name } : p)))
              }}
            />
          </label>
          <div className="cx-row">
            {(['cast', 'shade', 'block'] as const).map((field, i) => (
              <label key={field} className="cx-check">
                <input
                  type="checkbox"
                  checked={active[field] !== false}
                  onChange={() =>
                    change(parts.map((p, j) => (j === index ? { ...p, [field]: p[field] === false } : p)))
                  }
                />
                {['投影', '受光结构', '遮挡'][i]}
              </label>
            ))}
          </div>
        </>
      )}
      {c.editing && enabled && active.enabled && (
        <Calibrate c={c} part={active} index={index} editable={!active.locked} />
      )}
      <div className="cx-row sx-title">
        <strong>{enabled ? count + ' 个部件启用' : '已保留 ' + parts.length + ' 个部件'}</strong>
        <button onClick={() => c.openSubject('volume')}>投影范围 ›</button>
      </div>
      <div className="px-parts">
        {parts.map((p, i) => (
          <div
            key={i}
            className="cx-row"
            data-off={!p.enabled}
            data-chosen={enabled && !c.linked && index === i}
          >
            {enabled && parts.length > 1 && (
              <button
                disabled={count === 1 && p.enabled}
                title={count === 1 && p.enabled ? '请用上方开关停用整个模型' : '叠加或停用这个部件'}
                aria-label={'叠加模型 ' + (i + 1)}
                aria-pressed={p.enabled}
                onClick={() => toggle(i)}
              >
                {p.enabled ? <Eye /> : <EyeOff />}
              </button>
            )}
            <button
              className="px-name"
              title={p.asset.label}
              disabled={!enabled || (parts.length === 1 && !c.linked)}
              onClick={() => pick(i)}
              aria-label={'选择部件 ' + (i + 1) + ' · ' + p.asset.label}
              aria-pressed={enabled && index === i}
            >
              <span>
                {i + 1} · {p.name ?? p.asset.label}
              </span>
              <small>{Math.round(p.asset.indices.length / 300) / 10}k</small>
            </button>
            <button
              title={p.locked ? '解锁后可修改部件形状' : '锁定形状，防止手动或助手误改'}
              aria-label={(p.locked ? '解锁部件 ' : '锁定部件 ') + (i + 1)}
              aria-pressed={!!p.locked}
              onClick={() => change(parts.map((q, j) => (j === i ? { ...q, locked: !q.locked } : q)))}
            >
              {p.locked ? <LockKeyhole /> : <LockKeyholeOpen />}
            </button>
            {p.asset.file && (
              <button
                aria-label={'保存模型 ' + (i + 1)}
                title="保存原始 GLB"
                onClick={() => saveModel(p.asset.file!, p.asset.label)}
              >
                <Download />
              </button>
            )}
            <button
              disabled={p.locked}
              aria-label={'移除模型 ' + (i + 1)}
              onClick={() => {
                const remaining = parts.filter((_, j) => j !== i)
                if (remaining.length && !remaining.some((part) => part.enabled))
                  remaining[0] = { ...remaining[0], enabled: true }
                change(remaining)
                pick(remaining.findIndex((part) => part.enabled))
              }}
            >
              <Trash2 />
            </button>
          </div>
        ))}
      </div>
      {enabled && parts.length > 1 && (
        <div className="px-part-actions">
          <div className="cx-row">
            <span>
              部件 {index + 1} · {active.enabled ? '已启用' : '已停用'}
            </span>
            <button onClick={alone}>
              <Eye />
              只看此件
            </button>
            {!active.enabled && <button onClick={() => toggle(index)}>启用此件</button>}
          </div>
          {!active.enabled && (
            <details>
              <summary>切换版本</summary>
              <label>
                替换
                <select
                  aria-label="替换目标"
                  value={swap}
                  onChange={(ev) => setTarget(Number(ev.target.value))}
                >
                  {parts.map(
                    (p, i) =>
                      p.enabled && (
                        <option key={i} value={i}>
                          部件 {i + 1} · {p.asset.label}
                        </option>
                      ),
                  )}
                </select>
              </label>
              <small>
                仅停用部件 {swap + 1} 并启用部件 {index + 1}，其他部件保持原样。
              </small>
              <button
                disabled={parts[swap]?.locked}
                title={parts[swap]?.locked ? '请先解锁替换目标' : undefined}
                onClick={() =>
                  change(
                    parts.map((p, i) => (i === index || i === swap ? { ...p, enabled: i === index } : p)),
                  )
                }
              >
                确认切换版本
              </button>
            </details>
          )}
        </div>
      )}
      {enabled ? (
        <>
          {!c.editing && <Inspect c={c} />}
          <button
            className="px-edit"
            disabled={active?.locked || !active.enabled}
            title={!active.enabled ? '启用当前部件即可修形' : active?.locked ? '先解锁当前部件' : undefined}
            onClick={() => c.editProxy('warp', index)}
          >
            <MousePointer2 />
            在视口修形{count > 1 ? ' · 部件 ' + (index + 1) : ''}
          </button>
          {c.editing && <small>G 移动 · R 旋转 · S 缩放 · Shift+A 添加。局部修形使用照片机位。</small>}
          <details open={c.editing ? undefined : true} className="px-light-options">
            <summary>投影与受光设置</summary>
            <div className="px-influence">
              <div className="cx-row">
                <label className="cx-check">
                  <input
                    type="checkbox"
                    aria-label="模型向外投影"
                    checked={e.flags.cast}
                    onChange={() =>
                      c.patch(
                        [id],
                        (entry) => ({ ...entry, flags: { ...entry.flags, cast: !entry.flags.cast } }),
                        '切换模型投影',
                      )
                    }
                  />
                  向外投影
                </label>
                <label className="cx-check">
                  <input type="checkbox" checked={rig.depth} onChange={() => patch({ depth: !rig.depth })} />
                  使用网格深度
                </label>
              </div>

              <label className="cx-check">
                <input
                  type="checkbox"
                  checked={rig.spatial !== false}
                  onChange={() => patch({ spatial: rig.spatial === false })}
                />
                用模型位置计算入射与距离
              </label>
              <LightingLink c={c} />
              <NormalMix c={c} />
              <Adjust
                label="自身遮光"
                value={rig.occlusion}
                change={(occlusion) => patch({ occlusion }, 'occlusion')}
              />
              <small>自身遮光只减弱新增补光，与向外投影无关。</small>
            </div>
          </details>
        </>
      ) : (
        <p className="px-notice" role="status">
          模型和调整已保留。{e.flags.cast ? '当前用' + shadowShape(c) + '投影' : '向外投影已关闭'}
          ，受光法线使用{normalBalance(e).source}。
        </p>
      )}
      <Status key={active?.asset.provenance?.taskId} ticket={active?.asset.provenance} />
      {enabled && active?.enabled && (
        <>
          <label className="cx-check" title="将底部前缘对到主体的支撑点，防止后缘穿过支撑面">
            <input
              type="checkbox"
              disabled={parts.some((p) => p.enabled && p.locked)}
              checked={rig.grounded}
              onChange={() => patch({ grounded: !rig.grounded })}
            />
            贴合支撑面
          </label>
          {rig.grounded && active.seatFrom && !active.locked && (
            <div className="px-support">
              <small>沿用原来的贴地位置</small>
              <button
                title="仅按当前部件的形状重算支撑，可撤销"
                onClick={() => change(parts.map((p, i) => (i === index ? { ...p, seatFrom: undefined } : p)))}
              >
                单独重算贴地
              </button>
            </div>
          )}
          {active.locked && <small>部件形状已锁定。仍可试灯和检查匹配。</small>}
          <Alignment key={index} c={c} rig={rig} index={index} editable={!active.locked} />

          <Exchange c={c} index={index} />
          <details className="px-block">
            <summary>细碎与半透明边缘</summary>
            <Adjust label="补边投影" value={rig.fringe} change={(fringe) => patch({ fringe }, 'fringe')} />
            <Adjust
              label="边缘透光"
              value={rig.transmission}
              change={(transmission) => patch({ transmission }, 'transmission')}
            />
            <small>用网格外的原片透明度补投影，并对半透明像素近似逆光透射。适合发梢、薄纱和羽毛。</small>
          </details>
        </>
      )}
    </>
  )
}

export function MeshPanel({ c }: Props) {
  const jobs = c.proxies!,
    id = c.active!.id,
    e = c.entry!,
    rig = e.subject?.rig
  const draft = jobs.drafts[id]
  const chosen = c.partIndex,
    pick = c.choosePart
  const { sourceRequest, setSourceRequest } = c
  useLayoutEffect(() => {
    if (sourceRequest === id) {
      setAdding(true)
      setSourceRequest(undefined)
    }
  }, [id, sourceRequest, setSourceRequest])
  const [adding, setAdding] = useState(false)
  // A four-view job can finish while a different object is selected. Bring
  // its views back into focus even if this subject already has a model.
  const waitingViews = draft?.status === 'idle' && !!draft.message && !!draft.views.front
  useLayoutEffect(() => {
    if (waitingViews) setAdding(true)
  }, [waitingViews])
  const [error, fail] = useState('')
  const index = rig?.parts[chosen] ? chosen : (rig?.parts.findLastIndex((p) => p.enabled) ?? -1)
  const status = draft?.status ?? 'idle'
  const fresh = !draft || currentDraft(draft, e)
  const start = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    start.current?.closest('.cx-inspector')?.scrollTo?.(0, 0)
  }, [status, adding])
  const cancel = () => {
    if (c.reviewing) c.show()
    c.end()
    jobs.clear(id, !fresh)
    setAdding(false)
    pick(-1)
    fail('')
  }
  const run = (resume = false) => {
    fail('')
    void jobs
      .execute(id, e, resume ? { resume: true } : { plan: draft.plan! })
      .catch((err) => fail(reason(err)))
  }
  return (
    <div className="px-mesh" ref={start}>
      {c.editing && status === 'idle' && (!rig || c.linked) && <Reference c={c} />}
      {rig && (status !== 'idle' || !fresh || adding) && !c.reviewing && (
        <div className="px-current">
          <small>已绑定的模型</small>
          <SourceRow c={c} source="mesh" detail />
        </div>
      )}
      {draft && !fresh && <p role="alert">原片、蒙版或代理已经改变。旧任务可下载，不能覆盖当前版本。</p>}
      {status === 'running' ? (
        <div className="px-block" role="status">
          <div className="cx-row sx-title">
            <strong>
              <LoaderCircle className="px-busy" />
              {draft.message}
            </strong>
            <small>{draft.receipt?.progress !== undefined && draft.receipt.progress + '%'}</small>
          </div>
          <progress value={draft.file ? undefined : draft.receipt?.progress} max={100} />
          <Elapsed started={draft.started} />
          <small>可以切到其他物件或 2D 继续编辑。请勿刷新。</small>
          {draft.file ? (
            <button onClick={() => jobs.stop(id)}>停止本机匹配</button>
          ) : (
            draft.receipt && <button onClick={() => jobs.pause(id)}>暂停查询</button>
          )}
        </div>
      ) : status === 'error' || status === 'paused' ? (
        <div className="px-block">
          <p role="alert">{draft.message}</p>
          {status === 'paused' && (
            <button className="cx-primary" onClick={() => run(true)}>
              恢复查询
            </button>
          )}
          <button onClick={cancel}>清除本机任务</button>
        </div>
      ) : !fresh ? (
        <>
          {draft.views.front && (
            <ViewSheet
              images={Object.entries(draft.views).flatMap(([label, src]) => (src ? [{ src, label }] : []))}
            />
          )}
          <button onClick={cancel}>清除旧候选</button>
        </>
      ) : status === 'confirm' && draft.plan ? (
        <div className="px-block">
          <div className="cx-row sx-title">
            <strong>{draft.plan.title}</strong>
            <ViewSheet images={planImages(draft.plan)} />
          </div>
          <div className="px-sending">
            {planImages(draft.plan).map(({ src, label }) => (
              <div key={label}>
                <img src={src} alt={label} />
                <small>{label}</small>
              </div>
            ))}
          </div>
          <p>{draft.plan.detail}</p>
          <div className="cx-row cx-equal">
            <button onClick={cancel}>取消</button>
            <button className="sx-commit" onClick={() => run()}>
              确认发送
            </button>
          </div>
        </div>
      ) : status === 'candidate' && draft.candidate ? (
        <Proposal {...{ c, draft, cancel, fail }} />
      ) : !adding && rig ? (
        <>
          <ModelControls {...{ c, rig, index, pick }} />
          {c.editing && !c.linked && !c.reviewing && <Reference c={c} />}
          {!c.reviewing && !c.editing && (
            <button className="cx-wide" onClick={() => setAdding(true)}>
              <Plus />
              添加部件或新版本
            </button>
          )}
        </>
      ) : (
        <>
          {rig && (
            <button
              className="cx-wide"
              onClick={() => {
                if (waitingViews) jobs.setViews(id, e, draft.views)
                setAdding(false)
              }}
            >
              <Undo2 />
              返回已绑定模型
            </button>
          )}
          <Sources key={id} c={c} onError={fail} />
        </>
      )}
      {draft?.file && (
        <button
          className="sx-download"
          onClick={() => saveModel(draft.file!, draft.candidate?.asset.label ?? 'Tripo')}
        >
          <Download />
          保存原始 GLB
        </button>
      )}
      <Status key={draft?.receipt?.taskId} ticket={draft?.receipt} />
      {error && <p role="alert">{error}</p>}
    </div>
  )
}
