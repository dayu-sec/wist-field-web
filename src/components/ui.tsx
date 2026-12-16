import type { ReactNode } from 'react'

export type BadgeTone = 'green' | 'amber' | 'red' | 'gray' | 'blue'

export function Badge({ tone = 'gray', children }: { tone?: BadgeTone; children: ReactNode }) {
  return <span className={`badge badge--${tone}`}>{children}</span>
}

export function PageShell({
  title,
  summary,
  actions,
  flush,
  children,
}: {
  title: string
  summary?: ReactNode
  actions?: ReactNode
  /** 正文要铺满剩余高度（画布类页面）：去掉底部留白与 header 之下的间距。 */
  flush?: boolean
  children: ReactNode
}) {
  return (
    <div className={flush ? 'page-shell page-shell--flush' : 'page-shell'}>
      <header className="page-header">
        <div className="page-header__row">
          <div>
            <h1 className="page-title">{title}</h1>
            {summary ? <p className="page-summary">{summary}</p> : null}
          </div>
          {actions ? <div className="page-actions">{actions}</div> : null}
        </div>
      </header>
      <main className="page-main">{children}</main>
    </div>
  )
}

/** 内容块：与 page-header 的左右边界对齐。 */
export function Block({ wide, children }: { wide?: boolean; children: ReactNode }) {
  return <section className={wide ? 'block' : 'block block--narrow'}>{children}</section>
}

export function Card({
  title,
  subtitle,
  aside,
  children,
  className,
  id,
  role,
  labelledBy,
}: {
  title?: ReactNode
  subtitle?: ReactNode
  aside?: ReactNode
  children: ReactNode
  className?: string
  /** tab 面板用它挂 `role="tabpanel"` 与 `aria-labelledby`（按钮上的 `aria-controls` 指过来）。 */
  id?: string
  role?: string
  labelledBy?: string
}) {
  return (
    <section
      id={id}
      role={role}
      aria-labelledby={labelledBy}
      className={className ? `card ${className}` : 'card'}
    >
      {title || subtitle || aside ? (
        <header className="card__header">
          <div>
            {title ? <h2 className="card__title">{title}</h2> : null}
            {subtitle ? <p className="card__subtitle">{subtitle}</p> : null}
          </div>
          {aside ? <div className="card__aside">{aside}</div> : null}
        </header>
      ) : null}
      {children}
    </section>
  )
}

export function Empty({ title, hint }: { title: string; hint?: ReactNode }) {
  return (
    <div className="empty">
      <strong className="empty__title">{title}</strong>
      {hint ? <p className="empty__hint">{hint}</p> : null}
    </div>
  )
}

export function ErrorBanner({ children }: { children: ReactNode }) {
  return (
    <div className="banner banner--crit" role="alert">
      {children}
    </div>
  )
}

export function InfoBanner({
  tone = 'info',
  children,
}: {
  tone?: 'info' | 'warn'
  children: ReactNode
}) {
  return <div className={`banner banner--${tone}`}>{children}</div>
}

/**
 * 点击复制后的轻提示：固定在视口底部，不打断页面布局。
 * 空闲时保留空壳，让 `aria-live` 区域先存在，成功 / 失败才有读屏播报。
 */
export function CopyToast({ state, label }: { state: 'idle' | 'ok' | 'failed'; label: string }) {
  const className =
    state === 'idle'
      ? 'copy-toast'
      : `copy-toast copy-toast--visible${state === 'failed' ? ' copy-toast--failed' : ''}`
  return (
    <div className={className} role="status" aria-live="polite">
      {state === 'ok' ? `已复制${label ? ` · ${label}` : ''}` : null}
      {state === 'failed' ? '复制失败：浏览器拒绝了剪贴板权限' : null}
    </div>
  )
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="field">
      <span className="field__label">{label}</span>
      <div className="field__value">{children}</div>
    </div>
  )
}

export function Mono({ children, title }: { children: ReactNode; title?: string }) {
  return (
    <code className="mono" title={title}>
      {children}
    </code>
  )
}
