import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ApiError,
  getApiStatus,
  getAtlasOpenApi,
  getEvidenceOpenApi,
  runSelfCheck,
  type ApiStatus,
  type ConsoleHealth,
  type InterfaceState,
  type OpenApiDocument,
  type OpenApiOperation,
  type OpenApiSchema,
  type SelfCheckReport,
} from '../api'
import {
  selfCheckConclusion,
  selfCheckErrorCode,
  toneForResult,
} from '../apiHealth'
import { Badge, Block, Card, Empty, ErrorBanner, InfoBanner, PageShell, type BadgeTone } from '../components/ui'
import { formatRelativeTime } from '../format'

/** 方法顺序固定：同一路径上的多个方法按 HTTP 语义排，而不是字母序。 */
const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const

/**
 * 页内三个视图：探活结果 / 证据读取 API / 资产拓扑 API。
 *
 * 三者信息量都不小（尤其是两张接口清单），堆在一页里只会让人往下滚着找，
 * 所以按 tab 分开；tab 走路由（`#/health/evidence`），刷新 / 分享都能回到同一个视图。
 */
export type HealthSection = 'probes' | 'evidence' | 'atlas'

const SECTIONS: { id: HealthSection; label: string }[] = [
  { id: 'probes', label: '探活结果' },
  { id: 'evidence', label: '证据读取 API' },
  { id: 'atlas', label: '资产拓扑 API' },
]

function normalizeSection(raw: string | undefined): HealthSection {
  const hit = SECTIONS.find((section) => section.id === raw)
  return hit ? hit.id : 'probes'
}

/** 一次检查的样本，只在本次会话里有（刷新页面就重来，不做持久化）。 */
interface Sample {
  at: number
  ok: boolean
  latencyMs: number | null
}

const HISTORY_LIMIT = 30

function toneFor(status: string): BadgeTone {
  switch (status) {
    case 'ok':
      return 'green'
    case 'unavailable':
      return 'red'
    case 'not_configured':
      return 'gray'
    default:
      return 'amber'
  }
}

function labelFor(status: string): string {
  switch (status) {
    case 'ok':
      return '可用'
    case 'unavailable':
      return '不可用'
    case 'not_configured':
      return '未接入'
    default:
      return status
  }
}

/**
 * 接口的**完整地址**。
 *
 * `health.interfaces[].url` 是 BFF 实际打的**探活地址**（写端点打 `/healthz`、
 * 指标存储打 `/health`），不等于接口本身 —— 只看到 `/healthz` 等于没看到地址。
 * 这里按各接口的契约路径补回真实地址，探活地址在下面单独一行展示。
 */
function interfaceAddress(item: InterfaceState): string | null {
  if (!item.url) return null
  switch (item.id) {
    case 'evidence_read':
    case 'flows_read':
      // 探活多带一个 `?limit=1`，接口地址是去掉查询的那一段。
      return item.url.split('?')[0]
    case 'evidence_write':
      // 探活打 `/healthz`；真正的写接口是 `/internal/evidence`。
      return item.url.replace(/\/healthz$/, '/internal/evidence')
    case 'atlas':
      // 探活打 `/healthz`；atlas 的读接口都在 `/api/*` 下（写端点是 `/internal/atlas`）。
      return item.url.replace(/\/healthz$/, '/api')
    case 'metrics':
      // 探活打 `/health`；接口地址就是 VictoriaMetrics 的查询基址。
      return item.url.replace(/\/health$/, '')
    default:
      return item.url
  }
}

function averageLatency(samples: Sample[]): number | null {
  const values = samples.map((sample) => sample.latencyMs).filter((value): value is number => value !== null)
  if (values.length === 0) return null
  return Math.round(values.reduce((sum, value) => sum + value, 0) / values.length)
}

/** `$ref` 只显名字；数组 / 组合类型就地展开。 */
function typeName(schema: OpenApiSchema | undefined): string {
  if (!schema) return '—'
  if (schema.$ref) return schema.$ref.split('/').pop() ?? schema.$ref
  if (schema.type === 'array') return `array<${typeName(schema.items)}>`
  if (schema.oneOf?.length) return schema.oneOf.map(typeName).join(' | ')
  if (schema.anyOf?.length) return schema.anyOf.map(typeName).join(' | ')
  if (schema.enum?.length) return `enum(${schema.enum.map(String).join(' | ')})`
  const types = Array.isArray(schema.type) ? schema.type : schema.type ? [schema.type] : []
  if (types.length === 0) return 'object'
  return schema.format ? `${types.join(' | ')}(${schema.format})` : types.join(' | ')
}

/**
 * 一个接口的 curl 示例。
 *
 * `mount` 是页面这侧实际要打的父路径：证据读取接口就在 BFF 的 `/api/evidence*`
 * （`mount = /api`）；atlas 的读接口要加上 BFF 的前缀（`mount = /api/atlas`）。
 * 令牌统一用数据场的 `wcr_…` —— atlas 自己的令牌由 BFF 带上，页面/用户不需要知道。
 * 路径参数写成 `<id>`：看得出是占位符，不会被当成能直接跑。
 */
function curlFor(path: string, method: string, mount: string): string {
  const origin = window.location.origin
  const target = path
    .replace(/^\/api/, mount)
    .replace(/\{([^}]+)\}/g, (_, name) => `<${name}>`)
  const insecure = window.location.protocol === 'https:' ? '-k ' : ''
  return `curl ${insecure}-s -X ${method.toUpperCase()} '${origin}${target}' \\\n  -H 'authorization: Bearer <数据场令牌>'`
}

/** 可复制的命令块。 */
function CurlExample({ text }: { text: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <div className="api-op__curl">
      <pre>
        <code>{text}</code>
      </pre>
      <button
        type="button"
        className="button button--ghost button--sm"
        onClick={() => {
          void navigator.clipboard?.writeText(text)
          setCopied(true)
          window.setTimeout(() => setCopied(false), 1500)
        }}
      >
        {copied ? '已复制' : '复制'}
      </button>
    </div>
  )
}

/**
 * 一个接口：一行摘要，展开看参数与响应。
 *
 * 内容全部来自 spec（证据读取的 spec 由 BFF 出、atlas 的由 atlas 出），页面不维护
 * 第二份接口清单。`secured` 来自 spec 的 `security`（文档级，operation 通常不重复）。
 */
function ApiOperation({
  path,
  method,
  operation,
  secured,
  mount,
}: {
  path: string
  method: string
  operation: OpenApiOperation
  secured: boolean
  /** curl 示例要打的父路径（证据读接口 `/api`、atlas 读接口 `/api/atlas`）。 */
  mount: string
}) {
  const parameters = operation.parameters ?? []
  // 参数可能在 path item 级共享；这里只列 operations 上的（atlas 目前都在这一层）。
  const responses = Object.entries(operation.responses ?? {})
  return (
    <details className="api-op">
      <summary>
        <span className="api-op__method">{method.toUpperCase()}</span>
        <code className="mono api-op__path">{path}</code>
        {operation.summary ? <span className="api-op__summary">{operation.summary}</span> : null}
        {secured ? (
          <span className="api-op__lock" title="需要 Authorization: Bearer <令牌>">
            需要令牌
          </span>
        ) : null}
      </summary>
      <div className="api-op__body">
        <div className="api-op__label">调用示例</div>
        <CurlExample text={curlFor(path, method, mount)} />
        {parameters.length > 0 ? (
          <div className="table__meta">
            查询参数：{parameters.map((parameter) => parameter.name).join(' / ')}（类型与说明见下表）
          </div>
        ) : null}
        {parameters.length === 0 ? (
          <div className="table__meta">没有参数</div>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>参数</th>
                  <th>位置</th>
                  <th>类型</th>
                  <th>必填</th>
                  <th>说明</th>
                </tr>
              </thead>
              <tbody>
                {parameters.map((parameter) => (
                  <tr key={`${parameter.in}:${parameter.name}`}>
                    <td>
                      <code className="mono">{parameter.name}</code>
                    </td>
                    <td>{parameter.in}</td>
                    <td>{typeName(parameter.schema)}</td>
                    <td>{parameter.required ? '是' : '否'}</td>
                    <td className="table__meta">{parameter.description ?? ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="table__meta">
          响应：
          {responses.map(([status, response], index) => (
            <span key={status}>
              {index > 0 ? ' · ' : ''}
              {status} {typeName(response.content?.['application/json']?.schema)}
            </span>
          ))}
        </div>
      </div>
    </details>
  )
}

/** 把 spec 的 `paths` 摄平成「路径 × 方法」，方法按 HTTP 语义排而不是字母序。 */
function operationsOf(document: OpenApiDocument | null) {
  return Object.entries(document?.paths ?? {})
    .sort(([left], [right]) => left.localeCompare(right))
    .flatMap(([path, item]) =>
      METHODS.filter((method) => item[method]).map((method) => ({
        path,
        method,
        operation: item[method],
      })),
    )
}

function Uptime({ samples }: { samples: Sample[] }) {
  if (samples.length === 0) return <span className="text-muted">—</span>
  const ok = samples.filter((sample) => sample.ok).length
  const average = averageLatency(samples)
  return (
    <div className="uptime">
      <div className="uptime__bar" aria-hidden="true">
        {samples.map((sample, index) => (
          <span
            key={`${sample.at}-${index}`}
            className={`uptime__tick uptime__tick--${sample.ok ? 'ok' : 'bad'}`}
            title={`${new Date(sample.at).toLocaleTimeString('zh-CN', { hour12: false })} · ${
              sample.ok ? '可用' : '不可用'
            }${sample.latencyMs === null ? '' : ` · ${sample.latencyMs} ms`}`}
          />
        ))}
      </div>
      <span className="uptime__text">
        {ok}/{samples.length} 次可用
        {average === null ? '' : ` · 均值 ${average} ms`}
      </span>
    </div>
  )
}

function SelfCheckTable({ report }: { report: SelfCheckReport }) {
  const conclusion = selfCheckConclusion(report)
  return (
    <div className="stack">
      {conclusion ? <InfoBanner tone="warn">{conclusion}</InfoBanner> : null}
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>检查</th>
              <th>方法 / 路径</th>
              <th>期望</th>
              <th>实际</th>
              <th>耗时</th>
              <th>返回体</th>
            </tr>
          </thead>
          <tbody>
            {report.results.map((result) => (
              <tr key={result.id}>
                <td>
                  <strong>{result.label}</strong>
                  <div className="table__meta mono">{result.id}</div>
                </td>
                <td className="mono">
                  {result.method} {result.path}
                </td>
                <td>{result.expect}</td>
                <td>
                  <Badge tone={toneForResult(result)}>
                    {result.ok === null ? '跳过' : (result.http_status ?? '连接失败')}
                  </Badge>
                </td>
                <td>{result.latency_ms} ms</td>
                <td>
                  {result.ok ? (
                    <span className="table__meta">符合预期</span>
                  ) : (
                    <>
                      <div className="table__error">
                        {selfCheckErrorCode(result.body) ?? result.detail}
                      </div>
                      {result.body ? (
                        <details>
                          <summary className="table__meta">原始返回体</summary>
                          <pre className="mono self-check__body">
                            {JSON.stringify(result.body, null, 2)}
                          </pre>
                        </details>
                      ) : null}
                      {result.body_truncated ? (
                        <div className="table__meta">（已截断，只显示前 4 KB）</div>
                      ) : null}
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

/**
 * 「基地址 + token + 执行自检」区块（文档 §5.6）：探活页与每个接口定义页签共用一份。
 * 基地址只读（来自服务端快照），token 只活在这个组件的 state 里。
 */
function ApiCheckPanel({
  status,
  token,
  onToken,
  showToken,
  onToggleToken,
  running,
  report,
  error,
  onRun,
}: {
  status: ApiStatus | null
  token: string
  onToken: (value: string) => void
  showToken: boolean
  onToggleToken: () => void
  running: boolean
  report: SelfCheckReport | null
  error: string | null
  onRun: () => void
}) {
  const ingress = status?.auth_mode === 'ingress'
  return (
    <div className="api-check">
      <div className="filter-bar">
        <div className="filter-field">
          <span className="field__label">调用基地址（服务端配置，页面不能改）</span>
          <code className="mono api-check__base" title={status?.base_url ?? undefined}>
            {status?.base_url ?? '（未配置对外地址，curl 用占位符）'}
          </code>
        </div>
        {ingress ? (
          <div className="filter-field">
            <span className="field__label">API token</span>
            <div className="table__meta">入口认证（ingress）：使用入口注入的操作员身份，无需输入令牌。</div>
          </div>
        ) : (
          <div className="filter-field">
            <span className="field__label">API token（留空 = 当前登录令牌；填入可验证另一把令牌）</span>
            <div className="self-check__token">
              <input
                type={showToken ? 'text' : 'password'}
                value={token}
                onChange={(event) => onToken(event.target.value)}
                placeholder="wcr_…（可留空）"
                autoComplete="off"
                spellCheck={false}
              />
              <button
                type="button"
                className="button button--ghost button--sm"
                onClick={onToggleToken}
              >
                {showToken ? '隐藏' : '显示'}
              </button>
            </div>
          </div>
        )}
      </div>
      <div className="table__meta">
        {status?.credentials_enabled
          ? `令牌角色 ${status.required_role || '—'} · 凭据服务已启用`
          : '入口认证（ingress）· 使用入口注入的操作员身份'}
      </div>
      <div className="api-check__actions">
        <button type="button" className="button" onClick={onRun} disabled={running}>
          {running ? '执行中…' : '执行自检'}
        </button>
        <span className="table__meta">由服务在本机回环真实调用（浏览器不直连业务 listener）。</span>
      </div>
      {error ? <ErrorBanner>{error}</ErrorBanner> : null}
      {report ? <SelfCheckTable report={report} /> : null}
    </div>
  )
}

export function HealthPage({
  health,
  error,
  syncing,
  lastSyncedAt,
  onRefresh,
  section,
  onSection,
}: {
  health: ConsoleHealth | null
  error: string | null
  syncing: boolean
  lastSyncedAt: number | null
  onRefresh: () => void
  /** 路由段（`#/health/<section>`）；缺省是探活结果。 */
  section?: string
  onSection: (section: HealthSection) => void
}) {
  const [history, setHistory] = useState<Record<string, Sample[]>>({})
  const [evidenceApi, setEvidenceApi] = useState<OpenApiDocument | null>(null)
  const [evidenceApiError, setEvidenceApiError] = useState<string | null>(null)
  const [evidenceApiLoading, setEvidenceApiLoading] = useState(false)
  const [atlasApi, setAtlasApi] = useState<OpenApiDocument | null>(null)
  const [atlasApiError, setAtlasApiError] = useState<string | null>(null)
  const [atlasApiLoading, setAtlasApiLoading] = useState(false)
  // 管理面单快照：探活 + 对外地址 + 身份要求（文档 §4.2）。
  const [apiStatus, setApiStatus] = useState<ApiStatus | null>(null)
  const [selfToken, setSelfToken] = useState('')
  const [showSelfToken, setShowSelfToken] = useState(false)
  const [selfCheck, setSelfCheck] = useState<SelfCheckReport | null>(null)
  const [selfCheckError, setSelfCheckError] = useState<string | null>(null)
  const [selfRunning, setSelfRunning] = useState(false)

  // 证据读取接口的清单：BFF 自己输出（浏览器能调的就是这些 `/api/evidence*`）。
  // 失败不是故障：老版本 BFF 没有 `/api/evidence/openapi.json`，卡片降级成一句说明。
  const loadEvidenceApi = useCallback(async () => {
    setEvidenceApiLoading(true)
    try {
      setEvidenceApi(await getEvidenceOpenApi())
      setEvidenceApiError(null)
    } catch (err) {
      setEvidenceApi(null)
      setEvidenceApiError(err instanceof ApiError ? `${err.message}（${err.code}）` : String(err))
    } finally {
      setEvidenceApiLoading(false)
    }
  }, [])

  // 资产拓扑的接口清单：atlas 自己输出的 OpenAPI，经 BFF 拉（带令牌）。
  // 失败不是故障：老版本 atlas 没有 `/api/openapi.json`，页面降级成一句说明。
  const loadAtlasApi = useCallback(async () => {
    setAtlasApiLoading(true)
    try {
      setAtlasApi(await getAtlasOpenApi())
      setAtlasApiError(null)
    } catch (err) {
      setAtlasApi(null)
      setAtlasApiError(err instanceof ApiError ? `${err.message}（${err.code}）` : String(err))
    } finally {
      setAtlasApiLoading(false)
    }
  }, [])

  // 页面只打管理面（文档 §5.2）：`/api/api-status` 一次带回探活 + 两套 spec；
  // 只有旧版 BFF 没这个端点时，才回退到分别拉 spec。spec 只取一次，轮询只刷探活。
  const specsLoaded = useRef(false)
  const loadApiStatus = useCallback(async () => {
    try {
      const status = await getApiStatus()
      setApiStatus(status)
      if (specsLoaded.current) return
      specsLoaded.current = true
      if (status.openapi) {
        setEvidenceApi(status.openapi)
        setEvidenceApiError(null)
      } else {
        void loadEvidenceApi()
      }
      const atlas = status.specs?.atlas ?? null
      if (atlas) {
        setAtlasApi(atlas)
        setAtlasApiError(null)
      } else {
        void loadAtlasApi()
      }
    } catch {
      // 旧版 BFF：保留 `/api/health` 的降级结果，不把“没端点”当故障。
      setApiStatus(null)
      if (specsLoaded.current) return
      specsLoaded.current = true
      void loadEvidenceApi()
      void loadAtlasApi()
    }
  }, [loadEvidenceApi, loadAtlasApi])

  useEffect(() => {
    void loadApiStatus()
  }, [loadApiStatus, lastSyncedAt])

  const executeSelfCheck = useCallback(async () => {
    setSelfRunning(true)
    try {
      const token = apiStatus?.auth_mode === 'ingress' ? undefined : selfToken
      setSelfCheck(await runSelfCheck(token))
      setSelfCheckError(null)
    } catch (err) {
      setSelfCheck(null)
      setSelfCheckError(err instanceof ApiError ? `${err.message}（${err.code}）` : String(err))
    } finally {
      setSelfRunning(false)
    }
  }, [apiStatus?.auth_mode, selfToken])

  // 每次拿到新的检查结果就追加一条；`not_configured` 不算检查，不进历史。
  // 历史与表格必须同源：优先用管理面快照，旧版 BFF 才回退到 `/api/health`。
  useEffect(() => {
    const items = apiStatus?.interfaces ?? health?.interfaces ?? []
    if (items.length === 0) return
    const at = Date.now()
    setHistory((previous) => {
      const next: Record<string, Sample[]> = { ...previous }
      for (const item of items) {
        if (item.status === 'not_configured') continue
        const samples = next[item.id] ?? []
        next[item.id] = [
          ...samples,
          { at, ok: item.status === 'ok', latencyMs: item.latency_ms ?? null },
        ].slice(-HISTORY_LIMIT)
      }
      return next
    })
  }, [apiStatus, health])

  const interfaces = apiStatus?.interfaces ?? health?.interfaces ?? []
  const checked = interfaces.filter((item) => item.status !== 'not_configured')
  const available = checked.filter((item) => item.status === 'ok').length
  const overall: BadgeTone =
    checked.length === 0 ? 'gray' : available === checked.length ? 'green' : 'red'

  const evidenceOperations = operationsOf(evidenceApi)
  const atlasOperations = operationsOf(atlasApi)
  const active = normalizeSection(section)

  // tab 上的副标题兼做一眼摘要：有数据时给数字，没数据时给这一页要看什么。
  const hints: Record<HealthSection, string> = {
    probes:
      checked.length > 0
        ? `${available}/${checked.length} 条可用`
        : '逐条探活 · 延迟 · 会话可用率',
    evidence:
      evidenceOperations.length > 0
        ? `${evidenceOperations.length} 个接口 · BFF 输出`
        : '列表 / 详情 / 正文 / 预签名',
    atlas:
      atlasOperations.length > 0
        ? `${atlasOperations.length} 个接口 · atlas 输出`
        : 'atlas 自己输出的读接口清单',
  }
  const activeLabel = SECTIONS.find((item) => item.id === active)?.label

  // 三个视图共用同一个自检状态：换页签不会丢令牌 / 不会重跑。
  const checkPanelProps = {
    status: apiStatus,
    token: selfToken,
    onToken: setSelfToken,
    showToken: showSelfToken,
    onToggleToken: () => setShowSelfToken((value) => !value),
    running: selfRunning,
    report: selfCheck,
    error: selfCheckError,
    onRun: () => void executeSelfCheck(),
  }

  return (
    <PageShell
      title="接口可用性"
      summary="计算区这条链路的自查：先看逐条探活，再看上游各自输出的接口清单。每 30 秒自动检查一次。"
      actions={
        active === 'probes' ? (
          <button type="button" className="button button--ghost button--sm" onClick={onRefresh} disabled={syncing}>
            {syncing ? '检查中…' : '立即检查'}
          </button>
        ) : undefined
      }
    >
      <Block wide>
        <div className="stack">
          {error ? <ErrorBanner>{error}</ErrorBanner> : null}

          <div className="tabs" role="tablist" aria-label="接口可用性视图">
            {SECTIONS.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active === item.id}
                className={`tabs__item${active === item.id ? ' tabs__item--active' : ''}`}
                onClick={() => onSection(item.id)}
              >
                <span className="tabs__label">{item.label}</span>
                <span className="tabs__hint">{hints[item.id]}</span>
              </button>
            ))}
          </div>

          <div className="stack" role="tabpanel" aria-label={activeLabel}>
            {active === 'probes' ? (
              <>
                <div className="tiles">
                  <div className="tile">
                    <span className="tile__head">
                      <span className="tile__label">探活项</span>
                      <Badge tone={overall}>{checked.length > 0 ? `${available}/${checked.length}` : '—'}</Badge>
                    </span>
                    <span className="tile__detail">
                      {checked.length > 0
                        ? `${available} 条可用 · ${interfaces.length - checked.length} 条未接入`
                        : '还没有探活结果'}
                    </span>
                  </div>
                  <div className="tile">
                    <span className="tile__head">
                      <span className="tile__label">最近检查</span>
                    </span>
                    <span className="tile__detail">
                      {lastSyncedAt
                        ? new Date(lastSyncedAt).toLocaleTimeString('zh-CN', { hour12: false })
                        : '—'}
                    </span>
                  </div>
                  <div className="tile">
                    <span className="tile__head">
                      <span className="tile__label">身份模式</span>
                      <Badge tone="blue">{apiStatus ? apiStatus.auth_mode : '—'}</Badge>
                    </span>
                    <span className="tile__detail">
                      {apiStatus?.credentials_enabled
                        ? `凭据服务已启用 · 角色 ${apiStatus.required_role || '—'}`
                        : '入口认证（ingress）'}
                    </span>
                  </div>
                </div>
                <Card
                  subtitle={
                    lastSyncedAt
                      ? `最近一次检查：${new Date(lastSyncedAt).toLocaleTimeString('zh-CN', { hour12: false })}`
                      : '还没有检查过'
                  }
                  aside={
                    <Badge tone={overall}>
                      {checked.length > 0 ? `${available}/${checked.length} 可用` : '未连上 BFF'}
                    </Badge>
                  }
                >
                  {interfaces.length === 0 ? (
                    <Empty
                      title="还没有检查结果"
                      hint="点右上角「立即检查」；如果一直为空，先确认页面本身能连上计算区 BFF。"
                    />
                  ) : (
                    <div className="table-wrap">
                      <table className="table">
                        <thead>
                          <tr>
                            <th>接口</th>
                            <th>状态</th>
                            <th>延迟</th>
                            <th>本次会话</th>
                            <th>最近检查</th>
                          </tr>
                        </thead>
                        <tbody>
                          {interfaces.map((item: InterfaceState) => {
                            const address = interfaceAddress(item)
                            return (
                              <tr key={item.id}>
                                <td>
                                  <strong>{item.label}</strong>
                                  {address ? (
                                    <div className="table__address" title={address}>
                                      {address}
                                    </div>
                                  ) : null}
                                  {item.url && item.url !== address ? (
                                    <div className="table__meta">探活 {item.url}</div>
                                  ) : null}
                                  {item.covers ? <div className="table__meta">{item.covers}</div> : null}
                                </td>
                                <td>
                                  <Badge tone={toneFor(item.status)}>{labelFor(item.status)}</Badge>
                                  {item.detail ? <div className="table__error">{item.detail}</div> : null}
                                </td>
                                <td>{item.latency_ms === undefined ? '—' : `${item.latency_ms} ms`}</td>
                                <td>
                                  <Uptime samples={history[item.id] ?? []} />
                                </td>
                                <td>{formatRelativeTime(item.checked_at_ms)}</td>
                              </tr>
                            )
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </Card>

                <Card
                  subtitle="用一把令牌在本机回环真实调用几条固定接口；令牌只在请求体里传一次，不进 URL / storage，也不回显。"
                  aside={
                    <Badge
                      tone={
                        selfCheck
                          ? selfCheck.results.every((item) => item.ok)
                            ? 'green'
                            : 'red'
                          : 'gray'
                      }
                    >
                      {selfCheck
                        ? `${selfCheck.results.filter((item) => item.ok).length}/${selfCheck.results.length} 符合预期`
                        : '未执行'}
                    </Badge>
                  }
                >
                  <ApiCheckPanel {...checkPanelProps} />
                </Card>

                <InfoBanner tone="info">
                  「本次会话」的可用率只统计这个页面打开之后的检查（最多 30 次），刷新页面会重来 ——
                  这里是现场自查，不是长期趋势；历史趋势要等运行指标接了平台侧聚合。
                </InfoBanner>
              </>
            ) : null}

            {active === 'evidence' ? (
              <Card
                subtitle={
                  evidenceApi
                    ? `接口清单由 BFF 自己输出（OpenAPI ${evidenceApi.openapi}，v${evidenceApi.info.version}）：浏览器能调的证据读接口都在这里，证据服务的内部端点不对外。`
                    : '读接口清单来自 BFF 自己输出的 /api/evidence/openapi.json；拿不到时先看「探活结果」里的「证据读端点」。'
                }
                aside={
                  <>
                    <Badge tone={evidenceOperations.length > 0 ? 'blue' : 'gray'}>
                      {evidenceOperations.length > 0 ? `${evidenceOperations.length} 个接口` : '无清单'}
                    </Badge>
                    <button
                      type="button"
                      className="button button--ghost button--sm"
                      onClick={() => void loadEvidenceApi()}
                      disabled={evidenceApiLoading}
                    >
                      {evidenceApiLoading ? '读取中…' : '重新读取'}
                    </button>
                  </>
                }
              >
                <ApiCheckPanel {...checkPanelProps} />
                <hr className="api-check__rule" />
                {evidenceOperations.length > 0 ? (
                  <div className="api-ops">
                    {evidenceOperations.map(({ path, method, operation }) => (
                      <ApiOperation
                        key={`${method}:${path}`}
                        path={path}
                        method={method}
                        operation={operation}
                        mount="/api"
                        secured={(operation.security ?? evidenceApi?.security ?? []).length > 0}
                      />
                    ))}
                  </div>
                ) : (
                  <Empty
                    title="这个 BFF 版本还没提供证据读取接口清单"
                    hint={
                      evidenceApiError
                        ? `${evidenceApiError} —— 升级到带 /api/evidence/openapi.json 的 BFF（0.6.5 起）后，这里会直接变成接口列表。`
                        : 'BFF 没有输出 /api/evidence/openapi.json（0.6.5 之前）。升级后这里会直接变成接口列表。'
                    }
                  />
                )}
              </Card>
            ) : null}

            {active === 'atlas' ? (
              <Card
                subtitle={
                  atlasApi
                    ? `接口清单由 atlas 自己输出（OpenAPI ${atlasApi.openapi}，v${atlasApi.info.version}）：路径与字段跟着代码走，页面不维护第二份。atlas 侧要 Bearer 令牌，本页经 BFF 调用；下面的自检验证的是「你给的令牌能不能通过 BFF 鉴权」。`
                    : '读接口清单来自 atlas 自己输出的 /api/openapi.json；拿不到时先看「探活结果」里的「资产拓扑 API」。'
                }
                aside={
                  <>
                    <Badge tone={atlasOperations.length > 0 ? 'blue' : 'gray'}>
                      {atlasOperations.length > 0 ? `${atlasOperations.length} 个接口` : '无清单'}
                    </Badge>
                    <button
                      type="button"
                      className="button button--ghost button--sm"
                      onClick={() => void loadAtlasApi()}
                      disabled={atlasApiLoading}
                    >
                      {atlasApiLoading ? '读取中…' : '重新读取'}
                    </button>
                  </>
                }
              >
                <ApiCheckPanel {...checkPanelProps} />
                <hr className="api-check__rule" />
                {atlasOperations.length > 0 ? (
                  <div className="api-ops">
                    {atlasOperations.map(({ path, method, operation }) => (
                      <ApiOperation
                        key={`${method}:${path}`}
                        path={path}
                        method={method}
                        operation={operation}
                        mount="/api/atlas"
                        secured={(operation.security ?? atlasApi?.security ?? []).length > 0}
                      />
                    ))}
                  </div>
                ) : (
                  <Empty
                    title="这个 atlas 版本还没提供接口清单"
                    hint={
                      atlasApiError
                        ? `${atlasApiError} —— 升级到带 /api/openapi.json 的 atlas（0.3.4 起）后，这里会直接变成接口列表。`
                        : 'atlas 没有输出 /api/openapi.json（0.3.4 之前）。升级后这里会直接变成接口列表。'
                    }
                  />
                )}
              </Card>
            ) : null}
          </div>
        </div>
      </Block>
    </PageShell>
  )
}
