import { useEffect, useState, type FormEvent } from 'react'
import { AlertCircle } from 'lucide-react'
import { Link } from 'react-router-dom'
import { ApiError, fetchAuthCapabilities, login } from '../api/client'
import { establishSession } from './session'

export function useAuthCapabilities() {
  const [capability, setCapability] = useState<'loading' | 'open' | 'closed' | 'unavailable'>('loading')
  useEffect(() => {
    let active = true
    void fetchAuthCapabilities()
      .then(result => {
        if (active) setCapability(result.public_registration_enabled ? 'open' : 'closed')
      })
      .catch(() => {
        if (active) setCapability('unavailable')
      })
    return () => {
      active = false
    }
  }, [])
  return [capability, setCapability] as const
}

export default function LoginForm({ notice, onLeave }: { notice?: string | null; onLeave?: () => void }) {
  const [capability] = useAuthCapabilities()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [fieldError, setFieldError] = useState<string | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setFieldError(null)
    setFormError(null)
    if (email.trim() === '' || password === '') {
      setFieldError('请输入邮箱和登录密码')
      return
    }

    setSubmitting(true)
    try {
      await establishSession(() => login(email, password))
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        setFieldError('邮箱或密码不正确')
        setFormError('邮箱或密码不正确，请重新输入。')
      } else if (
        error instanceof ApiError &&
        error.status === 403 &&
        error.code === 'email_verification_required'
      ) {
        setFormError('邮箱尚未验证，请先完成邮件中的验证步骤。')
      } else if (error instanceof ApiError) {
        setFormError(error.message)
      } else {
        setFormError('网络错误，请稍后重试。')
      }
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="auth-form-wrap">
      <form className="auth-form" onSubmit={onSubmit} noValidate data-od-id="form-email-password">
        {notice && (
          <p className="auth-alert auth-alert-ok" role="status">
            {notice}
          </p>
        )}
        {formError && (
          <p className="auth-alert" role="alert">
            <AlertCircle aria-hidden="true" strokeWidth={2.2} />
            <span>{formError}</span>
          </p>
        )}

        <div className={fieldError ? 'field auth-field show-err' : 'field auth-field'}>
          <label htmlFor="email">邮箱</label>
          <input
            id="email"
            className={fieldError ? 'input auth-input invalid' : 'input auth-input'}
            type="email"
            value={email}
            placeholder="name@studio.com"
            autoComplete="username"
            autoFocus
            aria-invalid={fieldError ? true : undefined}
            aria-describedby={fieldError ? 'login-err' : undefined}
            onChange={event => {
              setEmail(event.target.value)
              if (fieldError) setFieldError(null)
              if (formError) setFormError(null)
            }}
          />
        </div>

        <div className={fieldError ? 'field auth-field show-err' : 'field auth-field'}>
          <div className="auth-field-row">
            <label htmlFor="password">登录密码</label>
            <Link className="auth-inline-link" to="/forgot-password" onClick={onLeave}>
              忘记密码？
            </Link>
          </div>
          <input
            id="password"
            className={fieldError ? 'input auth-input invalid' : 'input auth-input'}
            type="password"
            value={password}
            placeholder="请输入登录密码"
            autoComplete="current-password"
            aria-invalid={fieldError ? true : undefined}
            aria-describedby={fieldError ? 'login-err' : undefined}
            onChange={event => {
              setPassword(event.target.value)
              if (fieldError) setFieldError(null)
              if (formError) setFormError(null)
            }}
          />
          <span className="err" id="login-err">
            {fieldError}
          </span>
        </div>

        <button
          className="btn btn-primary auth-btn-block"
          type="submit"
          disabled={submitting}
          data-od-id="submit-email-password"
        >
          {submitting && <span className="auth-spinner" aria-hidden="true" />}
          {submitting ? '登录中…' : '登录'}
        </button>
      </form>
      {capability === 'open' && (
        <p className="auth-foot">
          <span>还没有账号？</span>
          <Link to="/register" onClick={onLeave}>
            注册账号
          </Link>
        </p>
      )}
    </div>
  )
}
