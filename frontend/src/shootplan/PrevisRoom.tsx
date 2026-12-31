import {liveSourceKey} from '../creative-scene/shots/source.ts'
import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  ArrowLeft,
  Box,
  Camera,
  Check,
  Columns2,
  Lightbulb,
  ListTree,
  Sparkles,
  Trash2,
} from 'lucide-react'
import type { Shot, ShotPriority, ShotStatus } from '../shootdemo/data.ts'
import { atMarker, newShot, variants } from '../shootdemo/data.ts'
import { edition, type PreviewPatch } from '../shootdemo/editions.ts'
import { freeze } from '../shootexpo/data.ts'
import { referenceOf } from '../shootdemo/board.ts'
import { Picture } from '../shootdemo/Elements.tsx'
import { LightPlan } from '../shootdemo/LightPlan.tsx'
import { ModeImage } from '../shootdemo/ShotModes.tsx'
import { ShotImage } from '../shootdemo/Sequence.tsx'
import { preferredMode, storedFacts } from '../shootdemo/useShotMode.ts'
import { methods } from '../shootdemo/data.ts'
import type { SceneDocument } from '../creative-scene/api.ts'
import type { WorkspaceProps } from './App.tsx'
import { sourceKey } from './sources.ts'
import { durationOf, orderedShots, priorityOf, statusOf, statusPatch, moveItem } from './plan.ts'
import { suggestionsOf } from './suggestions.ts'
import { SuggestionList } from './Suggestions.tsx'
import {
  Button,
  Chip,
  EmptyState,
  Field,
  IconButton,
  Segmented,
  StatusPill,
  cx,
  priorityOptions,
  statusLabel,
} from './ui/components.tsx'

type Layer = 'reference' | 'clay' | 'lit' | 'still'
const layerLabels: Record<Layer, string> = { reference: '参考', clay: '结构', lit: '试灯', still: '成图' }
const num = (i: number) => String(i + 1).padStart(2, '0')

type Props = WorkspaceProps & { shotId: string }

function layersOf(shot: Shot, board: WorkspaceProps['board']): Layer[] {
  const list: Layer[] = []
  if (referenceOf(board, shot.reference)) list.push('reference')
  if (shot.marker || shot.clay || shot.lit || shot.still) list.push('clay')
  if (shot.marker && (shot.lit || storedFacts(shot)?.lit)) list.push('lit')
  if (shot.still) list.push('still')
  if (list.length === 0 && shot.reference) list.push('reference')
  return list
}

function LayerView({
  layer,
  shot,
  board,
  sources,
  doc,
}: {
  layer: Layer
  shot: Shot
  board: WorkspaceProps['board']
  sources: WorkspaceProps['sources']
  doc?: SceneDocument
}) {
  if (layer === 'reference') {
    const ref = referenceOf(board, shot.reference)
    return ref ? <Picture item={ref} /> : <span>没有参考图</span>
  }
  const scene = doc ?? sources[sourceKey(shot)]
  if (layer === 'still' && shot.still)
    return <Picture item={{ id: shot.id, source: shot.still, label: shot.name, note: '' }} />
  return <ModeImage shot={shot} scene={scene} mode={layer} />
}

export function PrevisRoom(props: Props) {
  const { plan, board, sources, shotId, go, update, remove, canvas } = props
  const navigate = useNavigate()
  const shots = orderedShots(plan, 'field')
  const shot = shots.find((s) => s.id === shotId) ?? shots[0]
  const index = shot ? shots.indexOf(shot) : -1
  return (
    <div className="sp-previs">
      <aside className="sp-previs__rail" aria-label="镜头列表">
        <div className="sp-previs__rail-head">
          <strong>预演室</strong>
          <span className="sp-hint">{shots.length} 镜</span>
        </div>
        {shots.map((s, i) => (
          <button
            key={s.id}
            type="button"
            className={cx('sp-previs__thumb', shot?.id === s.id && 'is-active')}
            aria-pressed={shot?.id === s.id}
            onClick={() => go('previs', { shot: s.id })}
          >
            <span className="sp-previs__thumb-pic">
              <ShotImage shot={s} board={board} sources={sources} />
            </span>
            <span className="sp-previs__thumb-text">
              <strong>
                {num(i)} {s.name}
              </strong>
              <small>
                {statusLabel[statusOf(s)]} · {durationOf(s)} 分
              </small>
            </span>
          </button>
        ))}
        {!shots.length && <p className="sp-hint sp-pad">计划表里还没有镜头。</p>}
      </aside>

      {!shot ? (
        <div className="sp-previs__empty">
          <EmptyState
            icon={<Camera size={28} strokeWidth={1.4} />}
            title="先有一镜，再来预演"
            action={
              <Button variant="primary" onClick={() => go('desk')}>
                回策划台
              </Button>
            }
          >
            在策划台写一句话或拖入参考图，就能开始预演。
          </EmptyState>
        </div>
      ) : (
        <ShotStage
          key={shot.id}
          {...props}
          shot={shot}
          index={index}
          shots={shots}
          onMove={(by) => {
            const ids = shots.map((x) => x.id)
            const to = index + by
            if (to < 0 || to >= ids.length) return
            const next = moveItem(ids, index, to)
            update({ order: next, orders: { story: plan.orders?.story, delivery: plan.orders?.delivery, field: next } })
          }}
          onRemove={() => {
            if (confirm('从策划移除「' + shot.name + '」？3D 场景与参考图保留。')) remove(shot)
          }}
          onRehearse={() => navigate('/creative/canvases/' + canvas.id + '/rehearse')}
        />
      )}
    </div>
  )
}

function ShotStage({
  shot,
  index,
  shots,
  onMove,
  onRemove,
  onRehearse,
  board,
  sources,
  plan,
  change,
  savePreviews,
  flush,
  go,
  openCanvas,
}: Props & {
  shot: Shot
  index: number
  shots: Shot[]
  onMove: (by: number) => void
  onRemove: () => void
  onRehearse: () => void
}) {
  const layers = layersOf(shot, board)
  const [mode, setMode] = useState<'single' | 'compare'>('single')
  const [layer, setLayer] = useState<Layer>(() => {
    const preferred = preferredMode(shot)
    if (layers.includes(preferred)) return preferred
    return layers[0] ?? 'clay'
  })
  const [left, setLeft] = useState<Layer>(() => (layers.includes('reference') ? 'reference' : layers[0] ?? 'clay'))
  const [right, setRight] = useState<Layer>(() => {
    if (layers.includes('lit')) return 'lit'
    if (layers.includes('still')) return 'still'
    return layers[layers.length - 1] ?? 'clay'
  })
  const [split, setSplit] = useState(50)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const [candidates, setCandidates] = useState<{ marker: string; name: string; doc: SceneDocument }[]>([])
  const current = sources[liveSourceKey(shot)]
  const chosen = sources[sourceKey(shot)]
  const live = atMarker(current, shot.marker)
  const original = atMarker(chosen, shot.marker)
  const liveFacts = live?.facts
  const facts = liveFacts ?? storedFacts(shot)
  const different = !!(shot.adopted && live && original && live.signature !== original.signature)
  const scene = candidates.find((c) => c.marker === shot.marker)?.doc ?? chosen
  const ratio = facts?.aspect ? facts.aspect.replace(':', ' / ') : '3 / 2'
  const layerOptions = layers.map((l) => ({ value: l, label: layerLabels[l] }))
  const suggestions = useMemo(
    () => suggestionsOf(plan, sources, board, shot.id),
    [plan, sources, board, shot.id],
  )

  async function adopt() {
    if (!current || !live || !shot.marker || busy) return
    setBusy(true)
    setProblem('')
    try {
      if (!(await flush())) return
      const clay = await freeze(current, shot.marker)
      const patch = edition({
        ...newShot(shot.name, current.id, shot.marker),
        adopted: current.revision,
        clay,
        facts: live.facts,
      })
      if (await savePreviews([{ base: shot, patch } as PreviewPatch])) setProblem('')
    } catch (e) {
      setProblem((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function branch() {
    if (!current || !shot.marker || busy) return
    setBusy(true)
    setProblem('')
    try {
      if (!(await flush())) return
      const result = await variants(current, shot.marker)
      setCandidates((old) => [
        ...old,
        ...result.markers.map((m) => ({ marker: m.id, name: m.name, doc: result.doc })),
      ])
      setProblem('已在同一帧增加两个候选机位，只保留在预演室。')
    } catch (e) {
      setProblem((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  function pickCandidate(c: { marker: string; name: string; doc: SceneDocument }) {
    change(shot, { scene: c.doc.id, marker: c.marker, adopted: '' })
    setCandidates((old) => old.filter((x) => x !== c))
  }

  return (
    <div className="sp-previs__stage">
      <header className="sp-stage__head">
        <Button size="sm" variant="ghost" icon={<ArrowLeft size={15} />} onClick={() => go('desk')}>
          策划台
        </Button>
        <span className="sp-shot__num">{num(index)}</span>
        <input
          className="sp-input sp-input--bare sp-stage__name"
          aria-label="镜头名"
          value={shot.name}
          onChange={(e) => change(shot, { name: e.target.value })}
        />
        <StatusPill status={statusOf(shot)} />
        <span className="sp-top__spacer" />
        <Button size="sm" variant="ghost" icon={<ListTree size={15} />} onClick={() => go('field', { shot: shot.id })}>
          看现场单
        </Button>
        <Button size="sm" variant="ghost" icon={<Box size={15} />} onClick={onRehearse} title="在 3D 场景里调整姿态与机位">
          3D 调整
        </Button>
        <Button size="sm" variant="ghost" icon={<Sparkles size={15} />} onClick={openCanvas} title="请助手补口令或出新角度">
          助手
        </Button>
      </header>

      {problem && (
        <div className="sp-stage__note" role="status">
          {problem}
        </div>
      )}

      <div className="sp-stage__main">
        <div className="sp-stage__viewer">
          <div className="sp-stage__toolbar">
            <Segmented
              size="sm"
              label="查看方式"
              value={mode}
              options={[
                { value: 'single', label: '单图' },
                { value: 'compare', label: '对比', title: '在结构、试灯、成图与参考之间滑动对比' },
              ]}
              onChange={setMode}
            />
            {mode === 'single' ? (
              layers.length > 1 ? (
                <Segmented size="sm" label="画面层" value={layer} options={layerOptions} onChange={setLayer} />
              ) : null
            ) : (
              <div className="sp-compare__picks">
                <Segmented
                  size="sm"
                  label="左侧画面"
                  value={left}
                  options={layerOptions}
                  onChange={setLeft}
                />
                <Columns2 size={14} />
                <Segmented
                  size="sm"
                  label="右侧画面"
                  value={right}
                  options={layerOptions}
                  onChange={setRight}
                />
              </div>
            )}
          </div>

          {!shot.marker && !shot.still && !shot.reference && !shot.guide ? (
            <EmptyState
              icon={<Camera size={28} strokeWidth={1.4} />}
              title="这一镜还没有画面"
              action={
                <Button variant="primary" onClick={onRehearse} icon={<Box size={15} />}>
                  去 3D 场景搭一版
                </Button>
              }
            >
              可以在 3D 场景里搭机位，或在策划台为它挑一张参考图。
            </EmptyState>
          ) : mode === 'single' ? (
            <div className="sp-stage__frame" style={{ aspectRatio: ratio }}>
              <LayerView layer={layer} shot={shot} board={board} sources={sources} doc={scene} />
            </div>
          ) : (
            <div className="sp-compare" style={{ aspectRatio: ratio }}>
              <div className="sp-compare__base">
                <LayerView layer={left} shot={shot} board={board} sources={sources} doc={scene} />
              </div>
              <div className="sp-compare__over" style={{ clipPath: `inset(0 0 0 ${split}%)` }}>
                <LayerView layer={right} shot={shot} board={board} sources={sources} doc={scene} />
              </div>
              <span className="sp-compare__tag sp-compare__tag--l">{layerLabels[left]}</span>
              <span className="sp-compare__tag sp-compare__tag--r">{layerLabels[right]}</span>
              <span className="sp-compare__line" style={{ left: split + '%' }} aria-hidden />
              <label className="sp-sr" htmlFor="sp-compare-slider">
                滑动对比
              </label>
              <input
                id="sp-compare-slider"
                className="sp-compare__slider"
                type="range"
                min={0}
                max={100}
                value={split}
                onChange={(e) => setSplit(Number(e.target.value))}
              />
            </div>
          )}

          <div className="sp-stage__facts">
            {facts ? (
              <>
                <Chip>
                  <Camera size={12} /> {facts.mm} mm · {facts.aspect}
                </Chip>
                {live?.problem ? (
                  <Chip tone="warn">{live.problem}</Chip>
                ) : (
                  <>
                    {live?.facts && live.facts.people.length > 0 && liveFacts && (
                      <Chip>
                        退距{' '}
                        {Math.min(
                          ...liveFacts.people.map((p) =>
                            Math.hypot(
                              liveFacts.camera[0] - p.at[0],
                              liveFacts.camera[1] - p.at[1],
                              liveFacts.camera[2] - p.at[2],
                            ),
                          ),
                        ).toFixed(1)}{' '}
                        m
                      </Chip>
                    )}
                    <Chip>机高 {facts.camera[1].toFixed(2)} m</Chip>
                    {facts.lamps.length > 0 && (
                      <Chip>
                        <Lightbulb size={12} /> {facts.lamps.length} 盏灯
                      </Chip>
                    )}
                  </>
                )}
              </>
            ) : (
              <span className="sp-hint">还没有 3D 预演数据；可以先写口令和用光，稍后再预演。</span>
            )}
            {different && <Chip tone="warn">场景已更新，与采用版不同</Chip>}
          </div>

          <div className="sp-stage__actions">
            {live && shot.marker && (
              <Button variant="primary" icon={<Check size={15} />} disabled={busy} onClick={() => void adopt()}>
                {different ? '用新版' : '用这张'}
              </Button>
            )}
            {live && shot.marker && (
              <Button variant="ghost" disabled={busy} onClick={() => void branch()} title="围绕当前取景中心左右各旋转约 25°，同帧保留姿态">
                试两个机位
              </Button>
            )}
            {candidates.length > 0 && (
              <div className="sp-candidates" role="group" aria-label="候选机位">
                <span className="sp-hint">候选机位（只在预演室）</span>
                {candidates.map((c) => (
                  <button key={c.marker} type="button" className="sp-candidate" onClick={() => pickCandidate(c)}>
                    {c.name} · 用这个机位
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        <aside className="sp-stage__side">
          <div className="sp-stage__side-head">
            <strong>单镜安排</strong>
            <IconButton label="上移" size="sm" disabled={index === 0} onClick={() => onMove(-1)}>
              ↑
            </IconButton>
            <IconButton label="下移" size="sm" disabled={index === shots.length - 1} onClick={() => onMove(1)}>
              ↓
            </IconButton>
            <IconButton label="移除镜头" size="sm" onClick={onRemove}>
              <Trash2 size={15} />
            </IconButton>
          </div>
          {suggestions.length > 0 && (
            <section className="sp-stage__suggestions" aria-label="这一镜的助手建议">
              <strong>助手建议</strong>
              <SuggestionList
                suggestions={suggestions}
                limit={3}
                onApply={(_, patch) => change(shot, patch)}
                onAction={(kind) => {
                  if (kind === 'field') go('field', { shot: shot.id })
                  else if (kind === 'order') go('desk', { order: 'field' })
                  else if (current && shot.marker) void branch()
                  else onRehearse()
                }}
              />
            </section>
          )}
          <Field label="优先级">
            <Segmented
              size="sm"
              label="优先级"
              value={priorityOf(shot)}
              options={priorityOptions}
              onChange={(value: ShotPriority) => change(shot, { priority: value })}
            />
          </Field>
          <Field label="状态">
            <Segmented
              size="sm"
              label="状态"
              value={statusOf(shot)}
              options={(['todo', 'done', 'redo'] as const).map((value) => ({ value, label: statusLabel[value] }))}
              onChange={(value: ShotStatus) => change(shot, statusPatch(value))}
            />
          </Field>
          <Field label="动作口令">
            <textarea
              className="sp-input"
              rows={3}
              placeholder="写一句能当场照做的口令"
              value={shot.cue}
              onChange={(e) => change(shot, { cue: e.target.value })}
            />
          </Field>
          <Field label="构图意图">
            <textarea
              className="sp-input"
              rows={2}
              value={shot.framing}
              onChange={(e) => change(shot, { framing: e.target.value })}
            />
          </Field>
          <Field label="用光">
            <textarea
              className="sp-input"
              rows={2}
              value={shot.light}
              onChange={(e) => change(shot, { light: e.target.value })}
            />
          </Field>
          <Field label="补拍与合成素材">
            <textarea
              className="sp-input"
              rows={2}
              value={shot.need}
              onChange={(e) => change(shot, { need: e.target.value })}
            />
          </Field>
          <div className="sp-row">
            <Field label="制作方式">
              <select
                className="sp-input"
                aria-label="制作方式"
                value={shot.method}
                onChange={(e) => change(shot, { method: e.target.value })}
              >
                {Array.from(new Set([...methods, shot.method])).map((m) => (
                  <option key={m}>{m}</option>
                ))}
              </select>
            </Field>
            <Field label="预估时长（分钟）">
              <input
                className="sp-input"
                type="number"
                min={1}
                max={240}
                value={durationOf(shot)}
                onChange={(e) => change(shot, { duration: Math.max(1, Number(e.target.value) || 1) })}
              />
            </Field>
          </div>
          <Field label="拍摄时段 / 开拍时间">
            <input
              className="sp-input"
              placeholder="时刻或第几分"
              value={shot.time}
              onChange={(e) => change(shot, { time: e.target.value })}
            />
          </Field>
          {facts && facts.lamps.length > 0 && (
            <div className="sp-stage__light">
              <LightPlan facts={facts} compact />
            </div>
          )}
          <p className="sp-hint">
            第 {index + 1} / {shots.length} 镜 · 计划「{plan.story ? plan.story.slice(0, 12) + '…' : '未写故事'}」
          </p>
        </aside>
      </div>
    </div>
  )
}
