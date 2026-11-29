import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError, listFlows, type FlowRow } from '../api'
import { Badge, Block, Card, Empty, ErrorBanner, InfoBanner, PageShell } from '../components/ui'
import { formatBytes, formatDateTime } from '../format'

/** 实时视图：只读「最近一段时间的流记录」，每 10 秒自动刷新。 */
const REFRESH_MS = 10_000
/** 排除 IP 输入后的防抖：等用户输完再查，避免每个字符一次请求。 */
const EXCLUDE_DEBOUNCE_MS = 400

const WINDOWS = [
  { id: '15m', label: '最近 15 分钟', seconds: 900 },
  { id: '1h', label: '最近 1 小时', seconds: 3_600 },
  { id: '6h', label: '最近 6 小时', seconds: 21_600 },
  { id: '24h', label: '最近 24 小时', seconds: 86_400 },
] as const

type WindowId = (typeof WINDOWS)[number]['id']

const PROTOCOL_LABELS: Record<string, string> = {
  '1': 'ICMP',
  '6': 'TCP',
  '17': 'UDP',
  '58': 'ICMPv6',
}

function windowSeconds(id: WindowId): number {
  return WINDOWS.find((item) => item.id === id)?.seconds ?? 900
}

function windowLabel(id: WindowId): string {
  return WINDOWS.find((item) => item.id === id)?.label ?? '最近 15 分钟'
}

function endpoint(address: string, port: string): string {
  return port && port !== '0' ? `${address}:${port}` : address
}

function errorText(err: unknown): string {
  return err instanceof ApiError ? `${err.message}（${err.code}）` : String(err)
}

function isIPv4(value: string): boolean {
  const parts = value.split('.')
  return (
    parts.length === 4 &&
    parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)
  )
}

/** 只把看起来完整的 IP 交给服务端：输入过程中（如 `183.`）不触发 400。 */
function parseExclude(raw: string): string[] {
  return raw
    .split(/[,\s]+/)
    .map((item) => item.trim())
    .filter((item) => Boolean(item) && (isIPv4(item) || item.includes(':')))
}

export function LiveFlowsPage() {
  const [windowId, setWindowId] = useState<WindowId>('15m')
  const [auto, setAuto] = useState(true)
  const [excludeRaw, setExcludeRaw] = useState('')
  const [rows, setRows] = useState<FlowRow[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [lastLoadedAt, setLastLoadedAt] = useState<Date | null>(null)

  // 定时器读最新的窗口 / 排除条件，避免闭包拿到旧值。
  const windowRef = useRef<WindowId>(windowId)
  windowRef.current = windowId
  const excludeRef = useRef<string[]>([])
  excludeRef.current = parseExclude(excludeRaw)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const now = new Date()
      const since = new Date(now.getTime() - windowSeconds(windowRef.current) * 1_000)
      const exclude = excludeRef.current
      const page = await listFlows({
        since: since.toISOString(),
        until: now.toISOString(),
        limit: 500,
        exclude: exclude.length > 0 ? exclude.join(',') : undefined,
      })
      setRows(page.rows)
      setLastLoadedAt(new Date())
    } catch (err) {
      setError(errorText(err))
    } finally {
      setLoading(false)
    }
  }, [])

  // 窗口或排除条件变化后查一次；首次进入也走这里。防抖避免逐字符请求。
  useEffect(() => {
    const timer = window.setTimeout(() => {
      void load()
    }, EXCLUDE_DEBOUNCE_MS)
    return () => window.clearTimeout(timer)
  }, [load, windowId, excludeRaw])

  // 自动刷新：只由开关控制，窗口切换不重置定时器。
  useEffect(() => {
    if (!auto) return
    const timer = window.setInterval(() => {
      void load()
    }, REFRESH_MS)
    return () => window.clearInterval(timer)
  }, [auto, load])

  const excluded = excludeRef.current
  const hostCount = rows ? new Set(rows.map((row) => row.host_id)).size : 0
  const newest = rows && rows.length > 0 ? rows[0].window_start : null
  const busy = loading && rows === null

  return (
    <PageShell
      title="实时流量"
      summary="最近一段时间的五元组窗口记录，自动刷新；用于快速确认「现在有没有流量进来」。"
      actions={
        <button type="button" className="button button--ghost" onClick={() => void load()} disabled={loading}>
          {loading ? '刷新中…' : '立即刷新'}
        </button>
      }
    >
      <Block wide>
        <div className="stack">
          <InfoBanner>
            口径与「主机流量」页一致：<strong>只保留一端是公网地址的连接</strong>，内网东西向在聚合前丢弃。
          </InfoBanner>

          <div className="metrics">
            <div className="metric">
              <span className="metric__label">本窗口记录</span>
              <span className="metric__value">
                {rows ? rows.length : '—'}
                <span className="metric__unit">条</span>
              </span>
              <span className="metric__hint">
                {windowLabel(windowId)}，最多 500 条
                {excluded.length > 0 ? ` · 已排除 ${excluded.length} 个地址` : ''}
              </span>
            </div>
            <div className="metric">
              <span className="metric__label">有流量的主机</span>
              <span className="metric__value">
                {rows ? hostCount : '—'}
                <span className="metric__unit">台</span>
              </span>
              <span className="metric__hint">按 host_id 去重</span>
            </div>
            <div className="metric">
              <span className="metric__label">最新一条</span>
              <span className="metric__value metric__value--small">
                {newest ? formatDateTime(newest) : '—'}
              </span>
              <span className="metric__hint">窗口起点（本地时间）</span>
            </div>
            <div className="metric">
              <span className="metric__label">最近刷新</span>
              <span className="metric__value metric__value--small">
                {lastLoadedAt ? formatDateTime(lastLoadedAt.toISOString()) : '—'}
              </span>
              <span className="metric__hint">{auto ? '每 10 秒自动刷新' : '自动刷新已关闭'}</span>
            </div>
          </div>

          <Card title="流量记录" subtitle="排除 IP 由服务端过滤（源或宿命中即不返回）；切换窗口会立即重新查询。">
            <div className="filter-bar">
              <label className="filter-field">
                <span className="field__label">窗口</span>
                <select
                  value={windowId}
                  onChange={(event) => setWindowId(event.target.value as WindowId)}
                >
                  {WINDOWS.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="filter-field">
                <span className="field__label">排除 IP</span>
                <input
                  value={excludeRaw}
                  onChange={(event) => setExcludeRaw(event.target.value)}
                  placeholder="源 / 宿命中即排除，逗号分隔"
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>
              <div className="filter-field">
                <span className="field__label">自动刷新</span>
                <button
                  type="button"
                  className={`button ${auto ? 'button--primary' : 'button--ghost'}`}
                  onClick={() => setAuto((value) => !value)}
                >
                  {auto ? '开启 · 每 10 秒' : '已关闭'}
                </button>
              </div>
            </div>

            {error ? (
              <ErrorBanner>
                {error}
                <span className="muted">
                  {' '}
                  —— 确认 <code className="mono">wist-field-api</code>（BFF）与证据服务都可达。
                </span>
              </ErrorBanner>
            ) : null}

            {busy ? <Empty title="正在加载…" hint="首次查询进行中。" /> : null}

            {rows && rows.length === 0 ? (
              <Empty
                title="这个时间窗内没有流记录"
                hint={
                  excluded.length > 0
                    ? `可能都命中了排除条件（${excluded.join('、')}）。清空输入框即可恢复。`
                    : '数据来自证据服务的 flow_window。没有记录要么是窗口内确实没有公网流量，要么是数据面还没把 flow 投递进来。'
                }
              />
            ) : null}

            {rows && rows.length > 0 ? (
              <>
                <div className="table-wrap">
                  <table className="table">
                    <thead>
                      <tr>
                        <th>窗口开始</th>
                        <th>主机</th>
                        <th>网卡</th>
                        <th>方向</th>
                        <th>协议</th>
                        <th>源</th>
                        <th>目的</th>
                        <th>包</th>
                        <th>字节</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((row, index) => (
                        <tr
                          key={`${row.host_id}-${row.ifname}-${row.srcaddr}-${row.srcport}-${row.dstaddr}-${row.dstport}-${row.window_start}-${index}`}
                        >
                          <td>{formatDateTime(row.window_start)}</td>
                          <td>
                            <strong>{row.host_name ?? row.host_id}</strong>
                            {row.host_name ? (
                              <div className="table__meta">
                                <code className="mono">{row.host_id}</code>
                              </div>
                            ) : null}
                          </td>
                          <td>
                            <code className="mono">{row.ifname}</code>
                          </td>
                          <td>
                            <Badge tone={row.direction === 'out' ? 'green' : 'blue'}>
                              {row.direction === 'out' ? '外发' : '入站'}
                            </Badge>
                          </td>
                          <td>{PROTOCOL_LABELS[row.protocol] ?? row.protocol}</td>
                          <td>
                            <code className="mono">{endpoint(row.srcaddr, row.srcport)}</code>
                          </td>
                          <td>
                            <code className="mono">{endpoint(row.dstaddr, row.dstport)}</code>
                          </td>
                          <td>{row.packets}</td>
                          <td>{formatBytes(row.bytes)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="table__meta">
                  共 {rows.length} 条
                  {excluded.length > 0 ? ` · 已排除 ${excluded.length} 个地址` : ''}
                  {newest ? ` · 最新一条 ${formatDateTime(newest)}` : ''}
                </div>
              </>
            ) : null}
          </Card>
        </div>
      </Block>
    </PageShell>
  )
}
