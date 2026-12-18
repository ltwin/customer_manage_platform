import { useEffect, useState } from 'react'
import {
  ArrowRight,
  BookOpen,
  Box,
  Check,
  ChevronDown,
  ChevronUp,
  ImagePlus,
  Sparkles,
  X,
} from 'lucide-react'
import type { VfxStage } from './vfxTypes.ts'

export type TutorialLiveProgress = {
  workspaceMode: '2d' | '3d'
  stage: VfxStage
  hasStructure3D: boolean
  inspectedLightbox: boolean
  hasAiLayer: boolean
  has3DLayer: boolean
}

type StepDef = {
  id: number
  shortTitle: string
  title: string
  body2D: string
  body3D?: string
  tip: string
  ctaLabel?: string
  ctaAction?: 'enter-3d' | 'next-step'
}

const TUTORIAL_STEPS: readonly StepDef[] = [
  {
    id: 1,
    shortTitle: '3D',
    title: '第 1 步 · 去 3D 空间定好位置与透视',
    body2D:
      '点击底部输入框里的「3D 构图」（或顶栏「3D 空间」），进入真实 3D 场景看看右侧街灯和机械邦布粗模怎么贴合原片透视。',
    body3D:
      '你已经在 3D 空间里了！可以选中并拖动右侧的街灯/邦布调整位置，确认后点底栏右侧「带回 2D，让 AI 画真」。',
    tip: '3D 粗模会把精确透视与远近深度带回平面，解决纯 AI 道具乱飘的问题。',
    ctaLabel: '带我去 3D 空间',
    ctaAction: 'enter-3d',
  },
  {
    id: 2,
    shortTitle: '参考',
    title: '第 2 步 · 点击缩略图检视参考与 3D 深度',
    body2D:
      '点一下底部输入框上方的任意 50×50 缩略图，弹出高清暗房灯箱查看 3D 白模/深度图，或切换每张参考图的参考方式（也可以直接 ⌘V 粘贴你的图）。',
    tip: '确认无误后关闭灯箱，即可进入下一步生成。',
    ctaLabel: '我已了解，下一步',
    ctaAction: 'next-step',
  },
  {
    id: 3,
    shortTitle: '生成',
    title: '第 3 步 · 让 AI 按 3D 构图局部画真',
    body2D:
      '直接按 Enter 或点击底部输入框右下角白色「↑」发送生成。想零消耗秒看效果，可先点「NB3 · 1K ▾」切换为「本地即时回放」。',
    tip: '系统会自动锁定未选区、人物五官和前景长枪，只在蓝色选区与光影过渡带内融合绘制。',
  },
  {
    id: 4,
    shortTitle: '拆层',
    title: '第 4 步 · 对比原片并分层存入画布',
    body2D:
      '在底栏试试「对比原片」卷帘或「3D 轮廓」校对透视贴合度；满意后点白色主按钮「分层存入画布」。',
    tip: '存入时会自动拆成「AI 道具」与「地面光影」两层，去右侧图层栏可以分别开关眼睛、调透明度或移动位置。',
  },
  {
    id: 5,
    shortTitle: '前景',
    title: '第 5 步 · 补 3D 物理虚焦前景（体验无损返工）',
    body2D:
      '再进一次「3D 空间」，把左下角的蓝白反光锥以真实 f/1.4 大光圈虚化直接渲染落到 2D 顶层，拉出电影感前景纵深。',
    body3D:
      '直接点击底栏白色主按钮「直接 3D 渲染放入 2D」即可！落层后在 2D 右侧图层点「3D ▾」还能透视深度/法线或随时回 3D 原位刷新。',
    tip: '这一步完全不经 AI，100% 真实物理景深，且支持随时回 3D 重调。',
    ctaLabel: '去 3D 加虚焦前景',
    ctaAction: 'enter-3d',
  },
]

export function VfxTutorialCoach(props: {
  progress: TutorialLiveProgress
  onEnter3D: () => void
  onSwitchToFreePhoto: () => void
  onExitTutorialKeepCanvas: () => void
}) {
  const { progress } = props
  const [collapsed, setCollapsed] = useState(false)
  const [step2Ack, setStep2Ack] = useState(false)
  const [manualStep, setManualStep] = useState<number | null>(null)

  // 根据创作者在真实编辑器里的实际动作自动计算各步达成态
  const done1 = progress.hasStructure3D || progress.hasAiLayer
  const done2 = done1 && (progress.inspectedLightbox || step2Ack || progress.stage === 'generating' || progress.stage === 'review' || progress.hasAiLayer)
  const done3 = progress.stage === 'review' || progress.hasAiLayer
  const done4 = progress.hasAiLayer
  const done5 = progress.hasAiLayer && progress.has3DLayer

  const doneFlags = [done1, done2, done3, done4, done5]
  const allDone = doneFlags.every(Boolean)

  const autoStep = !done1 ? 1 : !done2 ? 2 : !done3 ? 3 : !done4 ? 4 : !done5 ? 5 : 6

  // 当创作者推进了真实进度时，清除手动查看的旧步数，顺畅跟随下一步
  useEffect(() => {
    setManualStep(null)
  }, [autoStep])

  const activeStepNum = manualStep ?? Math.min(5, autoStep)
  const currentDef = TUTORIAL_STEPS[activeStepNum - 1] ?? TUTORIAL_STEPS[0]!

  if (collapsed) {
    return (
      <button
        type="button"
        className="vfx-coach-pill"
        onClick={() => setCollapsed(false)}
        title="展开分步教程引导卡片"
      >
        <BookOpen size={13.5} className="vfx-icon-amber" />
        <span>{allDone ? '教程已完成' : `教程 ${activeStepNum} / 5 · ${currentDef.shortTitle}`}</span>
        <ChevronDown size={13} />
      </button>
    )
  }

  return (
    <aside className="vfx-coach-card" aria-label="漫展半合成分步交互教程">
      <header className="vfx-coach-head">
        <div className="vfx-coach-head-title">
          <BookOpen size={13.5} className="vfx-icon-amber" />
          <span>{allDone ? '教程已完成' : `交互教程 · ${activeStepNum} / 5`}</span>
        </div>
        <div className="vfx-coach-head-tools">
          <button
            type="button"
            className="vfx-coach-icon-btn"
            aria-label="收起教程引导"
            title="收起为小胶囊"
            onClick={() => setCollapsed(true)}
          >
            <ChevronUp size={14} />
          </button>
          <button
            type="button"
            className="vfx-coach-icon-btn"
            aria-label="退出教程"
            title="关闭引导卡片，保留当前画布继续自由操作"
            onClick={props.onExitTutorialKeepCanvas}
          >
            <X size={14} />
          </button>
        </div>
      </header>

      {/* 5 步实时进度轨 */}
      <div className="vfx-coach-steps" role="tablist" aria-label="教程步骤">
        {TUTORIAL_STEPS.map((s, idx) => {
          const isDone = doneFlags[idx]
          const isCur = !allDone && activeStepNum === s.id
          return (
            <button
              key={s.id}
              type="button"
              role="tab"
              aria-selected={isCur}
              className={`vfx-coach-step-dot ${isDone ? 'is-done' : ''} ${isCur ? 'is-active' : ''}`}
              title={`${s.id}. ${s.shortTitle}`}
              onClick={() => setManualStep(s.id)}
            >
              <span className="vfx-coach-step-num">{isDone ? <Check size={10} /> : s.id}</span>
              <span>{s.shortTitle}</span>
            </button>
          )
        })}
      </div>

      {/* 主体指引内容 or 完结庆祝卡 */}
      {allDone && manualStep === null ? (
        <div className="vfx-coach-body">
          <div className="vfx-coach-done-title">
            <Sparkles size={15} className="vfx-icon-amber" />
            <span>恭喜完成一次完整半合成创作！</span>
          </div>
          <p className="vfx-coach-text">
            你已经亲手跑通了 <strong>3D 定透视 → 参考图灯箱 → NB3 局部生成拆层 → 3D 物理虚焦前景</strong>。
            试试在右侧图层栏点 <strong>3D ▾</strong> 透视深度/法线，或移动 AI 道具体验光影错位重融。
          </p>
          <div className="vfx-coach-actions">
            <button
              type="button"
              className="btn btn-primary is-compact"
              onClick={props.onSwitchToFreePhoto}
            >
              <ImagePlus size={13} />
              <span>拖入我的照片开始创作</span>
            </button>
            <button
              type="button"
              className="btn is-ghost is-compact"
              onClick={props.onExitTutorialKeepCanvas}
            >
              留在此画布自由玩
            </button>
          </div>
        </div>
      ) : (
        <div className="vfx-coach-body">
          <div className="vfx-coach-title">{currentDef.title}</div>
          <p className="vfx-coach-text">
            {progress.workspaceMode === '3d' && currentDef.body3D
              ? currentDef.body3D
              : currentDef.body2D}
          </p>
          <p className="vfx-coach-tip">{currentDef.tip}</p>

          <div className="vfx-coach-actions">
            {currentDef.ctaAction === 'enter-3d' && progress.workspaceMode === '2d' && (
              <button
                type="button"
                className="btn btn-primary is-compact"
                onClick={props.onEnter3D}
              >
                <Box size={13} />
                <span>{currentDef.ctaLabel}</span>
              </button>
            )}
            {currentDef.ctaAction === 'next-step' && (
              <button
                type="button"
                className="btn btn-primary is-compact"
                onClick={() => {
                  setStep2Ack(true)
                  setManualStep(null)
                }}
              >
                <span>{currentDef.ctaLabel}</span>
                <ArrowRight size={13} />
              </button>
            )}
            <button
              type="button"
              className="btn is-ghost is-compact"
              onClick={props.onSwitchToFreePhoto}
            >
              换自己的照片
            </button>
          </div>
        </div>
      )}
    </aside>
  )
}
