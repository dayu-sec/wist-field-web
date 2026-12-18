import { useEffect, useState, type ReactNode } from 'react'
import type { ConsoleHealth } from '../api'
import { formatRelativeTime } from '../format'
import { toggleAppTheme, useAppTheme } from '../theme'

export type Tab =
  | 'overview'
  | 'evidence'
  | 'topology'
  | 'business'
  | 'secure-access'
  | 'retirement'
  | 'network'
  | 'software'
  | 'flows'
  | 'flow-topology'
  | 'live'
  | 'metrics'
  | 'health'
  | 'distribution'
  | 'ingest'

/**
 * 左下角的版本号。CI 传的是 git tag（`v0.2.6-alpha`），本地构建传 `dev` 或 `0.2.6-local`
 * —— 统一去掉前缀 `v` 后只拼一次，否则会渲染成 `vv0.2.6-alpha`。
 */
function versionLabel(): string {
  const version = __APP_VERSION__.replace(/^v/, '')
  return version === '' || version === 'dev' ? 'dev' : `v${version}`
}

/** 后端报的版本号：去掉前缀 v，空 / dev 一律显示「—」（不编一个假版本）。 */
function backendVersion(value?: string | null): string {
  const version = (value ?? '').trim().replace(/^v/, '')
  return version === '' || version === 'dev' ? '—' : `v${version}`
}

const TAB_LABELS: Record<Tab, string> = {
  overview: '概览',
  evidence: '证据',
  topology: '资产拓扑',
  business: '业务单元',
  'secure-access': '安全访问',
  retirement: '资产退役',
  network: '网络资产',
  software: '软件资产',
  flows: '主机流量',
  'flow-topology': '流量拓扑',
  live: '实时流量',
  metrics: '运行指标',
  health: '接口可用性',
  distribution: '数据分发',
  ingest: '数据面接入',
}

/**
 * 导航是**一条平铺的列表**，只用一条分隔线分成两段：
 *   1. 数据域（概览 + 这个台子读的三类数据）—— 与概览页的三张卡一一对应；
 *   2. 平台自身（接口自检 + 数据面怎么接进来）。
 * 不再分「取证 / 资产 / 运行 / 接入」四组：层名和条名重复，而且会把
 * 概览这类不属于该层的东西塞进错的组里。
 */
const NAV_MAIN: { tab: Tab; icon: ReactNode }[] = [
  { tab: 'overview', icon: <IconOverview /> },
  { tab: 'evidence', icon: <IconEvidence /> },
  { tab: 'topology', icon: <IconTopology /> },
  { tab: 'business', icon: <IconBusiness /> },
  { tab: 'secure-access', icon: <IconSecureAccess /> },
  { tab: 'retirement', icon: <IconRetirement /> },
  { tab: 'network', icon: <IconNetwork /> },
  { tab: 'software', icon: <IconSoftware /> },
  { tab: 'flows', icon: <IconFlows /> },
  { tab: 'flow-topology', icon: <IconFlowTopology /> },
  { tab: 'live', icon: <IconLive /> },
  { tab: 'metrics', icon: <IconMetrics /> },
]

const NAV_PLATFORM: { tab: Tab; icon: ReactNode }[] = [
  { tab: 'health', icon: <IconHealth /> },
  { tab: 'distribution', icon: <IconDistribution /> },
  { tab: 'ingest', icon: <IconIngest /> },
]

function IconOverview() {
  return (
    <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
      <rect x="1.6" y="1.6" width="5.2" height="5.2" rx="1.4" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <rect x="9.2" y="1.6" width="5.2" height="5.2" rx="1.4" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <rect x="1.6" y="9.2" width="5.2" height="5.2" rx="1.4" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <rect x="9.2" y="9.2" width="5.2" height="5.2" rx="1.4" fill="none" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  )
}

function NavLink({
  tab,
  icon,
  active,
  onTab,
}: {
  tab: Tab
  icon: ReactNode
  active: boolean
  onTab: (tab: Tab) => void
}) {
  return (
    <button
      type="button"
      className={`nav-link${active ? ' nav-link--active' : ''}`}
      onClick={() => onTab(tab)}
      aria-current={active ? 'page' : undefined}
    >
      <span className="nav-icon">{icon}</span>
      {TAB_LABELS[tab]}
    </button>
  )
}

function IconEvidence() {
  return (
    <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
      <path d="M4.2 1.8h5.1l2.5 2.5v9.9H4.2Z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
      <path d="M9.2 1.9v2.5h2.5M6.2 8h3.6M6.2 10.4h3.6" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  )
}

function IconTopology() {
  return (
    <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
      <circle cx="8" cy="2.6" r="1.8" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <circle cx="3" cy="12.4" r="1.8" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <circle cx="13" cy="12.4" r="1.8" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path d="M7.2 4.2 3.6 10.9M8.8 4.2l3.6 6.7M4.8 12.4h6.4" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  )
}

/** 业务单元：组织 / 归属，用一个分层方块表达。 */
function IconBusiness() {
  return (
    <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
      <rect x="1.6" y="2" width="5.2" height="4.2" rx="1" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <rect x="9.2" y="2" width="5.2" height="4.2" rx="1" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <rect x="5.4" y="9.8" width="5.2" height="4.2" rx="1" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path d="M4.2 6.2v2.2h7.6V6.2M8 8.4v1.4" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  )
}

/** 安全访问：一面盾牌 + 一个进入点（命名的源地址集合）。 */
function IconSecureAccess() {
  return (
    <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
      <path d="M8 1.8 13 3.6v4.1c0 3-2.1 5.2-5 6.5-2.9-1.3-5-3.5-5-6.5V3.6Z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
      <path d="M5.8 8h4.4M8.6 6.2 10.4 8l-1.8 1.8" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

/** 资产退役：一台主机 + 一个向外的归档箭头。 */
function IconRetirement() {
  return (
    <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
      <rect x="1.8" y="2.4" width="7.2" height="5.2" rx="1.2" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path d="M3.6 5h3.6" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      <path d="M1.8 12.2h7.2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      <path d="M10.4 7.4h3.4M12.2 5.6l1.8 1.8-1.8 1.8" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

/** 网络：两层方框（VPC / 子网）+ 一个对外出口点。 */
function IconNetwork() {
  return (
    <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
      <rect x="1.4" y="1.6" width="9.6" height="6.4" rx="1.4" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <rect x="3.6" y="4" width="9.6" height="6.4" rx="1.4" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path d="M13.2 10.4v3.2M11.8 12h2.8" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  )
}

/** 软件：一个包/盒子。 */
function IconSoftware() {
  return (
    <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
      <path d="M8 1.8 14 4.6v6.8L8 14.2 2 11.4V4.6z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
      <path d="M2.2 4.7 8 7.4l5.8-2.7M8 7.4v6.6" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
    </svg>
  )
}

function IconFlows() {
  return (
    <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
      <path d="M2 4.4h8.2M8.4 2.6l1.8 1.8-1.8 1.8" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M14 11.6H5.8M7.6 9.8 5.8 11.6l1.8 1.8" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

/** 流量拓扑：主机与对端节点用边连起来。 */
function IconFlowTopology() {
  return (
    <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
      <circle cx="3" cy="8" r="1.7" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <circle cx="12.6" cy="3.6" r="1.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <circle cx="12.6" cy="12.4" r="1.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path d="m4.5 7.2 6.6-2.8M4.5 8.8l6.6 2.8" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  )
}

/** 实时：一条脉冲线 + 一个刷新点。 */
function IconLive() {
  return (
    <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
      <path d="M1.4 8h3l1.4-3.4L8 11.4l1.4-3.4h5.2" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function IconMetrics() {
  return (
    <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
      <path d="M2.2 13.4h11.6" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      <rect x="3.2" y="8.4" width="2.6" height="5" rx="0.6" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <rect x="6.9" y="5.4" width="2.6" height="8" rx="0.6" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <rect x="10.6" y="2.6" width="2.6" height="10.8" rx="0.6" fill="none" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  )
}

function IconIngest() {
  return (
    <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
      <path d="M8 1.8v6.4M5.2 5.4 8 8.2l2.8-2.8" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M2.6 9.6v2.4a2 2 0 0 0 2 2h6.8a2 2 0 0 0 2-2V9.6" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  )
}

function IconHealth() {
  return (
    <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
      <path d="M1.8 8.6h2.6l1.5-3.9 2.2 7 1.6-3.1h4.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function IconDistribution() {
  return (
    <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
      <circle cx="3" cy="8" r="1.7" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <circle cx="13" cy="3.4" r="1.7" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <circle cx="13" cy="12.6" r="1.7" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path d="M4.6 7.2 11.4 4.1M4.6 8.8l6.8 3.1" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  )
}

function BrandMark() {
  return (
    <span className="brand-mark" aria-hidden="true">
      {/* 与 favicon 同一套几何：一张证据落进索引（只读、可追溯）。 */}
      <svg viewBox="0 0 20 20" width="17" height="17">
        <g fill="none" stroke="#fff" strokeWidth="1.4" strokeLinejoin="round" strokeLinecap="round">
          <path d="M5.2 2.8h6.6l3.4 3.4v11H5.2Z" />
          <path d="M11.6 2.9v3.5h3.4M7.6 9.4h5M7.6 12.1h5" />
        </g>
      </svg>
    </span>
  )
}

interface ShellProps {
  tab: Tab
  onTab: (tab: Tab) => void
  connected: boolean
  syncing: boolean
  lastSyncedAt: number | null
  onRefresh: () => void
  /** 退出：清掉本标签页的访问令牌，回到令牌入口。 */
  onSignOut: () => void
  /** 多客户站点：当前客户（单客户站点为 `null`，不显示任何客户 UI）。 */
  tenant?: string | null
  /** 切换客户：清掉选择，回到选客户页。 */
  onSwitchTenant?: () => void
  /** `/api/health`：左下角显示 BFF 与站点栈的版本（拿不到就显示「—」）。 */
  health?: ConsoleHealth | null
  children: ReactNode
}

/** 应用外壳：左侧导航 + 顶部常驻状态条 + 内容区（与 ingest-web / gateway-web 同一套结构）。 */
export function Shell({
  tab,
  onTab,
  connected,
  syncing,
  lastSyncedAt,
  onRefresh,
  onSignOut,
  tenant,
  onSwitchTenant,
  health,
  children,
}: ShellProps) {
  const theme = useAppTheme()
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 5_000)
    return () => window.clearInterval(timer)
  }, [])

  const statusText = syncing ? '同步中' : connected ? '自动刷新 30s' : 'BFF 不可用'

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <BrandMark />
          <span className="brand-copy">
            <span className="brand-text">数据场</span>
            <span className="brand-sub">现场视图</span>
          </span>
        </div>

        <nav className="nav" aria-label="主导航">
          {NAV_MAIN.map((item) => (
            <NavLink
              key={item.tab}
              tab={item.tab}
              icon={item.icon}
              active={tab === item.tab}
              onTab={onTab}
            />
          ))}
          <div className="nav-divider" role="separator" />
          {NAV_PLATFORM.map((item) => (
            <NavLink
              key={item.tab}
              tab={item.tab}
              icon={item.icon}
              active={tab === item.tab}
              onTab={onTab}
            />
          ))}
        </nav>

        <footer className="sidebar-footer">
          <span className="sidebar-version">wist-field-web {versionLabel()}</span>
          <span className="sidebar-note">wist-field-api {backendVersion(health?.version)}</span>
          <span className="sidebar-note">
            wist-field-stack {backendVersion(health?.stack_version)}
          </span>
        </footer>
      </aside>

      <div className="body">
        <div className="statusbar">
          <nav className="crumbs" aria-label="面包屑">
            <span className="crumb-root">计算区</span>
            <span className="crumb-sep" aria-hidden="true">
              /
            </span>
            <span className="crumb-current">{TAB_LABELS[tab]}</span>
          </nav>

          <div className="statusbar-right">
            <span
              className={`pill ${connected ? 'pill--live' : 'pill--idle'}`}
              title={
                connected
                  ? `数据来自计算区 BFF：每 30 秒自动拉取；最近同步 ${
                      lastSyncedAt
                        ? new Date(lastSyncedAt).toLocaleTimeString('zh-CN', { hour12: false })
                        : '—'
                    }`
                  : '计算区 BFF 不可达：页面上的数据可能为空或过期'
              }
            >
              <span className={syncing ? 'dot dot--syncing' : 'dot'} aria-hidden="true" />
              {statusText}
              {connected && lastSyncedAt ? (
                <>
                  <span className="pill-divider" aria-hidden="true" />
                  <span className="pill-fresh">{formatRelativeTime(lastSyncedAt, now)}</span>
                </>
              ) : null}
            </span>

            <button
              type="button"
              className="icon-button"
              onClick={() => toggleAppTheme()}
              title={theme === 'light' ? '切换到深色主题' : '切换到浅色主题'}
              aria-label={theme === 'light' ? '当前浅色主题，点击切换到深色' : '当前深色主题，点击切换到浅色'}
            >
              {theme === 'light' ? (
                <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
                  <path d="M13.2 9.6A5.6 5.6 0 0 1 6.4 2.8a5.6 5.6 0 1 0 6.8 6.8Z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              ) : (
                <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
                  <circle cx="8" cy="8" r="3.2" fill="none" stroke="currentColor" strokeWidth="1.4" />
                  <g stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
                    <path d="M8 1.2v1.6M8 13.2v1.6M1.2 8h1.6M13.2 8h1.6" />
                    <path d="M3.2 3.2l1.1 1.1M11.7 11.7l1.1 1.1M12.8 3.2l-1.1 1.1M4.3 11.7l-1.1 1.1" />
                  </g>
                </svg>
              )}
            </button>

            <button
              type="button"
              className="icon-button"
              onClick={onRefresh}
              title="刷新"
              aria-label="刷新"
            >
              <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
                <path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 1.5V5H10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>

            <button
              type="button"
              className="icon-button"
              onClick={onSignOut}
              title="退出（清除本标签页的访问令牌）"
              aria-label="退出登录"
            >
              <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
                <path d="M8 2.2v5.4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                <path d="M4.6 4.4a5 5 0 1 0 6.8 0" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
              </svg>
            </button>
          </div>
          {/* 多客户站点：当前客户必须一直可见 —— 否则两个客户的界面长得一模一样。 */}
          {tenant ? (
            <button
              type="button"
              className="tenant-chip"
              onClick={onSwitchTenant}
              title="切换客户（数据按客户隔离）"
            >
              <span className="tenant-chip__label">客户</span>
              <span className="tenant-chip__id">{tenant}</span>
            </button>
          ) : null}
        </div>

        <main className="main">{children}</main>
      </div>
    </div>
  )
}
