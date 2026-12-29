import { createContext, useContext, type ReactNode } from 'react'
import { DarkroomSelect, type SelectOption } from '../creative-canvas/components/DarkroomSelect.tsx'

// Shared pose controls also run in older, non-studio rehearsal views.
const MenuContext = createContext(false)
export function StudioMenus({ children }: { children: ReactNode }) {
  return <MenuContext.Provider value>{children}</MenuContext.Provider>
}
export function Choice<T extends string>({
  name,
  value,
  options,
  change,
}: {
  name: string
  value: T
  options: readonly SelectOption<T>[]
  change: (value: T) => void
}) {
  const studio = useContext(MenuContext)
  if (studio) return <DarkroomSelect ariaLabel={name} value={value} options={options} onChange={change} />
  return (
    <select aria-label={name} value={value} onChange={(e) => change(e.target.value as T)}>
      {options.map((o) => (
        <option key={o.value} value={o.value} disabled={o.disabled}>
          {o.label}
        </option>
      ))}
    </select>
  )
}
