// 页面数据 JSON 导出：给各页面「复制数据 JSON」按钮 / 外部 AI 分析用。
//
// 导出的是当前页面**已经加载**的数据（列表、筛选条件、当前视图派生的图等），
// 不重新拉接口、不裁剪字段。外层包一层 schema / exported_at / page，便于分析方
// 识别这份 JSON 属于哪个页面。

import type { HostProcessTopologyGraph } from '@dayu-sec/wist-atlas-graph'
import type {
  AtlasHostItem,
  FlowAggregatePage,
  FlowEdgeRow,
  FlowPeerRow,
  FlowRow,
  HostSoftwareItem,
  LibraryGroupPage,
  LibraryHostPage,
  NetworkDomainItem,
  NetworkLayer,
  PublicIpItem,
  SoftwareGroupPage,
  SoftwareHostPage,
  V2CloudNetwork,
  V2NatGateway,
  V2NetworkAcl,
  V2NetworkInterface,
  V2PublicAddress,
  V2SecurityGroup,
  V2TopologyGraph,
  V2VpcPeering,
} from './api'
import type {
  HostFlowGraph,
  RankRow,
  TimelineBucket,
  TopologyFilters,
  TopologyOverlayGraph,
} from './flowTopology'

export const PAGE_DATA_EXPORT_SCHEMA = 'wist.page_data.export/v1'

export type PageDataExport<T = unknown> = {
  schema: typeof PAGE_DATA_EXPORT_SCHEMA
  exported_at: string
  page: string
  data: T
}

/** 组装页面数据导出对象（纯函数，便于直接跑契约测试）。 */
export function buildPageDataExport<T>(
  page: string,
  data: T,
  exportedAt: string,
): PageDataExport<T> {
  return {
    schema: PAGE_DATA_EXPORT_SCHEMA,
    exported_at: exportedAt,
    page,
    data,
  }
}

/** 导出为 2 空格缩进的 JSON 字符串。 */
export function pageDataExportJson<T>(page: string, data: T, exportedAt: string): string {
  return JSON.stringify(buildPageDataExport(page, data, exportedAt), null, 2)
}

// ---------------------------------------------------------------------------
// 网络资产
// ---------------------------------------------------------------------------

export type NetworkExportSnapshot = {
  section: string
  layer: NetworkLayer
  domains: NetworkDomainItem[] | null
  ips: PublicIpItem[] | null
  hosts: AtlasHostItem[] | null
  networkInterfaces: V2NetworkInterface[] | null
  vpcPeerings: V2VpcPeering[] | null
  cloudNetworks: V2CloudNetwork[] | null
  securityGroups: V2SecurityGroup[] | null
  natGateways: V2NatGateway[] | null
  networkAcls: V2NetworkAcl[] | null
  publicAddresses: V2PublicAddress[] | null
  interconnectTopology: V2TopologyGraph | null
  graphDomain: NetworkDomainItem | null
  graphAll: boolean
  graph: HostProcessTopologyGraph | null
  v2Topology: V2TopologyGraph | null
}

export function buildNetworkExportData(snapshot: NetworkExportSnapshot): NetworkExportSnapshot {
  return snapshot
}

// ---------------------------------------------------------------------------
// 软件资产
// ---------------------------------------------------------------------------

export type SoftwareExportSnapshot = {
  mode: string
  hostId: string
  selectedKey: string | null
  selectedLibraryKey: string | null
  query: string
  exposedOnly: boolean
  loadedOnly: boolean
  platform: string
  hosts: AtlasHostItem[] | null
  hostSoftware: HostSoftwareItem[] | null
  groups: SoftwareGroupPage | null
  selectedHosts: SoftwareHostPage | null
  libraries: LibraryGroupPage | null
  selectedLibraryHosts: LibraryHostPage | null
}

export function buildSoftwareExportData(snapshot: SoftwareExportSnapshot): SoftwareExportSnapshot {
  return snapshot
}

// ---------------------------------------------------------------------------
// 流量拓扑
// ---------------------------------------------------------------------------

export type FlowTopologyExportSnapshot = {
  filters: TopologyFilters
  range: { since: string; until: string; bucketSeconds: number } | null
  result: FlowAggregatePage | null
  atlasDomains: NetworkDomainItem[] | null
  atlasGraphs: HostProcessTopologyGraph[] | null
  hostGraph: HostFlowGraph | null
  overlay: TopologyOverlayGraph | null
  timeline: TimelineBucket[]
  peersTop: RankRow[]
  portsTop: RankRow[]
  selectedEdge: { label: string; rawEdges: FlowEdgeRow[] } | null
  detailEdge: FlowEdgeRow | null
  detailRows: FlowRow[] | null
  peerLookup: {
    addr: string
    loading: boolean
    error: string | null
    hosts: FlowPeerRow[] | null
  } | null
}

export function buildFlowTopologyExportData(
  snapshot: FlowTopologyExportSnapshot,
): FlowTopologyExportSnapshot {
  return snapshot
}
