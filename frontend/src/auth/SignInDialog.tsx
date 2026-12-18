import { useEffect, useRef } from 'react'
import { X } from 'lucide-react'
import { BrandWordmark } from '../components/BrandLockup'
import { peekGuestDraft } from './guestDraftStore'
import LoginForm from './LoginForm'
import '../pages/auth/LoginPage.css'

export default function SignInDialog({ onClose }: { onClose(): void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const hasDraft = peekGuestDraft().trim().length > 0

  useEffect(() => {
    const node = dialog.current
    node?.showModal()
    return () => node?.close()
  }, [])

  return (
    <dialog
      ref={dialog}
      className="sign-in-dialog"
      aria-labelledby="sign-in-title"
      aria-describedby="sign-in-desc"
      onClick={event => {
        if (event.target !== event.currentTarget) return
        const rect = event.currentTarget.getBoundingClientRect()
        if (
          event.clientX < rect.left ||
          event.clientX >= rect.right ||
          event.clientY < rect.top ||
          event.clientY >= rect.bottom
        ) {
          onClose()
        }
      }}
      onCancel={event => {
        event.preventDefault()
        onClose()
      }}
    >
      <div className="dlg-head">
        <span className="dlg-brand">
          <img className="dlg-brand-mark" src="/brand/mark.svg" alt="" aria-hidden="true" />
          <BrandWordmark className="dlg-brand-word" strokeWidth={13} />
        </span>
        <button type="button" className="sign-in-close" onClick={onClose} aria-label="关闭登录">
          <X size={16} aria-hidden="true" />
        </button>
      </div>
      <h2 id="sign-in-title">登录 Eurika</h2>
      <p id="sign-in-desc" className="dlg-desc">
        {hasDraft
          ? '登录后继续完善并发送当前创作草稿，取消后草稿仍保留。'
          : '登录以同步创作项目、资产库与 CRM 经营台。'}
      </p>
      <LoginForm onLeave={onClose} />
    </dialog>
  )
}
