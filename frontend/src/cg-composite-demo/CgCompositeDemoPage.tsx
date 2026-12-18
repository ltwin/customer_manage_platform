import { useCallback, useEffect, useState } from 'react'
import { setAuthenticated } from '../auth/session.ts'
import ImageEditor from '../creative-image/ImageEditor.tsx'
import { DEMO_DOC_ID, type VfxAgentCommand } from './vfxTypes.ts'
import { VfxAgentPanel, type AgentMessage } from './VfxAgentPanel.tsx'
import '../creative-canvas/editor/workspace.css'
import './vfxDemo.css'

const AGENT_WIDTH = 356

const INITIAL_MESSAGES: AgentMessage[] = [
  {
    id: 'welcome',
    role: 'ai',
    text: '你好！这里跑的是项目真实的分层图像编辑器（WebGPU 实时渲染 + 完整 12 工具 + 真实图层蒙版与调色）。你可以自己用套索圈选，也可以点下面让我先帮你跑通完整合成流程，生成的所有元素都会落成真实可编辑图层：',
    actions: [
      { label: '一键帮我跑完漫展半合成（AI 植入 + 3D 虚焦前景）', cmd: { type: 'autopilot-full' } },
      { label: '只在右侧植入蓝白路牌和邦布', cmd: { type: 'autopilot-right' } },
      { label: '打开真 3D 道具视口摆一个虚焦反光锥', cmd: { type: 'open-3d' } },
    ],
  },
]

export default function CgCompositeDemoPage() {
  const [authReady, setAuthReady] = useState(false)
  const [editorKey, setEditorKey] = useState(1)
  const [agentOpen, setAgentOpen] = useState(false)
  const [agentBusy, setAgentBusy] = useState(false)
  const [messages, setMessages] = useState<AgentMessage[]>(INITIAL_MESSAGES)
  const [agentCommand, setAgentCommand] = useState<{ seq: number; cmd: VfxAgentCommand } | null>(null)

  // 免登录初始化演示账号会话，使真实 ImageSession 与 TileWorkerPool 100% 正常工作
  useEffect(() => {
    setAuthenticated(
      { access_token: 'cg_demo_token', token_type: 'Bearer', expires_in: 600 },
      {
        id: 'acct_cg_demo',
        email: 'studio@eurika.local',
        timezone: 'Asia/Shanghai',
        created_at: new Date().toISOString(),
      },
    )
    setAuthReady(true)
  }, [])

  const pushMessage = useCallback(
    (role: 'ai' | 'creator', text: string, actions?: { label: string; cmd: VfxAgentCommand }[]) => {
      setMessages((prev) => [...prev, { id: `${Date.now()}-${Math.random()}`, role, text, actions }])
    },
    [],
  )

  const handleAgentCommand = useCallback(
    (cmd: VfxAgentCommand, userText?: string) => {
      if (userText) {
        pushMessage('creator', userText)
      } else if (cmd.type === 'autopilot-full') {
        pushMessage('creator', '帮我一键跑完漫展半合成：右侧加蓝白路牌与邦布，左下加个虚焦 3D 前景反光锥')
      } else if (cmd.type === 'autopilot-right') {
        pushMessage('creator', '在右侧空地加上蓝白路牌与邦布，保持前景长枪遮挡')
      }
      if (cmd.type === 'autopilot-full' || cmd.type === 'autopilot-right') {
        setAgentOpen(true)
        setAgentBusy(true)
      }
      setAgentCommand((prev) => ({ seq: (prev?.seq ?? 0) + 1, cmd }))
    },
    [pushMessage],
  )

  const handleResetDemo = useCallback(async () => {
    await fetch('/__cg-demo/reset', { method: 'POST' })
    setMessages(INITIAL_MESSAGES)
    setAgentBusy(false)
    setEditorKey((k) => k + 1)
  }, [])

  if (!authReady) return null

  return (
    <div className="cc-workspace vfx-demo-shell" data-theme="dark">
      <ImageEditor
        key={editorKey}
        documentID={DEMO_DOC_ID}
        canvasID="cnv_cg_demo"
        nodeID="node_cg_demo"
        canvasNodes={[]}
        agentOpen={agentOpen}
        agentState={agentBusy ? 'run' : 'wait'}
        onToggleAgent={(next) => setAgentOpen((prev) => (typeof next === 'boolean' ? next : !prev))}
        onClose={() => {
          void handleResetDemo()
        }}
        vfxDemo={{
          agentCommand,
          onAgentBusyChange: setAgentBusy,
          onAgentNotice: (text, actions) => {
            pushMessage('ai', text, actions)
          },
          onDemoReset: () => {
            void handleResetDemo()
          },
        }}
      />

      {agentOpen && (
        <VfxAgentPanel
          width={AGENT_WIDTH}
          busy={agentBusy}
          messages={messages}
          onCommand={handleAgentCommand}
          onClose={() => setAgentOpen(false)}
        />
      )}
    </div>
  )
}
