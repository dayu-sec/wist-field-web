// 流量拓扑纯函数的单测：筛选/URL 恢复、图聚合、atlas 叠加、版式、时间线、排行。
//
// 锁住设计稿 §7 的几条硬约束：
// 1) `internet` 面不得画内部东西向边；两个平面不得相加；
// 2) 未匹配 atlas 的主机/对端不被丢弃，且带「未匹配」标记；
// 3) 小流量阈值只隐藏边（计数可见、可展开），不丢数据；
// 4) 聚合边的 in/out 按相对网卡方向累加，不标注主动方。

import assert from 'node:assert/strict'
import test from 'node:test'

import {
  DEFAULT_TOPOLOGY_FILTERS,
  buildHostFlowGraph,
  buildTopologyOverlay,
  edgeDetailQuery,
  fillTimeline,
  filtersToAggregateQuery,
  layoutHostFlowGraph,
  layoutTopologyOverlay,
  parseTopologyFilters,
  peerKeyFor,
  portLabel,
  protocolLabel,
  rangeForWindow,
  topPeers,
  topPorts,
  windowPreset,
  writeTopologyFilters,
} from './flowTopology.ts'

function flowEdge(overrides = {}) {
  return {
    host_id: 'host-1',
    host_name: 'vm-web-01',
    peer_addr: '1.1.1.1',
    protocol: '6',
    peer_port: '443',
    bytes_in: 0,
    bytes_out: 0,
    packets_in: 0,
    packets_out: 0,
    windows_in: 0,
    windows_out: 0,
    first_seen: '2026-09-15T11:02:00Z',
    last_seen: '2026-09-15T11:03:00Z',
    initiator: 'unknown',
    ...overrides,
  }
}

function atlasNode(id, objectKind, objectId, label, properties = {}) {
  return { id, objectKind, objectId, layer: 'resource', label, properties }
}

function atlasEdge(id, edgeKind, source, target, properties = {}) {
  return { id, edgeKind, source, target, properties }
}

test('atlas 叠加：只画有流量主机时保留有流量的源与命中对端，其余计数可见', () => {
  const { graph, domains } = atlasFixture()
  const internet = buildTopologyOverlay({
    domains,
    graphs: [graph],
    plane: 'internet',
    edges: [flowEdge({ peer_addr: '8.8.8.8', bytes_out: 500 })],
    onlyTrafficHosts: true,
  })
  assert.equal(internet.counts.atlasHosts, 2)
  assert.equal(internet.counts.shownHosts, 1)
  assert.equal(internet.hosts.length, 1)
  assert.equal(internet.hosts[0].id, 'host-1')
  assert.equal(internet.domains.length, 1)
  assert.equal(internet.domains[0].segments.length, 1)

  // full 面对端命中另一台 atlas 主机时，两端都应保留。
  const full = buildTopologyOverlay({
    domains,
    graphs: [graph],
    plane: 'full',
    edges: [flowEdge({ peer_addr: '10.0.2.11', bytes_out: 700 })],
    onlyTrafficHosts: true,
  })
  assert.equal(full.counts.shownHosts, 2)
  assert.equal(full.edges.length, 1)

  // 没有任何流量时，只流量模式下不画主机与域容器。
  const none = buildTopologyOverlay({
    domains,
    graphs: [graph],
    plane: 'full',
    edges: [],
    onlyTrafficHosts: true,
  })
  assert.equal(none.counts.shownHosts, 0)
  assert.equal(none.domains.length, 0)
})

test('筛选 URL：空 min_bytes 回落默认，min_bytes=0 与 all_hosts 可往返，IPv6 原样保留', () => {
  const parsed = parseTopologyFilters(
    new URLSearchParams({
      min_bytes: '   ',
      all_hosts: '1',
      peer: '2001:db8::1',
      port: '0',
    }),
  )
  assert.equal(parsed.minBytes, 1024, '空参数不能当成 0')
  assert.equal(parsed.showAllHosts, true)
  assert.equal(parsed.peer, '2001:db8::1', 'IPv6 原样保留')
  assert.equal(parsed.port, '0')

  const zero = parseTopologyFilters(
    writeTopologyFilters({ ...DEFAULT_TOPOLOGY_FILTERS, minBytes: 0, showAllHosts: true }),
  )
  assert.equal(zero.minBytes, 0, 'min_bytes=0 是显式值，不能被当成默认')
  assert.equal(zero.showAllHosts, true)

  // NaN 阈值按默认处理，不写出非法查询串。
  const nanParams = writeTopologyFilters({ ...DEFAULT_TOPOLOGY_FILTERS, minBytes: Number.NaN })
  assert.equal(nanParams.toString(), '')
  const nanQuery = filtersToAggregateQuery(
    { ...DEFAULT_TOPOLOGY_FILTERS, minBytes: Number.NaN },
    new Date('2026-09-15T12:00:00Z'),
  )
  assert.equal(nanQuery.minBytes, 1024)
})

test('时间窗预设：非法值回落 1h，范围与桶宽自洽', () => {
  assert.equal(windowPreset('7d').bucketSeconds, 3600)
  assert.equal(windowPreset('nope').id, '1h')
  const range = rangeForWindow('24h', new Date('2026-09-15T12:00:00Z'))
  assert.equal(range.since, '2026-09-14T12:00:00.000Z')
  assert.equal(range.until, '2026-09-15T12:00:00.000Z')
  assert.equal(range.bucketSeconds, 900)
})

test('主机流量图：同对端多协议/端口合并成一条视觉边，明细保留在 rawEdges', () => {
  const empty = buildHostFlowGraph([])
  assert.equal(empty.nodes.length, 0)
  assert.equal(empty.edges.length, 0)

  const graph = buildHostFlowGraph([
    flowEdge({ peer_addr: '1.1.1.1', protocol: '6', peer_port: '443', bytes_out: 100, packets_out: 2, windows_out: 1 }),
    flowEdge({ peer_addr: '1.1.1.1', protocol: '17', peer_port: '53', bytes_out: 50, packets_out: 1, windows_out: 1 }),
  ])
  assert.equal(graph.nodes.filter((node) => node.kind === 'peer').length, 1, '同一对端只一个节点')
  assert.equal(graph.edges.length, 1, '同对端只画一条视觉边，避免标注重叠')
  const edge = graph.edges[0]
  assert.equal(edge.bytesOut, 150)
  assert.equal(edge.packetsOut, 3)
  assert.equal(edge.rawEdges.length, 2, '协议/端口明细保留在 rawEdges')
  assert.equal(edge.protocol, '', '协议不一致时不冒充单一协议')
  assert.equal(edge.peerPort, '', '端口不一致时不冒充单一端口')
  const peer = graph.nodes.find((node) => node.kind === 'peer')
  assert.equal(peer.bytesOut, 150)

  const single = buildHostFlowGraph([
    flowEdge({ peer_addr: '2.2.2.2', protocol: '17', peer_port: '53', bytes_out: 80 }),
  ])
  assert.equal(single.edges[0].protocol, '17')
  assert.equal(single.edges[0].peerPort, '53')

  const overflow = buildHostFlowGraph(
    [
      flowEdge({ peer_addr: '1.1.1.1', bytes_out: 300, packets_out: 3, windows_out: 2 }),
      flowEdge({ peer_addr: '2.2.2.2', bytes_out: 200, packets_out: 4, windows_out: 3 }),
      flowEdge({ peer_addr: '3.3.3.3', bytes_out: 100, packets_out: 5, windows_out: 1 }),
    ],
    { maxPeersPerHost: 1 },
  )
  assert.equal(overflow.otherPeers, 2)
  const otherEdge = overflow.edges.find((edge) => edge.peerKey === '__other__')
  assert.ok(otherEdge)
  assert.equal(otherEdge.bytesOut, 300)
  assert.equal(otherEdge.packetsOut, 9)
  assert.equal(otherEdge.windowsOut, 4)
  assert.equal(otherEdge.rawEdges.length, 2)
})

test('atlas 叠加：主机名兜底匹配、internet 面 EIP 仍进 EIP 节点', () => {
  const { graph, domains } = atlasFixture()
  const overlay = buildTopologyOverlay({
    domains,
    graphs: [graph],
    plane: 'internet',
    // host_id 不在 atlas 里，但 host_name 对得上；对端是 EIP。
    edges: [
      flowEdge({
        host_id: 'unknown-id',
        host_name: 'vm-web-01',
        peer_addr: '203.0.113.10',
        bytes_out: 900,
      }),
    ],
    onlyTrafficHosts: true,
  })
  const host = overlay.nodes.find((node) => node.id === 'host:host-1')
  assert.ok(host)
  assert.equal(host.matchBasis, 'host_name')
  // host-1（有流量的源）与 EIP 绑定主机 host-2 都被保留。
  assert.equal(overlay.counts.shownHosts, 2)
  assert.ok(overlay.nodes.some((node) => node.id === 'host:host-2'))
  const eip = overlay.nodes.find((node) => node.id === 'eip:203.0.113.10')
  assert.ok(eip)
  assert.equal(eip.kind, 'eip')
  assert.equal(overlay.counts.eipPeers, 1)
  const edge = overlay.edges.find((item) => item.target === 'eip:203.0.113.10')
  assert.ok(edge)
  assert.equal(edge.matchBasis, 'eip')
})

test('atlas 叠加：多网卡主机按主机 id 去重，多个 IP 都能匹配到同一台主机', () => {
  const { graph, domains } = atlasFixture()
  const multiNic = {
    ...graph,
    nodes: [...graph.nodes],
    edges: [
      ...graph.edges,
      atlasEdge('e6', 'host_network_assoc', 'host:1', 'network:a', { ipAddr: '10.0.9.11' }),
    ],
  }
  const overlay = buildTopologyOverlay({
    domains,
    graphs: [multiNic],
    plane: 'full',
    edges: [flowEdge({ host_id: 'host-2', peer_addr: '10.0.9.11', bytes_out: 500 })],
    onlyTrafficHosts: true,
  })
  assert.equal(overlay.counts.atlasHosts, 2, '多网卡主机不能算成两台')
  assert.equal(overlay.counts.shownHosts, 2)
  assert.equal(overlay.hosts.length, 2)
  const host1 = overlay.hosts.find((host) => host.id === 'host-1')
  assert.deepEqual(host1.ips, ['10.0.1.11', '10.0.9.11'])
  const edge = overlay.edges[0]
  assert.equal(edge.source, 'host:host-2')
  assert.equal(edge.target, 'host:host-1')
  assert.equal(edge.matchBasis, 'ip')
})

/** 最小的 atlas 图：一个域、两个网段、两台主机（host-1 在 seg-a，host-2 在 seg-b），host-2 绑 EIP。 */
function atlasFixture() {
  const graph = {
    nodes: [
      atlasNode('domain:1', 'NetworkDomain', 'd-1', 'vpc-prod'),
      atlasNode('network:a', 'NetworkSegment', 'seg-a', 'subnet-a', {
        networkDomainId: 'd-1',
        cidr: '10.0.1.0/24',
      }),
      atlasNode('network:b', 'NetworkSegment', 'seg-b', 'subnet-b', {
        networkDomainId: 'd-1',
        cidr: '10.0.2.0/24',
      }),
      atlasNode('host:1', 'HostInventory', 'host-1', 'vm-web-01'),
      atlasNode('host:2', 'HostInventory', 'host-2', 'vm-db-01', {
        publicIps: ['198.51.100.7'],
      }),
      atlasNode('eip:1', 'ElasticIp', 'eip-1', '203.0.113.10'),
    ],
    edges: [
      atlasEdge('e1', 'network_domain_assoc', 'network:a', 'domain:1'),
      atlasEdge('e2', 'network_domain_assoc', 'network:b', 'domain:1'),
      atlasEdge('e3', 'host_network_assoc', 'host:1', 'network:a', { ipAddr: '10.0.1.11' }),
      atlasEdge('e4', 'host_network_assoc', 'host:2', 'network:b', { ipAddr: '10.0.2.11' }),
      atlasEdge('e5', 'eip_host_assoc', 'eip:1', 'host:2'),
    ],
    metadata: { queryTime: '2026-09-15T12:00:00Z', hostCount: 2, processCount: 0 },
  }
  const domains = [
    {
      id: 'd-1',
      externalRef: 'vpc-1',
      name: 'vpc-prod',
      cidr: '10.0.0.0/16',
      cloudAccount: null,
      stale: false,
      staleAt: null,
      hostCount: 2,
      segments: [
        { id: 'seg-a', name: 'subnet-a', cidr: '10.0.1.0/24', hostCount: 1 },
        { id: 'seg-b', name: 'subnet-b', cidr: '10.0.2.0/24', hostCount: 1 },
      ],
    },
  ]
  return { graph, domains }
}

test('筛选条件写入 URL 后可原样恢复；默认值不写进 URL', () => {
  const defaults = writeTopologyFilters(DEFAULT_TOPOLOGY_FILTERS)
  assert.equal(defaults.toString(), '')

  const filters = {
    plane: 'full',
    hostId: 'host-1',
    peer: '1.1.1.1',
    direction: 'out',
    protocol: '6',
    port: '443',
    exclude: '1.1.1.1, 2.2.2.2',
    minBytes: 0,
    windowId: '7d',
    collapse24: true,
    view: 'atlas',
    layer: 'container',
    showAllHosts: true,
  }
  const params = writeTopologyFilters(filters)
  const restored = parseTopologyFilters(params)
  assert.deepEqual(restored, {
    ...filters,
    exclude: '1.1.1.1,2.2.2.2',
  })
})

test('URL 里的非法/半截筛选回落默认，不发给服务端', () => {
  const parsed = parseTopologyFilters(
    new URLSearchParams({
      plane: 'all',
      peer: '183.',
      direction: 'sideways',
      protocol: '47',
      port: '70000',
      exclude: '183., 9.9.9.9',
      min_bytes: '-1',
      window: '30d',
      layer: 'nope',
    }),
  )
  assert.equal(parsed.plane, 'internet')
  assert.equal(parsed.peer, '')
  assert.equal(parsed.direction, '')
  assert.equal(parsed.protocol, '')
  assert.equal(parsed.port, '')
  assert.equal(parsed.exclude, '9.9.9.9')
  assert.equal(parsed.minBytes, 1024)
  assert.equal(parsed.windowId, '1h')
  assert.equal(parsed.layer, 'physical')
  assert.equal(parsed.showAllHosts, false)
})

test('查询参数只带完整 IP / 合法端口，桶宽跟着时间窗走', () => {
  const now = new Date('2026-09-15T12:00:00Z')
  const query = filtersToAggregateQuery(
    {
      ...DEFAULT_TOPOLOGY_FILTERS,
      plane: 'full',
      peer: '183.',
      port: '70000',
      exclude: '4.4.4.4, bad',
      windowId: '24h',
      minBytes: 10240,
    },
    now,
  )
  assert.equal(query.plane, 'full')
  assert.equal(query.peer, undefined)
  assert.equal(query.port, undefined)
  assert.equal(query.exclude, '4.4.4.4')
  assert.equal(query.minBytes, 10240)
  assert.equal(query.bucketSeconds, 900)
  assert.equal(query.until, '2026-09-15T12:00:00.000Z')
  assert.equal(query.since, '2026-09-14T12:00:00.000Z')
})

test('查询参数完整透传：主机/对端/方向/协议/端口/排除/阈值/时间窗', () => {
  const now = new Date('2026-09-15T12:00:00Z')
  const query = filtersToAggregateQuery(
    {
      ...DEFAULT_TOPOLOGY_FILTERS,
      plane: 'full',
      hostId: '  host-1  ',
      peer: ' 1.1.1.1 ',
      direction: 'in',
      protocol: '6',
      port: ' 443 ',
      exclude: '2.2.2.2, bad',
      minBytes: 10,
      windowId: '15m',
    },
    now,
  )
  assert.deepEqual(query, {
    plane: 'full',
    hostId: 'host-1',
    peer: '1.1.1.1',
    direction: 'in',
    protocol: '6',
    port: '443',
    exclude: '2.2.2.2',
    minBytes: 10,
    since: '2026-09-15T11:45:00.000Z',
    until: '2026-09-15T12:00:00.000Z',
    limit: 200,
    bucketSeconds: 60,
  })
})

test('主机流量图：同一对端分向累加，不把 in/out 混成一个数', () => {
  const graph = buildHostFlowGraph([
    flowEdge({ bytes_out: 200, packets_out: 2, windows_out: 2 }),
    flowEdge({
      direction: 'in',
      bytes_in: 100,
      packets_in: 1,
      windows_in: 1,
      peer_port: '443',
    }),
  ])
  assert.equal(graph.hostCount, 1)
  assert.equal(graph.peerCount, 1)
  assert.equal(graph.otherPeers, 0)
  const host = graph.nodes.find((node) => node.kind === 'host')
  assert.equal(host.label, 'vm-web-01')
  assert.equal(host.bytesIn, 100)
  assert.equal(host.bytesOut, 200)
  assert.equal(graph.edges.length, 1)
  assert.equal(graph.edges[0].bytesIn, 100)
  assert.equal(graph.edges[0].bytesOut, 200)
  assert.equal(graph.edges[0].packetsIn, 1)
  assert.equal(graph.edges[0].packetsOut, 2)
  assert.equal(graph.edges[0].rawEdges.length, 2)
})

test('按 /24 折叠对端：同一前缀合并成一个节点并保留原始地址', () => {
  const graph = buildHostFlowGraph(
    [
      flowEdge({ peer_addr: '1.1.1.1', bytes_out: 100 }),
      flowEdge({ peer_addr: '1.1.1.2', bytes_out: 50 }),
      flowEdge({ peer_addr: '2.2.2.2', bytes_out: 70 }),
    ],
    { collapse24: true },
  )
  const peers = graph.nodes.filter((node) => node.kind === 'peer')
  assert.equal(peers.length, 2)
  const prefix = peers.find((node) => node.peerKey === '1.1.1.0/24')
  assert.ok(prefix)
  assert.equal(prefix.label, '1.1.1.0/24')
  assert.equal(prefix.bytesOut, 150)
  assert.deepEqual(prefix.ips, ['1.1.1.1', '1.1.1.2'])
  assert.equal(peerKeyFor('1.1.1.1', true).key, '1.1.1.0/24')
  // IPv6 不按 IPv4 的 /24 折叠。
  assert.equal(peerKeyFor('2001:db8::1', true).key, '2001:db8::1')
})

test('对端超过上限时聚合为「其他」并保留原始边', () => {
  const graph = buildHostFlowGraph(
    [
      flowEdge({ peer_addr: '1.1.1.1', bytes_out: 300 }),
      flowEdge({ peer_addr: '2.2.2.2', bytes_out: 200 }),
      flowEdge({ peer_addr: '3.3.3.3', bytes_out: 100 }),
    ],
    { maxPeersPerHost: 1 },
  )
  assert.equal(graph.peerCount, 1)
  assert.equal(graph.otherPeers, 2)
  const other = graph.nodes.find((node) => node.kind === 'other')
  assert.ok(other)
  assert.equal(other.bytesOut, 300)
  const otherEdge = graph.edges.find((edge) => edge.peerKey === '__other__')
  assert.ok(otherEdge)
  assert.equal(otherEdge.rawEdges.length, 2)
})

test('atlas 叠加：internet 面不画内部东西向边，对端归入 Internet', () => {
  const { graph, domains } = atlasFixture()
  const overlay = buildTopologyOverlay({
    domains,
    graphs: [graph],
    plane: 'internet',
    edges: [
      flowEdge({ peer_addr: '8.8.8.8', bytes_out: 500 }),
      // 另一个 atlas 主机的私网地址：internet 面不得把它连成主机↔主机边。
      flowEdge({ peer_addr: '10.0.2.11', bytes_out: 400 }),
    ],
  })
  const internet = overlay.nodes.find((node) => node.id === 'external:internet')
  assert.ok(internet)
  assert.equal(internet.kind, 'external')
  const hostHost = overlay.edges.filter((edge) => edge.target.startsWith('host:'))
  assert.equal(hostHost.length, 0, 'internet 面不应出现内部主机↔主机边')
  const toInternet = overlay.edges.find((edge) => edge.target === 'external:internet')
  assert.ok(toInternet)
  assert.equal(toInternet.bytesOut, 900)
  assert.equal(toInternet.peerAddrs.length, 2)
  assert.equal(overlay.counts.internetPeers, 2)
})

test('atlas 叠加：full 面按 IP 匹配主机，跨网段/跨网域高亮', () => {
  const { graph, domains } = atlasFixture()
  const overlay = buildTopologyOverlay({
    domains,
    graphs: [graph],
    plane: 'full',
    edges: [flowEdge({ peer_addr: '10.0.2.11', bytes_out: 700 })],
  })
  assert.equal(overlay.edges.length, 1)
  const edge = overlay.edges[0]
  assert.equal(edge.source, 'host:host-1')
  assert.equal(edge.target, 'host:host-2')
  assert.equal(edge.matchBasis, 'ip')
  assert.equal(edge.crossSegment, true)
  assert.equal(edge.crossDomain, false)
  assert.equal(edge.bytesOut, 700)
  assert.equal(overlay.counts.matchedPeers, 1)
  assert.equal(overlay.counts.atlasHosts, 2)
  // 域 → 网段 → 主机结构与 atlas 一致。
  assert.equal(overlay.domains.length, 1)
  assert.equal(overlay.domains[0].segments.length, 2)
})

test('atlas 叠加：EIP 匹配到绑定主机的 EIP 节点，未匹配对端进独立桶', () => {
  const { graph, domains } = atlasFixture()
  const overlay = buildTopologyOverlay({
    domains,
    graphs: [graph],
    plane: 'full',
    edges: [
      flowEdge({ peer_addr: '203.0.113.10', bytes_out: 1000 }),
      flowEdge({ peer_addr: '9.9.9.9', bytes_out: 50 }),
    ],
  })
  const eipNode = overlay.nodes.find((node) => node.id === 'eip:203.0.113.10')
  assert.ok(eipNode)
  assert.equal(eipNode.kind, 'eip')
  assert.equal(eipNode.hostId, 'host-2')
  assert.equal(overlay.counts.eipPeers, 1)

  const unmatchedNode = overlay.nodes.find((node) => node.id === 'external:unmatched-peer')
  assert.ok(unmatchedNode)
  assert.equal(unmatchedNode.matched, false)
  const unmatchedEdge = overlay.edges.find((edge) => edge.target === 'external:unmatched-peer')
  assert.ok(unmatchedEdge)
  assert.equal(unmatchedEdge.matchBasis, 'unmatched')
  assert.equal(overlay.counts.unmatchedPeers, 1)
})

test('atlas 叠加：未归属主机不丢弃，带未匹配标记；Default-VPC 被过滤', () => {
  const { graph } = atlasFixture()
  const domains = [
    {
      id: 'd-default',
      externalRef: 'vpc-default',
      name: 'Default-VPC',
      cidr: '172.17.0.0/16',
      cloudAccount: null,
      stale: false,
      staleAt: null,
      hostCount: 1,
      segments: [],
    },
    {
      id: 'd-1',
      externalRef: 'vpc-1',
      name: 'vpc-prod',
      cidr: '10.0.0.0/16',
      cloudAccount: null,
      stale: false,
      staleAt: null,
      hostCount: 2,
      segments: [],
    },
  ]
  const overlay = buildTopologyOverlay({
    domains,
    graphs: [graph],
    plane: 'internet',
    edges: [flowEdge({ host_id: 'ghost-host', host_name: 'ghost', peer_addr: '8.8.8.8' })],
  })
  assert.equal(overlay.domains.some((domain) => domain.id === 'd-default'), false)
  const ghost = overlay.nodes.find((node) => node.id === 'unmatched-host:ghost-host')
  assert.ok(ghost)
  assert.equal(ghost.matched, false)
  assert.equal(ghost.matchBasis, 'unmatched')
  assert.equal(overlay.counts.unmatchedHosts, 1)
})

test('版式是确定性的：所有节点与边都落在画布范围内', () => {
  const graph = buildHostFlowGraph([
    flowEdge({ peer_addr: '1.1.1.1', bytes_out: 300 }),
    flowEdge({ peer_addr: '2.2.2.2', protocol: '17', peer_port: '53', bytes_out: 100 }),
  ])
  const layout = layoutHostFlowGraph(graph)
  assert.equal(layout.nodes.length, 3)
  assert.equal(layout.edges.length, 2)
  for (const node of layout.nodes) {
    assert.ok(node.x >= 0 && node.y >= 0)
    assert.ok(node.x + node.width <= layout.width)
    assert.ok(node.y + node.height <= layout.height)
  }
  const again = layoutHostFlowGraph(graph)
  assert.deepEqual(again, layout)

  const { graph: atlasGraph, domains } = atlasFixture()
  const overlay = buildTopologyOverlay({
    domains,
    graphs: [atlasGraph],
    plane: 'full',
    edges: [
      flowEdge({ peer_addr: '10.0.2.11', bytes_out: 700 }),
      flowEdge({ host_id: 'ghost', host_name: 'ghost', peer_addr: '9.9.9.9', bytes_out: 10 }),
    ],
  })
  const topo = layoutTopologyOverlay(overlay)
  assert.ok(topo.containers.some((box) => box.kind === 'domain'))
  assert.ok(topo.containers.some((box) => box.kind === 'segment'))
  assert.ok(topo.containers.some((box) => box.kind === 'unmatched'))
  assert.ok(topo.nodes.length >= 3)
  assert.equal(topo.edges.length, overlay.edges.length)
  // 所有边都是正交折线（相邻点共 x 或共 y），不会出现斜线乱穿。
  for (const edge of topo.edges) {
    assert.ok(edge.points && edge.points.length >= 2)
    assert.equal(edge.points[0].x, edge.x1)
    assert.equal(edge.points[edge.points.length - 1].x, edge.x2)
    assert.equal(edge.points.length, 4)
    for (let index = 1; index < edge.points.length; index += 1) {
      const prev = edge.points[index - 1]
      const current = edge.points[index]
      assert.ok(prev.x === current.x || prev.y === current.y, '正交折线的相邻段必须轴对齐')
    }
  }
  for (const node of topo.nodes) {
    assert.ok(node.x >= 0 && node.y >= 0)
    assert.ok(node.x + node.width <= topo.width)
    assert.ok(node.y + node.height <= topo.height)
  }
  for (const box of topo.containers) {
    assert.ok(box.x >= 0 && box.y >= 0)
    assert.ok(box.x + box.width <= topo.width)
    assert.ok(box.y + box.height <= topo.height)
  }
  // 同一网域的网段竖排（不再横向排开），外部列在内容右侧。
  const segments = topo.containers.filter((box) => box.kind === 'segment')
  const domainBoxes = topo.containers.filter((box) => box.kind === 'domain')
  for (const segment of segments) {
    assert.ok(segment.x >= domainBoxes[0].x)
  }
  assert.deepEqual(layoutTopologyOverlay(overlay), topo)
})

test('时间线补齐空桶并按桶对齐；排行按总字节降序', () => {
  const filled = fillTimeline(
    [
      { start: '2026-09-15T11:01:00Z', bytes_in: 10, bytes_out: 20, packets_in: 1, packets_out: 2, windows: 3, peers: 1 },
    ],
    '2026-09-15T11:00:30Z',
    '2026-09-15T11:03:10Z',
    60,
  )
  assert.equal(filled.length, 4)
  assert.equal(filled[0].start, '2026-09-15T11:00:00.000Z')
  assert.equal(filled[0].bytesOut, 0)
  assert.equal(filled[1].bytesOut, 20)
  assert.equal(filled[2].bytesIn, 0)
  assert.equal(filled[3].start, '2026-09-15T11:03:00.000Z')

  const edges = [
    flowEdge({ peer_addr: '1.1.1.1', bytes_in: 10, bytes_out: 20, packets_in: 1, packets_out: 2, windows_in: 1, windows_out: 2 }),
    flowEdge({ peer_addr: '1.1.1.1', bytes_out: 100, bytes_in: 5, windows_out: 1 }),
    flowEdge({ peer_addr: '2.2.2.2', protocol: '17', peer_port: '53', bytes_out: 200 }),
  ]
  const peers = topPeers(edges)
  assert.equal(peers[0].key, '2.2.2.2')
  assert.equal(peers[0].bytes, 200)
  assert.equal(peers[1].key, '1.1.1.1')
  assert.equal(peers[1].bytes, 135)
  assert.equal(peers[1].hosts, 1)

  const ports = topPorts(edges, 1)
  assert.equal(ports.length, 1)
  assert.equal(ports[0].key, '17/53')
})

test('主机流量图版式：同一主机的对端竖排，边标注落在两列之间的空白区', () => {
  const graph = buildHostFlowGraph([
    flowEdge({ peer_addr: '1.1.1.1', bytes_out: 300 }),
    flowEdge({ peer_addr: '2.2.2.2', bytes_out: 200 }),
    flowEdge({ peer_addr: '3.3.3.3', bytes_out: 100 }),
  ])
  const layout = layoutHostFlowGraph(graph)
  const host = layout.nodes.find((node) => node.data.kind === 'host')
  const peers = layout.nodes.filter((node) => node.data.kind === 'peer')
  assert.equal(peers.length, 3)
  // 对端同一列，纵向排开，不会出现「连线穿过前一个对端卡片」。
  assert.equal(peers[0].x, peers[1].x)
  assert.equal(peers[1].x, peers[2].x)
  assert.ok(peers[0].y < peers[1].y && peers[1].y < peers[2].y)
  // 主机与对端两列之间留出足够给边标注的宽度。
  assert.ok(peers[0].x - (host.x + host.width) >= 200)
  for (const edge of layout.edges) {
    const label = edge.label
    assert.ok(label, '边应带标注位置')
    assert.ok(label.x > host.x + host.width, '边标注应在主机卡片右侧之外')
    assert.ok(label.x < peers[0].x, '边标注应在对端卡片左侧之外')
    assert.equal(edge.labelAnchor, 'end', '标注贴近对端右对齐')
  }
})

test('主机流量图：扇出多对端时每个对端一行一标注，纵向不重叠', () => {
  const rows = []
  for (let index = 0; index < 12; index += 1) {
    for (const [protocol, port] of [
      ['6', '443'],
      ['6', '80'],
      ['17', '53'],
    ]) {
      rows.push(
        flowEdge({
          peer_addr: `9.9.9.${index + 1}`,
          protocol,
          peer_port: port,
          bytes_out: 1000 - index * 10,
        }),
      )
    }
  }
  const graph = buildHostFlowGraph(rows)
  assert.equal(graph.nodes.filter((node) => node.kind === 'peer').length, 12)
  assert.equal(graph.edges.length, 12, '12 个对端只产生 12 条视觉边，而不是 36 条')
  assert.ok(graph.edges.every((edge) => edge.rawEdges.length === 3))

  const layout = layoutHostFlowGraph(graph)
  assert.equal(layout.edges.length, 12)
  const labels = layout.edges.map((edge) => edge.label).filter(Boolean)
  assert.equal(labels.length, 12)
  const sortedY = labels.map((label) => label.y).sort((left, right) => left - right)
  for (let index = 1; index < sortedY.length; index += 1) {
    assert.ok(
      sortedY[index] - sortedY[index - 1] >= 55,
      '相邻对端的标注至少隔开一行，不再叠在一起',
    )
  }
  assert.ok(labels.every((label) => label.x > 0 && label.y > 0))
})

test('时间线：非法时间返回空、乱序桶仍按时间对齐、上限截断', () => {
  assert.deepEqual(fillTimeline([], 'bad', '2026-09-15T11:15:00Z', 60), [])
  assert.equal(fillTimeline([], '2026-09-15T11:00:00Z', '2026-09-15T12:00:00Z', 60, 3).length, 3)
  const filled = fillTimeline(
    [
      { start: '2026-09-15T11:02:00Z', bytes_in: 3, bytes_out: 4, packets_in: 1, packets_out: 1, windows: 2, peers: 1 },
      { start: '2026-09-15T11:00:00Z', bytes_in: 1, bytes_out: 2, packets_in: 1, packets_out: 1, windows: 1, peers: 1 },
    ],
    '2026-09-15T11:00:00Z',
    '2026-09-15T11:03:00Z',
    60,
  )
  assert.equal(filled.length, 3)
  assert.equal(filled[0].bytesOut, 2)
  assert.equal(filled[1].bytesOut, 0)
  assert.equal(filled[2].bytesOut, 4)
})

test('排行与标签：并列按 key 排序、主机数去重、limit 0 返回空、标签可读', () => {
  const edges = [
    flowEdge({ host_id: 'host-1', peer_addr: '2.2.2.2', bytes_out: 100 }),
    flowEdge({ host_id: 'host-2', peer_addr: '2.2.2.2', bytes_out: 100 }),
    flowEdge({ host_id: 'host-1', peer_addr: '1.1.1.1', bytes_out: 200 }),
  ]
  const peers = topPeers(edges)
  assert.equal(peers[0].key, '1.1.1.1')
  assert.equal(peers[1].key, '2.2.2.2')
  assert.equal(peers[1].hosts, 2, '同一对端出现的主机数去重')
  assert.deepEqual(topPeers(edges, 0), [])
  assert.deepEqual(topPorts(edges, 0), [])
  assert.equal(protocolLabel('6'), 'TCP')
  assert.equal(protocolLabel('58'), 'ICMPv6')
  assert.equal(protocolLabel('99'), '99')
  assert.equal(portLabel('443'), '443')
  assert.equal(portLabel('0'), '—', 'ICMP 的 0 端口不当真端口显示')
})

test('边下钻查询带 host + peer + protocol + peer_port，并沿用平面与聚合筛选', () => {
  const edge = flowEdge({ peer_addr: '1.1.1.1', protocol: '6', peer_port: '443' })
  const query = edgeDetailQuery(edge, '2026-09-15T11:00:00Z', '2026-09-15T12:00:00Z', {
    plane: 'internet',
  })
  assert.deepEqual(query, {
    plane: 'internet',
    hostId: 'host-1',
    peer: '1.1.1.1',
    protocol: '6',
    peerPort: '443',
    since: '2026-09-15T11:00:00Z',
    until: '2026-09-15T12:00:00Z',
    limit: 500,
  })

  // full 面 + 方向 + 端口 + 排除：明细必须和聚合同一口径，否则会混入被筛掉的行。
  const scoped = edgeDetailQuery(edge, '2026-09-15T11:00:00Z', '2026-09-15T12:00:00Z', {
    plane: 'full',
    direction: 'out',
    port: '50000',
    exclude: '9.9.9.9, bad-ip',
  })
  assert.equal(scoped.plane, 'full')
  assert.equal(scoped.direction, 'out')
  assert.equal(scoped.port, '50000')
  assert.equal(scoped.exclude, '9.9.9.9', '半截排除地址不发给服务端')

  // 非法端口不写入查询。
  const badPort = edgeDetailQuery(edge, 'a', 'b', { plane: 'full', port: 'notaport' })
  assert.equal(badPort.port, undefined)
})

test('主机流量图：空白 host_name 回落 host_id，且不重复当副标题', () => {
  const graph = buildHostFlowGraph([
    flowEdge({ host_id: 'host-1', host_name: '   ', peer_addr: '1.1.1.1' }),
  ])
  const host = graph.nodes.find((node) => node.kind === 'host')
  assert.equal(host.label, 'host-1')
  assert.equal(host.sublabel, undefined)
})

test('排行 limit 为负数或非数时截到 0，避免 slice 负值回绕', () => {
  const edges = [flowEdge({ peer_addr: '1.1.1.1', bytes_out: 100 })]
  assert.deepEqual(topPeers(edges, -1), [])
  assert.deepEqual(topPorts(edges, -2), [])
  assert.deepEqual(topPeers(edges, Number.NaN), [])
})

test('atlas 叠加：同一 IP 同时出现在私网与公网列表时去重', () => {
  const { graph, domains } = atlasFixture()
  const dup = {
    ...graph,
    nodes: graph.nodes.map((node) =>
      node.objectKind === 'HostInventory' && node.objectId === 'host-1'
        ? {
            ...node,
            properties: { ...node.properties, publicIps: ['10.0.1.11', '203.0.113.10'] },
          }
        : node,
    ),
  }
  const overlay = buildTopologyOverlay({
    domains,
    graphs: [dup],
    plane: 'full',
    edges: [],
    onlyTrafficHosts: false,
  })
  const host1 = overlay.hosts.find((host) => host.id === 'host-1')
  assert.equal(host1.ips.filter((ip) => ip === '10.0.1.11').length, 1)
  assert.ok(host1.ips.includes('203.0.113.10'))
})

test('atlas 叠加：EIP 绑定主机按主机 id 与 IP 匹配；跨网段边标记高亮', () => {
  const { graph, domains } = atlasFixture()
  const overlay = buildTopologyOverlay({
    domains,
    graphs: [graph],
    plane: 'full',
    edges: [
      flowEdge({ host_id: 'host-1', peer_addr: '10.0.2.11', bytes_out: 800 }),
      flowEdge({ host_id: 'host-2', peer_addr: '203.0.113.10', bytes_in: 400 }),
    ],
    onlyTrafficHosts: false,
  })
  const cross = overlay.edges.find((edge) => edge.target === 'host:host-2')
  assert.ok(cross)
  assert.equal(cross.crossDomain, false)
  assert.equal(cross.crossSegment, true)
  const eipEdge = overlay.edges.find((edge) => edge.target === 'eip:203.0.113.10')
  assert.ok(eipEdge)
  assert.equal(eipEdge.matchBasis, 'eip')
})
