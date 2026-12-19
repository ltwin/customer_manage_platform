import { lensTags } from './camera/estimate.ts'
import { useAssistant } from './agent/useAssistant.tsx'
import { EditorContext } from './agent/host.ts'
import { useProxyJobs } from './composition/proxy/useProxyJobs.ts'
import { useSubjectJobs } from './composition/subject/useSubjectJobs.ts'
import type { CompositeResult, Composition, CompositionBridge } from './composition/document.ts'
import type { Exif, Locks } from './camera/match.ts'
import { useEffect, useRef, useState } from 'react'
import { setAuthenticated } from '../auth/session.ts'
import ImageEditor from '../creative-image/ImageEditor.tsx'
import SceneEditor from '../creative-scene/SceneEditor.tsx'
import { binding, freeTarget, type Area } from './shot.ts'
import {
  DEMO_REFERENCES,
  DEMO_SCENE_OBJ,
  type Binding,
  type ShotWorkspace,
  type Scene3DChannelAPayload,
  type Scene3DChannelBPayload,
} from './vfxTypes.ts'
import { prepareImageFileForPlate } from './shotImages.ts'
import { VfxStartScreen } from './VfxStartScreen.tsx'
import '../creative-canvas/editor/workspace.css'
import './vfxDemo.css'

type Session = {
  docId: string
  sceneId: string
  plateUrl: string
  width: number
  height: number
  prompt: string
  sample: boolean
  blank: boolean
  exif: Exif
  assisted: boolean
}
type Input = File | 'sample' | 'blank'

export default function CgCompositeDemoPage() {
  const [session, setSession] = useState<Session | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const picker = useRef<HTMLInputElement>(null)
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
  }, [])

  async function start(input: Input, prompt = '', assisted = false) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const sample = input === 'sample'
      const blank = input === 'blank'
      const exif = input instanceof File ? lensTags(await input.slice(0, 4 * 1024 * 1024).arrayBuffer()) : {}
      const body = sample
        ? { mode: 'tutorial' }
        : { mode: 'free', ...(await prepareImageFileForPlate(input)) }
      const res = await fetch('/__cg-demo/load-plate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const data = await res.json()
      if (!res.ok || !data.ok) throw new Error(data.error || '导入失败')
      setSession({ ...data, prompt, sample, blank, exif, assisted })
    } catch (e) {
      setError(e instanceof Error ? e.message : '无法导入照片')
    } finally {
      setBusy(false)
    }
  }
  function leave(replace = false) {
    if (!window.confirm('当前原型在本次会话中保留图层与改稿记录。离开前请先导出需要的图片。继续离开？'))
      return
    if (replace) picker.current?.click()
    else setSession(null)
  }
  return (
    <div className="cc-workspace vfx-demo-shell" data-theme="dark">
      <input
        ref={picker}
        hidden
        type="file"
        accept="image/png,image/jpeg,image/webp"
        onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (file) void start(file)
        }}
      />
      {session ? (
        <Shot key={session.docId} session={session} leave={leave} />
      ) : (
        <VfxStartScreen busy={busy} error={error} start={start} />
      )}
      {session && (error || busy) && (
        <button className="vf-toast" onClick={() => setError('')}>
          {error || '正在准备底图…'}
        </button>
      )}
    </div>
  )
}

function Shot({ session, leave }: { session: Session; leave: (replace?: boolean) => void }) {
  const [active, setActive] = useState(freeTarget.id)
  const [bindings, setBindings] = useState<Record<string, Binding>>(() => {
    const initial: Record<string, Binding> = { free: binding(freeTarget) }
    if (session.sample) {
      initial[DEMO_SCENE_OBJ.groupRight] = binding({ id: DEMO_SCENE_OBJ.groupRight, name: '蓝白街灯' }, [
        DEMO_REFERENCES[0]!,
      ])
      initial[DEMO_SCENE_OBJ.mascot] = binding({ id: DEMO_SCENE_OBJ.mascot, name: '机械邦布' }, [
        DEMO_REFERENCES[1]!,
      ])
    }
    return initial
  })
  const workspace: ShotWorkspace = {
    current: active,
    bindings,
    select(target) {
      setBindings((old) => (old[target.id] ? old : { ...old, [target.id]: binding(target) }))
      setActive(target.id)
    },
    change(next) {
      setBindings((old) => ({ ...old, [next.id]: next }))
    },
  }
  const [lensLocks, setLensLocks] = useState<Locks>({})
  const [autoSync, setAutoSync] = useState(true)
  const [cameraVersion, setCameraVersion] = useState(0)
  const [documentState, setDocumentState] = useState<Composition>()
  const subjectJobs = useSubjectJobs()
  const proxyJobs = useProxyJobs()
  const [incomingRender, deliver] = useState<CompositeResult>()
  const [scene, setScene] = useState<{
    composition: Omit<CompositionBridge, 'save' | 'commit'>
    plate: string
    instruction?: string
    autoMatch: boolean
    area?: Area
    layer?: { id: string; name: string } | null
  } | null>(null)
  const [guide, setGuide] = useState<Scene3DChannelAPayload | null>(null)
  const [prop, setProp] = useState<Scene3DChannelBPayload | null>(null)
  const visited = useRef(false)
  const assistant = useAssistant(
    session.docId,
    !!scene,
    workspace,
    session.assisted ? session.prompt : undefined,
  )
  async function enter(
    plate: string,
    layer?: { id: string; name: string } | null,
    area?: Area,
    instruction?: string,
    composition: Omit<CompositionBridge, 'save' | 'commit'> = { preview: false, replace: [] },
  ) {
    if (!visited.current && !session.sample && area) {
      const res = await fetch('/__cg-demo/align-starter', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sceneId: session.sceneId, area }),
      })
      if (!res.ok) throw new Error('无法初始化选区位置，请重新打开底图')
    }
    if (!visited.current && !session.sample) {
      const original = bindings[active]
      if (!composition.preview && original?.refs.some((ref) => ref.egress)) {
        const starter = binding({ id: DEMO_SCENE_OBJ.starter, name: '构图方块' }, original.refs)
        workspace.change(starter)
        workspace.select(starter)
      }
    }
    setScene({
      plate,
      layer,
      area,
      instruction,
      composition,
      autoMatch: !composition.preview && !visited.current && !session.sample && !session.blank,
    })
    visited.current = true
  }
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [])
  return (
    <EditorContext.Provider value={assistant.host}>
      {assistant.panel}
      <div
        className="vfx-editor-layer"
        style={{ position: 'absolute', inset: 0, visibility: scene ? 'hidden' : 'visible' }}
        inert={!!scene}
      >
        <ImageEditor
          documentID={session.docId}
          canvasID="cnv_cg_demo"
          nodeID="node_cg_demo"
          canvasNodes={[]}
          agentOpen={!scene && assistant.open}
          agentState={assistant.state}
          onToggleAgent={assistant.toggle}
          onAgentParkedChange={scene ? undefined : assistant.park}
          onClose={() => leave()}
          vfxDemo={{
            workspace,
            basePlateUrl: session.plateUrl,
            sample: session.sample,
            blank: session.blank,
            initialPrompt: session.assisted ? '' : session.prompt,
            incomingChannelA: guide,
            incomingRender,
            incomingChannelB: prop,
            cameraVersion,
            insideScene: !!scene,
            autoSync,
            setAutoSync,
            onEnter3D: enter,
            onReplacePhoto: () => leave(true),
          }}
        />
      </div>
      {scene && (
        <div className="vfx-editor-layer" style={{ position: 'absolute', inset: 0, zIndex: 35 }}>
          <SceneEditor
            documentID={session.sceneId}
            onClose={() => setScene(null)}
            agentOpen={assistant.open}
            agentState={assistant.state}
            onToggleAgent={assistant.toggle}
            onAgentParkedChange={assistant.park}
            compositeBridge={{
              subjectJobs,
              proxyJobs,
              composition: {
                ...scene.composition,
                autoSync,
                setAutoSync,
                document: documentState,
                save: setDocumentState,
                commit(result) {
                  setDocumentState(result.document)
                  deliver(result)
                  setScene(null)
                },
              },
              workspace,
              plateUrl: scene.plate,
              initialCameraId: DEMO_SCENE_OBJ.cameraMain,
              size: scene.composition.size ?? session,
              match: {
                auto: scene.autoMatch,
                area: scene.area,
                exif: session.exif,
                prompt: scene.instruction ?? session.prompt,
                locks: lensLocks,
                setLocks: setLensLocks,
                version: cameraVersion,
                onApply: () => setCameraVersion((n) => n + 1),
              },
              reeditTargetLayer: scene.layer,
              busyAction: null,
              onSwitchTo2D: () => setScene(null),
              onSendChannelA: (payload) => {
                setGuide(payload)
                setScene(null)
              },
              onCommitChannelB: async (payload) => {
                setProp(payload)
                setScene(null)
              },
            }}
          />
        </div>
      )}
    </EditorContext.Provider>
  )
}
