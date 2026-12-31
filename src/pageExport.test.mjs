// 页面数据 JSON 导出的单测：通用封装 + 各页面快照字段保留。

import assert from 'node:assert/strict'
import test from 'node:test'

import {
  PAGE_DATA_EXPORT_SCHEMA,
  buildFlowTopologyExportData,
  buildNetworkExportData,
  buildPageDataExport,
  buildSoftwareExportData,
  pageDataExportJson,
} from './pageExport.ts'

test('页面数据导出外层带 schema / exported_at / page，2 空格缩进', () => {
  const exported = buildPageDataExport('network', { section: 'vpc' }, '2026-12-31T00:00:00Z')
  assert.equal(exported.schema, PAGE_DATA_EXPORT_SCHEMA)
  assert.equal(exported.exported_at, '2026-12-31T00:00:00Z')
  assert.equal(exported.page, 'network')
  assert.deepEqual(exported.data, { section: 'vpc' })

  const text = pageDataExportJson('network', { section: 'vpc' }, '2026-12-31T00:00:00Z')
  assert.match(text, /\n  "schema":/)
  const parsed = JSON.parse(text)
  assert.equal(parsed.schema, PAGE_DATA_EXPORT_SCHEMA)
  assert.equal(parsed.data.section, 'vpc')
})

test('网络资产导出保留所有已加载列表与图', () => {
  const snapshot = {
    section: 'topology',
    layer: 'physical',
    domains: [{ id: 'd-1', name: 'vpc-dev', segments: [] }],
    ips: [{ address: '1.2.3.4' }],
    hosts: [{ id: 'h-1', hostName: 'host-1' }],
    networkInterfaces: [],
    vpcPeerings: [],
    cloudNetworks: [],
    securityGroups: [],
    natGateways: [],
    networkAcls: [],
    publicAddresses: [],
    interconnectTopology: { nodes: [], edges: [] },
    graphDomain: { id: 'd-1', name: 'vpc-dev', segments: [] },
    graphAll: false,
    graph: { nodes: [{ id: 'n-1' }], edges: [] },
    v2Topology: { nodes: [], edges: [] },
  }
  const exported = buildNetworkExportData(snapshot)
  assert.deepEqual(exported, snapshot)
  assert.equal(exported.domains[0].name, 'vpc-dev')
  assert.equal(exported.graph.nodes[0].id, 'n-1')
})

test('软件资产导出保留筛选条件与各视图数据', () => {
  const snapshot = {
    mode: 'by-software',
    hostId: 'h-1',
    selectedKey: 'nginx',
    selectedLibraryKey: null,
    query: 'ng',
    exposedOnly: true,
    loadedOnly: false,
    platform: 'linux',
    hosts: [{ id: 'h-1', hostName: 'host-1' }],
    hostSoftware: null,
    groups: { software: [{ key: 'nginx', hostCount: 2 }], total: 1, unnamedHostCount: 0, truncated: false },
    selectedHosts: { hosts: [{ hostId: 'h-1' }], total: 1, truncated: false },
    libraries: null,
    selectedLibraryHosts: null,
  }
  const exported = buildSoftwareExportData(snapshot)
  assert.deepEqual(exported, snapshot)
  assert.equal(exported.groups.software[0].key, 'nginx')
  assert.equal(exported.exposedOnly, true)
})

test('流量拓扑导出保留筛选、结果、派生图与选中边明细', () => {
  const snapshot = {
    filters: {
      view: 'host',
      plane: 'internet',
      windowId: '24h',
      hostId: 'h-1',
      peer: '',
      port: '',
      protocol: '',
      direction: '',
      exclude: '',
      minBytes: 0,
      collapse24: false,
      showAllHosts: false,
      layer: 'physical',
    },
    range: { since: '2026-12-30T00:00:00Z', until: '2026-12-31T00:00:00Z', bucketSeconds: 3600 },
    result: {
      plane: 'internet',
      total_edges: 1,
      hidden_edges: 0,
      truncated: false,
      edges: [{ host_id: 'h-1', peer_addr: '1.2.3.4' }],
      buckets: [],
      coverage: { truncated_windows: 0, partial_windows: 0 },
    },
    atlasDomains: null,
    atlasGraphs: null,
    hostGraph: { nodes: [{ id: 'h-1' }], edges: [{ id: 'e-1' }], hostCount: 1, peerCount: 1, otherPeers: 0 },
    overlay: null,
    timeline: [{ start: '2026-12-30T00:00:00Z', bytesIn: 1, bytesOut: 2 }],
    peersTop: [{ key: '1.2.3.4', bytesIn: 1, bytesOut: 2 }],
    portsTop: [{ key: '6/443', bytesIn: 1, bytesOut: 2 }],
    selectedEdge: { label: 'h-1 ↔ 1.2.3.4', rawEdges: [{ host_id: 'h-1' }] },
    detailEdge: { host_id: 'h-1', peer_addr: '1.2.3.4' },
    detailRows: [{ id: 'r-1' }],
    peerLookup: { addr: '1.2.3.4', loading: false, error: null, hosts: [] },
  }
  const exported = buildFlowTopologyExportData(snapshot)
  assert.deepEqual(exported, snapshot)
  assert.equal(exported.filters.windowId, '24h')
  assert.equal(exported.hostGraph.edges[0].id, 'e-1')
  assert.equal(exported.selectedEdge.rawEdges[0].host_id, 'h-1')
  assert.equal(exported.timeline[0].bytesIn, 1)
})
