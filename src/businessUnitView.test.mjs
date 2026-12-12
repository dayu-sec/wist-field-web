// 业务单元页视图派生的单测：过滤 / 索引 / 排序都在这里锁住，
// 页面只负责渲染，避免把条件散在 JSX 里。
//
// 跑法：`npm test`（Node 自带 test runner，直接加载 .ts）。

import assert from 'node:assert/strict'
import test from 'node:test'

import {
  filterHosts,
  indexMembershipsByTarget,
  isSystemService,
  membersOfUnit,
  sortHostsByName,
  unassignedHosts,
  withoutSystemServices,
} from './businessUnitView.ts'

const memberships = [
  { id: 'm1', businessUnitId: 'u1', targetKind: 'host', targetId: 'h1' },
  { id: 'm2', businessUnitId: 'u2', targetKind: 'host', targetId: 'h2' },
  { id: 'm3', businessUnitId: 'u1', targetKind: 'service', targetId: 'h1' },
  { id: 'm4', businessUnitId: 'u1', targetKind: 'host', targetId: 'h1' },
]

const hosts = [
  { id: 'h1', hostName: 'dev-int-datafield-01', machineId: 'AAA111' },
  { id: 'h2', hostName: 'ent-bas-pwd-01', machineId: 'BBB222' },
  { id: 'h3', hostName: 'ent-rdd-nexus-01', machineId: null },
]

test('只索引 host 归属，重复目标以后出现的为准', () => {
  const map = indexMembershipsByTarget(memberships)
  assert.equal(map.size, 2)
  assert.equal(map.get('h1').id, 'm4')
  assert.equal(map.has('h2'), true)
})

test('membersOfUnit 过滤单元与目标类型，空选中返回空数组', () => {
  assert.deepEqual(
    membersOfUnit(memberships, 'u1').map((item) => item.id),
    ['m1', 'm4'],
  )
  assert.deepEqual(membersOfUnit(memberships, null), [])
})

test('unassignedHosts 只留没有任何归属的主机，且不改入参', () => {
  const original = [...hosts]
  const result = unassignedHosts(hosts, indexMembershipsByTarget(memberships))
  assert.deepEqual(
    result.map((host) => host.id),
    ['h3'],
  )
  assert.deepEqual(hosts, original)
})

test('filterHosts 匹配主机名 / machine_id，大小写不敏感且忽略首尾空格', () => {
  assert.deepEqual(
    filterHosts(hosts, 'DEV').map((host) => host.id),
    ['h1'],
  )
  assert.deepEqual(
    filterHosts(hosts, 'bbb222').map((host) => host.id),
    ['h2'],
  )
  assert.deepEqual(
    filterHosts(hosts, '  ').map((host) => host.id),
    ['h1', 'h2', 'h3'],
  )
  // machineId 为 null 时不把字符串 "null" 拼进搜索文本。
  assert.deepEqual(filterHosts(hosts, 'null'), [])
})

test('sortHostsByName 返回新数组、按拼音序、不动入参', () => {
  const input = [
    { id: '3', hostName: '开发机-02' },
    { id: '1', hostName: '阿里云-01' },
    { id: '2', hostName: '开发机-01' },
  ]
  const sorted = sortHostsByName(input)
  assert.deepEqual(
    sorted.map((host) => host.id),
    ['1', '2', '3'],
  )
  assert.deepEqual(
    input.map((host) => host.id),
    ['3', '1', '2'],
  )
})

// 结构图布局：泳道归属、排序、边的端点与丢失处理。

import { layoutTopology, TOPOLOGY_LANES } from './businessUnitView.ts'

const topologyNodes = [
  { id: 'h2', kind: 'host', label: 'host-b', properties: { machineId: 'm2' } },
  { id: 'h1', kind: 'host', label: 'host-a', properties: { machineId: 'm1' } },
  { id: 's1', kind: 'network_segment', label: 'subnet-a', properties: { cidr: '10.0.1.0/24' } },
  { id: 'd1', kind: 'network_domain', label: 'vpc-a' },
  { id: 'svc1', kind: 'service', label: 'mysql', properties: { serviceType: 'Data' } },
  { id: 'x1', kind: 'mystery', label: '未知类型' },
]

const topologyEdges = [
  { id: 'e1', kind: 'network_domain_assoc', source: 'd1', target: 's1' },
  { id: 'e2', kind: 'host_network_assoc', source: 'h1', target: 's1' },
  { id: 'e3', kind: 'host_service_assoc', source: 'h1', target: 'svc1' },
  { id: 'e4', kind: 'host_service_assoc', source: 'h1', target: 'missing' },
]

test('结构图：自下而上四层（服务 / 主机 / 网段 / 网域）', () => {
  const layout = layoutTopology(topologyNodes, topologyEdges)
  const byId = new Map(layout.nodes.map((node) => [node.id, node]))
  // 网域单独占一层，不再并进网段；未知类型仍然不画。
  assert.equal(byId.size, 5)
  assert.equal(byId.has('x1'), false)

  assert.equal(byId.get('svc1').lane, 0)
  assert.equal(byId.get('h1').lane, 1)
  assert.equal(byId.get('s1').lane, 2)
  assert.equal(byId.get('d1').lane, 3)

  // 服务在最上面，网域在最下面。
  assert.ok(byId.get('svc1').y < byId.get('h1').y)
  assert.ok(byId.get('h1').y < byId.get('s1').y)
  assert.ok(byId.get('s1').y < byId.get('d1').y)

  // 同一层 y 相同、按名称从左到右。
  assert.equal(byId.get('h1').y, byId.get('h2').y)
  assert.ok(byId.get('h1').x < byId.get('h2').x)

  assert.equal(byId.get('s1').sublabel, '10.0.1.0/24')
  assert.equal(byId.get('d1').sublabel, null)
  assert.equal(byId.get('h1').sublabel, 'm1')
  assert.equal(byId.get('svc1').sublabel, 'Data')

  assert.deepEqual(
    TOPOLOGY_LANES.map((lane) => lane.label),
    ['服务', '主机', '网段', '网域'],
  )
  assert.ok(layout.height > 0)
  assert.ok(layout.width >= 190)
})

test('结构图：边只连已知端点，跨层时从卡片边缘起笔', () => {
  const layout = layoutTopology(topologyNodes, topologyEdges)
  // e1 网域→网段、e2 主机→网段、e3 主机→服务 都保留；e4 端点缺失丢弃。
  assert.deepEqual(
    layout.edges.map((edge) => edge.id),
    ['e1', 'e2', 'e3'],
  )
  for (const edge of layout.edges) {
    assert.match(edge.path, /^M -?\d+ -?\d+ C /)
  }
})

test('系统服务识别：k8s / 容器运行时 / 监控 agent 默认隐藏，业务组件保留', () => {
  for (const name of [
    'calico-node',
    'chronyd',
    'containerd',
    'docker-proxy',
    'etcd',
    'kube-apiserver',
    'kubelet',
    'node_exporter',
    'sshd',
    'systemd-resolved',
    'wist_agentd-187b5f38dd7fd456 (deleted)',
  ]) {
    assert.equal(isSystemService(name), true, name)
  }
  for (const name of ['mysql', 'redis', 'nginx', 'traefik', 'java', 'wparsex']) {
    assert.equal(isSystemService(name), false, name)
  }
})

test('结构图：空数据不产生节点，但保留三层高度', () => {
  const layout = layoutTopology([], [])
  assert.deepEqual(layout.nodes, [])
  assert.deepEqual(layout.edges, [])
  assert.ok(layout.height > 0)
  assert.ok(layout.width > 0)
})

test('结构图：一层放不下时按列数换行，而不是横向溢出', () => {
  const services = Array.from({ length: 5 }, (_, index) => ({
    id: `svc-${index}`,
    kind: 'service',
    label: `svc-${index}`,
  }))
  // 410px 只放得下 2 列（190 + 10 + 190 + 10 = 400）。
  const layout = layoutTopology(services, [], 410)
  const byId = new Map(layout.nodes.map((node) => [node.id, node]))

  assert.equal(byId.get('svc-0').row, 0)
  assert.equal(byId.get('svc-1').row, 0)
  assert.equal(byId.get('svc-2').row, 1)
  assert.equal(byId.get('svc-4').row, 2)
  assert.equal(byId.get('svc-0').y, byId.get('svc-1').y)
  assert.ok(byId.get('svc-2').y > byId.get('svc-0').y)
  assert.ok(byId.get('svc-1').x > byId.get('svc-0').x)
  assert.equal(layout.width, 390)
})

test('只看业务服务：系统服务节点和它的边一起移除', () => {
  const nodes = [
    { id: 'h1', kind: 'host', label: 'host-a' },
    { id: 'svc-biz', kind: 'service', label: 'mysql' },
    { id: 'svc-sys', kind: 'service', label: 'kube-proxy' },
  ]
  const edges = [
    { id: 'e1', kind: 'host_service_assoc', source: 'h1', target: 'svc-biz' },
    { id: 'e2', kind: 'host_service_assoc', source: 'h1', target: 'svc-sys' },
  ]
  const visible = withoutSystemServices(nodes, edges)
  assert.deepEqual(
    visible.nodes.map((node) => node.id),
    ['h1', 'svc-biz'],
  )
  assert.deepEqual(
    visible.edges.map((edge) => edge.id),
    ['e1'],
  )
})
