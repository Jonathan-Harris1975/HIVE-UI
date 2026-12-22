import type { ButtonHTMLAttributes, HTMLAttributes, ReactNode } from 'react'

interface SectionProps {
  title?: string
  description?: string
  action?: ReactNode
  children: ReactNode
  className?: string
}

export function Section({ title, description, action, children, className = '' }: SectionProps) {
  return (
    <section className={`space-y-4 ${className}`}>
      {(title || description || action) && (
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            {title && <h3 className="text-base font-semibold text-slate-100">{title}</h3>}
            {description && <p className="mt-1 text-sm leading-6 text-hive-muted">{description}</p>}
          </div>
          {action}
        </div>
      )}
      {children}
    </section>
  )
}

export function Card({ className = '', children, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={`rounded-hive-lg bg-hive-surface p-4 shadow-hive sm:p-5 ${className}`} {...props}>
      {children}
    </div>
  )
}

export function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: ReactNode }) {
  return (
    <div className="min-w-0">
      <p className="text-sm text-hive-muted">{label}</p>
      <div className="mt-1 text-xl font-semibold tracking-tight text-white">{value}</div>
      {hint && <div className="mt-1 text-sm text-slate-400">{hint}</div>}
    </div>
  )
}

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger'
type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant }

export function Button({ variant = 'secondary', className = '', children, ...props }: ButtonProps) {
  const variants: Record<ButtonVariant, string> = {
    primary: 'bg-hive-accent text-slate-950 hover:bg-hive-accent-strong',
    secondary: 'bg-white/[0.07] text-slate-100 hover:bg-white/[0.11]',
    ghost: 'bg-transparent text-hive-muted hover:bg-white/[0.05] hover:text-white',
    danger: 'bg-rose-500/14 text-rose-200 ring-1 ring-inset ring-rose-400/20 hover:bg-rose-500/20',
  }
  return (
    <button
      className={[
        'inline-flex min-h-10 items-center justify-center gap-2 rounded-hive px-3.5 text-sm font-semibold transition',
        'disabled:cursor-not-allowed disabled:opacity-50',
        variants[variant],
        className,
      ].join(' ')}
      {...props}
    >
      {children}
    </button>
  )
}
