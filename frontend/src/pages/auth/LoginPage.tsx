import { useState } from 'react'
import { useLocation } from 'react-router-dom'
import { takeLoginNotice } from '../../account/security/loginNotice.ts'
import LoginForm from '../../auth/LoginForm'
import AuthPageShell from './AuthPageShell'
import './LoginPage.css'

export default function LoginPage() {
  const location = useLocation()
  const [notice] = useState(() => {
    const fromState = (location.state as { notice?: string } | null)?.notice
    const pending = takeLoginNotice()
    return fromState ?? pending ?? null
  })

  return (
    <AuthPageShell eyebrow="欢迎回来" title="登录 Eurika" subtitle="使用已验证的邮箱继续创作。">
      <LoginForm notice={notice} />
    </AuthPageShell>
  )
}
