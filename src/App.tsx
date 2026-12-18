import { lazy, Suspense, useCallback, useEffect, useState } from 'react'
import { ApiError, getHealth, getSession, type ConsoleHealth } from './api'
import {
  TENANT_REJECTED_EVENT,
  UNAUTHORIZED_EVENT,
  clearToken,
  getToken,
} from './auth'
import { Shell, type Tab } from './components/Shell'
import { InitGate } from './components/InitGate'
import { ScopeEmptyGate } from './components/ScopeEmptyGate'
import { TenantGate } from './components/TenantGate'
import { TokenGate } from './components/TokenGate'
import { clearTenant, getTenant } from './tenant'
import { DistributionPage } from './pages/DistributionPage'
import { EvidenceDetailPage } from './pages/EvidenceDetailPage'
import { EvidencePage } from './pages/EvidencePage'
import { FlowsPage } from './pages/FlowsPage'
import { FlowTopologyPage } from './pages/FlowTopologyPage'
import { LiveFlowsPage } from './pages/LiveFlowsPage'
import { HealthPage } from './pages/HealthPage'
import { OverviewPage } from './pages/Overview'
import { BusinessUnitPage } from './pages/BusinessUnitPage'
import { BusinessUnitStructurePage } from './pages/BusinessUnitStructurePage'
import { SecureAccessPage } from './pages/SecureAccessPage'
import { IngestPage } from './pages/IngestPage'
import { MetricsPage } from './pages/MetricsPage'
import { NetworkPage } from './pages/NetworkPage'
import { RetirementPage } from './pages/RetirementPage'
import { SoftwarePage } from './pages/SoftwarePage'

// 拓扑画布带 cytoscape（~200KB gzip）：只有进这一页才加载，别拖慢首屏。
const TopologyPage = lazy(() =>
  import('./pages/TopologyPage').then((module) => ({ default: module.TopologyPage })),
)

const TABS: Tab[] = [
  'overview',
  'evidence',
  'topology',
  'business',
  'secure-access',
  'retirement',
  'network',
  'software',
  'flows',
  'flow-topology',
  'live',
  'metrics',
  'health',
  'distribution',
  'ingest',
]

interface Route {
  tab: Tab
  segments: string[]
  query: URLSearchParams
}

/** hash 路由：`#/evidence?subject_id=agent-1`、`#/evidence/<cmd_id>`（也接受 `art_…`）。刷新 / 分享都能回到同一页。 */
function parseHash(hash: string): Route {
  const raw = hash.replace(/^#\/?/, '')
  const [pathPart, queryPart = ''] = raw.split('?')
  const segments = pathPart.split('/').filter(Boolean)
  const head = segments[0] as Tab | undefined
  const tab = head && TABS.includes(head) ? head : 'overview'
  return {
    tab,
    segments: segments.slice(1),
    query: new URLSearchParams(queryPart),
  }
}

function navigate(path: string): void {
  const normalized = path.replace(/^#?\/?/, '')
  window.location.hash = `#/${normalized}`
}

export default function App() {
  const [route, setRoute] = useState<Route>(() => parseHash(window.location.hash))
  const [health, setHealth] = useState<ConsoleHealth | null>(null)
  const [healthError, setHealthError] = useState<string | null>(null)
  const [syncing, setSyncing] = useState(false)
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null)
  // 没有令牌就不进界面：任何 401 都会把这里重置成 true（见 `auth.ts` 的广播）。
  const [needToken, setNeedToken] = useState(() => !getToken())
  // 还没接入凭据中心：BFF 对 `/api/*` 回 503 `peer_not_initialized`。
  // 这一档要排在令牌之前 —— 没材料时拿着令牌也什么都进不去。
  const [initRequired, setInitRequired] = useState(false)
  const [initDetail, setInitDetail] = useState<string | null>(null)
  // 多客户：本令牌能看的客户集合（BFF 只给集合，**不给默认客户**）。
  const [tenants, setTenants] = useState<string[]>([])
  const [tenantRejected, setTenantRejected] = useState<string | null>(null)
  // 凭据声明了作用域、但与本站点一个客户都不相交（BFF 回 403
  // `credential_tenant_scope_empty`）。**不是**“单客户站点”，要明确拦住。
  const [scopeEmpty, setScopeEmpty] = useState<string | null>(null)
  // 当前客户；没选时为 null。`sessionStorage` 是唯一来源（不在这里另存一份 state）。
  const [tenant, setTenantState] = useState<string | null>(() => getTenant())

  useEffect(() => {
    const onUnauthorized = () => setNeedToken(true)
    window.addEventListener(UNAUTHORIZED_EVENT, onUnauthorized)
    // 客户被拒（403 越界 / 400 未指定）：清掉选择，回到选客户页。
    const onTenantRejected = () => {
      const previous = getTenant()
      clearTenant()
      setTenantState(null)
      setTenantRejected(previous)
    }
    window.addEventListener(TENANT_REJECTED_EVENT, onTenantRejected)
    return () => {
      window.removeEventListener(UNAUTHORIZED_EVENT, onUnauthorized)
      window.removeEventListener(TENANT_REJECTED_EVENT, onTenantRejected)
    }
  }, [])

  useEffect(() => {
    const onHash = () => setRoute(parseHash(window.location.hash))
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  const refresh = useCallback(async () => {
    setSyncing(true)
    try {
      const value = await getHealth()
      setHealth(value)
      setHealthError(null)
      setInitRequired(false)
      setInitDetail(null)
      setLastSyncedAt(Date.now())
    } catch (err) {
      setHealth(null)
      const notInitialized = err instanceof ApiError && err.code === 'peer_not_initialized'
      setInitRequired(notInitialized)
      setInitDetail(notInitialized && err instanceof ApiError ? err.message : null)
      setHealthError(err instanceof ApiError ? `${err.message}（${err.code}）` : String(err))
    } finally {
      setSyncing(false)
    }
  }, [])

  // 登录后拉一次“能看哪些客户”：单客户站点永远只有 0/1 项，不会弹选择页。
  // 拉失败不阻断（例如老版本 BFF 没有 `/api/session`）—— 按单客户站点跑。
  useEffect(() => {
    if (needToken) return
    let alive = true
    void getSession()
      .then((value) => {
        if (!alive) return
        setScopeEmpty(null)
        setTenants(value.tenants)
        // 已选的客户不在集合里（令牌换了 / 客户被撤）→ 旧选择作废。
        const current = getTenant()
        if (current && !value.tenants.includes(current)) {
          clearTenant()
          setTenantState(null)
          setTenantRejected(current)
        }
      })
      .catch((err) => {
        if (!alive) return
        setTenants([])
        // 令牌在本部署上一个客户都没授权：这不是「老 BFF 没有 /api/session」，
        // 按单客户站点跑会让每个请求都 403，必须直接说出来。
        if (err instanceof ApiError && err.code === 'credential_tenant_scope_empty') {
          setScopeEmpty(err.message)
          return
        }
        setScopeEmpty(null)
      })
    return () => {
      alive = false
    }
  }, [needToken])

  // 健康状态 30 秒拉一次：页面数据本身由各页自己按需拉，不在这里做全量轮询。
  useEffect(() => {
    void refresh()
    const timer = window.setInterval(() => void refresh(), 30_000)
    return () => window.clearInterval(timer)
  }, [refresh])

  const connected = health !== null

  // 退出：令牌只在本标签页的 sessionStorage 里，清掉就回到入口。
  // 先确认一手 —— 重新进入要再粘一次 `wcr_…`。
  const signOut = useCallback(() => {
    if (!window.confirm('退出并清除本标签页的访问令牌？\n重新进入需要再粘贴一次。')) return
    clearToken()
    setNeedToken(true)
    setHealth(null)
    setHealthError(null)
    setLastSyncedAt(null)
  }, [])

  if (initRequired) {
    return (
      <InitGate
        onRetry={() => void refresh()}
        retrying={syncing}
        detail={initDetail}
      />
    )
  }

  if (needToken) {
    return (
      <TokenGate
        onAuthenticated={() => {
          setNeedToken(false)
          void refresh()
        }}
      />
    )
  }

  // 令牌在本部署上一个客户都没授权：按单客户站点跑会让页面「能开但全 403」，
  // 所以在这一层就说清楚（这一档排在选客户之前）。
  if (scopeEmpty) {
    return <ScopeEmptyGate detail={scopeEmpty} onSignOut={signOut} />
  }

  // 多客户站点：没选客户（或刚被拒）之前不进主界面 —— 所有页面都按客户取数，
  // 用错客户看到的是一整套错数据，比“多一步”贵得多。
  const mustPickTenant = tenants.length > 1 && (tenant === null || !tenants.includes(tenant))
  if (mustPickTenant) {
    return (
      <TenantGate
        tenants={tenants}
        rejected={tenantRejected}
        onPick={(picked) => {
          setTenantState(picked)
          setTenantRejected(null)
          void refresh()
        }}
        onSignOut={signOut}
      />
    )
  }

  return (
    <Shell
      tab={route.tab}
      // 顶部/侧栏只在多客户时显示当前客户与切换入口。
      tenant={tenants.length > 1 ? tenant : null}
      onSwitchTenant={() => {
        clearTenant()
        setTenantState(null)
        setTenantRejected(null)
      }}
      onTab={(tab) => navigate(tab === 'overview' ? '/overview' : `/${tab}`)}
      connected={connected}
      syncing={syncing}
      lastSyncedAt={lastSyncedAt}
      onRefresh={() => void refresh()}
      onSignOut={signOut}
      health={health}
    >
      {route.tab === 'overview' ? (
        <OverviewPage health={health} error={healthError} onNavigate={(tab) => navigate(`/${tab}`)} />
      ) : null}

      {route.tab === 'evidence' && route.segments[0] ? (
        <EvidenceDetailPage
          evidenceId={route.segments[0]}
          onBack={() => navigate('/evidence')}
        />
      ) : null}

      {route.tab === 'evidence' && !route.segments[0] ? (
        <EvidencePage
          commandId={route.query.get('cmd_id') ?? ''}
          subjectId={route.query.get('subject_id') ?? ''}
          kind={route.query.get('kind') ?? ''}
          onOpen={(evidenceId) => navigate(`/evidence/${evidenceId}`)}
          onQuery={({ cmdId, subjectId, kind }) => {
            const params = new URLSearchParams()
            if (cmdId) params.set('cmd_id', cmdId)
            if (subjectId) params.set('subject_id', subjectId)
            if (kind) params.set('kind', kind)
            const suffix = params.size > 0 ? `?${params.toString()}` : ''
            navigate(`/evidence${suffix}`)
          }}
        />
      ) : null}

      {/* 业务单元：结构视图是默认首屏；维护（建单元 / 归主机）在 `/business/units`。 */}
      {route.tab === 'business' && route.segments[0] === 'units' ? (
        <BusinessUnitPage
          onOpenStructure={(id) =>
            navigate(
              id
                ? `/business/structure?unit=${encodeURIComponent(id)}`
                : '/business',
            )
          }
        />
      ) : null}

      {route.tab === 'business' && route.segments[0] !== 'units' ? (
        <BusinessUnitStructurePage
          unitId={route.query.get('unit')}
          onMaintain={() => navigate('/business/units')}
          onSelect={(id) => navigate(`/business/structure?unit=${encodeURIComponent(id)}`)}
        />
      ) : null}

      {route.tab === 'secure-access' ? <SecureAccessPage /> : null}

      {route.tab === 'topology' ? (
        <Suspense
          fallback={
            <div className="page-shell">
              <div className="page-header">
                <h1 className="page-title">资产拓扑</h1>
              </div>
              <main className="page-main">
                <section className="block">
                  <div className="empty">
                    <strong className="empty__title">正在装载画布…</strong>
                  </div>
                </section>
              </main>
            </div>
          }
        >
          <TopologyPage
            networkId={route.query.get('network') ?? undefined}
            hostId={route.query.get('host') ?? undefined}
            onOpenRetirement={() => navigate('/retirement')}
          />
        </Suspense>
      ) : null}

      {route.tab === 'retirement' ? (
        <RetirementPage onOpenHost={(hostId) => navigate(`/topology?host=${hostId}`)} />
      ) : null}

      {route.tab === 'network' ? (
        <NetworkPage
          // tab 走路由：`#/network/subnets` 刷新 / 分享都回到同一屏；VPC 是默认视图，留在 `#/network`。
          section={route.segments[0]}
          // 层也进路由：`#/network/topology?layer=container` 刷新 / 分享都能回到同一层。
          layer={route.query.get('layer') ?? undefined}
          onSection={(section) => {
            const params = new URLSearchParams(route.query)
            const suffix = params.toString()
            const base = section === 'vpc' ? '/network' : `/network/${section}`
            navigate(suffix ? `${base}?${suffix}` : base)
          }}
          onLayer={(layer) => {
            const params = new URLSearchParams(route.query)
            // 物理层是默认值，不往 URL 里写（短 URL、分享出去就是默认视图）。
            if (layer === 'physical') params.delete('layer')
            else params.set('layer', layer)
            const section = route.segments[0]
            const suffix = params.toString()
            const base = !section || section === 'vpc' ? '/network' : `/network/${section}`
            navigate(suffix ? `${base}?${suffix}` : base)
          }}
          // 从清单跳到拓扑：带上网段或主机，落页即定位，不用再让人去粘贴 UUID。
          onOpenTopology={({ networkId, hostId }) => {
            const params = new URLSearchParams()
            if (networkId) params.set('network', networkId)
            if (hostId) params.set('host', hostId)
            const suffix = params.toString()
            navigate(suffix ? `/topology?${suffix}` : '/topology')
          }}
        />
      ) : null}

      {route.tab === 'software' ? <SoftwarePage /> : null}

      {route.tab === 'health' ? (
        <HealthPage
          health={health}
          error={healthError}
          syncing={syncing}
          lastSyncedAt={lastSyncedAt}
          onRefresh={() => void refresh()}
          section={route.segments[0]}
          onSection={(section) =>
            // 探活结果是默认视图，留在 `#/health` 上；两张接口清单各有独立地址，可分享。
            navigate(section === 'probes' ? '/health' : `/health/${section}`)
          }
        />
      ) : null}

      {route.tab === 'metrics' ? <MetricsPage /> : null}

      {route.tab === 'distribution' ? <DistributionPage /> : null}

      {route.tab === 'flows' ? <FlowsPage /> : null}

      {route.tab === 'flow-topology' ? (
        <FlowTopologyPage
          query={route.query}
          onQuery={(params) => {
            const suffix = params.toString()
            navigate(suffix ? `/flow-topology?${suffix}` : '/flow-topology')
          }}
        />
      ) : null}

      {route.tab === 'live' ? <LiveFlowsPage /> : null}

      {route.tab === 'ingest' ? (
        <IngestPage
          section={route.segments[0]}
          onSection={(channel) =>
            // 证据是默认 tab，留在 `#/ingest` 上；其余两个各自有独立地址，可分享。
            navigate(channel === 'evidence' ? '/ingest' : `/ingest/${channel}`)
          }
        />
      ) : null}
    </Shell>
  )
}
