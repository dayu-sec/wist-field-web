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

import { layoutTopology, serviceTier, TOPOLOGY_LANES } from './businessUnitView.ts'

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
  const wires = layout.edges.filter((edge) => !edge.bus)
  assert.deepEqual(
    wires.map((edge) => edge.id),
    ['e1', 'e2', 'e3'],
  )
  const byId = new Map(layout.nodes.map((node) => [node.id, node]))
  for (const edge of wires) {
    assert.match(edge.path, /^M -?\d+(\.\d+)? -?\d+(\.\d+)? /)
    const source = byId.get(edge.source)
    const target = byId.get(edge.target)
    // 起笔 / 落笔都在卡片的上下边缘上，不穿进卡片。
    assert.ok(
      edge.startY === source.y || edge.startY === source.y + source.height,
      `${edge.id} startY=${edge.startY} 不在卡片边缘`,
    )
    assert.ok(
      edge.endY === target.y || edge.endY === target.y + target.height,
      `${edge.id} endY=${edge.endY} 不在卡片边缘`,
    )
  }
})

test('结构图：同一张卡上的多条边分散到不同锚点，不再挤在中心', () => {
  const nodes = [
    { id: 'svc-a', kind: 'service', label: 'a' },
    { id: 'svc-b', kind: 'service', label: 'b' },
    { id: 'h1', kind: 'host', label: 'host' },
  ]
  const edges = [
    { id: 'ea', kind: 'host_service_assoc', source: 'h1', target: 'svc-a' },
    { id: 'eb', kind: 'host_service_assoc', source: 'h1', target: 'svc-b' },
  ]
  const layout = layoutTopology(nodes, edges)
  const host = layout.nodes.find((node) => node.id === 'h1')
  const anchors = layout.edges
    .filter((edge) => !edge.bus)
    .map((edge) => edge.startX)
    .sort((a, b) => a - b)

  assert.equal(anchors.length, 2)
  assert.notEqual(anchors[0], anchors[1], '两条边不能落在同一个锚点')
  for (const x of anchors) {
    assert.ok(x > host.x && x < host.x + host.width, `锚点 ${x} 应在卡片内`)
    assert.notEqual(x, host.x + host.width / 2, '不能全部落在卡片中点')
  }
})

test('结构图：重心排序按邻接关系重排同层顺序，减少交叉', () => {
  // 名字序是 a-svc / z-svc 与 host-a / host-z；直接按名字排两层会互相交叉。
  const nodes = [
    { id: 'svc-a', kind: 'service', label: 'a-svc' },
    { id: 'svc-z', kind: 'service', label: 'z-svc' },
    { id: 'host-a', kind: 'host', label: 'host-a' },
    { id: 'host-z', kind: 'host', label: 'host-z' },
  ]
  const edges = [
    { id: 'e1', kind: 'host_service_assoc', source: 'host-a', target: 'svc-z' },
    { id: 'e2', kind: 'host_service_assoc', source: 'host-z', target: 'svc-a' },
  ]
  const layout = layoutTopology(nodes, edges)
  const byId = new Map(layout.nodes.map((node) => [node.id, node]))

  // 接 a-svc 的主机被拉到左边、接 z-svc 的放到右边 —— 两条边不再交叉。
  assert.ok(byId.get('host-z').x < byId.get('host-a').x)
  assert.ok(byId.get('svc-a').x < byId.get('svc-z').x)
})

test('结构图：同一行的边共用走线通道，拐角是圆角', () => {
  const nodes = [
    { id: 'svc-a', kind: 'service', label: 'a' },
    { id: 'svc-b', kind: 'service', label: 'b' },
    { id: 'h1', kind: 'host', label: 'h1' },
  ]
  // 一条边走到另一列，才需要水平通道；两条都从同一台主机引出，所以通道应相同。
  const edges = [
    { id: 'e1', kind: 'host_service_assoc', source: 'h1', target: 'svc-a' },
    { id: 'e2', kind: 'host_service_assoc', source: 'h1', target: 'svc-b' },
  ]
  const layout = layoutTopology(nodes, edges)
  const wires = layout.edges.filter((edge) => !edge.bus)
  const [first, second] = wires

  assert.equal(first.channelY, second.channelY, '同一行的边共用一根水平通道')
  assert.ok(
    Math.abs(first.startY - first.channelY) <= 8,
    '通道贴着起点所在行，而不是两层中点',
  )
  assert.ok(
    layout.edges.some((edge) => edge.path.includes('Q ')),
    '跨列的边要用圆角拐弯',
  )
})

test('结构图：竖段只走列间空隙，不穿过卡片', () => {
  const nodes = [
    { id: 'svc-a', kind: 'service', label: 'a' },
    { id: 'svc-b', kind: 'service', label: 'b' },
    { id: 'svc-c', kind: 'service', label: 'c' },
    { id: 'h1', kind: 'host', label: 'h1' },
  ]
  const edges = [
    { id: 'e1', kind: 'host_service_assoc', source: 'h1', target: 'svc-c' },
    { id: 'e2', kind: 'host_service_assoc', source: 'h1', target: 'svc-a' },
  ]
  const layout = layoutTopology(nodes, edges)

  for (const edge of layout.edges.filter((item) => !item.bus)) {
    assert.notEqual(edge.gutterX, null, '跨行/跨列的边必须有竖井')
    for (const card of layout.nodes) {
      const inside =
        edge.gutterX > card.x && edge.gutterX < card.x + card.width
      assert.equal(
        inside,
        false,
        `竖段 x=${edge.gutterX} 不能落在卡片 ${card.id} 里`,
      )
    }
  }
})

test('结构图：同一竖井的同向竖段合并成一根总线（变粗）', () => {
  const nodes = [
    { id: 'svc-a', kind: 'service', label: 'a' },
    { id: 'svc-b', kind: 'service', label: 'b' },
    { id: 'svc-c', kind: 'service', label: 'c' },
    { id: 'h1', kind: 'host', label: 'h1' },
  ]
  const edges = [
    { id: 'e1', kind: 'host_service_assoc', source: 'h1', target: 'svc-a' },
    { id: 'e2', kind: 'host_service_assoc', source: 'h1', target: 'svc-b' },
    { id: 'e3', kind: 'host_service_assoc', source: 'h1', target: 'svc-c' },
  ]
  const layout = layoutTopology(nodes, edges)
  const wires = layout.edges.filter((edge) => !edge.bus)
  const buses = layout.edges.filter((edge) => edge.bus)

  // 目标列 0 / 1 走同一根竖井，列 2 走另一根。
  assert.equal(buses.length, 2)
  assert.deepEqual(
    buses.map((bus) => bus.count).sort((a, b) => a - b),
    [1, 2],
  )
  // 条数越多总线越粗。
  const thick = buses.find((bus) => bus.count === 2)
  const thin = buses.find((bus) => bus.count === 1)
  assert.ok(thick.width > thin.width)

  // 支线不再自己画中间的竖段：每根线只剩「起点段 + 终点段」两个子路径。
  for (const wire of wires) {
    assert.equal(wire.path.split('M').length - 1, 2)
    assert.notEqual(wire.gutterX, null)
  }
})

test('服务分层判定：名称优先，端口兜底', () => {
  const tier = (name, ports = []) => serviceTier(name, ports)
  assert.equal(tier('nginx'), 0)
  assert.equal(tier('caddy', [2019, 8080]), 0)
  // operator 带 8080，但不能被判成数据层；也先于数据层前缀。
  assert.equal(tier('postgres-operator', [8080]), 2)
  assert.equal(tier('postgres', [5432]), 3)
  assert.equal(tier('mysqld', [3306]), 3)
  // 名字命中应用层时，不被它监听的数据端口带跑（java 会监很多端口）。
  assert.equal(tier('java', [8080, 5432, 9200]), 1)
  assert.equal(tier('sshd', [22]), 4)
  assert.equal(tier('metrics-server', [10250]), 4)
  assert.equal(tier('dss_monitor', [25816]), 4)
  // 名称不认识时看端口（< 10000）。
  assert.equal(tier('mystery', [5432]), 3)
  assert.equal(tier('mystery', [6379]), 2)
  assert.equal(tier('mystery', [8080]), 1)
  assert.equal(tier('mystery', [22]), 4)
  assert.equal(tier('mystery', [25816]), 5)
})

test('结构图：服务按分层排序并分带（接入在上、数据在下）', () => {
  const nodes = [
    { id: 'pg', kind: 'service', label: 'postgres', properties: { ports: [5432] } },
    { id: 'app', kind: 'service', label: 'biz-api', properties: { ports: [8080] } },
    { id: 'web', kind: 'service', label: 'nginx', properties: { ports: [80, 443] } },
    { id: 'h1', kind: 'host', label: 'h1' },
  ]
  const edges = [
    { id: 'e1', kind: 'host_service_assoc', source: 'h1', target: 'pg' },
    { id: 'e2', kind: 'host_service_assoc', source: 'h1', target: 'app' },
    { id: 'e3', kind: 'host_service_assoc', source: 'h1', target: 'web' },
  ]
  const layout = layoutTopology(nodes, edges)
  const byId = new Map(layout.nodes.map((node) => [node.id, node]))

  // 接入 → 应用 → 数据，自上而下。
  assert.ok(byId.get('web').y < byId.get('app').y)
  assert.ok(byId.get('app').y < byId.get('pg').y)
  assert.deepEqual(
    layout.bands.map((band) => band.label),
    ['接入', '应用', '数据'],
  )
})

test('结构图：边的 weight 反映两端扇出，中枢连接更淡', () => {
  const nodes = [
    { id: 'svc-hub', kind: 'service', label: 'hub' },
    { id: 'svc-one', kind: 'service', label: 'one' },
    { id: 'h1', kind: 'host', label: 'h1' },
    { id: 'h2', kind: 'host', label: 'h2' },
    { id: 'h3', kind: 'host', label: 'h3' },
    { id: 'h4', kind: 'host', label: 'h4' },
  ]
  const edges = [
    { id: 'e1', kind: 'host_service_assoc', source: 'h1', target: 'svc-hub' },
    { id: 'e2', kind: 'host_service_assoc', source: 'h2', target: 'svc-hub' },
    { id: 'e3', kind: 'host_service_assoc', source: 'h3', target: 'svc-hub' },
    { id: 'e4', kind: 'host_service_assoc', source: 'h4', target: 'svc-one' },
  ]
  const layout = layoutTopology(nodes, edges)
  const weight = new Map(layout.edges.map((edge) => [edge.id, edge.weight]))

  assert.equal(weight.get('e1'), 3)
  assert.equal(weight.get('e4'), 1)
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
  // 410px 只放得下 2 列（190 + 24 + 190 = 404）。
  const layout = layoutTopology(services, [], 410)
  const byId = new Map(layout.nodes.map((node) => [node.id, node]))

  assert.equal(byId.get('svc-0').row, 0)
  assert.equal(byId.get('svc-1').row, 0)
  assert.equal(byId.get('svc-2').row, 1)
  assert.equal(byId.get('svc-4').row, 2)
  assert.equal(byId.get('svc-0').y, byId.get('svc-1').y)
  assert.ok(byId.get('svc-2').y > byId.get('svc-0').y)
  assert.ok(byId.get('svc-1').x > byId.get('svc-0').x)
  assert.equal(layout.width, 456)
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
