import { useState } from 'react'
import { ArrowUp, ArrowUpRight, NotebookPen, SquarePlus } from 'lucide-react'
import ConfirmDialog from '../../components/ConfirmDialog'
import { PUBLIC_SAMPLES } from './publicSamples'
import './composer.css'

export default function GuestHomeComposer({
  text,
  onEdit,
  onSend,
  onBlank,
}: {
  text: string
  onEdit: (value: string) => void
  onSend: () => void
  onBlank?: () => void
}) {
  const [pendingSample, setPendingSample] = useState<string | null>(null)
  const [activeSample, setActiveSample] = useState<string | null>(null)

  function selectSample(prompt: string, sampleId?: string) {
    if (text.trim() && text !== prompt) {
      setPendingSample(prompt)
      return
    }
    setActiveSample(sampleId ?? null)
    onEdit(prompt)
  }

  return (
    <>
      <section className="hp-hero hp-hero-guest">
        <p className="hp-hello">Eurika 创意空间</p>
        <h1>这次想拍点什么？</h1>
        <form
          className="hc-ask"
          onSubmit={event => {
            event.preventDefault()
            if (text.trim()) onSend()
          }}
        >
          <textarea
            aria-label="创作想法"
            rows={3}
            placeholder="写下你的拍摄主题、光线氛围或分镜想法，从这里开始创作…"
            value={text}
            onChange={event => {
              setActiveSample(null)
              onEdit(event.target.value)
            }}
            onKeyDown={event => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault()
                if (text.trim()) onSend()
              }
            }}
          />
          <div className="guest-send">
            <span className="hc-kbd-hint">Enter 发送 · Shift+Enter 换行</span>
            <button className="hc-send" type="submit" disabled={!text.trim()} aria-label="发送">
              <ArrowUp size={17} aria-hidden="true" />
            </button>
          </div>
        </form>

        <div className="hc-scenes" aria-label="快捷入口">
          <button
            type="button"
            className="hc-scene"
            onClick={() => selectSample(PUBLIC_SAMPLES[0].prompt, PUBLIC_SAMPLES[0].id)}
          >
            <NotebookPen size={14} aria-hidden="true" />
            <span>人像分镜灵感</span>
          </button>
          {onBlank && (
            <button type="button" className="hc-scene" onClick={onBlank}>
              <SquarePlus size={14} aria-hidden="true" />
              <span>空白画布</span>
            </button>
          )}
        </div>
      </section>

      <section className="hp-block" aria-labelledby="guestSamplesTitle">
        <div className="hp-block-head">
          <h2 id="guestSamplesTitle">从示例开始</h2>
          <span className="hp-block-note">公开示例 · 仅预填可编辑草稿</span>
        </div>
        <SampleCards selectedId={activeSample} onSelect={(prompt, id) => selectSample(prompt, id)} />
      </section>

      {pendingSample !== null && (
        <ConfirmDialog
          title="替换当前草稿？"
          body="当前输入框内的文字将被替换为所选示例。"
          confirmLabel="替换"
          onConfirm={() => {
            onEdit(pendingSample)
            setPendingSample(null)
          }}
          onCancel={() => setPendingSample(null)}
        />
      )}
    </>
  )
}

export function SampleCards({
  onSelect,
  selectedId,
}: {
  onSelect: (prompt: string, id?: string) => void
  selectedId?: string | null
}) {
  return (
    <div className="hp-samples">
      {PUBLIC_SAMPLES.map(sample => (
        <button
          key={sample.id}
          type="button"
          className={`hp-sample${selectedId === sample.id ? ' is-selected' : ''}`}
          onClick={() => onSelect(sample.prompt, sample.id)}
        >
          <span className="hp-sample-frame">
            {sample.image && (
              <img
                src={sample.image}
                alt=""
                loading="lazy"
                onError={event => {
                  event.currentTarget.hidden = true
                }}
              />
            )}
            <span className="hp-sample-fallback" aria-hidden="true">
              {sample.tag}
            </span>
            <span className="hp-sample-fab" aria-hidden="true">
              <ArrowUpRight size={15} />
            </span>
          </span>
          <span className="hp-sample-caption">
            <span className="hp-sample-head">
              <strong>{sample.title}</strong>
              <em className="hp-sample-tag">{sample.tag}</em>
            </span>
            <span className="hp-sample-prompt">{sample.prompt}</span>
          </span>
        </button>
      ))}
    </div>
  )
}
