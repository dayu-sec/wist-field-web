import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError, listFlows, type FlowRow } from '../api'
import { Badge, Block, Card, CopyToast, Empty, ErrorBanner, PageShell } from '../components/ui'
import { useCopyRow } from '../copy'
import { parseExclude } from '../flowFilters'
import {
  PLANE_OPTIONS,
  planeCaption,
  planeEmptyHint,
  planeLabel,
  type FlowPlaneFilter,
} from '../flowPlanes'
import { formatBytes, formatDateTime } from '../format'

/** 实时视图：只读「最近一段时间的流记录」，每 10 秒自动刷新。 */
const REFRESH_MS = 10_000
/** 筛选条件变化后的防抖：排除 IP 是逐字符输入的，等用户输完再查；下拉选择也共用这一段。 */
const FILTER_DEBOUNCE_MS = 400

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

const PROTOCOLS: { value: string; label: string }[] = [
  { value: '', label: '全部协议' },
  { value: '6', label: 'TCP' },
  { value: '17', label: 'UDP' },
  { value: '1', label: 'ICMP' },
  { value: '58', label: 'ICMPv6' },
]

const DIRECTIONS: { value: '' | 'in' | 'out'; label: string }[] = [
  { value: '', label: '全部方向' },
  { value: 'out', label: '外发（host → 对端）' },
  { value: 'in', label: '入站（对端 → host）' },
]

/** 字节下限（严格大于）：现场排查时常先滤掉握手 / 心跳这类小包窗口。 */
const BYTES_FILTERS: { value: string; label: string }[] = [
  { value: '', label: '全部大小' },
  { value: '256', label: '> 256 B' },
  { value: '1024', label: '> 1024 B' },
]

function windowSeconds(id: WindowId): number {
  return WINDOWS.find((item) => item.id === id)?.seconds ?? 900
}

function endpoint(address: string, port: string): string {
  return port && port !== '0' ? `${address}:${port}` : address
}

/** 复制提示里用「源 → 宿」指代这一行，比列一堆字段好认。 */
function rowLabel(row: FlowRow): string {
  return `${endpoint(row.srcaddr, row.srcport)} → ${endpoint(row.dstaddr, row.dstport)}`
}

/** 主机展示名：优先主机名，没有就退回 id。 */
function hostLabel(row: FlowRow): string {
  return row.host_name?.trim() || row.host_id
}

/**
 * 主机下拉的选项从已加载的记录里**累积**：
 * 一旦按某台主机筛选，返回的行只剩这一台，直接按行推导会把其他主机从下拉里挤掉。
 */
function mergeHostOptions(
  current: { id: string; name: string }[],
  rows: FlowRow[],
): { id: string; name: string }[] {
  const seen = new Map(current.map((host) => [host.id, host.name]))
  let changed = false
  for (const row of rows) {
    if (seen.has(row.host_id)) continue
    seen.set(row.host_id, hostLabel(row))
    changed = true
  }
  if (!changed) return current
  return [...seen.entries()]
    .map(([id, name]) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

function errorText(err: unknown): string {
  return err instanceof ApiError ? `${err.message}（${err.code}）` : String(err)
}

export function LiveFlowsPage() {
  const [plane, setPlane] = useState<FlowPlaneFilter>('internet')
  const [windowId, setWindowId] = useState<WindowId>('15m')
  const [protocol, setProtocol] = useState('')
  const [direction, setDirection] = useState<'' | 'in' | 'out'>('')
  const [bytesGt, setBytesGt] = useState('')
  const [auto, setAuto] = useState(true)
  const [hostId, setHostId] = useState('')
  const [hostOptions, setHostOptions] = useState<{ id: string; name: string }[]>([])
  const [excludeRaw, setExcludeRaw] = useState('')
  const [rows, setRows] = useState<FlowRow[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [lastLoadedAt, setLastLoadedAt] = useState<Date | null>(null)
  // 点行复制整行 JSON，轻提示给反馈。
  const { state: copyState, label: copyLabel, rowProps } = useCopyRow()

  // 定时器读最新的筛选条件，避免闭包拿到旧值。
  const filtersRef = useRef({ plane, windowId, protocol, direction, bytesGt, excludeRaw, hostId })
  filtersRef.current = { plane, windowId, protocol, direction, bytesGt, excludeRaw, hostId }
  // 并发保护：筛选变化与自动刷新可能同时在跑，晚到的旧响应不能盖掉新结果。
  const requestSeq = useRef(0)

  const load = useCallback(async () => {
    const seq = ++requestSeq.current
    setLoading(true)
    setError(null)
    try {
      const { plane, windowId, protocol, direction, bytesGt, excludeRaw, hostId } =
        filtersRef.current
      const exclude = parseExclude(excludeRaw)
      const now = new Date()
      const since = new Date(now.getTime() - windowSeconds(windowId) * 1_000)
      const page = await listFlows({
        plane,
        since: since.toISOString(),
        until: now.toISOString(),
        limit: 500,
        hostId: hostId || undefined,
        exclude: exclude.length > 0 ? exclude.join(',') : undefined,
        protocol: protocol || undefined,
        direction: direction || undefined,
        bytesGt: bytesGt ? Number(bytesGt) : undefined,
      })
      if (seq !== requestSeq.current) return
      setRows(page.rows)
      setHostOptions((previous) => mergeHostOptions(previous, page.rows))
      setLastLoadedAt(new Date())
    } catch (err) {
      if (seq !== requestSeq.current) return
      setError(errorText(err))
    } finally {
      if (seq === requestSeq.current) setLoading(false)
    }
  }, [])

  // 筛选条件变化后查一次；首次进入也走这里。防抖避免逐字符请求。
  useEffect(() => {
    const timer = window.setTimeout(() => {
      void load()
    }, FILTER_DEBOUNCE_MS)
    return () => window.clearTimeout(timer)
  }, [load, plane, windowId, hostId, excludeRaw, protocol, direction, bytesGt])

  // 自动刷新：只由开关控制，窗口切换不重置定时器。
  useEffect(() => {
    if (!auto) return
    const timer = window.setInterval(() => {
      void load()
    }, REFRESH_MS)
    return () => window.clearInterval(timer)
  }, [auto, load])

  const excluded = parseExclude(excludeRaw)
  const hostCount = rows ? new Set(rows.map((row) => row.host_id)).size : 0
  const newest = rows && rows.length > 0 ? rows[0].window_start : null
  const busy = loading && rows === null
  const selectedHostName = hostId
    ? (hostOptions.find((host) => host.id === hostId)?.name ?? hostId)
    : ''

  // 筛选（范围 + 条件）与刷新控制分开：窗口是范围，下面的五项是“条件”。
  const hasActiveFilters =
    plane !== 'internet' ||
    Boolean(hostId) ||
    Boolean(protocol) ||
    Boolean(direction) ||
    Boolean(bytesGt) ||
    excluded.length > 0
  const activeFilters: string[] = []
  if (plane !== 'internet') {
    activeFilters.push(
      `平面 ${PLANE_OPTIONS.find((item) => item.value === plane)?.label ?? plane}`,
    )
  }
  if (hostId) activeFilters.push(`主机 ${selectedHostName}`)
  if (protocol) {
    activeFilters.push(`协议 ${PROTOCOLS.find((item) => item.value === protocol)?.label ?? protocol}`)
  }
  if (direction) {
    activeFilters.push(
      `方向 ${DIRECTIONS.find((item) => item.value === direction)?.label ?? direction}`,
    )
  }
  if (bytesGt) {
    activeFilters.push(
      `字节 ${BYTES_FILTERS.find((item) => item.value === bytesGt)?.label ?? bytesGt}`,
    )
  }
  if (excluded.length > 0) activeFilters.push(`排除 ${excluded.length} 个地址`)

  const clearFilters = () => {
    setPlane('internet')
    setHostId('')
    setProtocol('')
    setDirection('')
    setBytesGt('')
    setExcludeRaw('')
  }

  // 开自动刷新时立即补一拍，不然要等 10 秒才看到新数据。
  const toggleAuto = () => {
    if (!auto) void load()
    setAuto(!auto)
  }

  return (
    <PageShell
      title="实时流量"
      summary={
        (auto
          ? '五元组窗口记录，每 10 秒自动刷新；'
          : '五元组窗口记录，自动刷新已关闭；') + planeCaption(plane)
      }
      actions={
        <>
          <button
            type="button"
            className={`button ${auto ? 'button--primary' : 'button--ghost'}`}
            aria-pressed={auto}
            onClick={toggleAuto}
          >
            {auto ? '自动刷新 · 开' : '自动刷新 · 关'}
          </button>
          <button
            type="button"
            className="button button--ghost"
            onClick={() => void load()}
            disabled={loading}
          >
            {loading ? '刷新中…' : '立即刷新'}
          </button>
        </>
      }
    >
      <Block wide>
        <div className="stack">
          <div className="metrics metrics--compact">
            <div className="metric">
              <span className="metric__label">本窗口记录</span>
              <span className="metric__value">
                {rows ? rows.length : '—'}
                <span className="metric__unit">条</span>
              </span>
            </div>
            <div className="metric">
              <span className="metric__label">有流量的主机</span>
              <span className="metric__value">
                {rows ? hostCount : '—'}
                <span className="metric__unit">台</span>
              </span>
            </div>
            <div className="metric">
              <span className="metric__label">最新一条</span>
              <span className="metric__value metric__value--small">
                {newest ? formatDateTime(newest) : '—'}
              </span>
            </div>
            <div className="metric">
              <span className="metric__label">最近刷新</span>
              <span className="metric__value metric__value--small">
                {lastLoadedAt ? formatDateTime(lastLoadedAt.toISOString()) : '—'}
              </span>
            </div>
          </div>

          <Card title="流量记录" subtitle="点任意一行可复制该行 JSON。">
            <div className="filter-bar filter-bar--flows">
              <label className="filter-field">
                <span className="field__label">平面</span>
                <select
                  value={plane}
                  onChange={(event) => setPlane(event.target.value as FlowPlaneFilter)}
                >
                  {PLANE_OPTIONS.map((item) => (
                    <option key={item.value} value={item.value}>
                      {item.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="filter-field">
                <span className="field__label">主机</span>
                <select value={hostId} onChange={(event) => setHostId(event.target.value)}>
                  <option value="">全部主机</option>
                  {hostOptions.map((host) => (
                    <option key={host.id} value={host.id}>
                      {host.name}
                    </option>
                  ))}
                </select>
              </label>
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
                <span className="field__label">协议</span>
                <select value={protocol} onChange={(event) => setProtocol(event.target.value)}>
                  {PROTOCOLS.map((item) => (
                    <option key={item.value} value={item.value}>
                      {item.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="filter-field">
                <span className="field__label">方向</span>
                <select
                  value={direction}
                  onChange={(event) => setDirection(event.target.value as '' | 'in' | 'out')}
                >
                  {DIRECTIONS.map((item) => (
                    <option key={item.value} value={item.value}>
                      {item.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="filter-field">
                <span className="field__label">字节</span>
                <select value={bytesGt} onChange={(event) => setBytesGt(event.target.value)}>
                  {BYTES_FILTERS.map((item) => (
                    <option key={item.value} value={item.value}>
                      {item.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="filter-field filter-field--grow">
                <span className="field__label">排除 IP</span>
                <input
                  value={excludeRaw}
                  onChange={(event) => setExcludeRaw(event.target.value)}
                  placeholder="源 / 宿命中即排除，逗号分隔"
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>
            </div>

            {hasActiveFilters ? (
              <div className="filter-summary">
                <span className="filter-summary__label">已筛选</span>
                <span className="filter-summary__items">{activeFilters.join(' · ')}</span>
                <button
                  type="button"
                  className="button button--ghost button--sm"
                  onClick={clearFilters}
                >
                  清除筛选
                </button>
              </div>
            ) : null}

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
                title={
                  hostId
                    ? `查询成功，但「${selectedHostName}」在这个窗口没有流记录`
                    : '查询成功，但这个窗口没有流记录'
                }
                hint={
                  excluded.length > 0
                    ? `可能都命中了排除条件（${excluded.join('、')}），清空输入框即可恢复。`
                    : `${hostId ? `「${selectedHostName}」在这个窗口没有记录。` : ''}${planeEmptyHint(plane)}读取失败会单独显示红色错误条。`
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
                        <th>网卡 · 平面</th>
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
                          key={`${row.plane}-${row.host_id}-${row.ifname}-${row.srcaddr}-${row.srcport}-${row.dstaddr}-${row.dstport}-${row.window_start}-${index}`}
                          {...rowProps(row, rowLabel(row))}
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
                            <div className="table__meta">
                              <Badge tone={row.plane === 'full' ? 'amber' : 'gray'}>
                                {planeLabel(row.plane)}
                              </Badge>
                            </div>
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
      <CopyToast state={copyState} label={copyLabel} />
    </PageShell>
  )
}
