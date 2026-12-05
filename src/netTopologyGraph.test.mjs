// 网络域纯函数的单测：全视角画哪些域、一个域有几台机、多张图怎么并。
//
// 锁三件事：
// 1) `Default-VPC` 和「没有主机的空壳」不进全视角；
// 2) 域的主机数按**不同主机**算（子网计数相加会把多网卡主机算多次）；
// 3) 合并多张单 VPC 图时节点/边按 id 去重，主机数相加。

import assert from 'node:assert/strict'
import test from 'node:test'

import { allViewDomains, compareDomains, domainHosts, mergeDomainGraphs } from './netTopologyGraph.ts'

/** 最小的域形状：只填被这些函数读到的字段。 */
let seq = 0
function domain(overrides) {
  return {
    id: 'd-1',
    externalRef: null,
    name: 'vpc-dev',
    cidr: '10.0.0.0/16',
    cloudAccount: null,
    stale: false,
    staleAt: null,
    hostCount: 0,
    segments: [],
    ...overrides,
  }
}

function segment(hostCount) {
  seq += 1
  return {
    id: `s-${seq}`,
    externalRef: null,
    name: 'seg',
    cidr: '10.0.1.0/24',
    gatewayIp: null,
    addressFamily: 'ipv4',
    cloudAccount: null,
    stale: false,
    hostCount,
  }
}

test('全视角：去掉 Default-VPC 和空壳，其余按主机数降序', () => {
  const domains = [
    domain({ id: 'default-vpc', name: 'Default-VPC', segments: [segment(3)], hostCount: 3 }),
    domain({ id: 'empty', name: 'vpc-ops', segments: [segment(0)], hostCount: 0 }),
    domain({ id: 'small', name: 'vpc-sec', segments: [segment(1)], hostCount: 1 }),
    domain({ id: 'big', name: 'default', segments: [segment(12)], hostCount: 12 }),
    // 端侧兜底域：名字不是 VPC，但有主机，要画。
    domain({ id: 'edge', name: 'vpc-lab', segments: [segment(2)], hostCount: 2 }),
  ]

  const ids = allViewDomains(domains).map((item) => item.id)
  assert.deepEqual(ids, ['big', 'edge', 'small'], '按主机数降序，且不含 Default-VPC / 空壳')
})

test('域的主机数取服务端的 hostCount，而不是子网相加', () => {
  // 一台机两张网卡 → 两个子网各 1：相加是 2，正确值是 1。
  const multiNic = domain({ hostCount: 1, segments: [segment(1), segment(1)] })
  assert.equal(domainHosts(multiNic), 1)

  // 排序也按去重后的数：主机多的在前。
  const a = domain({ id: 'a', hostCount: 1, segments: [segment(1), segment(1), segment(1)] })
  const b = domain({ id: 'b', hostCount: 2, segments: [segment(1), segment(1)] })
  assert.equal(compareDomains(a, b), 1, 'b 的主机更多，应排在前面')
})

test('合并多张单 VPC 图：节点/边按 id 去重，主机数相加', () => {
  const hostNode = { id: 'host:1', objectKind: 'HostInventory', objectId: 'h1', layer: 'resource', label: 'h1', properties: {} }
  const domainNode = (id) => ({ id, objectKind: 'NetworkDomain', objectId: id, layer: 'resource', label: id, properties: {} })
  const assoc = (id, source, target) => ({ id, edgeKind: 'host_network_assoc', source, target })

  const first = {
    nodes: [domainNode('domain:1'), hostNode],
    edges: [assoc('edge:1', 'host:1', 'seg:1')],
    metadata: { queryTime: '2026-01-01T00:00:00Z', hostCount: 1, processCount: 0 },
  }
  const second = {
    // 同一台机（多网卡跨 VPC）会同时出现在两张图里：节点只能留一份，边各留一条。
    nodes: [domainNode('domain:2'), hostNode],
    edges: [assoc('edge:2', 'host:1', 'seg:2')],
    metadata: { queryTime: '2026-01-01T00:00:00Z', hostCount: 2 },
  }

  const merged = mergeDomainGraphs([first, second])
  assert.equal(merged.nodes.filter((node) => node.id === 'host:1').length, 1, '节点按 id 去重')
  assert.equal(merged.nodes.length, 3, '两个域 + 一台机')
  assert.equal(merged.edges.length, 2, '两条关联都要留下（同一个 host 的两张网卡）')
  assert.equal(merged.metadata.hostCount, 3, '各域的不同主机数相加')
  assert.equal(merged.metadata.processCount, 0)
})
