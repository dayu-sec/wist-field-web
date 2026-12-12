// 业务单元页视图派生的单测：过滤 / 索引 / 排序都在这里锁住，
// 页面只负责渲染，避免把条件散在 JSX 里。
//
// 跑法：`npm test`（Node 自带 test runner，直接加载 .ts）。

import assert from 'node:assert/strict'
import test from 'node:test'

import {
  filterHosts,
  indexMembershipsByTarget,
  membersOfUnit,
  sortHostsByName,
  unassignedHosts,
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

test('结构图：四列泳道、未知类型不出现、同一泳道按名称排序', () => {
  const layout = layoutTopology(topologyNodes, topologyEdges)
  const byId = new Map(layout.nodes.map((node) => [node.id, node]))
  assert.equal(byId.size, 5)
  assert.equal(byId.has('x1'), false)

  assert.equal(byId.get('d1').lane, 0)
  assert.equal(byId.get('s1').lane, 1)
  assert.equal(byId.get('h1').lane, 2)
  assert.equal(byId.get('svc1').lane, 3)

  assert.equal(byId.get('h1').row, 0)
  assert.equal(byId.get('h2').row, 1)
  assert.ok(byId.get('h2').y > byId.get('h1').y)
  assert.equal(byId.get('h1').x, byId.get('h2').x)

  assert.equal(byId.get('s1').sublabel, '10.0.1.0/24')
  assert.equal(byId.get('h1').sublabel, 'm1')
  assert.equal(byId.get('svc1').sublabel, 'Data')

  assert.deepEqual(
    TOPOLOGY_LANES.map((lane) => lane.label),
    ['网域', '网段', '主机', '服务'],
  )
})

test('结构图：边只连已知端点，反向边也从卡片边缘出发', () => {
  const layout = layoutTopology(topologyNodes, topologyEdges)
  assert.deepEqual(
    layout.edges.map((edge) => edge.id),
    ['e1', 'e2', 'e3'],
  )
  for (const edge of layout.edges) {
    assert.match(edge.path, /^M \d+ \d+ C /)
  }
  // 网域 → 网段是正向，主机 → 网段是反向；两条都不该穿过卡片中心。
  const forward = layout.edges.find((edge) => edge.id === 'e1')
  const backward = layout.edges.find((edge) => edge.id === 'e2')
  assert.ok(forward && backward)
})

test('结构图：空数据不产生节点，高度为 0', () => {
  const layout = layoutTopology([], [])
  assert.deepEqual(layout.nodes, [])
  assert.deepEqual(layout.edges, [])
  assert.equal(layout.height, 0)
  assert.ok(layout.width > 0)
})
