import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { applyTheme, readTheme, type Theme } from './themeStore'

const ThemeContext = createContext<{theme: Theme; setTheme: (theme: Theme) => void; toggleTheme: () => void} | null>(null)

// eslint-disable-next-line react-refresh/only-export-components
export function useTheme() {
  const value = useContext(ThemeContext)
  if (!value) throw new Error('ThemeProvider is required')
  return value
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, update] = useState(readTheme)
  const setTheme = useCallback((next: Theme) => {
    const change = () => { applyTheme(next); update(next) }
    if (document.startViewTransition && !matchMedia('(prefers-reduced-motion: reduce)').matches) document.startViewTransition(change)
    else change()
  }, [])
  const value = useMemo(() => ({theme, setTheme, toggleTheme: () => setTheme(theme === 'dark' ? 'light' : 'dark')}), [theme, setTheme])
  useEffect(() => {
    const sync = () => document.documentElement.toggleAttribute('data-window-inactive', !document.hasFocus() || document.hidden)
    sync()
    window.addEventListener('blur', sync)
    window.addEventListener('focus', sync)
    document.addEventListener('visibilitychange', sync)
    return () => {
      window.removeEventListener('blur', sync)
      window.removeEventListener('focus', sync)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [])
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
}
