import { useContext, useState } from 'react'
import { Check } from 'lucide-react'
import { RoomContext } from '../shootroom/host.ts'
import { StudyConversation } from './scope.ts'
import { DraftDialog } from './DraftDialog.tsx'
import { Photo } from './Picker.tsx'
import { chosen, replaceRow } from './group.ts'
import { numberLabel } from './choices.ts'
import { filed, fileGroup } from './file.ts'
import { visibleSelection } from './materials.ts'
import { rehearsal } from './script.ts'
import { currentJob } from './jobState.ts'
import type { ReviewProps } from './Planner.tsx'

export function CandidateReview({ g, update, close, locked, notice, pending }: ReviewProps) {
  const bridge = useContext(RoomContext)
  const conversation = useContext(StudyConversation)
  const [active, focus] = useState(g.rows.find((r) => r.pictures.length)!.id)
  const [refine, choose] = useState<string[]>()
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const current = g.rows.find((r) => r.id === active)!
  const pic = chosen(current) ?? current.pictures[0]
  const ready = g.rows.filter((r) => chosen(r)?.revision === r.revision)
  const complete = ready.length === g.rows.length
  async function next() {
    const room = bridge.current
    if (!room || busy || locked) return
    if (room.host.agentState) return fail('请等当前对话完成后继续。')
    wait(true)
    fail('')
    try {
      if (!refine) {
        const node = await fileGroup(room.host.canvas.id, g, update)
        if (bridge.current?.host.canvas.id !== room.host.canvas.id) return
        room.host.refresh([node.id])
        close()
        room.host.open(node)
        return
      }
      const rows = ready
        .filter((r) => refine.includes(r.id))
        .map((r) => ({ ...r, pick_revisions: [chosen(r)!.source] }))
      if (!rows.length || rows.length !== refine.length) return fail('有初稿与脚本版本不一致，请重新选择。')
      const selected = { ...g, rows }
      const req = rehearsal(selected)
      const canvas = await visibleSelection(room.host.canvas.id, selected)
      const refs = req.ids.map((id) =>
        canvas.nodes.find((n) => n.data.content_revision_id === id && n.content?.kind === 'image'),
      )
      if (
        refs.some((n) => !n) ||
        bridge.current?.host.canvas.id !== canvas.id ||
        bridge.current.host.agentState
      )
        throw Error('画布或助手状态已变化，请核对选中的初稿。')
      room.host.refresh()
      room.follow(
        req.text,
        'shoot-audition',
        true,
        refs.filter((n) => !!n),
        conversation,
      )
      close()
    } catch (e) {
      fail((e as Error).message)
    } finally {
      wait(false)
    }
  }
  return (
    <DraftDialog title={refine ? '选哪些镜头试摆白模？' : '挑选分镜初稿'} close={close} busy={busy}>
      <div className="rs-draft-work rs-candidates">
        <nav aria-label="逐镜选片">
          {g.rows.map((r, i) => (
            <section key={r.id}>
              <div className="rs-bar">
                {refine && (
                  <input
                    type="checkbox"
                    aria-label={'精修第 ' + (i + 1) + ' 镜'}
                    checked={refine.includes(r.id)}
                    disabled={busy || !ready.includes(r)}
                    onChange={() =>
                      choose(refine.includes(r.id) ? refine.filter((x) => x !== r.id) : [...refine, r.id])
                    }
                  />
                )}
                <b>
                  {numberLabel(i)}　{r.title}
                </b>
                <small>
                  {!r.pictures.length
                    ? currentJob(g, r)
                      ? ''
                      : '待出图'
                    : !chosen(r)
                      ? '待选'
                      : !ready.includes(r)
                        ? '脚本已改'
                        : ' ' + r.aspect}
                </small>
              </div>
              {!busy && notice(r)}
              <div className="rs-draft-strip">
                {r.pictures.map((p) => (
                  <button
                    key={p.source}
                    disabled={busy || locked}
                    aria-pressed={r.chosen === p.source}
                    aria-label={'采用 ' + p.label}
                    onClick={() => {
                      focus(r.id)
                      if (refine && p.revision !== r.revision) choose(refine.filter((id) => id !== r.id))
                      update(replaceRow(g, r.id, { chosen: p.source }))
                    }}
                  >
                    <Photo pic={p} />
                    {r.chosen === p.source && <Check size={15} />}
                  </button>
                ))}
              </div>
            </section>
          ))}
        </nav>
        <section>
          <div className="rs-draft-preview">
            <Photo key={pic.source} pic={pic} />
          </div>
          <strong>
            {current.title} · {pic.label}
          </strong>
          <p>{current.beat}</p>
        </section>
      </div>
      {error && <p role="alert">{error}</p>}
      <footer>
        <small>
          {refine
            ? '将所选初稿作为动作和机位参考。试摆后再决定是否打光与渲染。'
            : '点图换选，选择自动保留。初稿满意就能直接收录。'}
        </small>
        <button
          disabled={busy || !ready.length || locked}
          onClick={() => choose(refine ? undefined : ready.map((r) => r.id))}
        >
          {refine ? '返回选片' : '白模精修…'}
        </button>
        <button
          className="rs-primary"
          disabled={busy || locked || pending || (refine ? !refine.length : !complete)}
          onClick={() => void next()}
        >
          {busy
            ? '处理中…'
            : refine
              ? '试摆 ' + refine.length + ' 镜白模'
              : filed(g)
                ? '打开拍摄策划'
                : g.plan
                  ? '更新拍摄策划'
                  : '用初稿收录策划'}
        </button>
      </footer>
    </DraftDialog>
  )
}
