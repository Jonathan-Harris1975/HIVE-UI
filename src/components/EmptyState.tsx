import type { ReactNode } from 'react'

interface EmptyStateProps {
  icon?: ReactNode
  title: string
  body?: string
  action?: {
    label: string
    onClick: () => void
  }
}

export function EmptyState({ icon, title, body, action }: EmptyStateProps) {
  return (
    <div role="status" className="hive-empty-state px-4 py-6 text-center">
      {icon && <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-hive border border-hive-border text-hive-muted">{icon}</div>}
      <h3 className="mt-4 text-base font-semibold text-hive-text">{title}</h3>
      {body && <p className="mx-auto mt-2 max-w-md text-sm leading-6 text-hive-muted">{body}</p>}
      {action && (
        <button
          type="button"
          onClick={action.onClick}
          className="mt-4 hive-secondary-action"
        >
          {action.label}
        </button>
      )}
    </div>
  )
}
