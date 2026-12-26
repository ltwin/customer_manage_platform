import { photographer } from '../shootbinding/version.ts'
import { useState } from 'react'
import { ArrowLeft, Clapperboard, List, LayoutGrid, Sparkles, Undo2, Redo2, X } from 'lucide-react'
import { Button, IconButton, Segmented } from '../shootplan/ui/components.tsx'
import { useBook, type Host, type Book } from './useBook.ts'
import { Desk } from './Desk.tsx'
import { Review } from './Review.tsx'
import { Field } from './Field.tsx'
import { sequence } from './schedule.ts'
import { statusOf } from '../shootplan/plan.ts'

function Header({ b }: { b: Book }) {
  const { host, mode, go, plan } = b
  const [last, setLast] = useState<'gallery' | 'list'>('gallery')
  const items = sequence(plan, 'field')
  return (
    <header className="bk-header">
      <IconButton label="返回画布" onClick={() => void b.close()}>
        <ArrowLeft size={18} />
      </IconButton>
      <strong title={b.view?.title}>{host.canvas.project_name}</strong>
      <span className="bk-sync">{b.sync === '已保存' ? '' : b.sync}</span>
      {mode === 'review' ? (
        <Button variant="ghost" onClick={() => go(last)}>
          返回分镜
        </Button>
      ) : (
        <Segmented
          label="策划视图"
          value={mode === 'list' ? 'list' : 'gallery'}
          options={[
            {
              value: 'gallery',
              label: (
                <>
                  <LayoutGrid size={14} />
                  分镜板
                </>
              ),
            },
            {
              value: 'list',
              label: (
                <>
                  <List size={16} />
                  {photographer ? '拍摄清单' : '排期表'}
                </>
              ),
            },
          ]}
          onChange={(v) => {
            setLast(v)
            go(v)
          }}
        />
      )}
      <span className="bk-fill" />
      <div className="bk-undo">
        <IconButton label="撤销" disabled={!b.canUndo} onClick={() => b.apply(true)}>
          <Undo2 size={15} />
        </IconButton>
        <IconButton label="重做" disabled={!b.canRedo} onClick={() => b.apply(false)}>
          <Redo2 size={15} />
        </IconButton>
      </div>
      <Button
        variant={host.agentOpen ? 'default' : 'ghost'}
        icon={<Sparkles size={15} />}
        onClick={() => host.setAgent(!host.agentOpen)}
      >
        助手
      </Button>
      {items.length > 0 && (
        <Button
          variant="primary"
          icon={<Clapperboard size={15} />}
          onClick={() =>
            go('field', mode === 'review' ? b.focus : items.find((s) => statusOf(s) !== 'done')?.id)
          }
        >
          现场单
        </Button>
      )}
    </header>
  )
}
export function Workspace(host: Host) {
  const b = useBook(host)
  const { mode, view, error, note, missing } = b
  const message = error || note || (missing.length ? '部分场景暂不可读，已保留原图' : '')
  return (
    <section
      className={'bk ' + (mode === 'field' ? 'sp-paper' : 'sp-workspace') + (host.agentOpen ? ' split' : '')}
      data-book={host.id}
      data-photo={photographer || undefined}
    >
      {mode !== 'field' && <Header b={b} />}
      {message && (
        <div role="alert" className="bk-notice">
          {message}
          {note && !error ? (
            <IconButton label="关闭提示" onClick={() => b.report('')}>
              <X size={14} />
            </IconButton>
          ) : (
            <Button onClick={() => void b.reload()}>重新读取</Button>
          )}
        </div>
      )}
      {!view ? (
        <p>正在打开策划…</p>
      ) : mode === 'field' ? (
        <Field b={b} />
      ) : mode === 'review' ? (
        <Review b={b} />
      ) : (
        <Desk b={b} />
      )}
    </section>
  )
}
