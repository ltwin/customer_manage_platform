import type { ShotDirection } from '../shootstudio/direction.ts'

const directions: Record<string, string> = {
  低机位: 'Low-angle shot from below, camera looking up',
  中机位: 'Eye-level shot',
  高机位: 'High-angle shot from above, camera looking down',
}
const sizes: Record<string, string> = {
  大远景: 'extreme wide shot, small figure in the landscape',
  远景: 'long shot, entire figure in the environment',
  大景全身: 'wide shot, entire figure framed with space above the head and below both feet',
  全身: 'full-length portrait, head to toe with clear margins',
  中景: 'medium shot',
  半身: 'waist-up portrait',
  近景: 'chest-up portrait',
  特写: 'close-up',
  大特写: 'extreme close-up',
}

export function cameraLine(s: ShotDirection) {
  const size = sizes[s.framing.split(/[，,、（( ·]/)[0]]
  return [
    directions[s.viewpoint ?? ''],
    s.focal_mm && s.focal_mm + 'mm lens',
    s.tilt === '荷兰角' ? 'Dutch angle' : s.tilt === '保持水平' ? 'level horizon' : '',
    size,
  ]
    .filter(Boolean)
    .join(', ')
}

// Only the target image goes to MJ. Reference notes, practical rigging
// and the compositing recipe are for the photographer.
export function storyboardPrompt(s: ShotDirection) {
  const body = s.prompt ? [s.projection, s.prompt] : [s.framing, s.beat, s.mood]
  return [cameraLine(s), ...body]
    .filter(Boolean)
    .map((part) =>
      part!
        .trim()
        .replace(/\b\d{1,2}:\d{1,2}\b/g, '')
        .trim()
        .replace(/[.。]+$/, ''),
    )
    .filter(Boolean)
    .join('. ')
}

// Flag risks for human review. Never reinterpret a sky, a gaze or a leap
// by itself as a camera instruction, or rewrite a photographer's own text.
export function draftNote(s: ShotDirection & { reviewPrompt?: boolean }, text: string) {
  if (
    s.viewpoint === '低机位' &&
    /\b(?:high[- ]angle shot|overhead view|top[- ]down view|camera looking down)\b|俯拍/i.test(text)
  )
    return '低机位与提示词里的俯拍冲突，请统一观察方向。'
  if (
    s.viewpoint === '高机位' &&
    /\b(?:low[- ]angle shot|shot from below|camera looking up)\b|仰拍/i.test(text)
  )
    return '高机位与提示词里的仰拍冲突，请统一观察方向。'
  if (
    s.viewpoint === '低机位' &&
    /\b(?:above (?:a |the )?(?:[\w-]+ ){0,2}(?:city|rooftops|valley)|(?:city|ground|streets) (?:far )?below)\b|脚下的?城市/i.test(
      text,
    )
  )
    return '低机位要看见什么？脚下全景容易引向俯视，可改写为从下方看到的轮廓和背景。'
  if (
    /全身|远景/.test(s.framing) &&
    /(?:palm|hand|fist)[^.]{0,40}(?:towards? the lens|fills the frame)|directly over the camera|贴近镜头/i.test(
      text,
    )
  )
    return '前景太近容易裁掉头脚。全身镜可拉开拍摄距离，用四肢错位保留动势。'
  if (s.reviewPrompt && text === storyboardPrompt(s))
    return '脚本已改，原英文提示已停用。当前是按新动作整理的简稿，请补充造型、背景与可见边界后再生成。'
  return ''
}
