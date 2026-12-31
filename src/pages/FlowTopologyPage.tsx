import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import type { HostProcessTopologyGraph } from '@dayu-sec/wist-atlas-graph'
import {
  ApiError,
  getFlowAggregate,
  getNetworkDomainTopology,
  getNetworkDomains,
  listFlowPeers,
  listFlows,
  type FlowAggregatePage,
  type FlowEdgeRow,
  type FlowPeerRow,
  type FlowRow,
  type NetworkDomainItem,
} from '../api'
import { AtlasOverlayCanvas, HostFlowCanvas } from '../components/FlowTopologyCanvas'
import {
  Badge,
  Block,
  Card,
  CopyToast,
  Empty,
  ErrorBanner,
  InfoBanner,
  PageShell,
} from '../components/ui'
import { useCopyFeedback } from '../copy'
import { parseExclude } from '../flowFilters'
import { buildFlowTopologyExportData, pageDataExportJson } from '../pageExport'
import { planeEmptyHint, peerPlane } from '../flowPlanes'
import {
  DEFAULT_TOPOLOGY_FILTERS,
  MIN_BYTES_PRESETS,
  TOPOLOGY_WINDOWS,
  buildHostFlowGraph,
  buildTopologyOverlay,
  edgeDetailQuery,
  fillTimeline,
  filtersToAggregateQuery,
  isCompleteIP,
  isValidPortText,
  layoutHostFlowGraph,
  layoutTopologyOverlay,
  parseTopologyFilters,
  portLabel,
  protocolLabel,
  rangeForWindow,
  topPeers,
  topPorts,
  writeTopologyFilters,
  type HostFlowEdge,
  type TimelineBucket,
  type TopologyOverlayEdge,
  type TopologyFilters,
} from '../flowTopology'
import { formatBytes, formatDateTime } from '../format'
import { allViewDomains } from '../netTopologyGraph'
import { NETWORK_LAYERS, type NetworkLayer } from '../networkLayer'

const PROTOCOLS: { value: string; label: string }[] = [
  { value: '', label: '全部协议' },
  { value: '6', label: 'TCP' },
  { value: '17', label: 'UDP' },
  { value: '1', label: 'ICMP' },
  { value: '58', label: 'ICMPv6' },
]

const WINDOW_SHORT_LABELS: Record<string, string> = {
  '15m': '15 分钟',
  '1h': '1 小时',
  '6h': '6 小时',
  '24h': '24 小时',
  '7d': '7 天',
}

function errorText(err: unknown): string {
  return err instanceof ApiError ? `${err.message}（${err.code}）` : String(err)
}

/** 收在「更多选项」里的字段中有几项生效（无则 0）。 */
function advancedFilterCount(filters: TopologyFilters): number {
  let count = 0
  if (filters.hostId.trim()) count += 1
  const peer = filters.peer.trim()
  if (peer && isCompleteIP(peer)) count += 1
  const port = filters.port.trim()
  if (port && isValidPortText(port)) count += 1
  if (filters.protocol) count += 1
  if (parseExclude(filters.exclude).length > 0) count += 1
  if (filters.view === 'host') {
    if (filters.collapse24) count += 1
  } else {
    if (filters.layer !== 'physical') count += 1
    if (filters.showAllHosts) count += 1
  }
  return count
}

function endpoint(address: string, port: string): string {
  return port && port !== '0' ? `${address}:${port}` : address
}

function TimelineChart({ buckets }: { buckets: TimelineBucket[] }) {
  if (buckets.length === 0) {
    return <Empty title="这个时间窗里没有可画的时间桶" hint="换一个时间窗或确认数据面已经投递流记录。" />
  }
  const width = 760
  const height = 150
  const left = 12
  const right = 12
  const top = 14
  const bottom = 26
  const chartWidth = width - left - right
  const chartHeight = height - top - bottom
  const maxBytes = Math.max(1, ...buckets.map((bucket) => bucket.bytesOut + bucket.bytesIn))
  const slot = chartWidth / buckets.length
  const barWidth = Math.max(1, Math.min(14, slot * 0.36))
  const yScale = (bytes: number) => (bytes / maxBytes) * chartHeight

  return (
    <div className="flow-topology-canvas flow-topology-canvas--timeline">
      <svg
        className="flow-topology-svg"
        viewBox={`0 0 ${width} ${height}`}
        width={width}
        height={height}
        role="img"
        aria-label="主机流量时间线"
      >
        <line
          className="flow-timeline__axis"
          x1={left}
          y1={top + chartHeight}
          x2={left + chartWidth}
          y2={top + chartHeight}
        />
        {buckets.map((bucket, index) => {
          const x = left + index * slot + slot / 2
          const outHeight = yScale(bucket.bytesOut)
          const inHeight = yScale(bucket.bytesIn)
          return (
            <g key={bucket.start}>
              <title>
                {`${formatDateTime(bucket.start)}\nout ${formatBytes(bucket.bytesOut)} · in ${formatBytes(bucket.bytesIn)}\n${bucket.packetsOut + bucket.packetsIn} 包 · ${bucket.windows} 窗口 · ${bucket.peers} 个对端`}
              </title>
              <rect
                className="flow-timeline__bar flow-timeline__bar--out"
                x={x - barWidth}
                y={top + chartHeight - outHeight}
                width={barWidth}
                height={Math.max(0, outHeight)}
              />
              <rect
                className="flow-timeline__bar flow-timeline__bar--in"
                x={x}
                y={top + chartHeight - inHeight}
                width={barWidth}
                height={Math.max(0, inHeight)}
              />
            </g>
          )
        })}
        <text className="flow-timeline__label" x={left} y={height - 8}>
          {formatDateTime(buckets[0].start)}
        </text>
        <text className="flow-timeline__label" x={width - right} y={height - 8} textAnchor="end">
          {formatDateTime(buckets[buckets.length - 1].start)}
        </text>
      </svg>
    </div>
  )
}

function EdgeDetailPanel({
  label,
  rawEdges,
  detailEdge,
  detailRows,
  detailLoading,
  detailError,
  onPickEdge,
  onClose,
}: {
  label: string
  rawEdges: FlowEdgeRow[]
  detailEdge: FlowEdgeRow | null
  detailRows: FlowRow[] | null
  detailLoading: boolean
  detailError: string | null
  onPickEdge: (edge: FlowEdgeRow) => void
  onClose: () => void
}) {
  return (
    <div className="flow-detail-panel">
      <div className="flow-detail-panel__header">
        <strong>{label}</strong>
        <button type="button" className="button button--ghost button--sm" onClick={onClose}>
          关闭
        </button>
      </div>
      {rawEdges.length > 1 ? (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>对端</th>
                <th>协议 · 端口</th>
                <th>外发</th>
                <th>入站</th>
                <th>窗口</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rawEdges.slice(0, 100).map((edge, index) => (
                <tr key={`${edge.host_id}-${edge.peer_addr}-${edge.protocol}-${edge.peer_port}-${index}`}>
                  <td>
                    <code className="mono">{edge.peer_addr}</code>
                  </td>
                  <td>
                    {protocolLabel(edge.protocol)} · {portLabel(edge.peer_port)}
                  </td>
                  <td>
                    {formatBytes(edge.bytes_out)} / {edge.packets_out} 包
                  </td>
                  <td>
                    {formatBytes(edge.bytes_in)} / {edge.packets_in} 包
                  </td>
                  <td>
                    {edge.windows_out} / {edge.windows_in}
                  </td>
                  <td>
                    <button
                      type="button"
                      className="button button--ghost button--sm"
                      onClick={() => onPickEdge(edge)}
                    >
                      查看窗口明细
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {rawEdges.length > 100 ? (
            <div className="table__meta">仅列出前 100 条原始边（共 {rawEdges.length} 条）。</div>
          ) : null}
        </div>
      ) : null}
      {detailError ? <ErrorBanner>{detailError}</ErrorBanner> : null}
      {detailLoading ? <div className="muted">正在读取窗口明细…</div> : null}
      {detailEdge && detailRows && detailRows.length === 0 ? (
        <Empty title="这个边对应的窗口内没有明细" hint="可能被时间窗或阈值条件过滤掉了。" />
      ) : null}
      {detailEdge && detailRows && detailRows.length > 0 ? (
        <>
          <div className="table__meta">
            边：{detailEdge.peer_addr} · {protocolLabel(detailEdge.protocol)} · 对端端口{' '}
            {portLabel(detailEdge.peer_port)} · 共 {detailRows.length} 个窗口行（最多 500）
          </div>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>窗口开始</th>
                  <th>网卡</th>
                  <th>方向</th>
                  <th>源</th>
                  <th>目的</th>
                  <th>包</th>
                  <th>字节</th>
                  <th>备注</th>
                </tr>
              </thead>
              <tbody>
                {detailRows.map((row, index) => (
                  <tr key={`${row.ifname}-${row.srcaddr}-${row.srcport}-${row.dstaddr}-${row.dstport}-${row.window_start}-${index}`}>
                    <td>{formatDateTime(row.window_start)}</td>
                    <td>
                      <code className="mono">{row.ifname}</code>
                    </td>
                    <td>
                      <Badge tone={row.direction === 'out' ? 'green' : 'blue'}>
                        {row.direction === 'out' ? '外发' : '入站'}
                      </Badge>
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
                      {!row.truncated && !row.partial ? <span className="muted">—</span> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : null}
    </div>
  )
}

function PeerLookupPanel({
  addr,
  loading,
  error,
  hosts,
  onClose,
}: {
  addr: string
  loading: boolean
  error: string | null
  hosts: FlowPeerRow[] | null
  onClose: () => void
}) {
  return (
    <div className="flow-detail-panel">
      <div className="flow-detail-panel__header">
        <strong>
          对端 <code className="mono">{addr}</code>：与之有流量的主机
        </strong>
        <button type="button" className="button button--ghost button--sm" onClick={onClose}>
          关闭
        </button>
      </div>
      {error ? <ErrorBanner>{error}</ErrorBanner> : null}
      {loading ? <div className="muted">正在反查…</div> : null}
      {hosts && hosts.length === 0 ? (
        <Empty title="这个时间窗里没有主机与该地址有流量" hint="对端反查只按单个平面计算。" />
      ) : null}
      {hosts && hosts.length > 0 ? (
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
              {hosts.map((row) => (
                <tr key={row.host_id}>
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
    </div>
  )
}

/**
 * 主机流量拓扑图：主机 ↔ 对端图（核心）+ atlas 拓扑叠加 + 时间线 / Top-N。
 *
 * 口径：`in` / `out` 是相对被观测网卡的方向，不表示谁主动；`internet` 与 `full`
 * 两个平面不得相加；小流量阈值只隐藏边，数量可见、可一键展开。
 */
export function FlowTopologyPage({
  query,
  onQuery,
}: {
  query: URLSearchParams
  onQuery: (params: URLSearchParams) => void
}) {
  const queryKey = query.toString()
  const applied = useMemo(() => parseTopologyFilters(new URLSearchParams(queryKey)), [queryKey])
  const [draft, setDraft] = useState<TopologyFilters>(applied)
  const [formError, setFormError] = useState<string | null>(null)
  const [moreOpen, setMoreOpen] = useState(() => advancedFilterCount(applied) > 0)

  useEffect(() => {
    setDraft(applied)
    if (advancedFilterCount(applied) > 0) setMoreOpen(true)
  }, [queryKey])

  const [result, setResult] = useState<FlowAggregatePage | null>(null)
  const [range, setRange] = useState<{ since: string; until: string; bucketSeconds: number } | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const requestSeq = useRef(0)

  const loadAggregate = useCallback((filters: TopologyFilters) => {
    const seq = ++requestSeq.current
    const aggregateQuery = filtersToAggregateQuery(filters, new Date())
    setLoading(true)
    setError(null)
    void getFlowAggregate(aggregateQuery)
      .then((page) => {
        if (seq !== requestSeq.current) return
        setResult(page)
        setRange({
          since: aggregateQuery.since ?? rangeForWindow(filters.windowId).since,
          until: aggregateQuery.until ?? rangeForWindow(filters.windowId).until,
          bucketSeconds: aggregateQuery.bucketSeconds ?? 300,
        })
      })
      .catch((err) => {
        if (seq !== requestSeq.current) return
        setError(errorText(err))
        setResult(null)
        setRange(null)
      })
      .finally(() => {
        if (seq === requestSeq.current) setLoading(false)
      })
  }, [])

  useEffect(() => {
    loadAggregate(applied)
  }, [queryKey, applied, loadAggregate])

  const applyFilters = useCallback(
    (next: TopologyFilters) => {
      setDraft(next)
      const params = writeTopologyFilters(next)
      if (params.toString() === queryKey) {
        // 条件没变也重查一次（相当于刷新结果）。
        loadAggregate(next)
      } else {
        onQuery(params)
      }
    },
    [onQuery, queryKey, loadAggregate],
  )

  // atlas 拓扑（视图二才拉）：与网络资产页一致，只拉有主机的域并去掉 Default-VPC。
  const [atlasDomains, setAtlasDomains] = useState<NetworkDomainItem[] | null>(null)
  const [atlasGraphs, setAtlasGraphs] = useState<HostProcessTopologyGraph[] | null>(null)
  const [atlasLoading, setAtlasLoading] = useState(false)
  const [atlasError, setAtlasError] = useState<string | null>(null)
  const atlasSeq = useRef(0)

  // 切换网络层时清掉旧层图，避免「旧图 + 新层」混着看。
  useEffect(() => {
    setAtlasDomains(null)
    setAtlasGraphs(null)
  }, [applied.layer])

  useEffect(() => {
    if (applied.view !== 'atlas') return
    const seq = ++atlasSeq.current
    setAtlasLoading(true)
    setAtlasError(null)
    void (async () => {
      try {
        const domains = await getNetworkDomains(applied.layer)
        const targets = allViewDomains(domains)
        const graphs = await Promise.all(
          targets.map((domain) => getNetworkDomainTopology(domain.id, applied.layer)),
        )
        if (seq !== atlasSeq.current) return
        setAtlasDomains(domains)
        setAtlasGraphs(graphs)
      } catch (err) {
        if (seq !== atlasSeq.current) return
        setAtlasError(errorText(err))
        setAtlasDomains(null)
        setAtlasGraphs(null)
      } finally {
        if (seq === atlasSeq.current) setAtlasLoading(false)
      }
    })()
  }, [applied.view, applied.layer])

  // 选中的边 / 边明细 / 对端反查。
  const [edgePanel, setEdgePanel] = useState<{
    label: string
    rawEdges: FlowEdgeRow[]
  } | null>(null)
  const [detailEdge, setDetailEdge] = useState<FlowEdgeRow | null>(null)
  const [detailRows, setDetailRows] = useState<FlowRow[] | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState<string | null>(null)
  const detailSeq = useRef(0)
  const [peerLookup, setPeerLookup] = useState<{
    addr: string
    loading: boolean
    error: string | null
    hosts: FlowPeerRow[] | null
  } | null>(null)
  const peerSeq = useRef(0)

  const clearPanels = useCallback(() => {
    setEdgePanel(null)
    setDetailEdge(null)
    setDetailRows(null)
    setDetailError(null)
    setDetailLoading(false)
    setPeerLookup(null)
  }, [])
  useEffect(() => {
    clearPanels()
  }, [queryKey, clearPanels])

  const currentRange = useCallback(() => {
    return range ?? rangeForWindow(applied.windowId)
  }, [applied.windowId, range])

  const loadEdgeDetail = useCallback(
    (edge: FlowEdgeRow) => {
      const seq = ++detailSeq.current
      const { since, until } = currentRange()
      setDetailEdge(edge)
      setDetailRows(null)
      setDetailError(null)
      setDetailLoading(true)
      void listFlows(
        edgeDetailQuery(
          edge,
          since,
          until,
          {
            plane: applied.plane,
            direction: applied.direction,
            port: applied.port,
            exclude: applied.exclude,
          },
          500,
        ),
      )
        .then((page) => {
          if (seq !== detailSeq.current) return
          setDetailRows(page.rows)
        })
        .catch((err) => {
          if (seq !== detailSeq.current) return
          setDetailError(errorText(err))
        })
        .finally(() => {
          if (seq === detailSeq.current) setDetailLoading(false)
        })
    },
    [applied.plane, applied.direction, applied.port, applied.exclude, currentRange],
  )

  const pickEdgeGroup = useCallback(
    (label: string, rawEdges: FlowEdgeRow[]) => {
      setEdgePanel({ label, rawEdges })
      if (rawEdges.length === 1) {
        loadEdgeDetail(rawEdges[0])
      } else {
        setDetailEdge(null)
        setDetailRows(null)
        setDetailError(null)
        setDetailLoading(false)
      }
    },
    [loadEdgeDetail],
  )

  const selectHostEdge = useCallback(
    (edge: HostFlowEdge) => {
      const detail =
        edge.rawEdges.length > 1
          ? `${edge.hostId} ↔ ${edge.peerKey}（${edge.rawEdges.length} 个协议/端口明细）`
          : `${edge.hostId} ↔ ${edge.peerKey} · ${protocolLabel(edge.protocol)} · 端口 ${portLabel(edge.peerPort)}`
      pickEdgeGroup(detail, edge.rawEdges)
    },
    [pickEdgeGroup],
  )

  const selectOverlayEdge = useCallback(
    (edge: TopologyOverlayEdge) => {
      pickEdgeGroup(`${edge.source} ↔ ${edge.target}`, edge.rawEdges)
    },
    [pickEdgeGroup],
  )

  const lookupPeer = useCallback(
    (addr: string) => {
      if (!isCompleteIP(addr)) return
      const seq = ++peerSeq.current
      const { since, until } = currentRange()
      setPeerLookup({ addr, loading: true, error: null, hosts: null })
      void listFlowPeers({
        addr,
        plane: peerPlane(applied.plane),
        since,
        until,
      })
        .then((response) => {
          if (seq !== peerSeq.current) return
          setPeerLookup({ addr, loading: false, error: null, hosts: response.hosts })
        })
        .catch((err) => {
          if (seq !== peerSeq.current) return
          setPeerLookup({ addr, loading: false, error: errorText(err), hosts: null })
        })
    },
    [applied.plane, currentRange],
  )

  const hostGraph = useMemo(
    () => buildHostFlowGraph(result?.edges ?? [], { collapse24: applied.collapse24 }),
    [result, applied.collapse24],
  )
  const hostLayout = useMemo(() => layoutHostFlowGraph(hostGraph), [hostGraph])
  const selectedHostEdgeId = useMemo(() => {
    if (!edgePanel || edgePanel.rawEdges.length === 0) return null
    return findHostEdgeId(hostGraph.edges, edgePanel.rawEdges[0])
  }, [edgePanel, hostGraph])

  const overlay = useMemo(() => {
    if (applied.view !== 'atlas' || atlasGraphs === null) return null
    return buildTopologyOverlay({
      domains: atlasDomains ?? [],
      graphs: atlasGraphs,
      edges: result?.edges ?? [],
      plane: applied.plane,
      onlyTrafficHosts: !applied.showAllHosts,
    })
  }, [applied.view, applied.plane, applied.showAllHosts, atlasDomains, atlasGraphs, result])
  const overlayLayout = useMemo(
    () => (overlay ? layoutTopologyOverlay(overlay) : null),
    [overlay],
  )
  const selectedOverlayEdgeId = useMemo(() => {
    if (!edgePanel || edgePanel.rawEdges.length === 0) return null
    const raw = edgePanel.rawEdges[0]
    return overlay?.edges.find((edge) => edge.rawEdges.includes(raw))?.id ?? null
  }, [edgePanel, overlay])

  const timeline = useMemo(() => {
    if (!result || !range) return []
    return fillTimeline(result.buckets, range.since, range.until, range.bucketSeconds)
  }, [result, range])
  const peersTop = useMemo(() => topPeers(result?.edges ?? [], 10), [result])
  const portsTop = useMemo(() => topPorts(result?.edges ?? [], 10), [result])

  // 「复制数据 JSON」：把当前筛选条件、时间窗、聚合结果、当前视图派生的图、
  // 排行与选中边明细一起复制给 AI 分析，不重新拉接口、不裁剪字段。
  const { state: copyState, label: copyLabel, copy: copyPage } = useCopyFeedback()
  const hasPageData = result !== null
  const copyPageData = () => {
    const data = buildFlowTopologyExportData({
      filters: applied,
      range,
      result,
      atlasDomains,
      atlasGraphs,
      hostGraph: result ? hostGraph : null,
      overlay,
      timeline,
      peersTop,
      portsTop,
      selectedEdge: edgePanel
        ? { label: edgePanel.label, rawEdges: edgePanel.rawEdges }
        : null,
      detailEdge,
      detailRows,
      peerLookup,
    })
    copyPage(pageDataExportJson('flow-topology', data, new Date().toISOString()), '流量拓扑')
  }

  const patchDraft = (partial: Partial<TopologyFilters>) => {
    setDraft((previous) => ({ ...previous, ...partial }))
  }

  const submit = (event: FormEvent) => {
    event.preventDefault()
    const peer = draft.peer.trim()
    if (peer && !isCompleteIP(peer)) {
      setFormError('对端地址需要是完整的 IPv4 / IPv6 地址（输入过程中的半截地址不会发送）。')
      setMoreOpen(true)
      return
    }
    const port = draft.port.trim()
    if (port && !isValidPortText(port)) {
      setFormError('端口需要是 0–65535 的整数。')
      setMoreOpen(true)
      return
    }
    setFormError(null)
    applyFilters({
      ...draft,
      hostId: draft.hostId.trim(),
      peer,
      port,
    })
  }

  const expandSmallFlows = () => {
    applyFilters({ ...applied, minBytes: 0 })
  }

  const resetFilters = () => {
    setFormError(null)
    setMoreOpen(false)
    // 重置筛选条件，但保留当前视图，避免点了重置被跳回另一张图。
    applyFilters({ ...DEFAULT_TOPOLOGY_FILTERS, view: applied.view })
  }

  const edges = result?.edges ?? []
  const edgeCount = result?.edges.length ?? 0
  const visibleTotal = result ? Math.max(0, result.total_edges - result.hidden_edges) : 0

  return (
    <PageShell
      title="流量拓扑"
      actions={
        <button
          type="button"
          className="button button--ghost button--sm"
          onClick={copyPageData}
          disabled={!hasPageData}
          title={
            hasPageData
              ? '复制当前页面已加载的流量拓扑数据 JSON，便于 AI 分析'
              : '数据加载完成后可复制 JSON'
          }
        >
          {copyState === 'ok' ? '已复制 JSON' : '复制数据 JSON'}
        </button>
      }
    >
      <Block wide>
        <div className="stack">
          <Card title="筛选与口径">
            <form className="flow-filter" onSubmit={submit}>
              <div className="flow-filter__toolbar">
                <div className="flow-filter__group">
                  <span className="flow-filter__label">视图</span>
                  <div className="segmented" role="group" aria-label="视图">
                    <button
                      type="button"
                      className="segmented__btn"
                      aria-pressed={draft.view === 'host'}
                      onClick={() => patchDraft({ view: 'host' })}
                    >
                      主机 ↔ 对端图
                    </button>
                    <button
                      type="button"
                      className="segmented__btn"
                      aria-pressed={draft.view === 'atlas'}
                      onClick={() => patchDraft({ view: 'atlas' })}
                    >
                      atlas 拓扑叠加
                    </button>
                  </div>
                </div>
                <div className="flow-filter__group">
                  <span className="flow-filter__label">平面</span>
                  <div className="segmented" role="group" aria-label="平面">
                    <button
                      type="button"
                      className="segmented__btn"
                      aria-pressed={draft.plane === 'internet'}
                      onClick={() => patchDraft({ plane: 'internet' })}
                    >
                      公网面
                    </button>
                    <button
                      type="button"
                      className="segmented__btn"
                      aria-pressed={draft.plane === 'full'}
                      onClick={() => patchDraft({ plane: 'full' })}
                    >
                      全流量面
                    </button>
                  </div>
                </div>
                <div className="flow-filter__group">
                  <span className="flow-filter__label">时间窗</span>
                  <div className="segmented" role="group" aria-label="时间窗">
                    {TOPOLOGY_WINDOWS.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        className="segmented__btn"
                        aria-pressed={draft.windowId === item.id}
                        title={item.label}
                        onClick={() => patchDraft({ windowId: item.id })}
                      >
                        {WINDOW_SHORT_LABELS[item.id] ?? item.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="flow-filter__actions">
                  <button
                    type="button"
                    className="button button--ghost button--sm"
                    aria-expanded={moreOpen}
                    onClick={() => setMoreOpen((open) => !open)}
                  >
                    更多选项{advancedFilterCount(draft) > 0 ? `（${advancedFilterCount(draft)}）` : ''}{' '}
                    {moreOpen ? '▴' : '▾'}
                  </button>
                  <button type="button" className="button button--ghost" onClick={resetFilters}>
                    重置
                  </button>
                  <button type="submit" className="button button--primary" disabled={loading}>
                    {loading ? '查询中…' : '查询'}
                  </button>
                </div>
              </div>

              <div className="flow-filter__quick">
                <div className="flow-filter__group">
                  <span className="flow-filter__label">方向</span>
                  <div className="segmented" role="group" aria-label="方向">
                    <button
                      type="button"
                      className="segmented__btn"
                      aria-pressed={draft.direction === ''}
                      onClick={() => patchDraft({ direction: '' })}
                    >
                      全部
                    </button>
                    <button
                      type="button"
                      className="segmented__btn"
                      aria-pressed={draft.direction === 'out'}
                      title="外发（host → 对端）"
                      onClick={() => patchDraft({ direction: 'out' })}
                    >
                      外发
                    </button>
                    <button
                      type="button"
                      className="segmented__btn"
                      aria-pressed={draft.direction === 'in'}
                      title="入站（对端 → host）"
                      onClick={() => patchDraft({ direction: 'in' })}
                    >
                      入站
                    </button>
                  </div>
                </div>

                <div className="flow-filter__group flow-filter__group--wrap">
                  <span className="flow-filter__label">最小流量阈值</span>
                  <div className="threshold-control">
                    <div className="segmented" role="group" aria-label="最小流量阈值">
                      {MIN_BYTES_PRESETS.map((item) => (
                        <button
                          key={item.value}
                          type="button"
                          className="segmented__btn"
                          aria-pressed={draft.minBytes === item.value}
                          onClick={() => patchDraft({ minBytes: item.value })}
                        >
                          {item.value === 0 ? '全部' : item.label}
                        </button>
                      ))}
                    </div>
                    <label className="threshold-control__custom">
                      <input
                        type="number"
                        min={0}
                        step={1024}
                        value={draft.minBytes}
                        onChange={(event) =>
                          patchDraft({
                            minBytes: Math.max(0, Math.floor(Number(event.target.value) || 0)),
                          })
                        }
                        aria-label="自定义阈值（字节）"
                      />
                      <span className="muted">B</span>
                    </label>
                  </div>
                </div>
              </div>

              {moreOpen ? (
                <div className="flow-filter__grid flow-more">
                  <label className="flow-field flow-field--span3">
                    <span className="flow-field__label">主机</span>
                    <input
                      value={draft.hostId}
                      onChange={(event) => patchDraft({ hostId: event.target.value })}
                      placeholder="host_id，留空为全部"
                      autoComplete="off"
                      spellCheck={false}
                    />
                  </label>
                  <label className="flow-field flow-field--span3">
                    <span className="flow-field__label">对端地址</span>
                    <input
                      value={draft.peer}
                      onChange={(event) => patchDraft({ peer: event.target.value })}
                      placeholder="完整 IP，源 / 宿任一侧命中"
                      autoComplete="off"
                      spellCheck={false}
                    />
                  </label>
                  <label className="flow-field flow-field--span3">
                    <span className="flow-field__label">端口</span>
                    <input
                      value={draft.port}
                      onChange={(event) => patchDraft({ port: event.target.value })}
                      placeholder="本端/对端任一侧"
                      inputMode="numeric"
                      autoComplete="off"
                      spellCheck={false}
                    />
                  </label>
                  <label className="flow-field flow-field--span3">
                    <span className="flow-field__label">协议</span>
                    <select
                      value={draft.protocol}
                      onChange={(event) => patchDraft({ protocol: event.target.value })}
                    >
                      {PROTOCOLS.map((item) => (
                        <option key={item.value} value={item.value}>
                          {item.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="flow-field flow-field--span4">
                    <span className="flow-field__label">排除地址</span>
                    <input
                      value={draft.exclude}
                      onChange={(event) => patchDraft({ exclude: event.target.value })}
                      placeholder="逗号分隔 IP，源或宿命中即排除"
                      autoComplete="off"
                      spellCheck={false}
                    />
                  </label>
                  {draft.view === 'host' ? (
                    <label className="flow-field flow-field--span4">
                      <span className="flow-field__label">对端折叠</span>
                      <select
                        value={draft.collapse24 ? '24' : 'ip'}
                        onChange={(event) => patchDraft({ collapse24: event.target.value === '24' })}
                      >
                        <option value="ip">按单个 IP</option>
                        <option value="24">IPv4 按 /24 前缀</option>
                      </select>
                    </label>
                  ) : (
                    <>
                      <label className="flow-field flow-field--span4">
                        <span className="flow-field__label">网络层</span>
                        <select
                          value={draft.layer}
                          onChange={(event) => patchDraft({ layer: event.target.value as NetworkLayer })}
                        >
                          {NETWORK_LAYERS.map((item) => (
                            <option key={item.id} value={item.id}>
                              {item.label}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="flow-field flow-field--span4">
                        <span className="flow-field__label">atlas 主机</span>
                        <select
                          value={draft.showAllHosts ? 'all' : 'traffic'}
                          onChange={(event) => patchDraft({ showAllHosts: event.target.value === 'all' })}
                        >
                          <option value="traffic">仅显示有流量主机</option>
                          <option value="all">显示全部 atlas 主机</option>
                        </select>
                      </label>
                    </>
                  )}
                </div>
              ) : null}
            </form>

            {formError ? <ErrorBanner>{formError}</ErrorBanner> : null}
          </Card>

          <Card
            title={applied.view === 'host' ? '主机 ↔ 对端流量图' : 'atlas 拓扑叠加'}
            aside={
              result ? (
                <div className="flow-topology-stats">
                  <Badge tone="gray">共 {result.total_edges} 条边</Badge>
                  <Badge tone="blue">展示 {edgeCount} 条</Badge>
                  {result.hidden_edges > 0 ? (
                    <Badge tone="amber">隐藏 {result.hidden_edges} 条</Badge>
                  ) : null}
                  {result.truncated ? <Badge tone="amber">Top-N 截断</Badge> : null}
                </div>
              ) : null
            }
          >
            {error ? (
              <ErrorBanner>
                {error}
                <span className="muted">
                  {' '}
                  —— 确认 <code className="mono">wist-field-api</code>（BFF）与证据服务都可达。
                </span>
              </ErrorBanner>
            ) : null}

            {result && result.hidden_edges > 0 ? (
              <div className="flow-topology-hidden">
                <span>
                  已隐藏 {result.hidden_edges} 条低于阈值（{formatBytes(applied.minBytes)}）的小流量边；
                  它们仍可查，阈值只在查询/展示层过滤。
                </span>
                <button type="button" className="button button--ghost button--sm" onClick={expandSmallFlows}>
                  一键展开
                </button>
              </div>
            ) : null}

            {result && result.truncated ? (
              <InfoBanner tone="warn">
                达到阈值的边超过 Top-N 上限：仅展示按总字节排序的前 {edgeCount} 条，共 {visibleTotal} 条。
                可用主机 / 对端 / 协议缩小范围。
              </InfoBanner>
            ) : null}

            {result && result.total_edges > 0 && edgeCount === 0 ? (
              <Empty
                title="窗口内的边都低于当前阈值"
                hint={`共 ${result.total_edges} 条边，其中 ${result.hidden_edges} 条被隐藏；点「一键展开」查看全部。`}
              />
            ) : null}

            {result && result.total_edges === 0 ? (
              <Empty
                title="查询成功，但窗口内没有流记录"
                hint={`${planeEmptyHint(applied.plane)}读取失败会单独显示红色错误条。`}
              />
            ) : null}

            {!result && !error ? (
              <Empty
                title={loading ? '正在查询…' : '还没有查询结果'}
                hint={loading ? undefined : '点「查询」；过滤条件会同步到 URL。'}
              />
            ) : null}

            {applied.view === 'host' && result && edgeCount > 0 ? (
              <>
                <HostFlowCanvas
                  layout={hostLayout}
                  selectedEdgeId={selectedHostEdgeId}
                  onSelectEdge={selectHostEdge}
                  onSelectPeer={(node) => {
                    if (node.peerKey) lookupPeer(node.peerKey)
                  }}
                />
              </>
            ) : null}

            {applied.view === 'atlas' ? (
              <>
                {atlasError ? (
                  <ErrorBanner>
                    atlas 拓扑读取失败：{atlasError}
                    <span className="muted"> （流量数据仍可切回「主机 ↔ 对端图」查看。）</span>
                  </ErrorBanner>
                ) : null}
                {atlasLoading && atlasGraphs === null ? (
                  <Empty title="正在读取 atlas 拓扑…" hint="按网络层拉取网域与主机容器。" />
                ) : null}
                {overlay && overlayLayout && result && edgeCount > 0 ? (
                  <>
                    <AtlasOverlayCanvas
                      layout={overlayLayout}
                      selectedEdgeId={selectedOverlayEdgeId}
                      onSelectEdge={selectOverlayEdge}
                      onSelectHost={(node) => {
                        if (node.hostId) applyFilters({ ...applied, hostId: node.hostId })
                      }}
                    />
                    <div className="table__meta">
                      图例：外层框为网域，内层为网段；右侧列放 Internet / 未匹配对端 / EIP；底部放未归属主机。
                      跨网段 / 跨网域边高亮；点击网内主机可只看该主机流量，点击边可查看底层边与窗口明细
                      （悬停可看该边的 out / in 流量）。
                      {applied.plane === 'internet'
                        ? ' 公网面只按 EIP 匹配，不画内部东西向边。'
                        : ''}
                    </div>
                  </>
                ) : null}
              </>
            ) : null}

            {edgePanel ? (
              <EdgeDetailPanel
                label={edgePanel.label}
                rawEdges={edgePanel.rawEdges}
                detailEdge={detailEdge}
                detailRows={detailRows}
                detailLoading={detailLoading}
                detailError={detailError}
                onPickEdge={loadEdgeDetail}
                onClose={clearPanels}
              />
            ) : null}

            {peerLookup ? (
              <PeerLookupPanel
                addr={peerLookup.addr}
                loading={peerLookup.loading}
                error={peerLookup.error}
                hosts={peerLookup.hosts}
                onClose={() => {
                  peerSeq.current += 1
                  setPeerLookup(null)
                }}
              />
            ) : null}
          </Card>

          {result && edgeCount > 0 ? (
            <Card
              title="时间线"
              subtitle={`按 ${range?.bucketSeconds ?? 300} 秒分桶：外发 / 入站字节（相对网卡方向）。悬停柱子看包数、窗口数与对端数。`}
            >
              <TimelineChart buckets={timeline} />
              <div className="table__meta">
                时间桶数 {timeline.length} · 峰值{' '}
                {formatBytes(Math.max(0, ...timeline.map((bucket) => bucket.bytesIn + bucket.bytesOut)))}
                （外发 + 入站分别计，不跨平面）
              </div>
            </Card>
          ) : null}

          {result && edgeCount > 0 ? (
            <Card
              title="Top-N 对端 / 端口"
              subtitle="基于当前返回的 Top-N 边排行（按总字节 in + out）；点击行可把该条件带回筛选。"
            >
              <div className="flow-topn-grid">
                <div>
                  <h3 className="flow-topn-grid__title">对端 Top {peersTop.length}</h3>
                  <div className="table-wrap">
                    <table className="table">
                      <thead>
                        <tr>
                          <th>对端地址</th>
                          <th>外发</th>
                          <th>入站</th>
                          <th>主机数</th>
                          <th>包</th>
                        </tr>
                      </thead>
                      <tbody>
                        {peersTop.map((row) => (
                          <tr
                            key={row.key}
                            className="flow-rank-row"
                            onClick={() => applyFilters({ ...applied, peer: row.key })}
                          >
                            <td>
                              <code className="mono">{row.label}</code>
                            </td>
                            <td>{formatBytes(row.bytesOut)}</td>
                            <td>{formatBytes(row.bytesIn)}</td>
                            <td>{row.hosts}</td>
                            <td>{row.packets}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
                <div>
                  <h3 className="flow-topn-grid__title">端口 Top {portsTop.length}</h3>
                  <div className="table-wrap">
                    <table className="table">
                      <thead>
                        <tr>
                          <th>协议 · 对端端口</th>
                          <th>外发</th>
                          <th>入站</th>
                          <th>主机数</th>
                          <th>窗口</th>
                        </tr>
                      </thead>
                      <tbody>
                        {portsTop.map((row) => {
                          const [protocol = '', port = ''] = row.key.split('/')
                          return (
                            <tr
                              key={row.key}
                              className="flow-rank-row"
                              onClick={() =>
                                applyFilters({ ...applied, protocol, port: isValidPortText(port) ? port : '' })
                              }
                            >
                              <td>
                                {protocolLabel(protocol)} · {portLabel(port)}
                              </td>
                              <td>{formatBytes(row.bytesOut)}</td>
                              <td>{formatBytes(row.bytesIn)}</td>
                              <td>{row.hosts}</td>
                              <td>{row.windows}</td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            </Card>
          ) : null}
        </div>
      </Block>
      <CopyToast state={copyState} label={copyLabel} />
    </PageShell>
  )
}

/** 在主机流量图里找到某条原始边对应的聚合边 id（用于选中高亮）。 */
function findHostEdgeId(edges: HostFlowEdge[], raw: FlowEdgeRow): string | null {
  const found = edges.find((edge) => edge.rawEdges.includes(raw))
  return found?.id ?? null
}
