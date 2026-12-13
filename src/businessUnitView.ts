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
  /** 起点在卡片上的锚点（已按对端位置分散，不再全部挤在卡片中心）。 */
  startX: number
  startY: number
  endX: number
  endY: number
  /** 水平走线通道的 y（贴着起点所在行；同一行的边共用这根通道）。 */
  channelY: number
  /** 竖井的 x（列间空隙）；同列直连的边为 null（不拐弯）。 */
  gutterX: number | null
  /** 所属竖井编号（总线与它的支线用同一个值，hover 时一起高亮）。 */
  gutter: number | null
  /** 竖井里合并了多少条边（总线用；支线为 1）。 */
  count: number
  /** 总线标记：同方向竖段合并成的粗线（kind 仍保留底层的边类型，用来取颜色）。 */
  bus?: boolean
  /** 总线粗细（按键数递增）；支线为 undefined，走 CSS 的 weight 分级。 */
  width?: number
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

const CARD_WIDTH = 190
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

  const columns = Math.max(
    1,
    Math.floor((maxWidth + COLUMN_GAP) / (CARD_WIDTH + COLUMN_GAP)),
  )
  // 统一网格：所有泳道共用同一套列坐标，竖井才能上下贯通。
  const gridWidth = columns * (CARD_WIDTH + COLUMN_GAP) - COLUMN_GAP
  const width = PAD_LEFT + Math.min(maxWidth, gridWidth)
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
    lane.forEach((node, position) => {
      const slot = laneSlots[index][position]
      const row = slot.row
      const column = slot.column
      const positionedNode: TopologyLayoutNode = {
        ...node,
        lane: index,
        row,
        column,
        x: PAD_LEFT + column * (CARD_WIDTH + COLUMN_GAP),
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

  // 竖井：竖直段**只走列间空隙**，绝不能从卡片背后穿过。
  // 同一根竖井里的同向竖段**合并成一条粗线**（线束）：支线只画到竖井为止。
  const gutterXOf = (gapIndex: number) =>
    round1(
      PAD_LEFT +
        gapIndex * (CARD_WIDTH + COLUMN_GAP) +
        CARD_WIDTH +
        COLUMN_GAP / 2,
    )
  const gutterOfEdge = new Map<string, number | null>()
  for (const item of routed) {
    if (columns < 2) {
      gutterOfEdge.set(item.edge.id, null)
      continue
    }
    // 同列的边也绕到旁边竖井：直下会穿过中间行的卡片。
    const gapIndex =
      item.target.column === item.source.column
        ? item.source.column < columns - 1
          ? item.source.column
          : item.source.column - 1
        : item.target.column < item.source.column
          ? item.target.column
          : item.target.column - 1
    gutterOfEdge.set(item.edge.id, gapIndex)
  }

  type Geometry = {
    edge: typeof routed[number]['edge']
    startX: number
    startY: number
    endX: number
    endY: number
    channelY: number
    entryY: number
    gutter: number | null
    gutterX: number | null
    weight: number
  }
  const geometries: Geometry[] = routed.map(({ edge, source, target }) => {
    const downward = target.lane > source.lane
    const startX = startAnchors.get(edge.id) ?? source.x + source.width / 2
    const startY = downward ? source.y + source.height : source.y
    const endX = endAnchors.get(edge.id) ?? target.x + target.width / 2
    const endY = downward ? target.y : target.y + target.height
    const dirY = downward ? 1 : -1
    // 横段只允许出现在两处空隙：离开起点行时的行间通道、进入对端层前的层间通道。
    const channelY = round1(startY + dirY * 6)
    const entryY = round1(endY - dirY * 8)
    const gutter = gutterOfEdge.get(edge.id) ?? null
    const fanout = Math.max(
      outgoing.get(source.id)?.length ?? 1,
      incoming.get(target.id)?.length ?? 1,
    )
    return {
      edge,
      startX,
      startY,
      endX,
      endY,
      channelY,
      entryY,
      gutter,
      gutterX: gutter === null ? null : gutterXOf(gutter),
      // 任一端是「中枢」（连得多）就压淡：信息量低的是这种边，不是孤立连接。
      weight: Math.min(5, Math.max(1, fanout)),
    }
  })

  const layoutEdges: TopologyLayoutEdge[] = []
  for (const geometry of geometries) {
    const base = {
      id: geometry.edge.id,
      kind: geometry.edge.kind,
      source: geometry.edge.source,
      target: geometry.edge.target,
      startX: geometry.startX,
      startY: geometry.startY,
      endX: geometry.endX,
      endY: geometry.endY,
      channelY: geometry.channelY,
      gutterX: geometry.gutterX,
      gutter: geometry.gutter,
      count: 1,
      weight: geometry.weight,
    }
    if (geometry.gutterX === null) {
      layoutEdges.push({
        ...base,
        path: polylinePath([
          { x: geometry.startX, y: geometry.startY },
          { x: geometry.startX, y: geometry.channelY },
          { x: geometry.endX, y: geometry.channelY },
          { x: geometry.endX, y: geometry.entryY },
          { x: geometry.endX, y: geometry.endY },
        ]),
      })
      continue
    }
    // 支线只画「起点 → 竖井」与「竖井 → 终点」：中间的竖段由总线承担。
    const toGutter = polylinePath([
      { x: geometry.startX, y: geometry.startY },
      { x: geometry.startX, y: geometry.channelY },
      { x: geometry.gutterX, y: geometry.channelY },
    ])
    const fromGutter = polylinePath([
      { x: geometry.gutterX, y: geometry.entryY },
      { x: geometry.endX, y: geometry.entryY },
      { x: geometry.endX, y: geometry.endY },
    ])
    layoutEdges.push({ ...base, path: `${toGutter} ${fromGutter}` })
  }

  // 总线：每根竖井 × 每种层级对一条，但**按段变粗**：
  // 从上往下扫，每条边在竖井上"进 / 出"各一次，每段的粗细 = 该段实际还有多少条线。
  // 这样两端自然收细、中间最粗（线束该有的样子），而不是一根等宽胶囊。
  const busGroups = new Map<string, typeof routed>()
  for (const item of routed) {
    const gutter = gutterOfEdge.get(item.edge.id)
    if (gutter === null || gutter === undefined) continue
    const pair = `${Math.min(item.source.lane, item.target.lane)}-${Math.max(item.source.lane, item.target.lane)}`
    pushInto(busGroups, `${gutter}:${pair}`, item)
  }
  const geometryById = new Map(geometries.map((item) => [item.edge.id, item]))
  busGroups.forEach((list, key) => {
    const gutter = Number(key.split(':')[0])
    const gutterX = gutterXOf(gutter)
    // 同一层对的边 kind 相同；取第一条的 kind 作为颜色依据。
    const kind = list[0]?.edge.kind ?? 'bus'
    const markers: Array<{ y: number; delta: number }> = []
    for (const item of list) {
      const geometry = geometryById.get(item.edge.id)
      if (!geometry) continue
      const top = Math.min(geometry.channelY, geometry.entryY)
      const bottom = Math.max(geometry.channelY, geometry.entryY)
      markers.push({ y: top, delta: 1 }, { y: bottom, delta: -1 })
    }
    markers.sort((left, right) => left.y - right.y)
    let active = 0
    let previousY: number | null = null
    let segment = 0
    for (const marker of markers) {
      if (previousY !== null && marker.y > previousY && active > 0) {
        const width = Math.min(12, round1(1 + active * 0.35))
        layoutEdges.push({
          id: `bus:${key}:${segment}`,
          kind,
          bus: true,
          source: '',
          target: '',
          path: `M ${gutterX} ${round1(previousY)} L ${gutterX} ${round1(marker.y)}`,
          startX: gutterX,
          startY: round1(previousY),
          endX: gutterX,
          endY: round1(marker.y),
          channelY: round1(previousY),
          gutterX,
          gutter,
          count: active,
          width,
          weight: 1,
        })
        segment += 1
      }
      active += marker.delta
      previousY = marker.y
    }
  })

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
