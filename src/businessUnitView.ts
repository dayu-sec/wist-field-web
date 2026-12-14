/**
 * 业务单元页的视图派生逻辑（零依赖，`npm test` 直接跑）。
 *
 * 这一层的输入都是接口原始数组，输出是「当前单元成员 / 未归属主机」——
 * 页面只负责渲染，不在 JSX 里再写过滤条件。
 */

export interface MembershipLike {
  /** 归属关系 id（atlas 的 `business_memberships.id`）。 */
  id: string
  businessUnitId: string
  targetKind: string
  targetId: string
}

export interface HostLike {
  id: string
  hostName: string
  machineId?: string | null
}

/** 按目标 id 建索引；只有 host 归属参与业务单元页。 */
export function indexMembershipsByTarget<T extends MembershipLike>(
  memberships: T[],
): Map<string, T> {
  const map = new Map<string, T>()
  for (const membership of memberships) {
    if (membership.targetKind === 'host') map.set(membership.targetId, membership)
  }
  return map
}

/** 某个业务单元的成员归属（只含 host）。 */
export function membersOfUnit<T extends MembershipLike>(
  memberships: T[],
  businessUnitId: string | null,
): T[] {
  if (!businessUnitId) return []
  return memberships.filter(
    (membership) =>
      membership.targetKind === 'host' && membership.businessUnitId === businessUnitId,
  )
}

/** 还没有任何归属的主机。 */
export function unassignedHosts<H extends HostLike, M extends MembershipLike>(
  hosts: H[],
  membershipsByTarget: Map<string, M>,
): H[] {
  return hosts.filter((host) => !membershipsByTarget.has(host.id))
}

/** 主机搜索：主机名 / machine_id，大小写不敏感；空查询原样返回。 */
export function filterHosts<H extends HostLike>(hosts: H[], query: string): H[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return hosts
  return hosts.filter((host) =>
    `${host.hostName} ${host.machineId ?? ''}`.toLowerCase().includes(needle),
  )
}

/** 按主机名排序（中文按拼音），返回新数组，不改入参。 */
export function sortHostsByName<H extends HostLike>(hosts: H[]): H[] {
  return [...hosts].sort((left, right) =>
    left.hostName.localeCompare(right.hostName, 'zh-Hans-CN'),
  )
}

// ---------------------------------------------------------------------------
// 系统 / 基础服务过滤
//
// 端侧采集会把每一个监听端口都物化成一个服务，其中大量是节点自身的基础组件
// （k8s、容器运行时、监控 agent、sshd、chronyd…）。结构图默认隐藏它们，
// 只留业务服务；开关仍然保留，免得把真正的业务组件误伤后没法自查。
// ---------------------------------------------------------------------------

const SYSTEM_SERVICE_NAMES = new Set([
  'calico-node',
  'chronyd',
  'containerd',
  'dhclient',
  'docker-proxy',
  'etcd',
  'kubectl',
  'kubelet',
  'netdata',
  'node_exporter',
  'snmpd',
  'sshd',
  'wfusion',
  'wparse',
])

const SYSTEM_SERVICE_PREFIXES = ['systemd', 'kube-', 'wist_agentd']

/** 名称看起来是节点自身的基础/平台组件（不是业务服务）。 */
export function isSystemService(label: string): boolean {
  const name = label.trim().toLowerCase()
  if (!name) return false
  if (SYSTEM_SERVICE_NAMES.has(name)) return true
  return SYSTEM_SERVICE_PREFIXES.some((prefix) => name.startsWith(prefix))
}

/**
 * 只留业务服务，去掉系统服务节点以及因此悬空的边。
 *
 * 结构页的「只看业务服务」用它；其它类型的节点原样保留。
 */
export function withoutSystemServices<N extends TopologyNodeLike, E extends TopologyEdgeLike>(
  nodes: N[],
  edges: E[],
): { nodes: N[]; edges: E[] } {
  const visible = nodes.filter(
    (node) => node.kind !== 'service' || !isSystemService(node.label),
  )
  const ids = new Set(visible.map((node) => node.id))
  return {
    nodes: visible,
    edges: edges.filter((edge) => ids.has(edge.source) && ids.has(edge.target)),
  }
}

// ---------------------------------------------------------------------------
// 业务单元结构图：四列泳道（网域 → 网段 → 主机 → 服务）的纯布局计算
// ---------------------------------------------------------------------------

export interface TopologyNodeLike {
  id: string
  kind: string
  label: string
  properties?: Record<string, unknown> | null
}

export interface TopologyEdgeLike {
  id: string
  kind: string
  source: string
  target: string
}

export interface TopologyLayoutNode extends TopologyNodeLike {
  lane: number
  row: number
  /** 列号：竖井按列间隙编号，同一列上下对齐。 */
  column: number
  x: number
  y: number
  width: number
  height: number
  sublabel: string | null
}

export interface TopologyLayoutEdge {
  id: string
  kind: string
  /** 边的两端节点 id：hover 聚焦时按它决定哪些边算「相关」。 */
  source: string
  target: string
  path: string
  /** 正交折线的拐点（含卡片边缘的起止点），已去掉共线冗余点。 */
  points: Array<{ x: number; y: number }>
  /** 起点在卡片上的锚点（已按对端位置分散，不再全部挤在卡片中心）。 */
  startX: number
  startY: number
  endX: number
  endY: number
  /** 首段水平走线的 y；纯竖直直连时退回 startY。 */
  channelY: number
  /** 起点的扇出（1..5）：连得越多，线应越细越淡，"中枢服务"不抢视觉。 */
  weight: number
}

export interface TopologyLayout {
  nodes: TopologyLayoutNode[]
  edges: TopologyLayoutEdge[]
  /** 服务层的分层带（从左标签到 y 范围），只包含服务泳道。 */
  bands: ServiceBand[]
  width: number
  height: number
}

export interface ServiceBand {
  tier: number
  label: string
  top: number
  bottom: number
}

/**
 * 层级是竖向的：自上而下 = 服务 → 主机 → 网段 → 网域（VPC）。
 * 网络拆成两层：VPC 是最底层，网段在它上面，主机接在网段上。
 */
export const TOPOLOGY_LANES = [
  { kind: 'service', label: '服务' },
  { kind: 'host', label: '主机' },
  { kind: 'network_segment', label: '网段' },
  { kind: 'network_domain', label: '网域' },
] as const

/**
 * 服务分层（从上到下）：接入 → 应用 → 中间件 → 数据 → 平台 → 其他。
 *
 * 判定顺序是「名称 → 端口」：名称是策展过的稳定信号（`postgres-operator` 也带 8080），
 * 端口只在名称给不出结论时兜底，且**只看 < 10000 的端口**（大于等于的绝大多数是临时端口，
 * 比如 dockerd/containerd 会攒出一长串）。
 */
export const SERVICE_TIERS = [
  { tier: 0, label: '接入' },
  { tier: 1, label: '应用' },
  { tier: 2, label: '中间件' },
  { tier: 3, label: '数据' },
  { tier: 4, label: '平台' },
  { tier: 5, label: '其他' },
] as const

export const TIER_WEB = 0
export const TIER_APP = 1
export const TIER_MIDDLEWARE = 2
export const TIER_DATA = 3
export const TIER_PLATFORM = 4
export const TIER_OTHER = 5

const PLATFORM_NAMES = new Set([
  'dockerd',
  'containerd',
  'coredns',
  'calico-node',
  'kubelet',
  'kube-proxy',
  'kube-apiserver',
  'kube-controller-manager',
  'kube-scheduler',
  'kube-controllers',
  'metrics-server',
  'etcd',
  'sshd',
  'dhclient',
  'chronyd',
  'node_exporter',
  'alertmanager',
  'promtail',
  'wist_agentd',
])
const WEB_NAMES = new Set([
  'nginx',
  'apache2',
  'httpd',
  'caddy',
  'traefik',
  'envoy',
  'haproxy',
  'openresty',
  'kong',
])
const DATA_NAMES = new Set([
  'postgres',
  'postgresql',
  'mysqld',
  'mysql',
  'mariadb',
  'mongodb',
  'clickhouse',
  'elasticsearch',
  'opensearch',
  'rustfs',
  'minio',
  'doris_be',
  'doris_fe',
])
const MIDDLEWARE_NAMES = new Set([
  'redis',
  'redis-server',
  'kafka',
  'rabbitmq',
  'zookeeper',
  'wparse',
  'victoria-metrics-prod',
  'victoria-logs-prod',
])
const APP_NAMES = new Set(['java', 'node', 'uvicorn', 'gunicorn', 'glassfish'])

const PLATFORM_PORTS = new Set([22, 53, 68, 123, 323, 2379, 2380, 9100, 9093, 9094, 8428, 8429])
const DATA_PORTS = new Set([5432, 3306, 27017, 9200, 9300, 8123, 9030, 8040, 9042])
const MIDDLEWARE_PORTS = new Set([6379, 9092, 5672, 15672, 2181])

/**
 * 推断服务属于哪一层（0 接入 / 1 应用 / 2 中间件 / 3 数据 / 4 平台 / 5 其他）。
 * `ports` 来自拓扑节点的 `properties.ports`（atlas 已按服务聚合）。
 */
export function serviceTier(name: string, ports: readonly number[] = []): number {
  const normalized = name.trim().toLowerCase()
  if (!normalized) return TIER_OTHER

  // ① 名称：身份比端口可靠。
  if (
    PLATFORM_NAMES.has(normalized) ||
    normalized.startsWith('kube-') ||
    normalized.startsWith('systemd') ||
    normalized.startsWith('calico') ||
    /(?:^|[-_])(monitor|exporter|agent)$/.test(normalized)
  ) {
    return TIER_PLATFORM
  }
  if (WEB_NAMES.has(normalized)) return TIER_WEB
  // `postgres-operator` 带 8080：先于数据层判定。
  if (normalized.includes('operator')) return TIER_MIDDLEWARE
  if (
    DATA_NAMES.has(normalized) ||
    normalized.startsWith('postgres') ||
    normalized.startsWith('mysql') ||
    normalized.startsWith('mongo') ||
    normalized.startsWith('doris')
  ) {
    return TIER_DATA
  }
  if (MIDDLEWARE_NAMES.has(normalized) || normalized.startsWith('redis')) {
    return TIER_MIDDLEWARE
  }
  // 监控栈（vmagent / vmalert / victoria-*）归中间件，跟指标存储待在一起。
  if (
    normalized.startsWith('vmagent') ||
    normalized.startsWith('vmalert') ||
    normalized.startsWith('victoria')
  ) {
    return TIER_MIDDLEWARE
  }
  // 自家组件（`wist-atlas` / `wist-center` / `wist-field-api` …）是应用；
  // `wist_agentd` 已在平台名单里，不会被这条抢走。
  if (normalized.startsWith('wist-')) return TIER_APP
  if (APP_NAMES.has(normalized) || normalized.startsWith('python') || normalized.startsWith('node')) {
    return TIER_APP
  }
  if (/(?:^|[-_])(server|service|serve|api|app)$/.test(normalized)) return TIER_APP

  // ② 端口兜底：只看 < 10000 的端口（其余绝大多数是临时端口）。
  const wellKnown = ports.filter((port) => port > 0 && port < 10000)
  const has = (port: number) => wellKnown.includes(port)
  if (has(80) || has(443)) return TIER_WEB
  if (wellKnown.some((port) => DATA_PORTS.has(port))) return TIER_DATA
  if (wellKnown.some((port) => MIDDLEWARE_PORTS.has(port))) return TIER_MIDDLEWARE
  if (wellKnown.some((port) => PLATFORM_PORTS.has(port))) return TIER_PLATFORM
  if (has(3000) || wellKnown.some((port) => port >= 5000 && port < 10000)) return TIER_APP

  return TIER_OTHER
}

const CARD_WIDTH = 184
const CARD_HEIGHT = 34
/** 列间距就是竖井：线的竖直段只能走这里，不能穿过卡片。 */
const COLUMN_GAP = 24
const ROW_GAP = 10
const LANE_GAP = 56
/** 左侧给分层标签留的边距。 */
const PAD_LEFT = 52
/** 结构页内容区的可用宽度：超过就换行，不靠横向滚动。 */
const DEFAULT_MAX_WIDTH = 1080

function round1(value: number): number {
  return Math.round(value * 10) / 10
}

function pushInto<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key)
  if (list) list.push(value)
  else map.set(key, [value])
}

/**
 * 泳道内重排：按「对端泳道里邻居的平均位置」排序，减少交叉。
 *
 * 为什么要它：之前每层各自按名字排序，两层的相对顺序没有关系，
 * 24 个服务 × 5 台主机就会画出大量交叉线。重心排序是 Sugiyama 的第一步，
 * 两轮（上→下、下→上）就足够稳定；孤立节点用自身当前位置当重心，不会被甩到边上。
 */
function reorderByBarycenter(
  lanes: TopologyNodeLike[][],
  edges: TopologyEdgeLike[],
  /** 分组键：同组内才允许重排（服务层按分层分带，不能被打乱）。 */
  groupOf: (node: TopologyNodeLike) => number = () => 0,
): void {
  const laneOf = new Map<string, number>()
  lanes.forEach((lane, index) => lane.forEach((node) => laneOf.set(node.id, index)))

  const neighbours = new Map<string, string[]>()
  for (const edge of edges) {
    const sourceLane = laneOf.get(edge.source)
    const targetLane = laneOf.get(edge.target)
    if (sourceLane === undefined || targetLane === undefined) continue
    if (sourceLane === targetLane) continue
    pushInto(neighbours, edge.source, edge.target)
    pushInto(neighbours, edge.target, edge.source)
  }

  const indexOf = (lane: TopologyNodeLike[]) =>
    new Map(lane.map((node, index) => [node.id, index]))

  const reorder = (laneIndex: number, referenceIndex: number) => {
    const lane = lanes[laneIndex]
    const reference = indexOf(lanes[referenceIndex])
    const current = indexOf(lane)
    const score = new Map<string, number>()
    for (const node of lane) {
      const positions = (neighbours.get(node.id) ?? [])
        .map((id) => reference.get(id))
        .filter((value): value is number => value !== undefined)
      score.set(
        node.id,
        positions.length > 0
          ? positions.reduce((sum, value) => sum + value, 0) / positions.length
          : (current.get(node.id) ?? 0),
      )
    }
    lane.sort((left, right) => {
      const group = groupOf(left) - groupOf(right)
      if (group !== 0) return group
      const diff = (score.get(left.id) ?? 0) - (score.get(right.id) ?? 0)
      return diff !== 0 ? diff : left.label.localeCompare(right.label, 'zh-Hans-CN')
    })
  }

  for (let round = 0; round < 2; round += 1) {
    for (let i = 1; i < lanes.length; i += 1) reorder(i, i - 1)
    for (let i = lanes.length - 2; i >= 0; i -= 1) reorder(i, i + 1)
  }
}

/** 卡片边缘的锚点：同一张卡上第 `slot` 条（共 `count` 条）边落在均分点上。 */
function anchorX(node: TopologyLayoutNode, slot: number, count: number): number {
  if (count <= 1) return round1(node.x + node.width / 2)
  return round1(node.x + (node.width * (slot + 1)) / (count + 1))
}

/**
 * 折线 → 带圆角的路径（每个拐点用半径 `radius` 的二次曲线过渡）。
 * 重复点会被合并，退化段（两卡同列）自然变成直竖线。
 */
function polylinePath(
  points: Array<{ x: number; y: number }>,
  radius = 4,
): string {
  const pts = points.filter(
    (point, index) =>
      index === 0 ||
      Math.abs(point.x - points[index - 1].x) > 0.01 ||
      Math.abs(point.y - points[index - 1].y) > 0.01,
  )
  if (pts.length < 2) return ''
  const parts = [`M ${round1(pts[0].x)} ${round1(pts[0].y)}`]
  for (let i = 1; i < pts.length - 1; i += 1) {
    const prev = pts[i - 1]
    const current = pts[i]
    const next = pts[i + 1]
    const before = Math.hypot(current.x - prev.x, current.y - prev.y)
    const after = Math.hypot(next.x - current.x, next.y - current.y)
    const r = Math.min(radius, before / 2, after / 2)
    if (r < 0.5) {
      parts.push(`L ${round1(current.x)} ${round1(current.y)}`)
      continue
    }
    const entryX = current.x + ((prev.x - current.x) / before) * r
    const entryY = current.y + ((prev.y - current.y) / before) * r
    const exitX = current.x + ((next.x - current.x) / after) * r
    const exitY = current.y + ((next.y - current.y) / after) * r
    parts.push(`L ${round1(entryX)} ${round1(entryY)}`)
    parts.push(
      `Q ${round1(current.x)} ${round1(current.y)} ${round1(exitX)} ${round1(exitY)}`,
    )
  }
  const last = pts[pts.length - 1]
  parts.push(`L ${round1(last.x)} ${round1(last.y)}`)
  return parts.join(' ')
}

// ---------------------------------------------------------------------------
// 正交走线：Sugiyama 分层 + 正交可见性网格上的带拐弯惩罚 A*
//
// 经典做法分两步：
// 1. 节点已按层/行排好，同层顺序由上面的重心法（barycenter）减少交叉；
// 2. 把所有卡片向外扩一圈作为障碍，取卡片边界与行间空隙生成压缩网格，
//    在网格上跑带拐弯惩罚的最短路（A*）。这样相邻层的同列直连就是一条直线，
//    需要绕障时也只在空隙里走，不会再出现绕到竖井再折返的怪异括号。
// ---------------------------------------------------------------------------

/** 卡片外扩的避让边距：线可以贴着这个边界走，但不能穿过卡片内区。 */
const ROUTE_CLEARANCE = 2
/** 从卡片边缘伸出 / 收进的竖直引线段长度。 */
const ROUTE_START_STUB = 6
const ROUTE_END_STUB = 8
/** 每拐一次弯的代价（像素等价）：先少折弯，再取总长度最短。 */
const ROUTE_BEND_PENALTY = 18

const DIR_UP = 0
const DIR_RIGHT = 1
const DIR_DOWN = 2
const DIR_LEFT = 3
const DIR_OPPOSITE = [DIR_DOWN, DIR_LEFT, DIR_UP, DIR_RIGHT] as const

type RouteRect = { left: number; right: number; top: number; bottom: number }
type RoutePoint = { x: number; y: number }

type RoutedEdge = {
  edge: TopologyEdgeLike
  source: TopologyLayoutNode
  target: TopologyLayoutNode
}

type RoutePorts = {
  downward: boolean
  startX: number
  startY: number
  endX: number
  endY: number
  startStubY: number
  endStubY: number
}

function roundKey(value: number): number {
  return Math.round(value * 10)
}

function routePorts(
  item: RoutedEdge,
  startAnchors: Map<string, number>,
  endAnchors: Map<string, number>,
): RoutePorts {
  const { edge, source, target } = item
  const downward = target.lane > source.lane
  const dirY = downward ? 1 : -1
  const startX = round1(
    startAnchors.get(edge.id) ?? source.x + source.width / 2,
  )
  const startY = downward ? source.y + source.height : source.y
  const endX = round1(endAnchors.get(edge.id) ?? target.x + target.width / 2)
  const endY = downward ? target.y : target.y + target.height
  return {
    downward,
    startX,
    startY,
    endX,
    endY,
    startStubY: round1(startY + dirY * ROUTE_START_STUB),
    endStubY: round1(endY - dirY * ROUTE_END_STUB),
  }
}

function simplifyOrthogonal(points: RoutePoint[]): RoutePoint[] {
  const deduped: RoutePoint[] = []
  for (const point of points) {
    const last = deduped[deduped.length - 1]
    if (
      last &&
      Math.abs(last.x - point.x) < 0.01 &&
      Math.abs(last.y - point.y) < 0.01
    ) {
      continue
    }
    deduped.push(point)
  }
  const simplified: RoutePoint[] = []
  for (const point of deduped) {
    while (simplified.length >= 2) {
      const prev = simplified[simplified.length - 2]
      const current = simplified[simplified.length - 1]
      const sameX =
        Math.abs(prev.x - current.x) < 0.01 &&
        Math.abs(current.x - point.x) < 0.01
      const sameY =
        Math.abs(prev.y - current.y) < 0.01 &&
        Math.abs(current.y - point.y) < 0.01
      if (!sameX && !sameY) break
      simplified.pop()
    }
    simplified.push(point)
  }
  return simplified
}

function fallbackRoutePoints(ports: RoutePorts): RoutePoint[] {
  return simplifyOrthogonal([
    { x: ports.startX, y: ports.startY },
    { x: ports.startX, y: ports.startStubY },
    { x: ports.endX, y: ports.startStubY },
    { x: ports.endX, y: ports.endStubY },
    { x: ports.endX, y: ports.endY },
  ])
}

function channelYOf(points: RoutePoint[], fallback: number): number {
  for (let index = 0; index < points.length - 1; index += 1) {
    const current = points[index]
    const next = points[index + 1]
    if (
      Math.abs(current.y - next.y) < 0.01 &&
      Math.abs(current.x - next.x) > 0.01
    ) {
      return round1(current.y)
    }
  }
  return fallback
}

type HeapEntry = { f: number; g: number; state: number }

/** 逐条边在压缩正交网格上做带拐弯惩罚的 A*，返回布局边。 */
function routeEdgesOrthogonal(
  nodes: TopologyLayoutNode[],
  routed: RoutedEdge[],
  startAnchors: Map<string, number>,
  endAnchors: Map<string, number>,
  outgoing: Map<string, RoutedEdge[]>,
  incoming: Map<string, RoutedEdge[]>,
  canvasWidth: number,
): TopologyLayoutEdge[] {
  if (routed.length === 0) return []

  const obstacles: RouteRect[] = nodes.map((card) => ({
    left: card.x - ROUTE_CLEARANCE,
    right: card.x + card.width + ROUTE_CLEARANCE,
    top: card.y - ROUTE_CLEARANCE,
    bottom: card.y + card.height + ROUTE_CLEARANCE,
  }))

  const xSet = new Set<number>()
  const ySet = new Set<number>()
  const addX = (value: number) => {
    const x = round1(value)
    if (x >= PAD_LEFT && x <= canvasWidth) xSet.add(x)
  }
  const addY = (value: number) => {
    const y = round1(value)
    if (y >= 0) ySet.add(y)
  }

  for (const obstacle of obstacles) {
    addX(obstacle.left)
    addX(obstacle.right)
    addY(obstacle.top)
    addY(obstacle.bottom)
  }

  const portsById = new Map<string, RoutePorts>()
  for (const item of routed) {
    const ports = routePorts(item, startAnchors, endAnchors)
    portsById.set(item.edge.id, ports)
    addX(ports.startX)
    addX(ports.endX)
    addY(ports.startStubY)
    addY(ports.endStubY)
  }

  // 行内卡片之间的空隙中点（列间竖井中线），给 A* 多一条避障可走的线。
  const cardsByRow = new Map<number, TopologyLayoutNode[]>()
  for (const card of nodes) pushInto(cardsByRow, card.y, card)
  const rowYs = Array.from(cardsByRow.keys()).sort((left, right) => left - right)
  for (const y of rowYs) {
    const cards = cardsByRow.get(y) ?? []
    const blocked = cards
      .map(
        (card) =>
          [card.x - ROUTE_CLEARANCE, card.x + card.width + ROUTE_CLEARANCE] as [
            number,
            number,
          ],
      )
      .sort((left, right) => left[0] - right[0])
    const free: Array<[number, number]> = []
    let cursor = PAD_LEFT
    for (const [lo, hi] of blocked) {
      if (lo > cursor) free.push([cursor, Math.min(lo, canvasWidth)])
      cursor = Math.max(cursor, hi)
    }
    if (cursor < canvasWidth) free.push([cursor, canvasWidth])
    for (const [lo, hi] of free) {
      if (hi - lo >= 8) addX((lo + hi) / 2)
    }
  }
  // 行与行之间的水平通道中点。
  for (let index = 0; index < rowYs.length - 1; index += 1) {
    const upper = cardsByRow.get(rowYs[index]) ?? []
    const lower = cardsByRow.get(rowYs[index + 1]) ?? []
    const bottom = Math.max(...upper.map((card) => card.y + card.height))
    const top = Math.min(...lower.map((card) => card.y))
    if (top - bottom > ROUTE_CLEARANCE * 2 + 1) addY((bottom + top) / 2)
  }

  const xValues = Array.from(xSet).sort((left, right) => left - right)
  const yValues = Array.from(ySet).sort((left, right) => left - right)
  const nx = xValues.length
  const ny = yValues.length

  const fallback = (item: RoutedEdge): TopologyLayoutEdge => {
    const ports = portsById.get(item.edge.id) ?? routePorts(item, startAnchors, endAnchors)
    const points = fallbackRoutePoints(ports)
    const fanout = Math.max(
      outgoing.get(item.edge.source)?.length ?? 1,
      incoming.get(item.edge.target)?.length ?? 1,
    )
    return {
      id: item.edge.id,
      kind: item.edge.kind,
      source: item.edge.source,
      target: item.edge.target,
      path: polylinePath(points),
      points,
      startX: ports.startX,
      startY: ports.startY,
      endX: ports.endX,
      endY: ports.endY,
      channelY: channelYOf(points, ports.startY),
      weight: Math.min(5, Math.max(1, fanout)),
    }
  }

  if (nx < 2 || ny < 2) return routed.map(fallback)

  const xIndex = new Map<number, number>()
  xValues.forEach((value, index) => xIndex.set(roundKey(value), index))
  const yIndex = new Map<number, number>()
  yValues.forEach((value, index) => yIndex.set(roundKey(value), index))

  const hOpen = new Uint8Array((nx - 1) * ny)
  for (let yi = 0; yi < ny; yi += 1) {
    const y = yValues[yi]
    for (let xi = 0; xi < nx - 1; xi += 1) {
      const x1 = xValues[xi]
      const x2 = xValues[xi + 1]
      let blocked = false
      for (const obstacle of obstacles) {
        if (
          y > obstacle.top &&
          y < obstacle.bottom &&
          x2 > obstacle.left &&
          x1 < obstacle.right
        ) {
          blocked = true
          break
        }
      }
      hOpen[yi * (nx - 1) + xi] = blocked ? 0 : 1
    }
  }
  const vOpen = new Uint8Array(nx * (ny - 1))
  for (let yi = 0; yi < ny - 1; yi += 1) {
    const y1 = yValues[yi]
    const y2 = yValues[yi + 1]
    for (let xi = 0; xi < nx; xi += 1) {
      const x = xValues[xi]
      let blocked = false
      for (const obstacle of obstacles) {
        if (
          x > obstacle.left &&
          x < obstacle.right &&
          y2 > obstacle.top &&
          y1 < obstacle.bottom
        ) {
          blocked = true
          break
        }
      }
      vOpen[yi * nx + xi] = blocked ? 0 : 1
    }
  }

  const stateCount = nx * ny * 4
  const gScore = new Float64Array(stateCount)
  gScore.fill(Number.POSITIVE_INFINITY)
  const prevState = new Int32Array(stateCount)
  prevState.fill(-1)
  const touched: number[] = []

  const layoutEdges: TopologyLayoutEdge[] = []
  for (const item of routed) {
    const ports = portsById.get(item.edge.id)
    if (!ports) {
      layoutEdges.push(fallback(item))
      continue
    }
    const startXi = xIndex.get(roundKey(ports.startX))
    const startYi = yIndex.get(roundKey(ports.startStubY))
    const endXi = xIndex.get(roundKey(ports.endX))
    const endYi = yIndex.get(roundKey(ports.endStubY))
    if (
      startXi === undefined ||
      startYi === undefined ||
      endXi === undefined ||
      endYi === undefined
    ) {
      layoutEdges.push(fallback(item))
      continue
    }

    const verticalDir = ports.downward ? DIR_DOWN : DIR_UP
    const startNode = startYi * nx + startXi
    const startState = startNode * 4 + verticalDir
    touched.length = 0
    gScore[startState] = 0
    prevState[startState] = -1
    touched.push(startState)

    const heap: HeapEntry[] = []
    const less = (left: HeapEntry, right: HeapEntry) =>
      left.f < right.f || (left.f === right.f && left.state < right.state)
    const heapPush = (entry: HeapEntry) => {
      heap.push(entry)
      let index = heap.length - 1
      while (index > 0) {
        const parent = Math.floor((index - 1) / 2)
        if (!less(heap[index], heap[parent])) break
        const temp = heap[parent]
        heap[parent] = heap[index]
        heap[index] = temp
        index = parent
      }
    }
    const heapPop = (): HeapEntry => {
      const top = heap[0]
      const last = heap.pop()!
      if (heap.length > 0) {
        heap[0] = last
        let index = 0
        for (;;) {
          const left = index * 2 + 1
          const right = left + 1
          let smallest = index
          if (left < heap.length && less(heap[left], heap[smallest])) {
            smallest = left
          }
          if (right < heap.length && less(heap[right], heap[smallest])) {
            smallest = right
          }
          if (smallest === index) break
          const temp = heap[smallest]
          heap[smallest] = heap[index]
          heap[index] = temp
          index = smallest
        }
      }
      return top
    }

    const heuristic = (xi: number, yi: number) =>
      Math.abs(xValues[xi] - ports.endX) +
      Math.abs(yValues[yi] - ports.endStubY)
    const goalNode = endYi * nx + endXi
    let bestGoalCost = Number.POSITIVE_INFINITY
    let bestGoalState = -1

    heapPush({
      f: heuristic(startXi, startYi),
      g: 0,
      state: startState,
    })
    while (heap.length > 0) {
      const current = heapPop()
      if (current.f >= bestGoalCost) break
      if (current.g > gScore[current.state] + 1e-9) continue
      const node = Math.floor(current.state / 4)
      const dir = current.state % 4
      const yi = Math.floor(node / nx)
      const xi = node - yi * nx
      if (node === goalNode) {
        let terminal: number
        if (dir === verticalDir) terminal = 0
        else if (dir === DIR_OPPOSITE[verticalDir]) {
          terminal = Number.POSITIVE_INFINITY
        } else terminal = ROUTE_BEND_PENALTY
        const total = current.g + terminal
        if (total < bestGoalCost) {
          bestGoalCost = total
          bestGoalState = current.state
        }
        continue
      }
      for (let nextDir = 0; nextDir < 4; nextDir += 1) {
        if (nextDir === DIR_OPPOSITE[dir]) continue
        let nextXi = xi
        let nextYi = yi
        if (nextDir === DIR_UP) {
          if (yi === 0 || vOpen[(yi - 1) * nx + xi] === 0) continue
          nextYi = yi - 1
        } else if (nextDir === DIR_DOWN) {
          if (yi >= ny - 1 || vOpen[yi * nx + xi] === 0) continue
          nextYi = yi + 1
        } else if (nextDir === DIR_LEFT) {
          if (xi === 0 || hOpen[yi * (nx - 1) + (xi - 1)] === 0) continue
          nextXi = xi - 1
        } else {
          if (xi >= nx - 1 || hOpen[yi * (nx - 1) + xi] === 0) continue
          nextXi = xi + 1
        }
        const step =
          Math.abs(xValues[nextXi] - xValues[xi]) +
          Math.abs(yValues[nextYi] - yValues[yi])
        // 等长等折弯时优先在离开起点的通道里横移（贴着起点行分支），
        // 而不是竖跑到对端再拐弯；权重极小，不改变避障/折弯优先的结论。
        const horizontal = nextDir === DIR_LEFT || nextDir === DIR_RIGHT
        const trackBias = horizontal
          ? Math.abs(yValues[yi] - ports.startStubY) * step * 0.001
          : 0
        const nextG =
          current.g +
          step +
          (nextDir === dir ? 0 : ROUTE_BEND_PENALTY) +
          trackBias
        const nextState = (nextYi * nx + nextXi) * 4 + nextDir
        const oldG = gScore[nextState]
        if (nextG + 1e-9 < oldG) {
          if (oldG === Number.POSITIVE_INFINITY) touched.push(nextState)
          gScore[nextState] = nextG
          prevState[nextState] = current.state
          heapPush({
            f: nextG + heuristic(nextXi, nextYi),
            g: nextG,
            state: nextState,
          })
        }
      }
    }

    let points: RoutePoint[] = []
    if (bestGoalState >= 0) {
      const routedPoints: RoutePoint[] = []
      let cursor = bestGoalState
      while (cursor !== -1) {
        const node = Math.floor(cursor / 4)
        const yi = Math.floor(node / nx)
        const xi = node - yi * nx
        routedPoints.push({ x: xValues[xi], y: yValues[yi] })
        cursor = prevState[cursor]
      }
      routedPoints.reverse()
      points = simplifyOrthogonal([
        { x: ports.startX, y: ports.startY },
        ...routedPoints,
        { x: ports.endX, y: ports.endY },
      ])
    }
    for (const state of touched) {
      gScore[state] = Number.POSITIVE_INFINITY
      prevState[state] = -1
    }
    if (points.length < 2) {
      layoutEdges.push(fallback(item))
      continue
    }

    const fanout = Math.max(
      outgoing.get(item.edge.source)?.length ?? 1,
      incoming.get(item.edge.target)?.length ?? 1,
    )
    layoutEdges.push({
      id: item.edge.id,
      kind: item.edge.kind,
      source: item.edge.source,
      target: item.edge.target,
      path: polylinePath(points),
      points,
      startX: ports.startX,
      startY: ports.startY,
      endX: ports.endX,
      endY: ports.endY,
      channelY: channelYOf(points, ports.startY),
      weight: Math.min(5, Math.max(1, fanout)),
    })
  }
  return layoutEdges
}

function propertyText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null
}

function topologySublabel(node: TopologyNodeLike): string | null {
  const properties = node.properties ?? {}
  switch (node.kind) {
    case 'network_domain':
      return propertyText(properties.cidr)
    case 'network_segment':
      return propertyText(properties.cidr)
    case 'host':
      return propertyText(properties.machineId)
    case 'service':
      return propertyText(properties.serviceType)
    default:
      return null
  }
}

/**
 * 把节点按竖向层级排好、把边算成 SVG path。
 *
 * - 第 0 层在最上面（服务），最后一层在最下面（网络）；
 * - 每层按 `maxWidth` 分列，放不下就**换行**（服务动辄十几二十个，横向滚动很难读）；
 * - 每行整体居中，层与层之间留出画线的空间；
 * - 未知类型（例如网域）不画；端点缺失的边直接丢掉，避免悬空线。
 */
export function layoutTopology(
  nodes: TopologyNodeLike[],
  edges: TopologyEdgeLike[],
  maxWidth: number = DEFAULT_MAX_WIDTH,
): TopologyLayout {
  const laneIndex = new Map<string, number>(
    TOPOLOGY_LANES.map((lane, index) => [lane.kind, index]),
  )
  const lanes: TopologyNodeLike[][] = TOPOLOGY_LANES.map(() => [])
  for (const node of nodes) {
    const index = laneIndex.get(node.kind)
    if (index === undefined) continue
    lanes[index].push(node)
  }
  for (const lane of lanes) {
    lane.sort((left, right) => left.label.localeCompare(right.label, 'zh-Hans-CN'))
  }
  // 服务层先按分层排（接入 → 应用 → 中间件 → 数据 → 平台 → 其他），
  // 层内再交给重心排序题交叉。
  const tierOf = new Map<string, number>()
  for (const node of lanes[0]) {
    const raw = node.properties?.ports
    const ports = Array.isArray(raw)
      ? raw.filter((value): value is number => typeof value === 'number')
      : []
    tierOf.set(node.id, serviceTier(node.label, ports))
  }
  lanes[0].sort(
    (left, right) =>
      (tierOf.get(left.id) ?? TIER_OTHER) - (tierOf.get(right.id) ?? TIER_OTHER) ||
      left.label.localeCompare(right.label, 'zh-Hans-CN'),
  )
  // 按邻接重心重排：名字序只是基线，交叉数由两层之间的相对顺序决定。
  // 服务层按分层分组（同层内才重排），否则分带会被打乱。
  reorderByBarycenter(lanes, edges, (node) =>
    tierOf.has(node.id) ? (tierOf.get(node.id) ?? TIER_OTHER) : 0,
  )

  // maxWidth 是画布可用宽度（含左侧分层标签），列数按扣掉标签后的网格区算。
  const usableGrid = Math.max(CARD_WIDTH, maxWidth - PAD_LEFT)
  const columns = Math.max(
    1,
    Math.floor((usableGrid + COLUMN_GAP) / (CARD_WIDTH + COLUMN_GAP)),
  )
  const PITCH = CARD_WIDTH + COLUMN_GAP
  // 统一网格：所有泳道共用同一套列坐标，竖井才能上下贯通。
  const gridWidth = columns * PITCH - COLUMN_GAP
  const width = PAD_LEFT + gridWidth
  // 每层按列数折成多行；层高由行数决定。
  // 服务层额外一条规则：**换分层就换行**，否则分层带会落在半行上、标签对不上。
  const laneSlots: Array<Array<{ row: number; column: number }>> = lanes.map(
    (lane, index) => {
      if (index !== 0) {
        return lane.map((_, position) => ({
          row: Math.floor(position / columns),
          column: position % columns,
        }))
      }
      const slots: Array<{ row: number; column: number }> = []
      let row = 0
      let column = 0
      let tier: number | null = null
      for (const node of lane) {
        const nodeTier = tierOf.get(node.id) ?? TIER_OTHER
        if (tier !== null && nodeTier !== tier) {
          row += 1
          column = 0
        }
        tier = nodeTier
        if (column >= columns) {
          row += 1
          column = 0
        }
        slots.push({ row, column })
        column += 1
      }
      return slots
    },
  )
  const laneRows = lanes.map((lane, index) => {
    const slots = laneSlots[index]
    if (slots.length === 0) return 0
    return Math.max(...slots.map((slot) => slot.row)) + 1
  })
  const laneHeights = laneRows.map((rows) =>
    rows === 0 ? 0 : rows * (CARD_HEIGHT + ROW_GAP) - ROW_GAP,
  )

  const positioned = new Map<string, TopologyLayoutNode>()
  const layoutNodes: TopologyLayoutNode[] = []
  let laneTop = 0
  lanes.forEach((lane, index) => {
    const laneHeight = laneHeights[index]
    const slots = laneSlots[index]
    // 每一行单独居中：偏移按列数算（列间距为单位），行内列号加上偏移后
    // 仍落在统一网格上；出现半列偏移时，竖井选位会避让卡片。
    const rowOffsets = new Map<number, number>()
    const rowCounts = new Map<number, number>()
    for (const slot of slots) {
      rowCounts.set(slot.row, (rowCounts.get(slot.row) ?? 0) + 1)
    }
    for (const [row, count] of rowCounts) {
      rowOffsets.set(row, (columns - count) / 2)
    }
    lane.forEach((node, position) => {
      const slot = slots[position]
      const row = slot.row
      const column = (rowOffsets.get(row) ?? 0) + slot.column
      const positionedNode: TopologyLayoutNode = {
        ...node,
        lane: index,
        row,
        column,
        x: Math.round(PAD_LEFT + column * PITCH),
        y: laneTop + row * (CARD_HEIGHT + ROW_GAP),
        width: CARD_WIDTH,
        height: CARD_HEIGHT,
        sublabel: topologySublabel(node),
      }
      positioned.set(node.id, positionedNode)
      layoutNodes.push(positionedNode)
    })
    laneTop += laneHeight + LANE_GAP
  })

  // 只画两端都在图上、且跨泳道的边。
  const routed = edges.flatMap((edge) => {
    const source = positioned.get(edge.source)
    const target = positioned.get(edge.target)
    if (!source || !target || source.lane === target.lane) return []
    return [{ edge, source, target }]
  })

  // 锚点槽位：同一张卡上的多条边先按**对端位置**排序再均分，
  // 否则全部落在卡片中点，密集时就是"一束"（截图里的糊团的主因）。
  const outgoing = new Map<string, typeof routed>()
  const incoming = new Map<string, typeof routed>()
  for (const item of routed) {
    pushInto(outgoing, item.source.id, item)
    pushInto(incoming, item.target.id, item)
  }
  const byNodePosition = (
    left: TopologyLayoutNode,
    right: TopologyLayoutNode,
  ) => left.x - right.x || left.y - right.y || left.id.localeCompare(right.id)
  for (const list of outgoing.values()) {
    list.sort((a, b) => byNodePosition(a.target, b.target))
  }
  for (const list of incoming.values()) {
    list.sort((a, b) => byNodePosition(a.source, b.source))
  }
  const startAnchors = new Map<string, number>()
  const endAnchors = new Map<string, number>()
  for (const list of outgoing.values()) {
    list.forEach((item, index) => {
      startAnchors.set(item.edge.id, anchorX(item.source, index, list.length))
    })
  }
  for (const list of incoming.values()) {
    list.forEach((item, index) => {
      endAnchors.set(item.edge.id, anchorX(item.target, index, list.length))
    })
  }

  // 经典正交走线：把卡片外扩成障碍，在正交可见性网格上做带拐弯惩罚的 A*。
  const layoutEdges = routeEdgesOrthogonal(
    layoutNodes,
    routed,
    startAnchors,
    endAnchors,
    outgoing,
    incoming,
    width,
  )

  // 服务分层带：服务层已经按 tier 连续排列，相邻同 tier 的卡片合成一带。
  const tierLabel = (tier: number) =>
    SERVICE_TIERS.find((item) => item.tier === tier)?.label ?? '其他'
  const bands: ServiceBand[] = []
  for (const node of lanes[0]) {
    const placed = positioned.get(node.id)
    if (!placed) continue
    const tier = tierOf.get(node.id) ?? TIER_OTHER
    const last = bands[bands.length - 1]
    if (last && last.tier === tier) {
      last.bottom = Math.max(last.bottom, placed.y + placed.height)
    } else {
      bands.push({
        tier,
        label: tierLabel(tier),
        top: placed.y,
        bottom: placed.y + placed.height,
      })
    }
  }

  const totalHeight = laneHeights.reduce((sum, height) => sum + height, 0)
  return {
    nodes: layoutNodes,
    edges: layoutEdges,
    bands,
    width,
    height: totalHeight + LANE_GAP * (TOPOLOGY_LANES.length - 1),
  }
}
