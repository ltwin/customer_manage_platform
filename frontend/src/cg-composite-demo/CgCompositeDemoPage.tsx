import { useCallback, useEffect, useState } from 'react'
import { setAuthenticated } from '../auth/session.ts'
import ImageEditor from '../creative-image/ImageEditor.tsx'
import SceneEditor from '../creative-scene/SceneEditor.tsx'
import {
  DEMO_DOC_ID,
  DEMO_SCENE_ID,
  DEMO_SCENE_OBJ,
  type Scene3DChannelAPayload,
  type Scene3DChannelBPayload,
  type VfxAgentCommand,
} from './vfxTypes.ts'
import {
  INITIAL_VFX_AGENT_MESSAGES,
  VfxAgentPanel,
  type AgentMessage,
} from './VfxAgentPanel.tsx'
import '../creative-canvas/editor/workspace.css'
import './vfxDemo.css'

const AGENT_WIDTH = 356

export default function CgCompositeDemoPage() {
  const [authReady, setAuthReady] = useState(false)
  const [editorKey, setEditorKey] = useState(1)
  const [workspaceMode, setWorkspaceMode] = useState<'2d' | '3d'>('2d')
  const [plateSnapshotUrl, setPlateSnapshotUrl] = useState<string | null>('/cg-demo-assets/base-plate.jpg')
  const [reedit3DLayer, setReedit3DLayer] = useState<{ id: string; name: string } | null>(null)
  const [incomingChannelA, setIncomingChannelA] = useState<{ seq: number; payload: Scene3DChannelAPayload } | null>(null)
  const [incomingChannelB, setIncomingChannelB] = useState<{ seq: number; payload: Scene3DChannelBPayload } | null>(null)
  const [nb3LiveReady, setNb3LiveReady] = useState(false)
  const [agentOpen, setAgentOpen] = useState(false)
  const [agentBusy, setAgentBusy] = useState(false)
  const [messages, setMessages] = useState<AgentMessage[]>(INITIAL_VFX_AGENT_MESSAGES)
  const [agentCommand, setAgentCommand] = useState<{ seq: number; cmd: VfxAgentCommand } | null>(null)

  // 免登录初始化本地演示账号会话，使真实 ImageSession 与真实 SceneSession 同时 100% 正常工作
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
        pushMessage('creator', '带我跑一遍 0→1 漫展半合成完整闭环')
      } else if (cmd.type === 'autopilot-step-3d-a') {
        pushMessage('creator', '进「3D 空间」定右侧结构并拍出通道 A 深度参考')
      } else if (cmd.type === 'autopilot-step-nb3') {
        pushMessage('creator', '用当前双层蒙版调用 NB3 局部重绘并白盒落层')
      } else if (cmd.type === 'autopilot-step-3d-b') {
        pushMessage('creator', '进「3D 空间」用通道 B 落入物理虚焦前景反光锥')
      }

      if (cmd.type === 'autopilot-full' || cmd.type === 'autopilot-step-nb3') {
        setWorkspaceMode('2d')
        setAgentOpen(true)
      }
      setAgentCommand((prev) => ({ seq: (prev?.seq ?? 0) + 1, cmd }))
    },
    [pushMessage],
  )

  const handleResetDemo = useCallback(async () => {
    await fetch('/__cg-demo/reset', { method: 'POST' })
    setWorkspaceMode('2d')
    setPlateSnapshotUrl('/cg-demo-assets/base-plate.jpg')
    setReedit3DLayer(null)
    setIncomingChannelA(null)
    setIncomingChannelB(null)
    setMessages(INITIAL_VFX_AGENT_MESSAGES)
    setAgentBusy(false)
    setEditorKey((k) => k + 1)
  }, [])

  if (!authReady) return null

  return (
    <div className="cc-workspace vfx-demo-shell" data-theme="dark">
      {/* 1. 真实 WebGPU 2D 分层图像编辑器（切换 3D 空间时保活隐藏，避免丢失选区/图层/撤销栈且零事件干扰） */}
      <div
        className="vfx-editor-layer"
        style={{
          display: workspaceMode === '2d' ? 'block' : 'none',
          position: 'absolute',
          inset: 0,
        }}
      >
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
            incomingChannelA,
            incomingChannelB,
            onEnter3D: (snapUrl, reedit) => {
              setPlateSnapshotUrl(snapUrl)
              setReedit3DLayer(reedit ?? null)
              setWorkspaceMode('3d')
            },
            onNb3ReadyChange: setNb3LiveReady,
            onAgentBusyChange: setAgentBusy,
            onAgentNotice: (text, actions) => pushMessage('ai', text, actions),
            onDemoReset: () => void handleResetDemo(),
          }}
        />
      </div>

      {/* 2. 真实 WebGPU 3D 空间编辑器（独立顶层挂载，零事件冒泡冲突，保存直接持久化在本地内存 3D 文档） */}
      {workspaceMode === '3d' && (
        <div
          className="vfx-editor-layer"
          style={{
            position: 'absolute',
            inset: 0,
            zIndex: 35,
          }}
        >
          <SceneEditor
            key={`scene-${editorKey}`}
            documentID={DEMO_SCENE_ID}
            onClose={() => setWorkspaceMode('2d')}
            agentOpen={agentOpen}
            agentState={agentBusy ? 'run' : 'wait'}
            onToggleAgent={(next) => setAgentOpen((prev) => (typeof next === 'boolean' ? next : !prev))}
            compositeBridge={{
              plateUrl: plateSnapshotUrl,
              initialCameraId: DEMO_SCENE_OBJ.cameraMain,
              reeditTargetLayer: reedit3DLayer,
              busyAction: null,
              onSwitchTo2D: () => {
                setReedit3DLayer(null)
                setWorkspaceMode('2d')
              },
              onSendChannelA: (payload) => {
                setIncomingChannelA((prev) => ({ seq: (prev?.seq ?? 0) + 1, payload }))
                setReedit3DLayer(null)
                setWorkspaceMode('2d')
                pushMessage(
                  'ai',
                  `通道 A 已就绪！已从「3D 空间」（${payload.cameraSummary}，共 ${payload.objectCount} 个三维结构件）拍出真实白模与 Z-Depth 深度图，自动挂入 NB3 参考托盘并贴合双层语义蒙版。你现在可以微调融合外环或直接点「生成」实跑！`,
                )
              },
              onCommitChannelB: async (payload) => {
                setIncomingChannelB((prev) => ({ seq: (prev?.seq ?? 0) + 1, payload }))
                setReedit3DLayer(null)
                setWorkspaceMode('2d')
                pushMessage(
                  'ai',
                  `通道 B 已落层！已用真实 WebGPU 渲染「${payload.layerName}」（${payload.focalMm}mm · ${payload.dofEnabled ? `f/${payload.fStop} 物理浅景深` : '全清晰'}），并在右侧图层坞附带真实 Depth / Normal 随行通道与「回 3D 空间重调」链接。`,
                  [
                    { label: '拉帘对比原片', cmd: { type: 'toggle-compare' } },
                    { label: '打开真实导出对话框', cmd: { type: 'open-export' } },
                  ],
                )
              },
            }}
          />
        </div>
      )}

      {/* 3. 共享同源 AI 助手面板（在 2D 合成与 3D 空间间无缝共享上下文） */}
      {agentOpen && (
        <VfxAgentPanel
          width={AGENT_WIDTH}
          busy={agentBusy}
          messages={messages}
          activeMode={workspaceMode}
          nb3LiveReady={nb3LiveReady}
          onCommand={handleAgentCommand}
          onClose={() => setAgentOpen(false)}
        />
      )}
    </div>
  )
}
