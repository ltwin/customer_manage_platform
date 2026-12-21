import type { ShotWorkspace } from '../vfxTypes.ts'
import { ApiError } from '../../api/transport.ts'
import { useCallback, useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react'
import {
  Aperture,
  Box,
  CircleCheck,
  Images,
  EyeOff,
  Layers3,
  LoaderCircle,
  ScanEye,
  Sparkles,
  Sun,
  X,
} from 'lucide-react'
import { useAgentRuns, shownRun } from '../../creative-canvas/editor/agentRuns.ts'
import { isActiveRun } from '../../creative-canvas/editor/agentState.ts'
import AgentPanel, { type AgentEditorContext } from '../../creative-canvas/editor/AgentPanel.tsx'
import { demoAccount, editorClient } from './client.ts'
import { EditorHost, type Mode, type Permit } from './host.ts'
import { reason } from './args.ts'
import { LocalReceipt, Review } from './Review.tsx'
import './assistant.css'

const disclosure = [
  '创作助手会把请求发给所选模型对应的服务商。一次任务可能调用模型多次，失败时可能重试或切换到同一模型的备用服务商。实际费用以服务商记录为准。',
  '会发送你的文字、所选 Skill、图层和场景参数、工具回执和对话历史。',
  '「看图」默认开启，可在面板顶部随时关闭。开启时，助手可按需向模型服务商发送当前作品的画布、选区、主体、参考图和渲染通道等压缩预览，无需逐张确认。图片输入可能计费。NB3、Tripo 等生成仍需单独确认。',
  '同意仅在这个临时工作区有效。你可以在对话菜单的「外发说明」里撤回，已发出的内容无法召回。',
]

export function useAssistant(doc: string, scene: boolean, workspace: ShotWorkspace, initial?: string) {
  const [host] = useState(() => new EditorHost())
  const [client] = useState(() => editorClient(doc, () => host.vision.setEnabled(false)))
  const [open, toggle] = useState(initial !== undefined)
  const [parked, park] = useState(false)
  const [state, setState] = useState<'run' | 'wait'>()
  const [canvas, setCanvas] = useState('')
  const [retry, setRetry] = useState(0)
  const [failure, warn] = useState('')
  const [fileError, setFileError] = useState('')
  const [mode, changeMode] = useState<Mode>('ask')
  const [permit, review] = useState<Permit>()
  const [prefill, fill] = useState<{ id: string; text: string } | undefined>(() =>
    initial ? { id: crypto.randomUUID(), text: initial } : undefined,
  )
  const vision = useSyncExternalStore(host.vision.subscribe, host.vision.getEnabled)
  const label = useSyncExternalStore(host.subscribe, host.getLabel)
  const toolReceipt = useCallback((step: string) => <LocalReceipt host={host} step={step} />, [host])

  useLayoutEffect(() => {
    host.open = (text) => {
      if (text) fill({ id: crypto.randomUUID(), text })
      toggle(true)
      park(false)
    }
    host.ask = (call, prompt, signal) =>
      new Promise((ok, fail) => {
        signal.throwIfAborted()
        function finish(value?: string) {
          signal.removeEventListener('abort', cancel)
          review((current) => (current?.call.id === call.id ? undefined : current))
          if (signal.aborted) fail(Error('操作已停止'))
          else ok(value ?? '')
        }
        function cancel() {
          finish()
        }
        signal.addEventListener('abort', cancel, { once: true })
        review({ call, prompt, answer: finish })
        host.open()
      })
    const detach = client.mount()
    host.vision.forget = (ids) => {
      void client.forget(ids).catch(() => warn('本机预览已清理。连接中断，请重新连接以确认助手状态。'))
    }
    const unsubscribe = useAgentRuns.subscribe((store) =>
      host.vision.finish((id) => {
        const run = shownRun(store, id)?.run
        return !!run && !isActiveRun(run) && run.state !== 'waiting_input'
      }),
    )
    return () => {
      unsubscribe()
      host.vision.forget = () => {}
      host.vision.clear()
      detach()
    }
  }, [client, host])
  useEffect(() => {
    if (!open || canvas) return
    const controller = new AbortController()
    warn('')
    void client
      .connect(controller.signal)
      .then((r) => {
        if (!controller.signal.aborted) setCanvas(r.canvasID)
      })
      .catch((e) => {
        if (!controller.signal.aborted) warn(reason(e))
      })
    return () => controller.abort()
  }, [client, canvas, open, retry])
  const connected = !!canvas
  // A folded panel or a change of view still belongs to this Shot. Only
  // leaving the document should cancel outstanding questions and permissions.
  useEffect(() => {
    if (!connected) return
    const leaving = (event: PageTransitionEvent) => {
      if (!event.persisted) client.close()
    }
    window.addEventListener('pagehide', leaving)
    return () => {
      window.removeEventListener('pagehide', leaving)
      client.close()
    }
  }, [connected, client])
  useEffect(() => {
    if (!canvas) return
    const channel = new AbortController()
    const { signal } = channel
    async function loop() {
      while (!signal.aborted) {
        const call = await client.take(signal)
        if (!call) continue
        const action = new AbortController()
        const validate = () => client.pending(call.id, signal)
        // A stop in the native panel cancels pending approvals even while the
        // document stays open. Fail closed on loss of the control channel.
        let checking = false
        const poll = setInterval(() => {
          if (checking) return
          checking = true
          void validate()
            .then((alive) => {
              if (!alive) action.abort()
            })
            .catch(() => action.abort())
            .finally(() => {
              checking = false
            })
        }, 1000)
        try {
          const result = await host.execute(call, AbortSignal.any([signal, action.signal]), validate)
          let accepted = false
          try {
            if (!action.signal.aborted) {
              await client.reply(call.id, result, signal)
              accepted = true
            }
          } catch (error) {
            // A stop can win the race after the last pending check.
            if (!(error instanceof ApiError && error.status === 409)) throw error
          } finally {
            host.delivered(call, result, accepted)
          }
        } finally {
          clearInterval(poll)
        }
      }
    }
    void loop().catch((e) => {
      if (!signal.aborted) {
        warn(reason(e))
        channel.abort()
      }
    })
    return () => channel.abort()
  }, [canvas, client, host, retry])

  async function reconnect() {
    try {
      const session = await client.connect(AbortSignal.timeout(90000))
      if (session.canvasID !== canvas) {
        host.vision.clear()
        host.setMode('ask')
        changeMode('ask')
        setCanvas(session.canvasID)
      }
      warn('')
      setRetry((n) => n + 1)
    } catch (e) {
      warn(reason(e))
    }
  }

  const attachments = Array.from(
    new Map(Object.values(workspace.bindings).flatMap((b) => b.refs.map((r) => [r.id, r] as const))).values(),
  )
  const context: AgentEditorContext = {
    title: '创作助手',
    intro: scene
      ? '可以直接调整场景、灯光和投影。切回图层后仍在同一段对话。'
      : '描述你想加的效果，也可以先框选。场照优先局部生成，付费前会展示素材和范围。',
    starters: scene
      ? [
          {
            icon: Aperture,
            label: '匹配原片机位和地面',
            text: '请根据原片估计摄影机和地面，保留荷兰角与锁定项，先给我检查。',
          },
          {
            icon: Sun,
            label: '调整选中物件的光影',
            text: '分析所选主体的投影与受光。保留已有灯光，需要调整代理时先问我。',
          },
          {
            icon: ScanEye,
            label: '识别主体与遮挡',
            text: '请看底图，找出需要独立操作的主体和遮挡关系，标明看不见的部分。先给出拆分和代理建议，不要生成。',
          },
          {
            icon: Layers3,
            label: '把阴影单独送回图层',
            text: '检查场景的投影和接影设置，只把阴影分层回传到 2D。',
          },
        ]
      : [
          {
            icon: Sparkles,
            label: '在选区里加特效',
            text: '给这张漫展场照做半合成。只改选区，结合全图光影生成一张候选。如果还没选区，请帮我画。想加的效果是',
          },
          {
            icon: Box,
            label: '用 3D 定构图和光影',
            text: '给漫展场照匹配机位，用 3D 粗模确定位置、大小和打光，结合原片生成局部候选。我想加',
          },
          {
            icon: ScanEye,
            label: '保护主体，修改背景',
            text: '请先确认要保留的主体，画保护蒙版。保持原有姿态、道具和现场光影，只改背景。希望改成',
          },
          {
            icon: Images,
            label: '用多张素材搭建场景',
            text: '请根据已添加的素材搭建影棚，分别摆放、打光，最后把可编辑图层回传。',
          },
        ],
    skillSlug: 'photo-composite',
    defaultSkillOnDraft: true,
    prefill,
    scope: () => host.scope() + ' · ' + { ask: '逐步确认', auto: '允许本机编辑', read: '只分析' }[mode],
    onConsumed: (id) => fill((old) => (old?.id === id ? undefined : old)),
    onFiles: (files) => {
      setFileError('')
      if (!host.image?.addFiles) return setFileError('请等待图像文档就绪后重新添加')
      void host.image.addFiles(files).catch((e) => setFileError(reason(e)))
    },
    disclosure,
    toolReceipt,
    controls: (
      <>
        <div className="ca-context">
          <span title={label}>{label}</span>
          <button
            type="button"
            className="ca-vision"
            role="switch"
            aria-label="助手视觉访问"
            aria-checked={vision}
            title={
              vision
                ? '允许助手按需发送本作品预览给模型。点击关闭并清空预览，已经发出的内容无法召回。'
                : '已关闭看图。点击允许助手按需发送本作品的压缩预览，图片输入可能计费。'
            }
            onClick={() => host.vision.setEnabled(!vision)}
          >
            {vision ? <ScanEye size={14} /> : <EyeOff size={14} />}
            看图
            <i aria-hidden="true" />
          </button>
          <select
            aria-label="助手编辑权限"
            title="控制本机操作。看图由旁边的开关控制，云端生成另行确认。"
            value={mode}
            onChange={(e) => {
              const value = e.currentTarget.value as Mode
              host.setMode(value)
              changeMode(value)
            }}
          >
            <option value="ask">逐步确认</option>
            <option value="auto">允许本机编辑</option>
            <option value="read">仅分析</option>
          </select>
        </div>
        {!!attachments.length && (
          <div className="ca-media" aria-label="本机素材">
            {attachments.map((item, index) => {
              const name = host.id('r', item.id)
              return (
                <button
                  type="button"
                  key={item.id}
                  title={'引用本机素材 ' + (index + 1) + ' · ' + item.name}
                  onClick={() => host.open('使用素材 ' + name + ' ')}
                >
                  <img src={item.thumb} alt="" />
                  {name}
                </button>
              )
            })}
            <span>{vision ? '点击引用 · 可按需看图' : '点击引用 · 看图已关'}</span>
          </div>
        )}
        {fileError && (
          <div role="alert" className="ca-error">
            {fileError}
            <button onClick={() => setFileError('')}>知道了</button>
          </div>
        )}
        {failure && (
          <div role="alert" className="ca-error">
            {failure}
            <button onClick={() => void reconnect()}>重新连接</button>
          </div>
        )}
      </>
    ),
    question: permit?.prompt.freeText
      ? { id: permit.call.id, run: permit.call.run, answer: permit.answer }
      : undefined,
    action: permit ? <Review key={permit.call.id} value={permit} /> : null,
  }
  const panel = canvas ? (
    <AgentPanel
      key={canvas}
      account={demoAccount}
      canvasID={canvas}
      open={open}
      parked={parked}
      onOpenChange={toggle}
      onStateChange={setState}
      editorContext={context}
    />
  ) : open && !parked ? (
    <aside className="cc-agent-panel ca-boot" aria-label="创作助手">
      <header>
        <h2 className="cc-agent-title">创作助手</h2>
        <button aria-label="收起创作助手" className="cc-agent-tool" onClick={() => toggle(false)}>
          <X size={16} />
        </button>
      </header>
      <div className="ca-intro">
        {failure ? (
          <>
            <strong>助手暂时不可用</strong>
            <p role="alert">{failure}</p>
            <button className="btn" onClick={() => setRetry((n) => n + 1)}>
              重新连接
            </button>
          </>
        ) : (
          <>
            <LoaderCircle size={20} />
            <strong>准备本机工作区…</strong>
            <p>首次启动需要编译助手并连接临时数据库。可以先继续编辑。</p>
            <span>
              <CircleCheck size={13} /> 尚未调用模型或发送素材
            </span>
          </>
        )}
      </div>
    </aside>
  ) : null
  return {
    host,
    panel,
    open,
    toggle: (next?: boolean) => toggle((prev) => next ?? !prev),
    park,
    state: permit ? ('wait' as const) : state,
  }
}
