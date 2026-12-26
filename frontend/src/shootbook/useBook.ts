import { useCallback, useEffect, useRef, useState } from 'react'
import type { DocumentHost } from '../creative-canvas/editor/documentExtension.ts'
import { usePlan } from '../shootdemo/usePlan.ts'
import { storedFacts } from '../shootdemo/useShotMode.ts'
import { sourceKey, useSources } from '../shootplan/sources.ts'
import { boardFor, emptyBoard } from '../shootdemo/board.ts'
import { atMarker, newShot, type Board, type Plan, type Shot } from '../shootdemo/data.ts'
import { applyPreviews, mergePlan } from '../shootdemo/editions.ts'
import { addReference } from '../shootstudio/characters.ts'
import { clearPlanLink } from '../shootdemo/planLink.ts'
import { removeShot } from './schedule.ts'

export type Surface = 'gallery' | 'list' | 'review' | 'field'
export type Book = ReturnType<typeof useBook>
export type Host = DocumentHost & { id: string }
type Step = { before: Plan; after: Plan; key: string; at: number }

export function useBook(host: Host) {
  const state = usePlan(host.id)
  const { view, edit, flush } = state
  const [note, report] = useState('')
  const [busy, working] = useState(false)
  const param = new URLSearchParams(location.hash.split('?')[1])
  const [mode, setMode] = useState<Surface>(() =>
    param.get('field') === host.id ? 'field' : param.has('shot') ? 'review' : 'gallery',
  )
  const [focus, pick] = useState(param.get('shot') ?? '')
  useEffect(() => {
    const query = new URLSearchParams(location.hash.split('?')[1])
    if (query.get('field') === host.id || query.get('plan') === host.id) return
    query.delete('field')
    query.set('plan', host.id)
    location.replace(location.href.split('?')[0] + '?' + query.toString())
  }, [host.id])
  const history = useRef<{ past: Step[]; future: Step[] }>({ past: [], future: [] })
  const sources = useSources(
    view?.plan,
    host.canvas.nodes.flatMap((n) =>
      n.metadata.type_key === 'core.scene' && n.data.document_id ? [n.data.document_id] : [],
    ),
    state.changed,
  )
  const plan: Plan = view?.plan ?? {
    shots: [],
    order: [],
    story: '',
    place: '',
    limits: '',
    character: '',
    prep: '',
  }
  const board = view ? boardFor(view) : emptyBoard()
  const factsFor = (s: Shot) => storedFacts(s) ?? atMarker(sources.sources[sourceKey(s)], s.marker)?.facts
  const submit = (after: Plan, key = '') => {
    if (after === plan) return
    const { past } = history.current
    const now = Date.now()
    const last = past.at(-1)
    if (key && last?.key === key && now - last.at < 1200 && last.after === plan) {
      last.after = after
      last.at = now
    } else past.push({ before: plan, after, key, at: now })
    if (past.length > 50) past.shift()
    history.current.future = []
    report('')
    edit(after)
  }
  const apply = useCallback(
    (reverse: boolean) => {
      const { past, future } = history.current
      const from = reverse ? past : future
      const step = from.at(-1)
      if (!step || !view) return
      try {
        const fromPlan = reverse ? step.after : step.before
        const toPlan = reverse ? step.before : step.after
        const restore = {
          ...toPlan,
          shots: toPlan.shots.map((s) => {
            const current = fromPlan.shots.find((x) => x.id === s.id)
            if (!current) return s
            const delta = { ...s }
            for (const key of Object.keys(current))
              if (!Object.hasOwn(s, key)) Object.assign(delta, { [key]: undefined })
            return delta
          }),
        }
        for (const key of Object.keys(fromPlan))
          if (!Object.hasOwn(toPlan, key)) Object.assign(restore, { [key]: undefined })
        const next = mergePlan(fromPlan, restore, view.plan)
        from.pop()
        ;(reverse ? future : past).push(step)
        edit(next)
        report('')
      } catch {
        report('该处已有其他修改，请保留当前版本并核对。')
      }
    },
    [edit, view],
  )
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (
        !(e.ctrlKey || e.metaKey) ||
        e.key.toLowerCase() !== 'z' ||
        e.defaultPrevented ||
        document.querySelector('dialog[open],.pc-camera')
      )
        return
      if (
        e.target instanceof Element &&
        e.target.closest('input,textarea,[contenteditable=true],.cc-agent-panel')
      )
        return
      e.preventDefault()
      e.stopPropagation()
      apply(!e.shiftKey)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [apply])
  function change(s: Shot, patch: Partial<Shot>, group = false) {
    submit(
      { ...plan, shots: plan.shots.map((v) => (v.id === s.id ? { ...v, ...patch } : v)) },
      group ? s.id + Object.keys(patch).join() : '',
    )
  }
  function conditions(p: Partial<Board>) {
    submit({ ...plan, board: { ...board, ...p } }, 'board' + Object.keys(p).join())
  }
  function go(next: Surface, id = '') {
    setMode(next)
    pick(id)
    if (next === 'field') host.setAgent(false)
    const query = new URLSearchParams(location.hash.split('?')[1])
    query.delete('field')
    query.delete('plan')
    query.delete('shot')
    query.delete('candidate')
    query.set(next === 'field' ? 'field' : 'plan', host.id)
    if (id && (next === 'field' || next === 'review')) query.set('shot', id)
    const href = location.href.split('?')[0] + '?' + query.toString()
    if (location.href !== href) location.replace(href)
  }
  async function upload(files: File[], target?: Shot) {
    if (!files.length || busy) return
    working(true)
    try {
      const refs: Board['refs'] = []
      for (const file of files) {
        report('正在导入 ' + (refs.length + 1) + ' / ' + files.length)
        const placed = await addReference(host.canvas.id, file)
        refs.push({ id: crypto.randomUUID(), source: placed.id, label: '构图', note: '' })
      }
      host.refresh()
      const fresh = refs.map((ref, i) => ({
        ...newShot(files[i].name.replace(/\.[^.]+$/, '').slice(0, 60) || '分镜'),
        reference: ref.id,
      }))
      const shots = target
        ? plan.shots.map((s) => (s.id === target.id ? { ...s, reference: refs[0].id } : s))
        : [...plan.shots, ...fresh]
      const order = target ? plan.order : [...plan.order, ...fresh.map((s) => s.id)]
      submit({ ...plan, shots, order, board: { ...board, refs: [...board.refs, ...refs] } })
    } catch (e) {
      report((e as Error).message)
    } finally {
      working(false)
    }
  }
  function add(text: string) {
    const s = newShot(text.trim().slice(0, 24) || '镜头 ' + (plan.shots.length + 1))
    s.framing = text.trim()
    submit({ ...plan, shots: [...plan.shots, s], order: [...plan.order, s.id] })
  }
  const close = async () => {
    if (!busy && (await flush())) {
      clearPlanLink(host.canvas.id, host.id)
      host.close()
    }
  }
  const remove = (s: Shot) => {
    if (s.protected) {
      report('请先解锁这一镜')
      return
    }
    submit(removeShot(plan, s.id))
    if (mode === 'review') go('gallery')
  }
  const adopt = (s: Shot, patch: Partial<Shot>) => {
    try {
      submit(applyPreviews(plan, [{ base: s, patch }]))
    } catch (e) {
      report((e as Error).message)
    }
  }
  return {
    ...state,
    ...sources,
    factsFor,
    host,
    plan,
    board,
    submit,
    apply,
    close,
    mode,
    go,
    focus,
    change,
    conditions,
    upload,
    add,
    remove,
    adopt,
    note,
    report,
    busy,
    working,
    canUndo: !!history.current.past.length,
    canRedo: !!history.current.future.length,
  }
}
