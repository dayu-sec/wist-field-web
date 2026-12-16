/**
 * 主机流量拓扑图的纯函数：筛选解析、图模型聚合、atlas 叠加入、版式与时间线。
 *
 * 全部不依赖 React / DOM，能被 `node --test` 直接单测（与 `flowFilters.ts` /
 * `netTopologyGraph.ts` 同一条纪律）。页面只负责取数与渲染。
 *
 * 口径（与设计稿 §3.5 一致）：
 * - 边上的 `in` / `out` 是**相对被观测网卡**的方向，不是「谁发起」；
 * - `internet` 与 `full` 两个平面不得相加（查询侧就只允许单平面）；
 * - 不丢数据：阈值隐藏的边计数可见，未匹配 atlas 的主机/对端进独立桶。
 */

import type { HostProcessTopologyGraph } from '@dayu-sec/wist-atlas-graph'
import type {
  FlowAggregateQuery,
  FlowBucketRow,
  FlowEdgeRow,
  FlowQuery,
  NetworkDomainItem,
} from './api'
import type { FlowPlane } from './flowPlanes.ts'
import { isIPv4, isIPv6, parseExclude } from './flowFilters.ts'
import { allViewDomains } from './netTopologyGraph.ts'
import { normalizeNetworkLayer, type NetworkLayer } from './networkLayer.ts'

// ── 时间窗 / 阈值预设 ────────────────────────────────────────────────────────

export interface TopologyWindow {
  id: string
  label: string
  seconds: number
  bucketSeconds: number
}

export const TOPOLOGY_WINDOWS: TopologyWindow[] = [
  { id: '15m', label: '最近 15 分钟', seconds: 900, bucketSeconds: 60 },
  { id: '1h', label: '最近 1 小时', seconds: 3_600, bucketSeconds: 60 },
  { id: '6h', label: '最近 6 小时', seconds: 21_600, bucketSeconds: 300 },
  { id: '24h', label: '最近 24 小时', seconds: 86_400, bucketSeconds: 900 },
  { id: '7d', label: '最近 7 天', seconds: 604_800, bucketSeconds: 3_600 },
]

export const MIN_BYTES_PRESETS: { value: number; label: string }[] = [
  { value: 0, label: '显示全部（不隐藏）' },
  { value: 1024, label: '≥ 1 KB' },
  { value: 10240, label: '≥ 10 KB' },
  { value: 102400, label: '≥ 100 KB' },
]

/** 默认隐藏 1 KB 以下的小流量边（只看哪些边被隐藏，可在图上展开）。 */
export const DEFAULT_MIN_BYTES = 1024

// ── 过滤条件（URL hash query 同步） ─────────────────────────────────────────

export type TopologyView = 'host' | 'atlas'

export interface TopologyFilters {
  /** 单平面：`all` 会把两族字节相加，这里不提供。 */
  plane: FlowPlane
  hostId: string
  peer: string
  direction: '' | 'in' | 'out'
  protocol: string
  /** 端口：源或宿任一侧命中。 */
  port: string
  exclude: string
  minBytes: number
  windowId: string
  collapse24: boolean
  view: TopologyView
  layer: NetworkLayer
  /** atlas 叠加：默认只画有流量的主机；true = 显示 atlas 里的全部主机（含无流量）。 */
  showAllHosts: boolean
}

export const DEFAULT_TOPOLOGY_FILTERS: TopologyFilters = {
  plane: 'internet',
  hostId: '',
  peer: '',
  direction: '',
  protocol: '',
  port: '',
  exclude: '',
  minBytes: DEFAULT_MIN_BYTES,
  windowId: '1h',
  collapse24: false,
  view: 'host',
  layer: 'physical',
  showAllHosts: false,
}

const PROTOCOLS = new Set(['1', '6', '17', '58'])

export function isCompleteIP(value: string): boolean {
  return isIPv4(value) || isIPv6(value)
}

export function isValidPortText(value: string): boolean {
  return /^\d{1,5}$/.test(value) && Number(value) <= 65535
}

export function windowPreset(id: string): TopologyWindow {
  return TOPOLOGY_WINDOWS.find((item) => item.id === id) ?? TOPOLOGY_WINDOWS[1]
}

function safeMinBytes(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.floor(value)) : DEFAULT_MIN_BYTES
}

/** 从 URL hash query 恢复筛选条件；非法值回落默认（不把半截 IP 发给服务端）。 */
export function parseTopologyFilters(params: URLSearchParams): TopologyFilters {
  const rawPlane = params.get('plane')
  const plane: FlowPlane = rawPlane === 'full' ? 'full' : 'internet'
  const rawDirection = params.get('direction')
  const direction: TopologyFilters['direction'] =
    rawDirection === 'in' || rawDirection === 'out' ? rawDirection : ''
  const rawProtocol = params.get('protocol') ?? ''
  const protocol = PROTOCOLS.has(rawProtocol) ? rawProtocol : ''
  const rawPort = (params.get('port') ?? '').trim()
  const port = isValidPortText(rawPort) ? rawPort : ''
  const rawPeer = (params.get('peer') ?? '').trim()
  const peer = isCompleteIP(rawPeer) ? rawPeer : ''
  const exclude = parseExclude(params.get('exclude') ?? '').join(',')
  const rawMin = (params.get('min_bytes') ?? '').trim()
  const parsedMin = Number(rawMin)
  const minBytes =
    rawMin !== '' && Number.isInteger(parsedMin) && parsedMin >= 0
      ? parsedMin
      : DEFAULT_MIN_BYTES
  const rawWindow = params.get('window') ?? ''
  const windowId = TOPOLOGY_WINDOWS.some((item) => item.id === rawWindow)
    ? rawWindow
    : DEFAULT_TOPOLOGY_FILTERS.windowId
  const rawView = params.get('view')
  const view: TopologyView = rawView === 'atlas' ? 'atlas' : 'host'
  const collapse24 = params.get('collapse') === '24'
  const layer = normalizeNetworkLayer(params.get('layer'))
  const showAllHosts = params.get('all_hosts') === '1'
  return {
    plane,
    hostId: (params.get('host') ?? '').trim(),
    peer,
    direction,
    protocol,
    port,
    exclude,
    minBytes,
    windowId,
    collapse24,
    view,
    layer,
    showAllHosts,
  }
}

/** 写回 URL hash query：默认值不写，URL 保持短且可分享。 */
export function writeTopologyFilters(filters: TopologyFilters): URLSearchParams {
  const params = new URLSearchParams()
  if (filters.plane === 'full') params.set('plane', 'full')
  if (filters.hostId) params.set('host', filters.hostId)
  if (filters.peer && isCompleteIP(filters.peer)) params.set('peer', filters.peer)
  if (filters.direction) params.set('direction', filters.direction)
  if (filters.protocol) params.set('protocol', filters.protocol)
  if (filters.port && isValidPortText(filters.port)) params.set('port', filters.port)
  const exclude = parseExclude(filters.exclude).join(',')
  if (exclude) params.set('exclude', exclude)
  if (filters.minBytes !== DEFAULT_MIN_BYTES) {
    const minBytes = safeMinBytes(filters.minBytes)
    if (minBytes !== DEFAULT_MIN_BYTES) params.set('min_bytes', String(minBytes))
  }
  if (filters.windowId !== DEFAULT_TOPOLOGY_FILTERS.windowId) params.set('window', filters.windowId)
  if (filters.collapse24) params.set('collapse', '24')
  if (filters.view === 'atlas') params.set('view', 'atlas')
  if (filters.layer !== 'physical') params.set('layer', filters.layer)
  if (filters.showAllHosts) params.set('all_hosts', '1')
  return params
}

export function rangeForWindow(windowId: string, now = new Date()) {
  const preset = windowPreset(windowId)
  const until = now
  const since = new Date(now.getTime() - preset.seconds * 1_000)
  return {
    since: since.toISOString(),
    until: until.toISOString(),
    bucketSeconds: preset.bucketSeconds,
  }
}

/** 把筛选条件变成聚合查询参数；半截 IP / 非法端口不发出去。 */
export function filtersToAggregateQuery(
  filters: TopologyFilters,
  now = new Date(),
): FlowAggregateQuery {
  const range = rangeForWindow(filters.windowId, now)
  const peer = filters.peer.trim()
  const exclude = parseExclude(filters.exclude).join(',')
  return {
    plane: filters.plane,
    hostId: filters.hostId.trim() || undefined,
    peer: peer && isCompleteIP(peer) ? peer : undefined,
    direction: filters.direction || undefined,
    protocol: filters.protocol || undefined,
    port: filters.port.trim() && isValidPortText(filters.port.trim()) ? filters.port.trim() : undefined,
    exclude: exclude || undefined,
    minBytes: safeMinBytes(filters.minBytes),
    since: range.since,
    until: range.until,
    limit: 200,
    bucketSeconds: range.bucketSeconds,
  }
}

// ── 视图一：主机 ↔ 对端图 ────────────────────────────────────────────────────

export interface BuildHostFlowOptions {
  /** 把 IPv4 对端按 /24 前缀聚合（可选，避免节点过多）。 */
  collapse24?: boolean
  /** 每台主机最多展示多少个对端节点，超出折叠成「其他」。 */
  maxPeersPerHost?: number
}

export interface HostFlowNode {
  id: string
  kind: 'host' | 'peer' | 'other'
  label: string
  sublabel?: string
  hostId?: string
  /** 对端节点对应的聚合键（`/24` 前缀或单个 IP）。 */
  peerKey?: string
  ips?: string[]
  collapsed?: boolean
  bytesIn: number
  bytesOut: number
}

export interface HostFlowEdge {
  id: string
  source: string
  target: string
  hostId: string
  peerKey: string
  protocol: string
  peerPort: string
  collapsed: boolean
  bytesIn: number
  bytesOut: number
  packetsIn: number
  packetsOut: number
  windowsIn: number
  windowsOut: number
  rawEdges: FlowEdgeRow[]
}

export interface HostFlowGraph {
  nodes: HostFlowNode[]
  edges: HostFlowEdge[]
  hostCount: number
  peerCount: number
  otherPeers: number
}

interface PeerAgg {
  key: string
  label: string
  collapsed: boolean
  ips: Set<string>
  bytesIn: number
  bytesOut: number
  edges: Map<string, HostFlowEdge>
}

function totalBytes(edge: { bytesIn: number; bytesOut: number }): number {
  return edge.bytesIn + edge.bytesOut
}

/** 对端节点的聚合键：collapse24 时 IPv4 归入 /24，其余保持原始地址文本。 */
export function peerKeyFor(addr: string, collapse24: boolean): {
  key: string
  label: string
  collapsed: boolean
} {
  if (collapse24 && isIPv4(addr)) {
    const prefix = `${addr.split('.').slice(0, 3).join('.')}.0/24`
    return { key: prefix, label: prefix, collapsed: true }
  }
  return { key: addr, label: addr, collapsed: false }
}

export function buildHostFlowGraph(
  edges: FlowEdgeRow[],
  options: BuildHostFlowOptions = {},
): HostFlowGraph {
  const collapse24 = options.collapse24 ?? false
  const maxPeers = Math.max(1, options.maxPeersPerHost ?? 60)

  // 先按主机归集，再按对端（可选 /24）折叠。
  const byHost = new Map<string, { hostName: string | null; rows: FlowEdgeRow[] }>()
  for (const edge of edges) {
    const entry = byHost.get(edge.host_id) ?? { hostName: null, rows: [] }
    entry.rows.push(edge)
    if (!entry.hostName && edge.host_name) entry.hostName = edge.host_name
    byHost.set(edge.host_id, entry)
  }

  let otherPeers = 0
  let peerCount = 0
  const nodes: HostFlowNode[] = []
  const outEdges: HostFlowEdge[] = []

  const hosts = [...byHost.entries()].sort((left, right) => {
    const leftBytes = left[1].rows.reduce(
      (sum, row) => sum + row.bytes_in + row.bytes_out,
      0,
    )
    const rightBytes = right[1].rows.reduce(
      (sum, row) => sum + row.bytes_in + row.bytes_out,
      0,
    )
    return rightBytes - leftBytes || left[0].localeCompare(right[0])
  })

  for (const [hostId, bucket] of hosts) {
    const hostNodeId = `host:${hostId}`
    let hostBytesIn = 0
    let hostBytesOut = 0
    const peers = new Map<string, PeerAgg>()
    for (const row of bucket.rows) {
      hostBytesIn += row.bytes_in
      hostBytesOut += row.bytes_out
      const peerKey = peerKeyFor(row.peer_addr, collapse24)
      const peer = peers.get(peerKey.key) ?? {
        key: peerKey.key,
        label: peerKey.label,
        collapsed: peerKey.collapsed,
        ips: new Set<string>(),
        bytesIn: 0,
        bytesOut: 0,
        edges: new Map<string, HostFlowEdge>(),
      }
      peer.ips.add(row.peer_addr)
      peer.bytesIn += row.bytes_in
      peer.bytesOut += row.bytes_out
      const edgeKey = `${row.protocol}\u0000${row.peer_port}`
      const edge = peer.edges.get(edgeKey) ?? {
        id: `edge:${hostId}:${peerKey.key}:${row.protocol}:${row.peer_port}`,
        source: hostNodeId,
        target: '',
        hostId,
        peerKey: peerKey.key,
        protocol: row.protocol,
        peerPort: row.peer_port,
        collapsed: peerKey.collapsed,
        bytesIn: 0,
        bytesOut: 0,
        packetsIn: 0,
        packetsOut: 0,
        windowsIn: 0,
        windowsOut: 0,
        rawEdges: [],
      }
      edge.bytesIn += row.bytes_in
      edge.bytesOut += row.bytes_out
      edge.packetsIn += row.packets_in
      edge.packetsOut += row.packets_out
      edge.windowsIn += row.windows_in
      edge.windowsOut += row.windows_out
      edge.rawEdges.push(row)
      peer.edges.set(edgeKey, edge)
      peers.set(peerKey.key, peer)
    }

    const sortedPeers = [...peers.values()].sort(
      (left, right) =>
        totalBytes(right) - totalBytes(left) || left.key.localeCompare(right.key),
    )
    const kept = sortedPeers.slice(0, maxPeers)
    const overflow = sortedPeers.slice(maxPeers)
    peerCount += kept.length
    otherPeers += overflow.length

    const hostName = bucket.hostName?.trim() ?? ''
    nodes.push({
      id: hostNodeId,
      kind: 'host',
      label: hostName || hostId,
      sublabel: hostName ? hostId : undefined,
      hostId,
      bytesIn: hostBytesIn,
      bytesOut: hostBytesOut,
    })

    const addPeerNode = (peer: PeerAgg, isOther: boolean) => {
      const peerNodeId = `peer:${hostId}:${peer.key}`
      if (isOther) {
        nodes.push({
          id: peerNodeId,
          kind: 'other',
          label: `其他（${overflow.length} 个对端）`,
          hostId,
          peerKey: peer.key,
          collapsed: true,
          bytesIn: peer.bytesIn,
          bytesOut: peer.bytesOut,
        })
      } else {
        nodes.push({
          id: peerNodeId,
          kind: 'peer',
          label: peer.label,
          sublabel: peer.collapsed ? `${peer.ips.size} 个地址` : undefined,
          hostId,
          peerKey: peer.key,
          ips: [...peer.ips].sort(),
          collapsed: peer.collapsed,
          bytesIn: peer.bytesIn,
          bytesOut: peer.bytesOut,
        })
      }
      for (const edge of peer.edges.values()) {
        edge.target = peerNodeId
        outEdges.push(edge)
      }
    }

    for (const peer of kept) addPeerNode(peer, false)
    if (overflow.length > 0) {
      // 超出的对端折叠成一条聚合边（保留 rawEdges 供展开）。
      const other: PeerAgg = {
        key: '__other__',
        label: `其他（${overflow.length} 个对端）`,
        collapsed: true,
        ips: new Set(overflow.flatMap((peer) => [...peer.ips])),
        bytesIn: overflow.reduce((sum, peer) => sum + peer.bytesIn, 0),
        bytesOut: overflow.reduce((sum, peer) => sum + peer.bytesOut, 0),
        edges: new Map(),
      }
      const rawEdges = overflow.flatMap((peer) =>
        [...peer.edges.values()].flatMap((edge) => edge.rawEdges),
      )
      const otherEdge: HostFlowEdge = {
        id: `edge:${hostId}:__other__`,
        source: hostNodeId,
        target: '',
        hostId,
        peerKey: '__other__',
        protocol: '',
        peerPort: '',
        collapsed: true,
        bytesIn: other.bytesIn,
        bytesOut: other.bytesOut,
        packetsIn: overflow.reduce(
          (sum, peer) =>
            sum + [...peer.edges.values()].reduce((inner, edge) => inner + edge.packetsIn, 0),
          0,
        ),
        packetsOut: overflow.reduce(
          (sum, peer) =>
            sum + [...peer.edges.values()].reduce((inner, edge) => inner + edge.packetsOut, 0),
          0,
        ),
        windowsIn: overflow.reduce(
          (sum, peer) =>
            sum + [...peer.edges.values()].reduce((inner, edge) => inner + edge.windowsIn, 0),
          0,
        ),
        windowsOut: overflow.reduce(
          (sum, peer) =>
            sum + [...peer.edges.values()].reduce((inner, edge) => inner + edge.windowsOut, 0),
          0,
        ),
        rawEdges,
      }
      other.edges.set('__other__', otherEdge)
      addPeerNode(other, true)
    }
  }

  outEdges.sort(
    (left, right) =>
      totalBytes(right) - totalBytes(left) ||
      left.hostId.localeCompare(right.hostId) ||
      left.peerKey.localeCompare(right.peerKey) ||
      left.protocol.localeCompare(right.protocol) ||
      left.peerPort.localeCompare(right.peerPort),
  )

  return {
    nodes,
    edges: outEdges,
    hostCount: hosts.length,
    peerCount,
    otherPeers,
  }
}

// ── 视图二：atlas 拓扑叠加 ───────────────────────────────────────────────────

export interface TopologyOverlayInput {
  domains: NetworkDomainItem[]
  graphs: HostProcessTopologyGraph[]
  edges: FlowEdgeRow[]
  plane: FlowPlane
  /** 默认 false：保留 atlas 全部主机；true 时只保留有流量（源或命中对端）的主机。 */
  onlyTrafficHosts?: boolean
}

export interface OverlayHost {
  id: string
  label: string
  domainId?: string
  domainLabel?: string
  segmentId?: string
  segmentLabel?: string
  ips: string[]
}

export interface OverlayDomain {
  id: string
  label: string
  segments: { id: string; label: string; hostIds: string[] }[]
}

export interface TopologyOverlayNode {
  id: string
  kind: 'host' | 'external' | 'eip'
  label: string
  sublabel?: string
  hostId?: string
  domainId?: string
  segmentId?: string
  matched: boolean
  matchBasis?: 'host_id' | 'host_name' | 'ip' | 'public_ip' | 'eip' | 'unmatched'
  bytesIn: number
  bytesOut: number
}

export interface TopologyOverlayEdge {
  id: string
  source: string
  target: string
  bytesIn: number
  bytesOut: number
  packetsIn: number
  packetsOut: number
  windowsIn: number
  windowsOut: number
  edgeCount: number
  matchBasis: 'ip' | 'public_ip' | 'eip' | 'unmatched'
  crossDomain: boolean
  crossSegment: boolean
  /** 边覆盖的对端地址（Internet / 未匹配桶里用来展开原始地址）。 */
  peerAddrs: string[]
  rawEdges: FlowEdgeRow[]
}

export interface TopologyOverlayGraph {
  hosts: OverlayHost[]
  domains: OverlayDomain[]
  nodes: TopologyOverlayNode[]
  edges: TopologyOverlayEdge[]
  counts: {
    /** atlas 里识别到的全部主机数（含无流量）。 */
    atlasHosts: number
    /** 当前图上实际展示的主机数（`onlyTrafficHosts` 时会小于 atlasHosts）。 */
    shownHosts: number
    matchedHosts: number
    unmatchedHosts: number
    matchedPeers: number
    eipPeers: number
    internetPeers: number
    unmatchedPeers: number
  }
  notes: {
    atlasQueryTimes: string[]
  }
}

type OverlayHostInternal = OverlayHost & {
  publicIps: string[]
  privateIps: string[]
}

interface PeerTarget {
  nodeId: string
  kind: 'host' | 'eip' | 'external'
  hostId?: string
  label: string
  sublabel?: string
  matchBasis: TopologyOverlayEdge['matchBasis']
  eip?: boolean
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

/**
 * 把观测到的流量边叠到 atlas 拓扑上：
 * - 主机来自 atlas `HostInventory`，按 `host_network_assoc` 放入网段/网域容器；
 * - 未能 join 到 atlas 的流主机进「未归属主机」桶（逐台保留，不丢）；
 * - `full` 面可把对端 IP 匹配到 atlas 主机/公网地址；`internet` 面只按 EIP 匹配，
 *   其余汇聚到 `Internet`；
 * - 其它无法匹配的对端进「未匹配对端」桶。
 */
export function buildTopologyOverlay(input: TopologyOverlayInput): TopologyOverlayGraph {
  const { graphs, edges, plane } = input
  const allowedDomains = allViewDomains(input.domains)
  const domainLabels = new Map<string, string>()
  for (const domain of allowedDomains) domainLabels.set(domain.id, domain.name)

  // 没有域列表（接口失败/为空）时从图里的域节点还原，避免整张图空掉。
  if (domainLabels.size === 0) {
    for (const graph of graphs) {
      for (const node of graph.nodes) {
        if (node.objectKind === 'NetworkDomain') {
          domainLabels.set(node.objectId, node.label || node.objectId)
        }
      }
    }
  }
  const allowedIds = new Set(domainLabels.keys())
  const fallbackDomainId = allowedIds.size === 1 ? [...allowedIds][0] : undefined

  const hostsById = new Map<string, OverlayHostInternal>()
  const hostsByLabel = new Map<string, OverlayHostInternal>()
  const segmentLabels = new Map<string, string>()
  const segmentDomain = new Map<string, string>()
  const domainNodes = new Map<string, string>() // node.id -> domain uuid
  const segmentNodes = new Map<string, string>() // node.id -> segment uuid
  const hostNodes = new Map<string, OverlayHostInternal>() // node.id -> host
  const eipByIp = new Map<string, { address: string; hostId: string; hostLabel: string }>()
  const eipNodeToAddress = new Map<string, string>()
  const atlasQueryTimes = new Set<string>()

  for (const graph of graphs) {
    if (graph.metadata?.queryTime) atlasQueryTimes.add(graph.metadata.queryTime)
    for (const node of graph.nodes) {
      if (node.objectKind === 'NetworkDomain') {
        domainNodes.set(node.id, node.objectId)
        // 只有“没有域列表”的回落路径才从图里补域；正常路径严格按 `allViewDomains` 过滤。
        if (allowedIds.size === 0 && !domainLabels.has(node.objectId)) {
          domainLabels.set(node.objectId, node.label || node.objectId)
        }
      } else if (node.objectKind === 'NetworkSegment') {
        segmentNodes.set(node.id, node.objectId)
        segmentLabels.set(node.objectId, node.label || node.objectId)
        if (typeof node.properties.networkDomainId === 'string') {
          segmentDomain.set(node.objectId, node.properties.networkDomainId)
        }
      } else if (node.objectKind === 'ElasticIp') {
        const address = node.label || String(node.properties.address ?? '')
        if (address) eipNodeToAddress.set(node.id, address)
      }
    }
    // 子网 → 域归属：优先读 `network_domain_assoc` 边，回落到节点属性。
    for (const edge of graph.edges) {
      if (edge.edgeKind === 'network_domain_assoc') {
        const segmentId = segmentNodes.get(edge.source)
        const domainId = domainNodes.get(edge.target)
        if (segmentId && domainId) segmentDomain.set(segmentId, domainId)
      }
    }
    // 主机 → 网段归属 + IP 地址（来自 `host_network_assoc` 边的 `ipAddr`）。
    for (const node of graph.nodes) {
      if (node.objectKind !== 'HostInventory') continue
      const publicIps = stringArray(node.properties.publicIps)
      const host: OverlayHostInternal = {
        id: node.objectId,
        label: node.label || String(node.properties.hostName ?? node.objectId),
        ips: [],
        publicIps: [...publicIps],
        privateIps: [],
      }
      hostNodes.set(node.id, host)
    }
    for (const edge of graph.edges) {
      if (edge.edgeKind !== 'host_network_assoc') continue
      const host = hostNodes.get(edge.source)
      const segmentId = segmentNodes.get(edge.target)
      if (!host) continue
      const ipAddr = edge.properties?.ipAddr
      if (typeof ipAddr === 'string' && ipAddr) {
        if (!host.privateIps.includes(ipAddr)) host.privateIps.push(ipAddr)
      }
      if (segmentId && !host.segmentId) {
        host.segmentId = segmentId
        host.segmentLabel = segmentLabels.get(segmentId)
        const rawDomain = segmentDomain.get(segmentId)
        if (rawDomain && (allowedIds.size === 0 || allowedIds.has(rawDomain))) {
          host.domainId = rawDomain
          host.domainLabel = domainLabels.get(rawDomain)
        }
      }
    }
    // EIP 绑定到主机：`eip_host_assoc` 的 target 是主机节点 id。
    for (const edge of graph.edges) {
      if (edge.edgeKind !== 'eip_host_assoc') continue
      const address = eipNodeToAddress.get(edge.source)
      const host = hostNodes.get(edge.target)
      if (!address || !host) continue
      eipByIp.set(address, { address, hostId: host.id, hostLabel: host.label })
    }
  }

  // 过滤域：与现有网络视图一致（`allViewDomains`：去掉 Default-VPC / 空壳域）。
  for (const host of hostNodes.values()) {
    if (!host.domainId) {
      if (fallbackDomainId) {
        host.domainId = fallbackDomainId
        host.domainLabel = domainLabels.get(fallbackDomainId)
      } else {
        host.domainId = 'unassigned'
        host.domainLabel = '未归属网域'
      }
    }
    if (
      allowedIds.size > 0 &&
      host.domainId !== 'unassigned' &&
      !allowedIds.has(host.domainId) &&
      !domainLabels.has(host.domainId)
    ) {
      host.domainId = 'unassigned'
      host.domainLabel = '未归属网域'
    }
    host.ips = [...new Set([...host.privateIps, ...host.publicIps])]
    if (hostsById.has(host.id)) continue
    hostsById.set(host.id, host)
    if (host.label && !hostsByLabel.has(host.label)) hostsByLabel.set(host.label, host)
  }

  const hostByIp = new Map<string, { host: OverlayHostInternal; basis: 'ip' | 'public_ip' }>()
  for (const host of hostsById.values()) {
    for (const ip of host.privateIps) {
      if (!hostByIp.has(ip)) hostByIp.set(ip, { host, basis: 'ip' })
    }
    for (const ip of host.publicIps) {
      if (!hostByIp.has(ip)) hostByIp.set(ip, { host, basis: 'public_ip' })
    }
  }

  const totalAtlasHosts = hostsById.size
  if (input.onlyTrafficHosts ?? false) {
    // 先找有流量（源主机，或对端 IP/EIP 命中）的 atlas 主机，其余不画进图。
    const keep = new Set<string>()
    for (const row of edges) {
      const source =
        hostsById.get(row.host_id) ??
        (row.host_name ? hostsByLabel.get(row.host_name) : undefined)
      if (source) keep.add(source.id)
      const eip = eipByIp.get(row.peer_addr)
      if (eip) {
        keep.add(eip.hostId)
      } else if (plane === 'full') {
        const found = hostByIp.get(row.peer_addr)
        if (found) keep.add(found.host.id)
      }
    }
    for (const id of [...hostsById.keys()]) {
      if (!keep.has(id)) hostsById.delete(id)
    }
    for (const [label, host] of [...hostsByLabel.entries()]) {
      if (!hostsById.has(host.id)) hostsByLabel.delete(label)
    }
    for (const [ip, entry] of [...hostByIp.entries()]) {
      if (!hostsById.has(entry.host.id)) hostByIp.delete(ip)
    }
  }

  // 域 → 网段 → 主机结构（只放有主机的网段，空段与现有网络视图一致地折叠掉）。
  const domainMap = new Map<string, OverlayDomain>()
  for (const host of hostsById.values()) {
    const domainId = host.domainId ?? 'unassigned'
    const domain = domainMap.get(domainId) ?? {
      id: domainId,
      label: domainLabels.get(domainId) ?? host.domainLabel ?? domainId,
      segments: [],
    }
    const segmentId = host.segmentId ?? 'unassigned'
    let segment = domain.segments.find((item) => item.id === segmentId)
    if (!segment) {
      segment = {
        id: segmentId,
        label: host.segmentLabel ?? (segmentId === 'unassigned' ? '未归属网段' : segmentId),
        hostIds: [],
      }
      domain.segments.push(segment)
    }
    if (!segment.hostIds.includes(host.id)) segment.hostIds.push(host.id)
    domainMap.set(domainId, domain)
  }
  const domains = [...domainMap.values()].map((domain) => ({
    ...domain,
    segments: domain.segments
      .map((segment) => ({
        ...segment,
        hostIds: [...segment.hostIds].sort((left, right) =>
          (hostsById.get(left)?.label ?? left).localeCompare(hostsById.get(right)?.label ?? right),
        ),
      }))
      .sort((left, right) => left.label.localeCompare(right.label)),
  }))

  const nodes = new Map<string, TopologyOverlayNode>()
  for (const host of hostsById.values()) {
    nodes.set(`host:${host.id}`, {
      id: `host:${host.id}`,
      kind: 'host',
      label: host.label,
      hostId: host.id,
      domainId: host.domainId,
      segmentId: host.segmentId,
      matched: true,
      bytesIn: 0,
      bytesOut: 0,
    })
  }

  const edgeMap = new Map<string, TopologyOverlayEdge>()
  const matchedHostIds = new Set<string>()
  const unmatchedHostIds = new Set<string>()
  const matchedPeers = new Set<string>()
  const eipPeers = new Set<string>()
  const internetPeers = new Set<string>()
  const unmatchedPeers = new Set<string>()

  const resolvePeer = (addr: string): PeerTarget => {
    const eip = eipByIp.get(addr)
    if (eip) {
      return {
        nodeId: `eip:${addr}`,
        kind: 'eip',
        hostId: eip.hostId,
        label: `${addr}（EIP）`,
        sublabel: `绑定 ${eip.hostLabel}`,
        matchBasis: 'eip',
        eip: true,
      }
    }
    if (plane === 'full') {
      const found = hostByIp.get(addr)
      if (found) {
        return {
          nodeId: `host:${found.host.id}`,
          kind: 'host',
          hostId: found.host.id,
          label: found.host.label,
          matchBasis: found.basis,
        }
      }
      return {
        nodeId: 'external:unmatched-peer',
        kind: 'external',
        label: '未匹配对端',
        sublabel: 'atlas 中未匹配到主机 / 服务',
        matchBasis: 'unmatched',
      }
    }
    return {
      nodeId: 'external:internet',
      kind: 'external',
      label: 'Internet',
      sublabel: '公网对端',
      matchBasis: 'unmatched',
    }
  }

  const ensureExternalNode = (
    peer: PeerTarget,
  ): TopologyOverlayNode => {
    const existing = nodes.get(peer.nodeId)
    if (existing) {
      return existing
    }
    const node: TopologyOverlayNode = {
      id: peer.nodeId,
      kind: peer.kind === 'eip' ? 'eip' : 'external',
      label: peer.label,
      sublabel: peer.sublabel,
      hostId: peer.hostId,
      matched: peer.kind !== 'external',
      matchBasis: peer.matchBasis === 'unmatched' ? 'unmatched' : peer.matchBasis,
      bytesIn: 0,
      bytesOut: 0,
    }
    nodes.set(node.id, node)
    return node
  }

  for (const row of edges) {
    let sourceHost = hostsById.get(row.host_id)
    let sourceBasis: TopologyOverlayNode['matchBasis'] = 'host_id'
    if (!sourceHost && row.host_name) {
      sourceHost = hostsByLabel.get(row.host_name)
      sourceBasis = 'host_name'
    }
    let sourceNodeId: string
    if (sourceHost) {
      sourceNodeId = `host:${sourceHost.id}`
      matchedHostIds.add(sourceHost.id)
      const node = nodes.get(sourceNodeId)
      if (node) {
        node.bytesIn += row.bytes_in
        node.bytesOut += row.bytes_out
        if (node.matchBasis === undefined || node.matchBasis === 'host_id') {
          node.matchBasis = sourceBasis
        }
      }
    } else {
      const unmatchedId = `unmatched-host:${row.host_id}`
      sourceNodeId = unmatchedId
      unmatchedHostIds.add(row.host_id)
      const existing = nodes.get(unmatchedId)
      if (existing) {
        existing.bytesIn += row.bytes_in
        existing.bytesOut += row.bytes_out
      } else {
        nodes.set(unmatchedId, {
          id: unmatchedId,
          kind: 'host',
          label: row.host_name?.trim() || row.host_id,
          sublabel: '未匹配到 atlas 主机',
          hostId: row.host_id,
          matched: false,
          matchBasis: 'unmatched',
          bytesIn: row.bytes_in,
          bytesOut: row.bytes_out,
        })
      }
    }

    const peer = resolvePeer(row.peer_addr)
    if (peer.kind === 'eip') {
      eipPeers.add(row.peer_addr)
      matchedPeers.add(row.peer_addr)
    } else if (peer.kind === 'host') {
      matchedPeers.add(row.peer_addr)
    } else if (plane === 'full') {
      unmatchedPeers.add(row.peer_addr)
    } else {
      internetPeers.add(row.peer_addr)
    }
    const targetNode = ensureExternalNode(peer)
    if (targetNode.kind === 'external' || targetNode.kind === 'eip') {
      targetNode.bytesIn += row.bytes_in
      targetNode.bytesOut += row.bytes_out
    }

    const key = `${sourceNodeId}->${peer.nodeId}`
    const edge = edgeMap.get(key) ?? {
      id: `overlay:${sourceNodeId}->${peer.nodeId}`,
      source: sourceNodeId,
      target: peer.nodeId,
      bytesIn: 0,
      bytesOut: 0,
      packetsIn: 0,
      packetsOut: 0,
      windowsIn: 0,
      windowsOut: 0,
      edgeCount: 0,
      matchBasis: peer.matchBasis,
      crossDomain: false,
      crossSegment: false,
      peerAddrs: [],
      rawEdges: [],
    }
    edge.bytesIn += row.bytes_in
    edge.bytesOut += row.bytes_out
    edge.packetsIn += row.packets_in
    edge.packetsOut += row.packets_out
    edge.windowsIn += row.windows_in
    edge.windowsOut += row.windows_out
    edge.edgeCount += 1
    edge.rawEdges.push(row)
    if (!edge.peerAddrs.includes(row.peer_addr)) edge.peerAddrs.push(row.peer_addr)
    if (peer.kind === 'eip' || peer.matchBasis === 'eip') edge.matchBasis = 'eip'
    // 跨网段 / 跨网域：只有两端都是网内主机（或 EIP 绑定主机）时才有意义。
    const targetHost =
      peer.kind === 'host' && peer.hostId ? hostsById.get(peer.hostId) : undefined
    if (sourceHost && targetHost) {
      edge.crossDomain = Boolean(
        sourceHost.domainId && targetHost.domainId && sourceHost.domainId !== targetHost.domainId,
      )
      edge.crossSegment = Boolean(
        sourceHost.segmentId && targetHost.segmentId && sourceHost.segmentId !== targetHost.segmentId,
      )
    } else if (sourceHost && peer.kind === 'eip' && peer.hostId) {
      const eipHost = hostsById.get(peer.hostId)
      if (eipHost) {
        edge.crossDomain = Boolean(
          sourceHost.domainId && eipHost.domainId && sourceHost.domainId !== eipHost.domainId,
        )
        edge.crossSegment = Boolean(
          sourceHost.segmentId && eipHost.segmentId && sourceHost.segmentId !== eipHost.segmentId,
        )
      }
    }
    edgeMap.set(key, edge)
  }

  // 把桶节点缺少的计数补进 sublabel，让「未匹配/Internet」自带规模信息。
  const internetNode = nodes.get('external:internet')
  if (internetNode) internetNode.sublabel = `${internetPeers.size} 个公网对端`
  const unmatchedPeerNode = nodes.get('external:unmatched-peer')
  if (unmatchedPeerNode) unmatchedPeerNode.sublabel = `${unmatchedPeers.size} 个未匹配地址`

  const nodeList = [...nodes.values()].sort(
    (left, right) =>
      (left.kind === 'host' ? 0 : 1) - (right.kind === 'host' ? 0 : 1) ||
      left.label.localeCompare(right.label),
  )
  const edgeList = [...edgeMap.values()].sort(
    (left, right) =>
      totalBytes(right) - totalBytes(left) ||
      left.source.localeCompare(right.source) ||
      left.target.localeCompare(right.target),
  )

  return {
    hosts: [...hostsById.values()].map((host) => ({
      id: host.id,
      label: host.label,
      domainId: host.domainId,
      domainLabel: host.domainLabel,
      segmentId: host.segmentId,
      segmentLabel: host.segmentLabel,
      ips: host.ips,
    })),
    domains,
    nodes: nodeList,
    edges: edgeList,
    counts: {
      atlasHosts: totalAtlasHosts,
      shownHosts: hostsById.size,
      matchedHosts: matchedHostIds.size,
      unmatchedHosts: unmatchedHostIds.size,
      matchedPeers: matchedPeers.size,
      eipPeers: eipPeers.size,
      internetPeers: internetPeers.size,
      unmatchedPeers: unmatchedPeers.size,
    },
    notes: { atlasQueryTimes: [...atlasQueryTimes].sort() },
  }
}

// ── 版式（纯函数，确定性） ───────────────────────────────────────────────────

export interface PositionedNode<T = unknown> {
  id: string
  x: number
  y: number
  width: number
  height: number
  data: T
}

export interface PositionedPoint {
  x: number
  y: number
}

export interface PositionedEdge<T = unknown> {
  id: string
  x1: number
  y1: number
  x2: number
  y2: number
  /** 折线路径（拓扑叠加的走线用）；缺省时渲染成直线 x1,y1 -> x2,y2。 */
  points?: PositionedPoint[]
  data: T
}

export interface LayoutContainer {
  id: string
  kind: 'domain' | 'segment' | 'unmatched' | 'external'
  label: string
  x: number
  y: number
  width: number
  height: number
}

export interface HostFlowLayout {
  width: number
  height: number
  nodes: PositionedNode<HostFlowNode>[]
  edges: PositionedEdge<HostFlowEdge>[]
}

export function layoutHostFlowGraph(graph: HostFlowGraph): HostFlowLayout {
  const margin = 24
  const hostWidth = 180
  const hostHeight = 64
  const peerWidth = 176
  const peerHeight = 52
  const gap = 10
  const hostGap = 24
  // 主机与对端两列之间留出足够宽度放 `out … · in …` 标注；同一主机的对端竖排，
  // 避免多条边穿过 / 被同列前一个对端卡片遮挡。
  const columnGap = 240
  const hostNodes = graph.nodes.filter((node) => node.kind === 'host')
  const positioned: PositionedNode<HostFlowNode>[] = []
  const positions = new Map<string, PositionedNode<HostFlowNode>>()

  let cursorY = margin
  let maxWidth = 0
  for (const host of hostNodes) {
    const peers = graph.nodes.filter((node) => node.hostId === host.hostId && node.kind !== 'host')
    const rows = Math.max(1, peers.length)
    const gridHeight = rows * peerHeight + (rows - 1) * gap
    const blockHeight = Math.max(hostHeight, gridHeight)
    const hostNode: PositionedNode<HostFlowNode> = {
      id: host.id,
      x: margin,
      y: cursorY + (blockHeight - hostHeight) / 2,
      width: hostWidth,
      height: hostHeight,
      data: host,
    }
    positioned.push(hostNode)
    positions.set(host.id, hostNode)
    const gridX = margin + hostWidth + columnGap
    const gridTop = cursorY
    peers.forEach((peer, index) => {
      const node: PositionedNode<HostFlowNode> = {
        id: peer.id,
        x: gridX,
        y: gridTop + index * (peerHeight + gap),
        width: peerWidth,
        height: peerHeight,
        data: peer,
      }
      positioned.push(node)
      positions.set(peer.id, node)
    })
    maxWidth = Math.max(maxWidth, gridX + peerWidth)
    cursorY += blockHeight + hostGap
  }

  // 同一对端节点的多条边（不同协议/端口）在两端做小偏移，避免完全重叠。
  const pairCount = new Map<string, number>()
  for (const edge of graph.edges) {
    pairCount.set(`${edge.source}->${edge.target}`, (pairCount.get(`${edge.source}->${edge.target}`) ?? 0) + 1)
  }
  const pairSeen = new Map<string, number>()
  const edges: PositionedEdge<HostFlowEdge>[] = []
  for (const edge of graph.edges) {
    const source = positions.get(edge.source)
    const target = positions.get(edge.target)
    if (!source || !target) continue
    const pairKey = `${edge.source}->${edge.target}`
    const count = pairCount.get(pairKey) ?? 1
    const index = pairSeen.get(pairKey) ?? 0
    pairSeen.set(pairKey, index + 1)
    const offset = count > 1 ? (index - (count - 1) / 2) * 14 : 0
    edges.push({
      id: edge.id,
      x1: source.x + source.width,
      y1: source.y + source.height / 2 + offset,
      x2: target.x,
      y2: target.y + target.height / 2 + offset,
      data: edge,
    })
  }

  return {
    width: Math.max(maxWidth, 320) + margin,
    height: Math.max(cursorY, margin * 2),
    nodes: positioned,
    edges,
  }
}

export interface TopologyLayout {
  width: number
  height: number
  containers: LayoutContainer[]
  nodes: PositionedNode<TopologyOverlayNode>[]
  edges: PositionedEdge<TopologyOverlayEdge>[]
}

export function layoutTopologyOverlay(graph: TopologyOverlayGraph): TopologyLayout {
  const margin = 24
  const tileWidth = 168
  const tileHeight = 58
  const tileGap = 10
  const segPad = 12
  const segHeader = 26
  const segGap = 12
  const domainPad = 16
  const domainHeader = 32
  const domainGap = 20
  const sideWidth = 208
  const containers: LayoutContainer[] = []
  const positioned: PositionedNode<TopologyOverlayNode>[] = []
  const positions = new Map<string, PositionedNode<TopologyOverlayNode>>()
  const nodeById = new Map(graph.nodes.map((node) => [node.id, node]))
  const placedHosts = new Set<string>()

  // 段内主机单列竖排：主机卡片右边缘到域外是空区域，给走线与外部列留出通道。
  const placeHosts = (hostIds: string[], originX: number, originY: number): number => {
    let placed = 0
    for (const hostId of hostIds) {
      const node = nodeById.get(`host:${hostId}`)
      if (!node || positions.has(node.id)) continue
      const positionedNode: PositionedNode<TopologyOverlayNode> = {
        id: node.id,
        x: originX + segPad,
        y: originY + segHeader + segPad + placed * (tileHeight + tileGap),
        width: tileWidth,
        height: tileHeight,
        data: node,
      }
      positioned.push(positionedNode)
      positions.set(node.id, positionedNode)
      placedHosts.add(node.id)
      placed += 1
    }
    return (
      segHeader +
      segPad * 2 +
      Math.max(1, placed) * tileHeight +
      Math.max(0, placed - 1) * tileGap
    )
  }

  let cursorY = margin
  let contentRight = margin
  for (const domain of graph.domains) {
    const segmentsWithHosts = domain.segments.filter((segment) => segment.hostIds.length > 0)
    if (segmentsWithHosts.length === 0) continue
    const domainX = margin
    const domainY = cursorY
    const segmentWidth = tileWidth + segPad * 2
    let cursorYseg = domainY + domainHeader
    const segmentContainers: LayoutContainer[] = []
    for (const segment of segmentsWithHosts) {
      const segmentX = domainX + domainPad
      const segmentY = cursorYseg
      const segmentHeight = placeHosts(segment.hostIds, segmentX, segmentY)
      segmentContainers.push({
        id: `segment:${segment.id}`,
        kind: 'segment',
        label: segment.label,
        x: segmentX,
        y: segmentY,
        width: segmentWidth,
        height: segmentHeight,
      })
      cursorYseg += segmentHeight + segGap
    }
    const domainWidth = segmentWidth + domainPad * 2
    const domainHeight = cursorYseg - segGap + domainPad - domainY
    containers.push({
      id: `domain:${domain.id}`,
      kind: 'domain',
      label: domain.label,
      x: domainX,
      y: domainY,
      width: domainWidth,
      height: domainHeight,
    })
    containers.push(...segmentContainers)
    contentRight = Math.max(contentRight, domainX + domainWidth)
    cursorY = domainY + domainHeight + domainGap
  }

  // 未归属主机（流里有、atlas 里没有）。
  const unmatched = graph.nodes.filter(
    (node) => node.kind === 'host' && !node.matched && !placedHosts.has(node.id),
  )
  if (unmatched.length > 0) {
    const boxX = margin
    const boxY = cursorY
    const boxWidth = tileWidth + domainPad * 2
    const boxHeight =
      domainHeader +
      domainPad * 2 +
      unmatched.length * tileHeight +
      Math.max(0, unmatched.length - 1) * tileGap
    containers.push({
      id: 'unmatched-hosts',
      kind: 'unmatched',
      label: `未归属主机（${unmatched.length} 台，未匹配到 atlas 主机）`,
      x: boxX,
      y: boxY,
      width: boxWidth,
      height: boxHeight,
    })
    unmatched.forEach((node, index) => {
      const positionedNode: PositionedNode<TopologyOverlayNode> = {
        id: node.id,
        x: boxX + domainPad,
        y: boxY + domainHeader + domainPad + index * (tileHeight + tileGap),
        width: tileWidth,
        height: tileHeight,
        data: node,
      }
      positioned.push(positionedNode)
      positions.set(node.id, positionedNode)
    })
    contentRight = Math.max(contentRight, boxX + boxWidth)
    cursorY = boxY + boxHeight + domainGap
  }

  const sideNodeIds = new Set(
    graph.nodes
      .filter((node) => node.kind === 'external' || node.kind === 'eip')
      .map((node) => node.id),
  )
  const laneCount = Math.min(30, Math.max(1, graph.edges.length))
  const contentRightBeforeSide = contentRight

  // 右侧一列：Internet / 未匹配对端 / EIP 节点；与左侧内容之间留出主机↔主机走线通道。
  // 按连入源主机的平均纵坐标排序，减少「下方主机连到上方外部节点」的交叉。
  const sideBarycenter = new Map<string, { sum: number; count: number }>()
  for (const edge of graph.edges) {
    if (!sideNodeIds.has(edge.target)) continue
    const source = positions.get(edge.source)
    if (!source) continue
    const entry = sideBarycenter.get(edge.target) ?? { sum: 0, count: 0 }
    entry.sum += source.y + source.height / 2
    entry.count += 1
    sideBarycenter.set(edge.target, entry)
  }
  const externalNodes = graph.nodes
    .filter((node) => sideNodeIds.has(node.id))
    .sort((left, right) => {
      const leftEntry = sideBarycenter.get(left.id)
      const rightEntry = sideBarycenter.get(right.id)
      const leftAvg = leftEntry && leftEntry.count > 0 ? leftEntry.sum / leftEntry.count : Infinity
      const rightAvg = rightEntry && rightEntry.count > 0 ? rightEntry.sum / rightEntry.count : Infinity
      return leftAvg - rightAvg || left.label.localeCompare(right.label)
    })
  if (externalNodes.length > 0) {
    const sideGap = Math.max(96, 48 + laneCount * 14)
    const sideX = contentRight + sideGap
    const sideY = margin
    const sideNodeHeight = 56
    const sideNodeGap = 10
    const sideHeight =
      domainHeader +
      domainPad * 2 +
      externalNodes.length * sideNodeHeight +
      Math.max(0, externalNodes.length - 1) * sideNodeGap
    containers.push({
      id: 'external',
      kind: 'external',
      label: '外部 / 未匹配 / EIP',
      x: sideX,
      y: sideY,
      width: sideWidth,
      height: sideHeight,
    })
    externalNodes.forEach((node, index) => {
      const positionedNode: PositionedNode<TopologyOverlayNode> = {
        id: node.id,
        x: sideX + domainPad,
        y: sideY + domainHeader + domainPad + index * (sideNodeHeight + sideNodeGap),
        width: sideWidth - domainPad * 2,
        height: sideNodeHeight,
        data: node,
      }
      positioned.push(positionedNode)
      positions.set(node.id, positionedNode)
    })
    contentRight = Math.max(contentRight, sideX + sideWidth)
    cursorY = Math.max(cursorY, sideY + sideHeight + margin)
  }

  const laneXFor = (index: number) =>
    contentRightBeforeSide + 16 + (index % laneCount) * 14

  // 边上锚点分散：一个节点上多条边不再全扎在一个中心点（否则在目标旁叠成一捆）。
  const sourceGroups = new Map<string, TopologyOverlayEdge[]>()
  const targetGroups = new Map<string, TopologyOverlayEdge[]>()
  for (const edge of graph.edges) {
    if (edge.source === edge.target) continue
    if (!positions.has(edge.source) || !positions.has(edge.target)) continue
    const sources = sourceGroups.get(edge.source) ?? []
    sources.push(edge)
    sourceGroups.set(edge.source, sources)
    const targets = targetGroups.get(edge.target) ?? []
    targets.push(edge)
    targetGroups.set(edge.target, targets)
  }
  const anchorY = (node: PositionedNode<TopologyOverlayNode>, index: number, count: number) => {
    if (count <= 1) return node.y + node.height / 2
    const inset = Math.min(14, node.height * 0.25)
    return node.y + inset + ((node.height - inset * 2) * index) / (count - 1)
  }
  const sourceAnchorY = new Map<string, number>()
  const targetAnchorY = new Map<string, number>()
  for (const [nodeId, group] of sourceGroups) {
    const node = positions.get(nodeId)
    if (!node) continue
    const sorted = [...group].sort((left, right) => {
      const leftTarget = positions.get(left.target)
      const rightTarget = positions.get(right.target)
      return (leftTarget?.y ?? 0) - (rightTarget?.y ?? 0)
    })
    sorted.forEach((edge, index) => {
      sourceAnchorY.set(edge.id, anchorY(node, index, sorted.length))
    })
  }
  for (const [nodeId, group] of targetGroups) {
    const node = positions.get(nodeId)
    if (!node) continue
    const sorted = [...group].sort((left, right) => {
      const leftSource = positions.get(left.source)
      const rightSource = positions.get(right.source)
      return (leftSource?.y ?? 0) - (rightSource?.y ?? 0)
    })
    sorted.forEach((edge, index) => {
      targetAnchorY.set(edge.id, anchorY(node, index, sorted.length))
    })
  }

  // 车道按源节点纵坐标分配：上方主机走左侧车道，与目标锚点顺序一致，减少交叉。
  const laneIndexByEdge = new Map<string, number>()
  const edgesBySourceY = [...graph.edges].sort((left, right) => {
    const leftSource = positions.get(left.source)
    const rightSource = positions.get(right.source)
    const leftTarget = positions.get(left.target)
    const rightTarget = positions.get(right.target)
    return (
      (leftSource?.y ?? 0) - (rightSource?.y ?? 0) ||
      (leftTarget?.y ?? 0) - (rightTarget?.y ?? 0) ||
      left.id.localeCompare(right.id)
    )
  })
  edgesBySourceY.forEach((edge, index) => laneIndexByEdge.set(edge.id, index))

  const edges: PositionedEdge<TopologyOverlayEdge>[] = []
  for (const edge of graph.edges) {
    const source = positions.get(edge.source)
    const target = positions.get(edge.target)
    if (!source || !target) continue
    if (edge.source === edge.target) continue
    const sourceRightX = source.x + source.width
    const sourceMidY = sourceAnchorY.get(edge.id) ?? source.y + source.height / 2
    const targetMidY = targetAnchorY.get(edge.id) ?? target.y + target.height / 2
    // 全部边都走正交折线（经典网络拓扑图风格）：主机右缘 → 右侧竖向车道 → 折回目标。
    const laneIndex = laneIndexByEdge.get(edge.id) ?? 0
    const laneX = laneXFor(laneIndex)
    const targetX = sideNodeIds.has(edge.target) ? target.x : target.x + target.width
    const points: PositionedPoint[] = [
      { x: sourceRightX, y: sourceMidY },
      { x: laneX, y: sourceMidY },
      { x: laneX, y: targetMidY },
      { x: targetX, y: targetMidY },
    ]
    edges.push({
      id: edge.id,
      x1: points[0].x,
      y1: points[0].y,
      x2: points[points.length - 1].x,
      y2: points[points.length - 1].y,
      points,
      data: edge,
    })
  }

  return {
    width: Math.max(contentRight + margin, 360),
    height: Math.max(cursorY + margin, 240),
    containers,
    nodes: positioned,
    edges,
  }
}

// ── 时间线 / 排行 / 下钻 ─────────────────────────────────────────────────────

export interface TimelineBucket {
  start: string
  bytesIn: number
  bytesOut: number
  packetsIn: number
  packetsOut: number
  windows: number
  peers: number
}

/** 把稀疏的时间桶补齐成连续序列（没有流量的桶补 0），按时间升序。 */
export function fillTimeline(
  buckets: FlowBucketRow[],
  since: string,
  until: string,
  bucketSeconds: number,
  maxBuckets = 1000,
): TimelineBucket[] {
  const startMs = Date.parse(since)
  const endMs = Date.parse(until)
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || bucketSeconds <= 0) {
    return []
  }
  const bucketMs = bucketSeconds * 1_000
  const first = Math.floor(startMs / bucketMs) * bucketMs
  const byStart = new Map<number, FlowBucketRow>()
  for (const bucket of buckets) {
    const at = Date.parse(bucket.start)
    if (Number.isFinite(at)) byStart.set(at, bucket)
  }
  const result: TimelineBucket[] = []
  for (let at = first, count = 0; at < endMs && count < maxBuckets; at += bucketMs, count += 1) {
    const found = byStart.get(at)
    result.push({
      start: new Date(at).toISOString(),
      bytesIn: found?.bytes_in ?? 0,
      bytesOut: found?.bytes_out ?? 0,
      packetsIn: found?.packets_in ?? 0,
      packetsOut: found?.packets_out ?? 0,
      windows: found?.windows ?? 0,
      peers: found?.peers ?? 0,
    })
  }
  return result
}

export interface RankRow {
  key: string
  label: string
  bytesIn: number
  bytesOut: number
  bytes: number
  packets: number
  windows: number
  /** 对端排行时是该地址出现的主机数；端口排行时是涉及的主机数。 */
  hosts: number
}

export function topPeers(edges: FlowEdgeRow[], limit = 10): RankRow[] {
  const map = new Map<string, RankRow & { hostSet: Set<string> }>()
  for (const edge of edges) {
    const row =
      map.get(edge.peer_addr) ??
      ({
        key: edge.peer_addr,
        label: edge.peer_addr,
        bytesIn: 0,
        bytesOut: 0,
        bytes: 0,
        packets: 0,
        windows: 0,
        hosts: 0,
        hostSet: new Set<string>(),
      } satisfies RankRow & { hostSet: Set<string> })
    row.bytesIn += edge.bytes_in
    row.bytesOut += edge.bytes_out
    row.bytes += edge.bytes_in + edge.bytes_out
    row.packets += edge.packets_in + edge.packets_out
    row.windows += edge.windows_in + edge.windows_out
    row.hostSet.add(edge.host_id)
    map.set(edge.peer_addr, row)
  }
  const take = Number.isFinite(limit) ? Math.max(0, Math.trunc(limit)) : 0
  return [...map.values()]
    .map((row) => ({
      key: row.key,
      label: row.label,
      bytesIn: row.bytesIn,
      bytesOut: row.bytesOut,
      bytes: row.bytes,
      packets: row.packets,
      windows: row.windows,
      hosts: row.hostSet.size,
    }))
    .sort((left, right) => right.bytes - left.bytes || left.key.localeCompare(right.key))
    .slice(0, take)
}

export function topPorts(edges: FlowEdgeRow[], limit = 10): RankRow[] {
  const map = new Map<string, RankRow & { hostSet: Set<string> }>()
  for (const edge of edges) {
    const key = `${edge.protocol}/${edge.peer_port}`
    const row =
      map.get(key) ??
      ({
        key,
        label: `proto ${edge.protocol} · port ${edge.peer_port}`,
        bytesIn: 0,
        bytesOut: 0,
        bytes: 0,
        packets: 0,
        windows: 0,
        hosts: 0,
        hostSet: new Set<string>(),
      } satisfies RankRow & { hostSet: Set<string> })
    row.bytesIn += edge.bytes_in
    row.bytesOut += edge.bytes_out
    row.bytes += edge.bytes_in + edge.bytes_out
    row.packets += edge.packets_in + edge.packets_out
    row.windows += edge.windows_in + edge.windows_out
    row.hostSet.add(edge.host_id)
    map.set(key, row)
  }
  const take = Number.isFinite(limit) ? Math.max(0, Math.trunc(limit)) : 0
  return [...map.values()]
    .map((row) => ({
      key: row.key,
      label: row.label,
      bytesIn: row.bytesIn,
      bytesOut: row.bytesOut,
      bytes: row.bytes,
      packets: row.packets,
      windows: row.windows,
      hosts: row.hostSet.size,
    }))
    .sort((left, right) => right.bytes - left.bytes || left.key.localeCompare(right.key))
    .slice(0, take)
}

export interface EdgeDetailFilters {
  /** 必须与聚合图当前平面一致：列表默认是 `internet`，不传会把 `full` 面的边查空。 */
  plane: FlowPlane
  /** 聚合时若筛了方向，明细也要带上，否则同一对端的反向行会混进来。 */
  direction?: '' | 'in' | 'out'
  /** 聚合时若筛了任一侧端口，明细也要带上（`peer_port` 只锁对端端口）。 */
  port?: string
  /** 聚合时若排除了地址，明细保持同一口径。 */
  exclude?: string
}

/**
 * 点击拓扑边下钻到明细列表的查询条件：限定 host + peer + protocol + peer_port，
 * 并沿用聚合查询所在的平面 / 方向 / 端口 / 排除条件。
 * `peer_port` 与聚合分组同一口径（出站看 dstport、入站看 srcport），所以能精确收口。
 */
export function edgeDetailQuery(
  edge: FlowEdgeRow,
  since: string,
  until: string,
  filters: EdgeDetailFilters,
  limit = 500,
): FlowQuery {
  const query: FlowQuery = {
    plane: filters.plane,
    hostId: edge.host_id,
    peer: edge.peer_addr,
    protocol: edge.protocol,
    peerPort: edge.peer_port,
    since,
    until,
    limit,
  }
  if (filters.direction) query.direction = filters.direction
  const port = (filters.port ?? '').trim()
  if (port && isValidPortText(port)) query.port = port
  const exclude = parseExclude(filters.exclude ?? '').join(',')
  if (exclude) query.exclude = exclude
  return query
}

/** 人类可读的协议名（纯函数，页面图例/标签共用）。 */
export function protocolLabel(protocol: string): string {
  switch (protocol) {
    case '1':
      return 'ICMP'
    case '6':
      return 'TCP'
    case '17':
      return 'UDP'
    case '58':
      return 'ICMPv6'
    default:
      return protocol || '—'
  }
}

/** 端口显示：ICMP 固定写 `0`，展示时当「没有端口」。 */
export function portLabel(port: string): string {
  return port && port !== '0' ? port : '—'
}
