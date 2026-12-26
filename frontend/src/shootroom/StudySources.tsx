import { version } from '../shootbinding/version.ts'
import { useEffect, useRef, useState } from 'react'
import { ArrowUpRight, ExternalLink, Image as Picture, Download } from 'lucide-react'
import * as api from '../creative-canvas/editor/api.ts'
import type { Batch, Research } from './study.ts'

export function SourceList({ r }: { r: Research }) {
  const [more, all] = useState(false)
  return (
    <div className="sr-links">
      {r.sources.slice(0, more ? undefined : 3).map((s) => (
        <a key={s.url} href={s.url} target="_blank" rel="noopener noreferrer" title={s.url}>
          <small>{s.read ? '已读正文' : '检索摘要'}</small>
          <span>{s.title}</span>
          <ArrowUpRight size={14} />
        </a>
      ))}
      {r.sources.length > 3 && (
        <button type="button" onClick={() => all(!more)}>
          {more ? '收起来源' : '全部 ' + r.sources.length + ' 条来源'}
        </button>
      )}
    </div>
  )
}
export function ImageBatch({
  batch,
  disabled,
  save,
}: {
  batch: Batch
  disabled: boolean
  save: (batch: Batch, selection: number[]) => void
}) {
  const [marked, set] = useState<number[]>([])
  const [full, show] = useState(false)
  const [previews, setImages] = useState<Record<number, string>>({})
  const [large, zoom] = useState(0)
  const [reading, start] = useState(false)
  const signal = useRef<AbortController | null>(null)
  useEffect(() => () => signal.current?.abort(), [])
  async function load(numbers: number[]) {
    const account = api.currentAccount()
    if (reading || !account) return
    const controller = new AbortController()
    signal.current = controller
    start(true)
    try {
      for (const n of numbers) {
        if (controller.signal.aborted) break
        try {
          const res = await api.send<{ image: string }>(
            account,
            '/' + version + '/reference-preview',
            JSON.stringify({ run: batch.run, block: batch.block, indices: [n - 1] }),
            crypto.randomUUID(),
            controller.signal,
          )
          if (!controller.signal.aborted)
            setImages((old) => ({ ...old, [n]: 'data:image/jpeg;base64,' + res.image }))
        } catch {
          if (!controller.signal.aborted) setImages((old) => ({ ...old, [n]: '' }))
        }
      }
    } finally {
      if (!controller.signal.aborted) start(false)
    }
  }
  const sorted = [...batch.hits].sort((a, b) => Number(b.pick) - Number(a.pick))
  const top = sorted.slice(0, 3)
  const missing = top.filter((x) => !Object.hasOwn(previews, x.number))
  return (
    <div className="sr-batch">
      {!!missing.length && (
        <button
          className="btn sr-preview-first"
          disabled={reading}
          onClick={() => void load(missing.map((x) => x.number))}
        >
          <Picture size={14} />
          {reading ? '加载中…' : '预览前 ' + top.length + ' 张候选'}
        </button>
      )}
      {sorted.slice(0, full ? undefined : 3).map((hit) => (
        <div key={hit.number}>
          <input
            type="checkbox"
            aria-label={'选择候选 ' + hit.number}
            checked={marked.includes(hit.number)}
            disabled={disabled || (!marked.includes(hit.number) && marked.length >= 4)}
            onChange={(e) =>
              set(e.currentTarget.checked ? [...marked, hit.number] : marked.filter((k) => k !== hit.number))
            }
          />
          {previews[hit.number] ? (
            <button
              className="sr-thumb"
              onClick={() => zoom(large === hit.number ? 0 : hit.number)}
              aria-label={'查看候选 ' + hit.number}
              aria-expanded={large === hit.number}
            >
              <img src={previews[hit.number]} alt={hit.title} />
            </button>
          ) : (
            <button
              className="btn sr-load-image"
              aria-label={'预览候选 ' + hit.number}
              disabled={reading}
              onClick={() => void load([hit.number])}
            >
              <Picture size={17} />
              {previews[hit.number] === '' ? '重试' : '预览'}
            </button>
          )}
          <span>
            <a href={hit.image} title="在新标签页核对原图" target="_blank" rel="noopener noreferrer">
              {hit.pick && <b>建议核对　</b>}
              {hit.title} <ExternalLink size={12} />
            </a>
            <small>
              {hit.size ? hit.size + ' · ' : ''}
              {hit.url ? (
                <a href={hit.url} target="_blank" rel="noopener noreferrer">
                  来源 · {new URL(hit.url).hostname}
                </a>
              ) : (
                '缺少出处'
              )}
            </small>
            {previews[hit.number] === '' && <small>原站未返回可用预览。</small>}
          </span>
          {large === hit.number && (
            <button className="sr-zoom" aria-label="收起候选大图" onClick={() => zoom(0)}>
              <img src={previews[hit.number]} alt={hit.title} />
            </button>
          )}
        </div>
      ))}
      <footer>
        {sorted.length > 3 && (
          <button className="btn" onClick={() => show(!full)}>
            {full ? '收起' : '全部 ' + sorted.length + ' 项'}
          </button>
        )}
        <button className="btn" disabled={!marked.length || disabled} onClick={() => save(batch, marked)}>
          <Download size={14} />
          导入画布{marked.length ? ' · ' + marked.length : ''}
        </button>
      </footer>
    </div>
  )
}
