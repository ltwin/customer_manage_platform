import { useContext, useState, type ReactNode } from 'react'
import { TrackReview, Reviews, type ReviewLink } from './scope.ts'
import { ReplyBar } from '../creative-canvas/editor/ReplyBar.tsx'
import type { ReplyProps } from '../creative-canvas/editor/replyTarget.ts'
import { Images, X } from 'lucide-react'

export function ReviewBridge({ children }: { children: ReactNode }) {
  const [links, set] = useState<ReviewLink[]>([])
  return (
    <TrackReview.Provider value={set}>
      <Reviews.Provider value={links}>{children}</Reviews.Provider>
    </TrackReview.Provider>
  )
}
// A shortcut to the same mounted card. Never create a second selection writer.
export function ReviewReplies(props: ReplyProps) {
  const links = useContext(Reviews)
  const [hidden, hide] = useState('')
  const link = links
    .filter((l) => l.conversation === props.conversation)
    .sort((a, b) => b.at.localeCompare(a.at))[0]
  return (
    <>
      {link && !props.target && hidden !== link.key && (
        <div className="cc-suggested rs-resume-link">
          <div>
            <button type="button" onClick={link.resume}>
              <Images size={14} />
              {link.message}
            </button>
            <button type="button" aria-label="隐藏选片入口" onClick={() => hide(link.key)}>
              <X size={14} />
            </button>
          </div>
        </div>
      )}
      <ReplyBar {...props} />
    </>
  )
}
