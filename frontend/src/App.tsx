import { lazy, Suspense, useEffect, useRef, useSyncExternalStore } from 'react'
import type { ComponentType, ReactElement } from 'react'
import { Navigate, Outlet, Route, Routes, useLocation } from 'react-router-dom'
import AppShell, { registerAppLinkPreloader } from './components/AppShell'
import { getAuthSnapshot, restoreSession, subscribeAuth } from './auth/session'
import GuestCreativeHome from './creative-canvas/home/GuestCreativeHome'
import { ThemeProvider } from './theme/ThemeProvider'
import AuthenticatedRoot from './auth/AuthenticatedRoot'
import { useAccountCenter } from './account/AccountCenterContext'
import { sanitizeReturnTo, normalizeLegacyCrmPath } from './routing/routes'
import { peekPostAuthTarget, takePostAuthTarget } from './auth/guestDraftStore'
import LoginPage from './pages/auth/LoginPage'
import RegisterPage from './pages/auth/RegisterPage'
import VerifyEmailPage from './pages/auth/VerifyEmailPage'
import ForgotPasswordPage from './pages/auth/ForgotPasswordPage'
import ResetPasswordPage from './pages/auth/ResetPasswordPage'
import AccountCenterLayout from './account/AccountCenterLayout.tsx'
import { peekLoginNotice } from './account/security/loginNotice.ts'
import PrivacyPage from './pages/privacy/PrivacyPage'

import {
  CreativeAgentsPage,
  CreativeAssetsPage,
  CreativeCanvasPage,
  CreativeHomePage,
  CreativeLayoutPage,
  CreativeProjectsPage,
} from './creative-canvas/pages.ts'

function lazyRoute(load: () => Promise<{ default: ComponentType }>) {
  let pending: Promise<{ default: ComponentType }> | undefined
  const preload = () =>
    (pending ??= load().catch((error: unknown) => {
      pending = undefined
      throw error
    }))
  return { Page: lazy(preload), preload }
}

const crmCalendar = lazyRoute(() => import('./pages/CalendarPage'))
const crmCustomerDetail = lazyRoute(() => import('./pages/CustomerDetailPage'))
const crmCustomerNew = lazyRoute(() => import('./pages/CustomerNewPage'))
const crmCustomers = lazyRoute(() => import('./pages/CustomersPage'))
const crmDashboard = lazyRoute(() => import('./pages/DashboardPage'))
const crmOrders = lazyRoute(() => import('./pages/OrdersPage'))
const crmPackages = lazyRoute(() => import('./pages/PackagesPage'))
const crmReminders = lazyRoute(() => import('./pages/RemindersPage'))
const acctOverview = lazyRoute(() => import('./account/AccountOverviewPage.tsx'))
const acctProfile = lazyRoute(() => import('./account/AccountProfilePage.tsx'))
const acctSecurity = lazyRoute(() => import('./account/AccountSecurityPage.tsx'))
const acctPassword = lazyRoute(() => import('./account/AccountPasswordPage.tsx'))
const acctSettings = lazyRoute(() => import('./account/settings/AccountSettingsPage.tsx'))

const CalendarPage = crmCalendar.Page
const CustomerDetailPage = crmCustomerDetail.Page
const CustomerNewPage = crmCustomerNew.Page
const CustomersPage = crmCustomers.Page
const DashboardPage = crmDashboard.Page
const OrdersPage = crmOrders.Page
const PackagesPage = crmPackages.Page
const RemindersPage = crmReminders.Page
const AccountOverviewPage = acctOverview.Page
const AccountProfilePage = acctProfile.Page
const AccountSecurityPage = acctSecurity.Page
const AccountPasswordPage = acctPassword.Page
const AccountSettingsPage = acctSettings.Page
const ShootPlansPage = lazy(() => import('./planning/ShootPlansPage'))
const ShootPlanWorkspacePage = lazy(() => import('./planning/ShootPlanWorkspacePage'))
const ShootPlanRunPage = lazy(() => import('./planning/ShootPlanRunPage'))
const ShootPlanIngestionPage = lazy(() => import('./planning/ShootPlanIngestionPage'))
const SharedPlanPage = lazy(() => import('./planning/share/SharedPlanPage'))
const AgentConsentPage = lazy(() => import('./pages/auth/AgentConsentPage'))

function preloadAppLinkTarget(target: EventTarget) {
  if (!(target instanceof Element)) return
  const link = target.closest('a[href]')
  if (!(link instanceof HTMLAnchorElement) || link.origin !== location.origin) return
  const p = link.pathname
  const route =
    p === '/crm' ? crmDashboard :
    p === '/crm/customers' ? crmCustomers :
    p === '/crm/customers/new' ? crmCustomerNew :
    p.startsWith('/crm/customers/') ? crmCustomerDetail :
    p === '/crm/orders' ? crmOrders :
    p === '/crm/calendar' ? crmCalendar :
    p === '/crm/packages' ? crmPackages :
    p === '/crm/reminders' ? crmReminders :
    p === '/account' ? acctOverview :
    p === '/account/profile' ? acctProfile :
    p === '/account/security' ? acctSecurity :
    p === '/account/security/password' ? acctPassword :
    p === '/account/settings' ? acctSettings :
    undefined
  route?.preload().catch(() => {})
}
registerAppLinkPreloader(preloadAppLinkTarget)

// 懒加载路由的 Suspense 各带不同 key：路由元素本身没有 key，同类型的 Suspense 会被
// React 复用成「已显示」的边界，而 React Router 把导航放在 transition 里，结果是
// 旧页面一直留在屏幕上、点了也不跳，直到新页面 chunk 下载完。独立 key 让导航立刻
// 卸下旧页面并显示 fallback。创意空间的四个页面在 CreativeLayout 里按同样的方式处理。

// 创作台全屏、没有侧栏；加载中与它自己读画布时的空态一致，chunk 到了无缝接上。
function CanvasLoading({ label = '正在打开画布…' }: { label?: string } = {}) {
  return (
    <div className="canvas-loading" role="status">
      <h2>{label}</h2>
    </div>
  )
}

type AuthStatus = ReturnType<typeof getAuthSnapshot>['status']

function RequireAuth({ children, status }: { children: ReactElement; status: AuthStatus }) {
  const location = useLocation()
  if (status !== 'authenticated') {
    const notice = peekLoginNotice()
    const from = location.pathname + location.search + location.hash
    return (
      <Navigate
        to="/login"
        replace
        state={notice ? { from, notice } : { from }}
      />
    )
  }
  return children
}

function AnonymousEntry({ children, status }: { children: ReactElement; status: AuthStatus }) {
  const location = useLocation()
  const from = (location.state as { from?: unknown } | null)?.from
  return status === 'authenticated' ? <Navigate to={sanitizeReturnTo(from).to} replace /> : children
}

function RootEntry({ status }: { status: AuthStatus }) {
  const target = useRef<string | null>(null)
  if (status === 'authenticated' && target.current === null) {
    target.current = sanitizeReturnTo(peekPostAuthTarget()).to
  }
  useEffect(() => {
    if (status === 'authenticated') return () => { takePostAuthTarget() }
  }, [status])
  return status === 'authenticated' ? <Navigate to={target.current ?? '/creative'} replace /> : <GuestCreativeHome />
}

function LegacyCrmRedirect() {
  const location = useLocation()
  return <Navigate to={normalizeLegacyCrmPath(location.pathname) + location.search + location.hash}
    replace state={location.state} />
}

function AccountCenterShell() {
  const { origin } = useAccountCenter()
  return origin.app === 'crm'
    ? <AppShell />
    : <Suspense key="creative-account-shell" fallback={<CanvasLoading label="正在打开账号中心…" />}><CreativeLayoutPage /></Suspense>
}

export default function App() {
  return <ThemeProvider><Suspense fallback={<p role="status">正在打开…</p>}><AppRoutes /></Suspense></ThemeProvider>
}

function AppRoutes() {
  const location = useLocation()
  const auth = useSyncExternalStore(subscribeAuth, getAuthSnapshot)
  const isActionTokenRoute = location.pathname === '/verify-email' || location.pathname === '/reset-password'
  const isPublicShareRoute = location.pathname.startsWith('/shared/plans/')
  const skipSessionRestore = isActionTokenRoute || isPublicShareRoute || location.pathname === '/privacy'

  useEffect(() => {
    if (!skipSessionRestore && auth.status === 'restoring') void restoreSession()
  }, [auth.status, skipSessionRestore])

  if (!skipSessionRestore && auth.status === 'restoring') {
    return (
      <main className="auth-restore" role="status" aria-live="polite">
        <span className="auth-restore-spinner" aria-hidden="true" />
        <p>正在恢复安全会话…</p>
      </main>
    )
  }

  return (
    <Routes>
      <Route
        path="/login"
        element={
          <AnonymousEntry status={auth.status}>
            <LoginPage />
          </AnonymousEntry>
        }
      />
      <Route
        path="/register"
        element={
          <AnonymousEntry status={auth.status}>
            <RegisterPage />
          </AnonymousEntry>
        }
      />
      <Route path="/verify-email" element={<VerifyEmailPage />} />
      <Route
        path="/forgot-password"
        element={
          <AnonymousEntry status={auth.status}>
            <ForgotPasswordPage />
          </AnonymousEntry>
        }
      />
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      <Route element={<Suspense key={location.pathname} fallback={<p role="status">正在打开分享…</p>}><Outlet /></Suspense>}>
        <Route path="/shared/plans/:token" element={<SharedPlanPage />} />
      </Route>
      <Route path="/privacy" element={<PrivacyPage />} />
      <Route path="/" element={<RootEntry status={auth.status} />} />
      <Route
        element={
          <RequireAuth status={auth.status}>
            <AuthenticatedRoot key={auth.status === 'authenticated' ? auth.account.id : undefined} />
          </RequireAuth>
        }
      >
        <Route element={<AppShell />}>
          <Route path="/crm" element={<DashboardPage />} />
          <Route path="/crm/customers" element={<CustomersPage />} />
          <Route path="/crm/customers/new" element={<CustomerNewPage />} />
          <Route path="/crm/customers/:id" element={<CustomerDetailPage />} />
          <Route path="/crm/orders" element={<OrdersPage />} />
          <Route path="/crm/calendar" element={<CalendarPage />} />
          <Route path="/crm/packages" element={<PackagesPage />} />
          <Route path="/crm/reminders" element={<RemindersPage />} />
          <Route path="/shoot-plans" element={<ShootPlansPage />} />
          <Route path="/shoot-plans/:id" element={<ShootPlanWorkspacePage />} />
          <Route path="/shoot-plans/:id/ingestions/:sessionId" element={<ShootPlanIngestionPage />} />
        </Route>
        <Route element={<Suspense key="creative-shell" fallback={<CanvasLoading label="正在打开创意空间…" />}><CreativeLayoutPage /></Suspense>}>
          <Route path="/creative" element={<CreativeHomePage />} />
          <Route path="/creative/projects" element={<CreativeProjectsPage />} />
          <Route path="/creative/library" element={<CreativeAssetsPage />} />
          <Route path="/creative/agents" element={<CreativeAgentsPage />} />
        </Route>
        <Route path="/creative/canvases/:canvasID" element={<Suspense key="creative-canvas" fallback={<CanvasLoading />}><CreativeCanvasPage /></Suspense>} />
        <Route path="/settings" element={<Navigate to="/account/settings" replace />} />
        <Route path="/change-password" element={<Navigate to="/account/security/password" replace />} />
        <Route element={<AccountCenterShell />}>
          <Route path="/account" element={<AccountCenterLayout />}>
            <Route index element={<AccountOverviewPage />} />
            <Route path="profile" element={<AccountProfilePage />} />
            <Route path="security" element={<AccountSecurityPage />} />
            <Route path="security/password" element={<AccountPasswordPage />} />
            <Route path="settings" element={<AccountSettingsPage />} />
          </Route>
        </Route>
      </Route>
      <Route path="/dashboard" element={<LegacyCrmRedirect />} />
      <Route path="/customers" element={<LegacyCrmRedirect />} />
      <Route path="/customers/new" element={<LegacyCrmRedirect />} />
      <Route path="/customers/:id" element={<LegacyCrmRedirect />} />
      <Route path="/orders" element={<LegacyCrmRedirect />} />
      <Route path="/calendar" element={<LegacyCrmRedirect />} />
      <Route path="/packages" element={<LegacyCrmRedirect />} />
      <Route path="/reminders" element={<LegacyCrmRedirect />} />
      <Route path="/oauth/consent" element={<Suspense key="oauth-consent" fallback={<p role="status">正在打开授权页…</p>}><AgentConsentPage /></Suspense>} />
      <Route element={<Suspense key={location.pathname} fallback={<p role="status">正在打开现场模式…</p>}><Outlet /></Suspense>}>
        <Route path="/shoot-plans/:id/run" element={<RequireAuth status={auth.status}><ShootPlanRunPage /></RequireAuth>} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}
