export type Theme = 'light' | 'dark'
export function resolveTheme(value: unknown): Theme {
  return value === 'light' ? 'light' : 'dark'
}

export function readTheme(): Theme {
  return resolveTheme(document.documentElement.dataset.theme)
}

export function applyTheme(theme: Theme) {
  const html = document.documentElement
  html.classList.add('theme-switching')
  html.dataset.theme = theme
  try {
    localStorage.setItem('od-crm-theme', theme)
  } catch { /* Storage can be unavailable in a private tab. */ }
  requestAnimationFrame(() => requestAnimationFrame(() => html.classList.remove('theme-switching')))
}
