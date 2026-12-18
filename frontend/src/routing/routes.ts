export type AppDomain = 'creative' | 'crm'
export type AccountOrigin = { app: AppDomain; returnPath: string }

const exact = new Set([
  '/creative', '/creative/projects', '/creative/library', '/creative/agents',
  '/crm', '/crm/customers', '/crm/orders', '/crm/calendar', '/crm/packages', '/crm/reminders',
  '/account', '/account/profile', '/account/security', '/account/security/password', '/account/settings',
  '/shoot-plans',
])
const detail = [/^\/creative\/canvases\/[^/]+$/, /^\/crm\/customers\/[^/]+$/, /^\/shoot-plans\/[^/]+(?:\/run|\/ingestions\/[^/]+)?$/]
const legacy = /^\/(customers|orders|calendar|packages|reminders)(?:\/|$)/

export function normalizeLegacyCrmPath(path: string) {
  const pathname = path.replace(/\/+$/, '') || '/'
  if (/^\/dashboard$/i.test(pathname)) return '/crm'
  const first = pathname.split('/')[1]?.toLowerCase() ?? ''
  const canonical = '/' + first + pathname.slice(first.length + 1)
  return legacy.test(canonical) ? '/crm' + canonical : pathname
}

export function isCalendarPath(path: string) {
  return normalizeLegacyCrmPath(path) === '/crm/calendar'
}

export function appDomainOf(path: string): AppDomain | null {
  const segment = normalizeLegacyCrmPath(path.split(/[?#]/)[0]).split('/')[1]
  if (segment === 'creative') return 'creative'
  return segment === 'crm' || segment === 'shoot-plans' ? 'crm' : null
}

export function sanitizeReturnTo(raw: unknown): { to: string; fallback: boolean } {
  const rejected = { to: '/creative', fallback: true }
  if (raw == null) return { to: '/creative', fallback: false }
  if (typeof raw !== 'string' || !/^\/(?!\/)/.test(raw) || /[\\\r\n\t]/.test(raw)) return rejected
  const path = raw.split(/[?#]/)[0]
  if (/%(?:2f|5c|00)|(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/i.test(path)) return rejected
  const url = new URL(raw, 'https://eurika.invalid')
  const fragment = new URLSearchParams(url.hash.slice(1).replace(/[?#]/g, '&'))
  if ([...url.searchParams.keys(), ...fragment.keys()].some(key => key.toLowerCase() === 'token')) return rejected
  const normalized = normalizeLegacyCrmPath(url.pathname)
  if (normalized === '/oauth/consent') {
    const request = url.searchParams.get('request')
    return request?.trim() ? { to: '/oauth/consent?' + new URLSearchParams({ request }).toString(), fallback: false } : rejected
  }
  if (normalized === '/settings') return { to: '/account/settings', fallback: false }
  if (normalized === '/change-password') return { to: '/account/security/password', fallback: false }
  if (!exact.has(normalized) && !detail.some(pattern => pattern.test(normalized))) return rejected
  return { to: normalized + url.search + url.hash, fallback: false }
}

export function resolveAccountBackTarget(origin?: AccountOrigin | null): string {
  if (!origin) return '/creative'
  const target = sanitizeReturnTo(origin.returnPath)
  return !target.fallback && appDomainOf(target.to) === origin.app ? target.to : origin.app === 'crm' ? '/crm' : '/creative'
}
