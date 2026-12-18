import { useState } from 'react'
import { LogIn } from 'lucide-react'
import SignInDialog from '../../auth/SignInDialog'
import { peekGuestDraft, setGuestDraft, setPostAuthTarget } from '../../auth/guestDraftStore'
import CreativeSidebarChrome from './CreativeSidebarChrome'
import GuestHomeComposer from './GuestHomeComposer'
import './home.css'

export default function GuestCreativeHome() {
  const [text, setText] = useState(peekGuestDraft)
  const [signIn, setSignIn] = useState(false)

  function open(path: string) {
    setPostAuthTarget(path)
    setSignIn(true)
  }

  return (
    <div className="cs-app cs-guest">
      <CreativeSidebarChrome
        current="home"
        onPrivate={open}
        account={(_slot, closeDrawer) => (
          <button
            type="button"
            className="cs-guest-login"
            aria-label="登录"
            data-tip="登录"
            onClick={() => {
              closeDrawer()
              open('/creative')
            }}
          >
            <LogIn size={15} aria-hidden="true" />
            <span className="cs-side-text">登录</span>
          </button>
        )}
      />
      <main className="cs-main">
        <div className="hp-view hp-guest-view">
          <GuestHomeComposer
            text={text}
            onEdit={value => {
              setGuestDraft(value)
              setText(value)
            }}
            onSend={() => open('/creative')}
            onBlank={() => open('/creative')}
          />
        </div>
      </main>
      {signIn && (
        <SignInDialog
          onClose={() => {
            setSignIn(false)
            setPostAuthTarget(null)
          }}
        />
      )}
    </div>
  )
}
