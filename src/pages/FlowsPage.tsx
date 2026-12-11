import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ApiError,
  listFlowPeers,
  listFlows,
  type FlowPeerRow,
  type FlowRow,
} from '../api'
import { Badge, Block, Card, CopyToast, Empty, ErrorBanner, PageShell } from '../components/ui'
import { useCopyRow } from '../copy'
import {
  PLANE_OPTIONS,
  peerPlane,
  planeCaption,
  planeEmptyHint,
  planeLabel,
  type FlowPlaneFilter,
} from '../flowPlanes'
import { formatBytes, formatDateTime } from '../format'

/** 一页多少行：证据读口默认 500，这里取小一点，翻页按钮才有意义。 */
const PAGE_SIZE = 100

const WINDOWS = [
  { id: '15m', label: '最近 15 分钟', seconds: 900 },
  { id: '1h', label: '最近 1 小时', seconds: 3_600 },
  { id: '6h', label: '最近 6 小时', seconds: 21_600 },
  { id: '24h', label: '最近 24 小时', seconds: 86_400 },
  { id: '7d', label: '最近 7 天', seconds: 604_800 },
] as const

type WindowId = (typeof WINDOWS)[number]['id']

const PROTOCOLS: { value: string; label: string }[] = [
  { value: '', label: '全部协议' },
  { value: '6', label: 'TCP' },
  { value: '17', label: 'UDP' },
  { value: '1', label: 'ICMP' },
  { value: '58', label: 'ICMPv6' },
]

/** 字节下限（严格大于）：现场排查时常先滤掉握手 / 心跳这类小包窗口。 */
const BYTES_FILTERS: { value: string; label: string }[] = [
  { value: '', label: '全部大小' },
  { value: '256', label: '> 256 B' },
  { value: '1024', label: '> 1024 B' },
]

const PROTOCOL_LABELS: Record<string, string> = {
  '1': 'ICMP',
  '6': 'TCP',
  '17': 'UDP',
  '58': 'ICMPv6',
}

function errorText(err: unknown): string {
  return err instanceof ApiError ? `${err.message}（${err.code}）` : String(err)
}

function windowSeconds(id: WindowId): number {
  return WINDOWS.find((item) => item.id === id)?.seconds ?? 3_600
}

/** 一次查询的实际时间窗：点「查询」时定下，翻页沿用同一个窗（否则页码会漂）。 */
interface Range {
  since: string
  until: string
}

function rangeFor(id: WindowId): Range {
  const until = new Date()
  const since = new Date(until.getTime() - windowSeconds(id) * 1_000)
  return { since: since.toISOString(), until: until.toISOString() }
}

/** 界面上的筛选条件；翻页时必须原样复用，所以它跟着时间窗一起锁进 `applied`。 */
interface FlowFilters {
  hostId?: string
  /** 观测面：缺省由服务端决定（`internet`）。`all` 仅列表可用。 */
  plane?: FlowPlaneFilter
  peer?: string
  direction?: '' | 'in' | 'out'
  protocol?: string
  /** 字节下限（严格大于）；`undefined` = 不过滤。 */
  bytesGt?: number
}

interface AppliedQuery extends Range, FlowFilters {}

function endpoint(address: string, port: string): string {
  // `"0"` 是采集侧的哨兵值：ICMP / ICMPv6 没有端口，分片或扩展头也可能取不到。
  // 不能显示成 `:0` —— 那是「端口未知」，不是真的 0 号端口。
  return port && port !== '0' ? `${address}:${port}` : address
}

function isIcmp(protocol: string): boolean {
  return protocol === '1' || protocol === '58'
}

/** 复制提示里用「主机 · 源 → 宿」指代这一行，比列一堆字段好认。 */
function flowRowLabel(row: FlowRow): string {
  return `${row.host_id} · ${endpoint(row.srcaddr, row.srcport)} → ${endpoint(row.dstaddr, row.dstport)}`
}

/**
 * 主机流记录：一眼看「这台机器最近在跟谁说话」，以及「谁连过这个 IP」。
 *
 * 两个视图放同一页而不是两个 tab：它们是同一个数据集的两种切法，
 * 排查时往往先看主机、再按对端反查 —— 分页签会让人来回找。
 *
 * 口径（与数据面一致，页面必须写清楚）：**只采一端是公网的连接**，
 * 内网东西向在聚合前就丢弃。所以「这台机器一条记录都没有」常常是正常的。
 */
export function FlowsPage() {
  // 按主机看流量
  const [plane, setPlane] = useState<FlowPlaneFilter>('internet')
  const [hostId, setHostId] = useState('')
  const [peer, setPeer] = useState('')
  const [direction, setDirection] = useState<'' | 'in' | 'out'>('')
  const [protocol, setProtocol] = useState('')
  const [bytesGt, setBytesGt] = useState('')
  const [windowId, setWindowId] = useState<WindowId>('1h')
  const [applied, setApplied] = useState<AppliedQuery | null>(null)
  const [rows, setRows] = useState<FlowRow[] | null>(null)
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // 按对端反查
  const [addr, setAddr] = useState('')
  const [peerPlaneFilter, setPeerPlaneFilter] = useState<FlowPlaneFilter>('internet')
  const [peerWindow, setPeerWindow] = useState<WindowId>('24h')
  const [peerHosts, setPeerHosts] = useState<FlowPeerRow[] | null>(null)
  const [peerLoading, setPeerLoading] = useState(false)
  const [peerError, setPeerError] = useState<string | null>(null)
  // 点行复制整行 JSON（两张表共用一套提示）。
  const { state: copyState, label: copyLabel, rowProps } = useCopyRow()
  // 并发保护：手动查询「加载更多」可能交叠，晚到的旧响应不能覆盖 / 拼接错位。
  const requestSeq = useRef(0)

  const fetchPage = useCallback(
    async (query: AppliedQuery, cursor: string | null, reset: boolean) => {
      const seq = ++requestSeq.current
      setLoading(true)
      setError(null)
      try {
        const page = await listFlows({
          plane: query.plane,
          hostId: query.hostId,
          peer: query.peer,
          direction: query.direction,
          protocol: query.protocol,
          bytesGt: query.bytesGt,
          since: query.since,
          until: query.until,
          limit: PAGE_SIZE,
          cursor,
        })
        // 新的查询 / 翻页已经把这一页取代了：旧响应不能拼进新列表。
        if (seq !== requestSeq.current) return
        setRows((previous) => (reset || !previous ? page.rows : [...previous, ...page.rows]))
        setNextCursor(page.next_cursor)
      } catch (err) {
        if (seq !== requestSeq.current) return
        setError(errorText(err))
        if (reset) setRows(null)
      } finally {
        if (seq === requestSeq.current) setLoading(false)
      }
    },
    [],
  )

  const submit = useCallback(() => {
    const query: AppliedQuery = {
      ...rangeFor(windowId),
      plane,
      hostId: hostId.trim() || undefined,
      peer: peer.trim() || undefined,
      direction: direction || undefined,
      protocol: protocol || undefined,
      bytesGt: bytesGt ? Number(bytesGt) : undefined,
    }
    setApplied(query)
    setNextCursor(null)
    void fetchPage(query, null, true)
  }, [bytesGt, direction, fetchPage, hostId, peer, plane, protocol, windowId])

  // 落页先给一屏：默认最近 1 小时、全部主机。空结果本身也是答案（见下面的口径说明）。
  useEffect(() => {
    submit()
    // 只在首次进入时自动查一次；之后由「查询 / 刷新」按钮驱动。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const searchPeers = useCallback(async () => {
    const value = addr.trim()
    if (!value) return
    setPeerLoading(true)
    setPeerError(null)
    try {
      const range = rangeFor(peerWindow)
      const result = await listFlowPeers({
        addr: value,
        // 反查不接受 `all`：两个面在同一个对端上会有逐字相同的窗口。
        plane: peerPlane(peerPlaneFilter),
        since: range.since,
        until: range.until,
      })
      setPeerHosts(result.hosts)
    } catch (err) {
      setPeerError(errorText(err))
      setPeerHosts(null)
    } finally {
      setPeerLoading(false)
    }
  }, [addr, peerPlaneFilter, peerWindow])

  return (
    <PageShell
      title="主机流量"
      summary="端侧五元组窗口记录：按主机看时间线，或按对端 IP 反查；平面可选公网面 / 全流量面。"
      actions={
        <button type="button" className="button button--ghost" onClick={submit} disabled={loading}>
          {loading ? '查询中…' : '刷新'}
        </button>
      }
    >
      <Block wide>
        <div className="stack">
          <Card
            title="按主机看流量"
            subtitle="时间窗在点「查询」时锁定；点任意一行可复制该行 JSON。"
          >
            <form
              className="filter-bar filter-bar--flows"
              onSubmit={(event) => {
                event.preventDefault()
                submit()
              }}
            >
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
              <label className="filter-field filter-field--grow">
                <span className="field__label">主机</span>
                <input
                  value={hostId}
                  onChange={(event) => setHostId(event.target.value)}
                  placeholder="host_id，留空为全部"
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>
              <label className="filter-field filter-field--grow">
                <span className="field__label">对端地址</span>
                <input
                  value={peer}
                  onChange={(event) => setPeer(event.target.value)}
                  placeholder="源 / 宿任一侧命中"
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>
              <label className="filter-field">
                <span className="field__label">方向</span>
                <select
                  value={direction}
                  onChange={(event) => setDirection(event.target.value as '' | 'in' | 'out')}
                >
                  <option value="">全部方向</option>
                  <option value="out">外发（host → 对端）</option>
                  <option value="in">入站（对端 → host）</option>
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
                <span className="field__label">字节</span>
                <select value={bytesGt} onChange={(event) => setBytesGt(event.target.value)}>
                  {BYTES_FILTERS.map((item) => (
                    <option key={item.value} value={item.value}>
                      {item.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="filter-field">
                <span className="field__label">时间窗</span>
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
              <div className="filter-field filter-field--tail">
                <span className="field__label">操作</span>
                <button type="submit" className="button button--primary" disabled={loading}>
                  查询
                </button>
              </div>
            </form>

            {error ? (
              <ErrorBanner>
                {error}
                <span className="muted">
                  {' '}
                  —— 确认 <code className="mono">wist-field-api</code>（BFF）与证据服务都可达。
                </span>
              </ErrorBanner>
            ) : null}

            {rows === null && !error ? (
              <Empty title="还没有查询结果" hint="点「查询」；结果按窗口起点倒序，一页 100 条。" />
            ) : null}

            {rows && rows.length === 0 ? (
              <Empty
                title="查询成功，但窗口内没有流记录"
                hint={`${planeEmptyHint(plane)}读取失败会单独显示红色错误条。`}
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
                        <th>备注</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((row, index) => (
                        <tr
                          key={`${row.plane}-${row.host_id}-${row.ifname}-${row.srcaddr}-${row.srcport}-${row.dstaddr}-${row.dstport}-${row.window_start}-${index}`}
                          {...rowProps(row, flowRowLabel(row))}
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
                          <td>
                            {PROTOCOL_LABELS[row.protocol] ?? row.protocol}
                            {isIcmp(row.protocol) ? (
                              <div className="table__meta">
                                type {row.icmp_type ?? '—'} / code {row.icmp_code ?? '—'}
                              </div>
                            ) : null}
                          </td>
                          <td>
                            <code className="mono">{endpoint(row.srcaddr, row.srcport)}</code>
                          </td>
                          <td>
                            <code className="mono">{endpoint(row.dstaddr, row.dstport)}</code>
                          </td>
                          <td>{row.packets}</td>
                          <td>{formatBytes(row.bytes)}</td>
                          <td>
                            {row.truncated ? <Badge tone="amber">截断</Badge> : null}
                            {row.partial ? <Badge tone="amber">不完整</Badge> : null}
                            {row.partial_reason ? (
                              <span className="muted"> {row.partial_reason}</span>
                            ) : null}
                            {!row.truncated && !row.partial && !row.partial_reason ? (
                              <span className="muted">—</span>
                            ) : null}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="table__meta">
                  共 {rows.length} 条
                  {applied
                    ? ` · ${formatDateTime(applied.since)} → ${formatDateTime(applied.until)}`
                    : ''}
                  {nextCursor ? ' · 还有更多' : ' · 已到末尾'}
                </div>
                {nextCursor ? (
                  <button
                    type="button"
                    className="button button--ghost button--sm"
                    disabled={loading}
                    onClick={() => {
                      if (applied) void fetchPage(applied, nextCursor, false)
                    }}
                  >
                    {loading ? '加载中…' : '加载更多'}
                  </button>
                ) : null}
              </>
            ) : null}
          </Card>

          <Card
            title="谁连过这个地址"
            subtitle="按对端 IP 反查：入站看对方是源、出站看对方是宿，两侧分别汇总。"
          >
            <form
              className="filter-bar filter-bar--flows"
              onSubmit={(event) => {
                event.preventDefault()
                void searchPeers()
              }}
            >
              <label className="filter-field filter-field--grow">
                <span className="field__label">对端地址</span>
                <input
                  value={addr}
                  onChange={(event) => setAddr(event.target.value)}
                  placeholder="例如 203.0.113.10"
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>
              <label className="filter-field">
                <span className="field__label">时间窗</span>
                <select
                  value={peerWindow}
                  onChange={(event) => setPeerWindow(event.target.value as WindowId)}
                >
                  {WINDOWS.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="filter-field">
                <span className="field__label">平面</span>
                <select
                  value={peerPlaneFilter}
                  onChange={(event) => setPeerPlaneFilter(event.target.value as FlowPlaneFilter)}
                >
                  {PLANE_OPTIONS.filter((item) => item.value !== 'all').map((item) => (
                    <option key={item.value} value={item.value}>
                      {item.label}
                    </option>
                  ))}
                </select>
              </label>
              <div className="filter-field filter-field--tail">
                <span className="field__label">操作</span>
                <button
                  type="submit"
                  className="button button--primary"
                  disabled={peerLoading || addr.trim() === ''}
                >
                  {peerLoading ? '查询中…' : '反查'}
                </button>
              </div>
            </form>

            {peerError ? <ErrorBanner>{peerError}</ErrorBanner> : null}

            {peerHosts === null && !peerError ? (
              <Empty title="填一个对端 IP 再反查" hint="结果按字节总和倒序，一页最多 200 台主机。" />
            ) : null}

            {peerHosts && peerHosts.length === 0 ? (
              <Empty
                title="没有主机与这个地址通过流量"
                hint={`${planeCaption(peerPlane(peerPlaneFilter))}可能确实没连接，也可能被采集口径过滤掉了。`}
              />
            ) : null}

            {peerHosts && peerHosts.length > 0 ? (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>主机</th>
                      <th>入站条数</th>
                      <th>入站字节</th>
                      <th>出站条数</th>
                      <th>出站字节</th>
                    </tr>
                  </thead>
                  <tbody>
                    {peerHosts.map((row) => (
                      <tr key={row.host_id} {...rowProps(row, row.host_name ?? row.host_id)}>
                        <td>
                          <strong>{row.host_name ?? row.host_id}</strong>
                          {row.host_name ? (
                            <div className="table__meta">
                              <code className="mono">{row.host_id}</code>
                            </div>
                          ) : null}
                        </td>
                        <td>{row.flows_in}</td>
                        <td>{formatBytes(row.bytes_in)}</td>
                        <td>{row.flows_out}</td>
                        <td>{formatBytes(row.bytes_out)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </Card>
        </div>
      </Block>
      <CopyToast state={copyState} label={copyLabel} />
    </PageShell>
  )
}
