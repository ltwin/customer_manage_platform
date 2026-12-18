import { useCallback, useEffect, useLayoutEffect, useState } from 'react'
import { Outlet, useLocation } from 'react-router-dom'
import { AccountCenterProvider } from '../account/AccountCenterContext'
import { useTheme } from '../theme/ThemeProvider'
import { appDomainOf, type AccountOrigin } from '../routing/routes'

export default function AuthenticatedRoot() {
  const location = useLocation()
  const { theme, setTheme } = useTheme()
  const [lastOrigin, setOrigin] = useState<AccountOrigin>({ app: 'creative', returnPath: '/creative' })
  const [timezoneRevision, setRevision] = useState(0)
  const invalidateTimezone = useCallback(() => setRevision(value => value + 1), [])
  const [toast, notify] = useState<string | null>(null)
  useLayoutEffect(() => {
    const app = appDomainOf(location.pathname)
    if (app) {
      setOrigin({ app, returnPath: location.pathname + location.search + location.hash })
    }
  }, [location.pathname, location.search, location.hash])
  const hint = (location.state as { originApp?: unknown } | null)?.originApp
  const inAccount = location.pathname === '/account' || location.pathname.startsWith('/account/')
  const origin: AccountOrigin = inAccount && (hint === 'crm' || hint === 'creative') && hint !== lastOrigin.app
    ? { app: hint, returnPath: hint === 'crm' ? '/crm' : '/creative' }
    : lastOrigin
  useLayoutEffect(() => {
    if (inAccount && (hint === 'crm' || hint === 'creative') && hint !== lastOrigin.app) {
      setOrigin({ app: hint, returnPath: hint === 'crm' ? '/crm' : '/creative' })
    }
  }, [inAccount, hint, lastOrigin.app])
  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => notify(null), 2400)
    return () => window.clearTimeout(timer)
  }, [toast])
  return (
    <AccountCenterProvider theme={theme} setTheme={setTheme} notify={notify} origin={origin}
      timezoneRevision={timezoneRevision} invalidateTimezone={invalidateTimezone}>
      <Outlet />
      <div id="toast" className={toast ? 'show' : ''} role="status" aria-live="polite">{toast}</div>
    </AccountCenterProvider>
  )
}
