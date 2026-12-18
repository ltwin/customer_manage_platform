import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import test from 'node:test'
import { appDomainOf, isCalendarPath, normalizeLegacyCrmPath, resolveAccountBackTarget, sanitizeReturnTo } from '../src/routing/routes.ts'
import { resolveTheme } from '../src/theme/themeStore.ts'
import { peekGuestDraft, peekPostAuthTarget, setGuestDraft, setPostAuthTarget, takePostAuthTarget } from '../src/auth/guestDraftStore.ts'
import { logoutSession, setAnonymous, setAuthenticated } from '../src/auth/session.ts'

const read = (file: string) => readFileSync(new URL('../src/' + file, import.meta.url), 'utf8')

test('登录去向按路径段和专用流程校验', () => {
  for (const target of ['/', '/login', '/creative-evil', '/creative/unknown', '/crm/fake', '//other.test', '/creative#token=x', '/oauth/consent', '/creative?%74oken=x', '/crm/customers/a%2Fb']) {
    assert.deepEqual(sanitizeReturnTo(target), { to: '/creative', fallback: true })
  }
  assert.equal(sanitizeReturnTo('/oauth/consent?request=abc').to, '/oauth/consent?request=abc')
  assert.equal(sanitizeReturnTo('/customers/abc?q=1#info').to, '/crm/customers/abc?q=1#info')
  assert.equal(sanitizeReturnTo('/settings?q=x').to, '/account/settings')
  assert.equal(sanitizeReturnTo(undefined).to, '/creative')
  assert.equal(normalizeLegacyCrmPath('/dashboard'), '/crm')
  assert.equal(normalizeLegacyCrmPath('/Dashboard/'), '/crm')
  assert.equal(normalizeLegacyCrmPath('/customers-alt'), '/customers-alt')
  assert.ok(isCalendarPath('/crm/calendar') && isCalendarPath('/calendar'))
  assert.equal(appDomainOf('/shoot-plans/123'), 'crm')
  assert.equal(appDomainOf('/creative/canvases/123'), 'creative')
  assert.equal(resolveAccountBackTarget(), '/creative')
  assert.equal(resolveAccountBackTarget({app: 'crm', returnPath: '/crm/orders'}), '/crm/orders')
})

test('回跳仅接受已挂载的目标，保留路径参数与有效查询片段', () => {
  for (const path of [
    '/creative', '/creative/projects', '/creative/library', '/creative/agents', '/creative/canvases/c',
    '/crm', '/crm/customers', '/crm/customers/new', '/crm/customers/c', '/crm/orders',
    '/crm/calendar', '/crm/packages', '/crm/reminders', '/account', '/account/profile',
    '/account/security', '/account/security/password', '/account/settings', '/shoot-plans',
    '/shoot-plans/p', '/shoot-plans/p/ingestions/i', '/shoot-plans/p/run',
  ]) {
    assert.deepEqual(sanitizeReturnTo(path + '/?view=detail#section'), {
      to: path + '?view=detail#section', fallback: false,
    }, path)
  }
  for (const path of ['https://evil.com', '/crm\\orders', '/crm\n/orders', '/register',
    '/forgot-password', '/shared/plans/tok', '/privacy']) {
    assert.deepEqual(sanitizeReturnTo(path), { to: '/creative', fallback: true }, path)
  }
  assert.deepEqual(sanitizeReturnTo('/change-password?x=1'), {
    to: '/account/security/password', fallback: false,
  })
})

test('匿名重试、同账号续期保稿，跨账号和退登清除草稿及待跳目标', async t => {
  const grant = { access_token: 'fixture', token_type: 'Bearer', expires_in: 600 } as const
  const account = { id: 'a', email: 'a@example.invalid', created_at: '2026-01-01', timezone: 'UTC' }
  const seed = () => {
    setGuestDraft('柔光人像')
    setPostAuthTarget('/creative/projects')
  }
  const retained = () => {
    assert.equal(peekGuestDraft(), '柔光人像')
    assert.equal(peekPostAuthTarget(), '/creative/projects')
  }
  const cleared = () => {
    assert.equal(peekGuestDraft(), '')
    assert.equal(peekPostAuthTarget(), null)
  }
  setAnonymous()
  seed()
  setAnonymous()
  retained()
  setAuthenticated(grant, account)
  setAuthenticated(grant, account)
  retained()
  setAuthenticated(grant, { ...account, id: 'b' })
  cleared()

  seed()
  setAnonymous()
  cleared()
  seed()
  const logout = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 204 }))
  await logoutSession()
  assert.equal(logout.mock.callCount(), 1)
  cleared()

  setPostAuthTarget('/crm')
  assert.equal(takePostAuthTarget(), '/crm')
  assert.equal(takePostAuthTarget(), null)
})

test('缺省深色和主题写入归属', () => {
  for (const value of [null, '', 'dark', 'unknown']) assert.equal(resolveTheme(value), 'dark')
  assert.equal(resolveTheme('light'), 'light')
  assert.doesNotMatch(read('account/settings/AccountSettingsPage.tsx'), /od-crm-theme|useShell\(/)
})

test('访客入口保持轻量、术语一致，草稿仅驻留内存', () => {
  for (const file of ['GuestCreativeHome.tsx', 'GuestHomeComposer.tsx', 'CreativeSidebarChrome.tsx', 'publicSamples.ts']) {
    const source = read('creative-canvas/home/' + file)
    assert.doesNotMatch(source, /editor\/|projectList|@xyflow|from ['"]three|creative-scene|creative-image/)
    assert.ok(!source.includes(String.fromCodePoint(0x7528, 0x6237)))
  }
  assert.doesNotMatch(read('auth/guestDraftStore.ts'), /localStorage|sessionStorage|URLSearchParams/)
})


test('账号中心与认证页文案遵循项目称谓', () => {
  const forbidden = String.fromCodePoint(0x7528, 0x6237)
  for (const scope of ['account', 'pages/auth']) {
    const root = new URL('../src/' + scope + '/', import.meta.url)
    const files = readdirSync(root, { recursive: true, encoding: 'utf8' })
    for (const file of files.filter(name => /\.(?:ts|tsx|css)$/.test(name))) {
      assert.ok(!readFileSync(new URL(file, root), 'utf8').includes(forbidden), scope + '/' + file)
    }
  }
})
