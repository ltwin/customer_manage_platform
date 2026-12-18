import { useCallback, useEffect, useRef, useState } from 'react'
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
  type VfxStage,
} from './vfxTypes.ts'
import {
  INITIAL_VFX_AGENT_MESSAGES,
  VfxAgentPanel,
  type AgentMessage,
} from './VfxAgentPanel.tsx'
import { prepareImageFileForPlate, VfxStartScreen } from './VfxStartScreen.tsx'
import { VfxTutorialCoach } from './VfxTutorialCoach.tsx'
import '../creative-canvas/editor/workspace.css'
import './vfxDemo.css'

const AGENT_WIDTH = 356

type ActiveSession = {
  mode: 'free' | 'tutorial'
  docId: string
  sceneId: string
  plateUrl: string
  width: number
  height: number
  title: string
}

const FREE_AGENT_MESSAGES: AgentMessage[] = [
  {
    id: 'free-welcome',
    role: 'ai',
    text: '已进入自由创作台！你可以直接在底部输入想法做整图精修，或先用左侧套索（L）/ 选框（M）圈出局部再让 NB3 精准重绘；想控制透视或加虚化前景时，随时切到「3D 空间」摆粗模。',
  },
]

export default function CgCompositeDemoPage() {
  const [authReady, setAuthReady] = useState(false)
  const [session, setSession] = useState<ActiveSession | null>(null)
  const [loadingPlate, setLoadingPlate] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [editorKey, setEditorKey] = useState(1)
  const [workspaceMode, setWorkspaceMode] = useState<'2d' | '3d'>('2d')
  const [plateSnapshotUrl, setPlateSnapshotUrl] = useState<string | null>(null)
  const [reedit3DLayer, setReedit3DLayer] = useState<{ id: string; name: string } | null>(null)
  const [incomingChannelA, setIncomingChannelA] = useState<{ seq: number; payload: Scene3DChannelAPayload } | null>(null)
  const [incomingChannelB, setIncomingChannelB] = useState<{ seq: number; payload: Scene3DChannelBPayload } | null>(null)
  const [nb3LiveReady, setNb3LiveReady] = useState(false)
  const [agentOpen, setAgentOpen] = useState(false)
  const [agentBusy, setAgentBusy] = useState(false)
  const [messages, setMessages] = useState<AgentMessage[]>(FREE_AGENT_MESSAGES)
  const [agentCommand, setAgentCommand] = useState<{ seq: number; cmd: VfxAgentCommand } | null>(null)

  // 5 步分步交互教程状态
  const [tutorialCoachOpen, setTutorialCoachOpen] = useState(false)
  const [tutorialProgress, setTutorialProgress] = useState<{
    stage: VfxStage
    hasStructure3D: boolean
    inspectedLightbox: boolean
    hasAiLayer: boolean
    has3DLayer: boolean
  }>({
    stage: 'idle',
    hasStructure3D: false,
    inspectedLightbox: false,
    hasAiLayer: false,
    has3DLayer: false,
  })

  const replaceFileInputRef = useRef<HTMLInputElement>(null)

  // 免登录初始化本地创作台会话，使真实 ImageSession 与真实 SceneSession 100% 正常工作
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

  const resetProgressState = useCallback(() => {
    setWorkspaceMode('2d')
    setReedit3DLayer(null)
    setIncomingChannelA(null)
    setIncomingChannelB(null)
    setAgentBusy(false)
    setTutorialProgress({
      stage: 'idle',
      hasStructure3D: false,
      inspectedLightbox: false,
      hasAiLayer: false,
      has3DLayer: false,
    })
  }, [])

  // 加载创作者拖入/粘贴/选择的任意本地照片，进入洁净自由创作态
  const handleLoadUserPhoto = useCallback(
    async (file: File) => {
      setLoadingPlate(true)
      setLoadError(null)
      try {
        const prepared = await prepareImageFileForPlate(file)
        const res = await fetch('/__cg-demo/load-plate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            mode: 'free',
            title: prepared.title,
            width: prepared.width,
            height: prepared.height,
            dataUrl: prepared.dataUrl,
          }),
        })
        const data = (await res.json()) as {
          ok?: boolean
          docId?: string
          sceneId?: string
          plateUrl?: string
          width?: number
          height?: number
          title?: string
          error?: string
        }
        if (!res.ok || !data.ok || !data.plateUrl) {
          throw new Error(data.error || '导入照片失败，请重试')
        }
        resetProgressState()
        setTutorialCoachOpen(false)
        setMessages(FREE_AGENT_MESSAGES)
        setPlateSnapshotUrl(data.plateUrl)
        setSession({
          mode: 'free',
          docId: data.docId || DEMO_DOC_ID,
          sceneId: data.sceneId || DEMO_SCENE_ID,
          plateUrl: data.plateUrl,
          width: data.width ?? prepared.width,
          height: data.height ?? prepared.height,
          title: data.title ?? prepared.title,
        })
        setEditorKey((k) => k + 1)
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : '无法读取该照片，请换一张 JPG / PNG / WebP 图片')
      } finally {
        setLoadingPlate(false)
      }
    },
    [resetProgressState],
  )

  // 进入分步交互教程（漫展场照半合成 5 步实战）
  const handleStartTutorial = useCallback(async () => {
    setLoadingPlate(true)
    setLoadError(null)
    try {
      const res = await fetch('/__cg-demo/load-plate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'tutorial' }),
      })
      const data = (await res.json()) as {
        ok?: boolean
        docId?: string
        sceneId?: string
        plateUrl?: string
        error?: string
      }
      if (!res.ok || !data.ok) throw new Error(data.error || '启动教程失败')
      resetProgressState()
      setMessages(INITIAL_VFX_AGENT_MESSAGES)
      setPlateSnapshotUrl('/cg-demo-assets/base-plate.jpg')
      setSession({
        mode: 'tutorial',
        docId: data.docId || DEMO_DOC_ID,
        sceneId: data.sceneId || DEMO_SCENE_ID,
        plateUrl: '/cg-demo-assets/base-plate.jpg',
        width: 1200,
        height: 800,
        title: '漫展半合成 · 分步教程',
      })
      setTutorialCoachOpen(true)
      setEditorKey((k) => k + 1)
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : '启动分步教程失败')
    } finally {
      setLoadingPlate(false)
    }
  }, [resetProgressState])

  const handleReturnToStart = useCallback(() => {
    resetProgressState()
    setTutorialCoachOpen(false)
    setAgentOpen(false)
    setSession(null)
    setPlateSnapshotUrl(null)
  }, [resetProgressState])

  const handleAgentCommand = useCallback(
    (cmd: VfxAgentCommand, userText?: string) => {
      if (userText) {
        pushMessage('creator', userText)
      } else if (cmd.type === 'autopilot-full') {
        pushMessage('creator', '帮我演示一遍完整的漫展半合成流程')
      } else if (cmd.type === 'autopilot-step-3d-a') {
        pushMessage('creator', '去 3D 空间摆好右侧街灯和邦布的位置')
      } else if (cmd.type === 'autopilot-step-nb3') {
        pushMessage('creator', '直接按当前区域 AI 生成并自动拆层')
      } else if (cmd.type === 'autopilot-step-3d-b') {
        pushMessage('creator', '去 3D 空间直接渲染虚化前景反光锥')
      }

      if (cmd.type === 'autopilot-full' || cmd.type === 'autopilot-step-nb3') {
        setWorkspaceMode('2d')
        setAgentOpen(true)
      }
      setAgentCommand((prev) => ({ seq: (prev?.seq ?? 0) + 1, cmd }))
    },
    [pushMessage],
  )

  const handleTutorialProgress = useCallback(
    (patch: {
      stage?: VfxStage
      hasStructure3D?: boolean
      inspectedLightbox?: boolean
      hasAiLayer?: boolean
      has3DLayer?: boolean
    }) => {
      setTutorialProgress((prev) => {
        const nextStage = patch.stage ?? prev.stage
        const nextStruct = patch.hasStructure3D ?? prev.hasStructure3D
        const nextLightbox = prev.inspectedLightbox || Boolean(patch.inspectedLightbox)
        const nextAi = patch.hasAiLayer ?? prev.hasAiLayer
        const next3D = patch.has3DLayer ?? prev.has3DLayer
        if (
          nextStage === prev.stage &&
          nextStruct === prev.hasStructure3D &&
          nextLightbox === prev.inspectedLightbox &&
          nextAi === prev.hasAiLayer &&
          next3D === prev.has3DLayer
        ) {
          return prev
        }
        return {
          stage: nextStage,
          hasStructure3D: nextStruct,
          inspectedLightbox: nextLightbox,
          hasAiLayer: nextAi,
          has3DLayer: next3D,
        }
      })
    },
    [],
  )

  const handleResetCurrent = useCallback(async () => {
    if (session?.mode === 'tutorial') {
      await handleStartTutorial()
    } else {
      handleReturnToStart()
    }
  }, [session?.mode, handleStartTutorial, handleReturnToStart])

  if (!authReady) return null

  return (
    <div className="cc-workspace vfx-demo-shell" data-theme="dark">
      {/* 随时在编辑器内触发换底图 */}
      <input
        ref={replaceFileInputRef}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0] ?? null
          e.target.value = ''
          if (f) void handleLoadUserPhoto(f)
        }}
      />

      {!session ? (
        <VfxStartScreen
          busy={loadingPlate}
          error={loadError}
          onPickPhoto={(f) => void handleLoadUserPhoto(f)}
          onStartTutorial={() => void handleStartTutorial()}
        />
      ) : (
        <>
          {/* 1. 真实 WebGPU 2D 分层图像编辑器 */}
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
              documentID={session.docId}
              canvasID="cnv_cg_demo"
              nodeID="node_cg_demo"
              canvasNodes={[]}
              agentOpen={agentOpen}
              agentState={agentBusy ? 'run' : 'wait'}
              onToggleAgent={(next) => setAgentOpen((prev) => (typeof next === 'boolean' ? next : !prev))}
              onClose={handleReturnToStart}
              vfxDemo={{
                sessionMode: session.mode,
                basePlateUrl: session.plateUrl,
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
                onDemoReset: () => void handleResetCurrent(),
                onReplacePhoto: () => replaceFileInputRef.current?.click(),
                onStartTutorial: () => void handleStartTutorial(),
                onToggleTutorialCoach: () => setTutorialCoachOpen((v) => !v),
                tutorialCoachOpen,
                onTutorialProgress: handleTutorialProgress,
              }}
            />
          </div>

          {/* 2. 真实 WebGPU 3D 空间编辑器 */}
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
                documentID={session.sceneId}
                onClose={() => setWorkspaceMode('2d')}
                agentOpen={agentOpen}
                agentState={agentBusy ? 'run' : 'wait'}
                onToggleAgent={(next) => setAgentOpen((prev) => (typeof next === 'boolean' ? next : !prev))}
                compositeBridge={{
                  plateUrl: plateSnapshotUrl ?? session.plateUrl,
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
                      `已把 3D 空间的构图和远近深度带回 2D（${payload.cameraSummary}，共 ${payload.objectCount} 个物件），并自动框好生成范围。直接点底部发送键就能按这个位置和透视画真！`,
                    )
                  },
                  onCommitChannelB: async (payload) => {
                    setIncomingChannelB((prev) => ({ seq: (prev?.seq ?? 0) + 1, payload }))
                    setReedit3DLayer(null)
                    setWorkspaceMode('2d')
                    pushMessage(
                      'ai',
                      `已将 3D 渲染结果「${payload.layerName}」（${payload.focalMm}mm · ${payload.dofEnabled ? `f/${payload.fStop} 物理虚化` : '全清晰'}）直接放入右侧图层栈，并附带深度/朝向图，点图层的「3D ▾」随时可以回 3D 原位重调。`,
                      [
                        { label: '拉帘对比原片', cmd: { type: 'toggle-compare' } },
                        { label: '导出成片', cmd: { type: 'open-export' } },
                      ],
                    )
                  },
                }}
              />
            </div>
          )}

          {/* 3. 分步交互式教程浮卡（横跨 2D 合成与 3D 空间，按真实操作进度自动勾绿推进） */}
          {session.mode === 'tutorial' && tutorialCoachOpen && (
            <VfxTutorialCoach
              progress={{
                workspaceMode,
                ...tutorialProgress,
              }}
              onEnter3D={() => {
                setPlateSnapshotUrl((prev) => prev ?? session.plateUrl)
                setReedit3DLayer(null)
                setWorkspaceMode('3d')
              }}
              onSwitchToFreePhoto={handleReturnToStart}
              onExitTutorialKeepCanvas={() => setTutorialCoachOpen(false)}
            />
          )}

          {/* 4. 共享同源 AI 助手面板 */}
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
        </>
      )}
    </div>
  )
}
