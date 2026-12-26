import {
  useEffect,
  useId,
  useRef,
  type ButtonHTMLAttributes,
  type HTMLAttributes,
  type ReactNode,
} from 'react'
import { X } from 'lucide-react'

export const cx = (...parts: Array<string | false | undefined | null>) => parts.filter(Boolean).join(' ')

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'default' | 'primary' | 'ghost' | 'danger'
  size?: 'sm' | 'md'
  icon?: ReactNode
}
export function Button({ variant = 'default', size = 'md', icon, children, className, ...rest }: ButtonProps) {
  return (
    <button
      type="button"
      className={cx(
        'sp-btn',
        variant !== 'default' && `sp-btn--${variant}`,
        size === 'sm' && 'sp-btn--sm',
        className,
      )}
      {...rest}
    >
      {icon}
      {children}
    </button>
  )
}

type IconButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  label: string
  size?: 'sm' | 'md'
}
export function IconButton({ label, size = 'md', className, children, ...rest }: IconButtonProps) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={cx('sp-icon-btn', size === 'sm' && 'sp-icon-btn--sm', className)}
      {...rest}
    >
      {children}
    </button>
  )
}

export type SegOption<T extends string> = { value: T; label: ReactNode; title?: string }
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
  size = 'md',
  className,
}: {
  value: T
  options: SegOption<T>[]
  onChange: (value: T) => void
  label: string
  size?: 'sm' | 'md'
  className?: string
}) {
  return (
    <div className={cx('sp-seg', size === 'sm' && 'sp-seg--sm', className)} role="group" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          title={o.title}
          aria-pressed={o.value === value}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

export function Chip({
  tone = 'neutral',
  children,
  className,
  ...rest
}: HTMLAttributes<HTMLSpanElement> & { tone?: 'neutral' | 'ok' | 'warn' | 'danger' | 'run' }) {
  return (
    <span className={cx('sp-chip', tone !== 'neutral' && `sp-chip--${tone}`, className)} {...rest}>
      {children}
    </span>
  )
}

export type ShotStatus = 'todo' | 'done' | 'redo'
export const statusLabel: Record<ShotStatus, string> = { todo: '未拍', done: '已拍', redo: '需补拍' }
export function StatusPill({ status }: { status: ShotStatus }) {
  return (
    <Chip tone={status === 'done' ? 'ok' : status === 'redo' ? 'warn' : 'neutral'}>{statusLabel[status]}</Chip>
  )
}

export type Priority = 'must' | 'plus' | 'alt'
export const priorityLabel: Record<Priority, string> = { must: '必拍', plus: '加分', alt: '备选' }
export const priorityOptions: SegOption<Priority>[] = [
  { value: 'must', label: '必拍', title: '这一组里不能少的画面' },
  { value: 'plus', label: '加分', title: '时间允许就拍' },
  { value: 'alt', label: '备选', title: '备选方案或另一个版本' },
]

export function Card({
  raised,
  className,
  children,
  ...rest
}: HTMLAttributes<HTMLDivElement> & { raised?: boolean }) {
  return (
    <div className={cx('sp-card', raised && 'sp-card--raised', className)} {...rest}>
      {children}
    </div>
  )
}

export function Field({
  label,
  hint,
  children,
  className,
}: {
  label: string
  hint?: ReactNode
  children: ReactNode
  className?: string
}) {
  return (
    <label className={cx('sp-field', className)}>
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  )
}

export function EmptyState({
  icon,
  title,
  children,
  action,
}: {
  icon?: ReactNode
  title: string
  children?: ReactNode
  action?: ReactNode
}) {
  return (
    <div className="sp-empty">
      {icon}
      <strong>{title}</strong>
      {children && <p>{children}</p>}
      {action}
    </div>
  )
}

function useModal(close: () => void) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const d = ref.current!
    if (!d.open) d.showModal()
    return () => {
      if (d.open) d.close()
    }
  }, [])
  return { ref, close }
}

export function Dialog({
  title,
  close,
  children,
  footer,
  className,
}: {
  title: string
  close: () => void
  children: ReactNode
  footer?: ReactNode
  className?: string
}) {
  const id = useId()
  const { ref } = useModal(close)
  return (
    <dialog
      ref={ref}
      className={cx('sp-dialog', className)}
      aria-labelledby={id}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      onClick={(e) => {
        if (e.target === ref.current) close()
      }}
    >
      <div className="sp-dialog__head">
        <h3 id={id}>{title}</h3>
        <IconButton label="关闭" size="sm" onClick={close}>
          <X size={16} />
        </IconButton>
      </div>
      <div className="sp-dialog__body">{children}</div>
      {footer && <div className="sp-dialog__foot">{footer}</div>}
    </dialog>
  )
}

/** Right-side sheet for the previs room; behaves like a modal dialog. */
export function Drawer({
  title,
  close,
  children,
  head,
}: {
  title: string
  close: () => void
  children: ReactNode
  head?: ReactNode
}) {
  const id = useId()
  const { ref } = useModal(close)
  return (
    <dialog
      ref={ref}
      className="sp-drawer"
      aria-labelledby={id}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      onClick={(e) => {
        if (e.target === ref.current) close()
      }}
    >
      <div className="sp-dialog__head">
        <h3 id={id}>{title}</h3>
        {head}
        <IconButton label="关闭" size="sm" onClick={close}>
          <X size={16} />
        </IconButton>
      </div>
      {children}
    </dialog>
  )
}

/** Wraps media in a frame sized by its real aspect ratio; never adds letterbox bars. */
export function AspectFrame({
  ratio = '3 / 2',
  className,
  children,
  style,
}: {
  ratio?: string
  className?: string
  children: ReactNode
  style?: React.CSSProperties
}) {
  return (
    <div className={cx('sp-frame', className)} style={{ aspectRatio: ratio, ...style }}>
      {children}
    </div>
  )
}

/** Parse "3:2" / "4:5" / "16:9" into a CSS aspect-ratio value. */
export function ratioOf(aspect?: string) {
  if (!aspect) return '3 / 2'
  const [a, b] = aspect.split(':')
  return a && b ? `${a} / ${b}` : '3 / 2'
}
