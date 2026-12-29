import { Box, Camera } from 'lucide-react'
import './workspaceModes.css'

type Props = {
  photo: boolean
  change: () => void
  blocked?: boolean
}

// Both workspaces render this in the first slot of the same height title bar.
// The labels stay put irrespective of document title, sidebar or save state.
export function WorkspaceModes({ photo, change, blocked }: Props) {
  return (
    <div className="cc-workspace-modes" role="group" aria-label="场景工作区">
      {(
        [
          ['通用模式', Box],
          ['摄影师模式', Camera],
        ] as const
      ).map(([label, Icon], i) => {
        const active = photo === !!i
        return (
          <button
            key={label}
            type="button"
            aria-pressed={active}
            aria-label={label}
            disabled={!active && blocked}
            title={
              active
                ? '当前工作区'
                : blocked
                  ? photo
                    ? '请等待当前保存完成'
                    : '请先完成保存，记录待提交的关键帧并恢复静音通道'
                  : i
                    ? '进入影棚，摆姿、取景、布光'
                    : '进入建模与时间线，场地由各分镜共享'
            }
            onClick={active ? undefined : change}
          >
            <Icon size={15} />
            <span>{label}</span>
          </button>
        )
      })}
    </div>
  )
}
