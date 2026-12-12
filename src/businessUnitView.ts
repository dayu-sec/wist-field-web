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
  x: number
  y: number
  width: number
  height: number
  sublabel: string | null
}

export interface TopologyLayoutEdge {
  id: string
  kind: string
  path: string
}

export interface TopologyLayout {
  nodes: TopologyLayoutNode[]
  edges: TopologyLayoutEdge[]
  width: number
  height: number
}

/**
 * 层级是竖向的：自上而下 = 服务 → 主机 → 网络，对应「服务跑在主机上、主机接在网络里」。
 * 网域（VPC）不单独占一层：它并进网段卡片的副标，避免四层把页面又拉宽一档。
 */
export const TOPOLOGY_LANES = [
  { kind: 'service', label: '服务' },
  { kind: 'host', label: '主机' },
  { kind: 'network_segment', label: '网络' },
] as const

const CARD_WIDTH = 190
const CARD_HEIGHT = 34
const COLUMN_GAP = 10
const LANE_GAP = 64

function propertyText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null
}

function topologySublabel(node: TopologyNodeLike): string | null {
  const properties = node.properties ?? {}
  switch (node.kind) {
    case 'network_segment': {
      const cidr = propertyText(properties.cidr)
      const domain = propertyText(properties.domainName)
      if (domain && cidr) return `${domain} · ${cidr}`
      return cidr ?? domain
    }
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
 * - 同一层内节点横向铺开并整体居中，层与层之间留出画线的空间；
 * - 未知类型（例如网域）不画；端点缺失的边直接丢掉，避免悬空线。
 */
export function layoutTopology(
  nodes: TopologyNodeLike[],
  edges: TopologyEdgeLike[],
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

  const laneWidths = lanes.map(
    (lane) => Math.max(0, lane.length * (CARD_WIDTH + COLUMN_GAP) - COLUMN_GAP),
  )
  const width = Math.max(CARD_WIDTH, ...laneWidths)

  const positioned = new Map<string, TopologyLayoutNode>()
  const layoutNodes: TopologyLayoutNode[] = []
  lanes.forEach((lane, index) => {
    const offset = Math.round((width - laneWidths[index]) / 2)
    const y = index * (CARD_HEIGHT + LANE_GAP)
    lane.forEach((node, column) => {
      const positionedNode: TopologyLayoutNode = {
        ...node,
        lane: index,
        row: column,
        x: offset + column * (CARD_WIDTH + COLUMN_GAP),
        y,
        width: CARD_WIDTH,
        height: CARD_HEIGHT,
        sublabel: topologySublabel(node),
      }
      positioned.set(node.id, positionedNode)
      layoutNodes.push(positionedNode)
    })
  })

  const layoutEdges: TopologyLayoutEdge[] = []
  for (const edge of edges) {
    const source = positioned.get(edge.source)
    const target = positioned.get(edge.target)
    if (!source || !target || source.lane === target.lane) continue
    const downward = target.lane > source.lane
    const startX = source.x + source.width / 2
    const startY = downward ? source.y + source.height : source.y
    const endX = target.x + target.width / 2
    const endY = downward ? target.y : target.y + target.height
    const direction = downward ? 1 : -1
    const bend = Math.max(24, Math.abs(endY - startY) / 2)
    layoutEdges.push({
      id: edge.id,
      kind: edge.kind,
      path: `M ${startX} ${startY} C ${startX} ${startY + direction * bend}, ${endX} ${endY - direction * bend}, ${endX} ${endY}`,
    })
  }

  return {
    nodes: layoutNodes,
    edges: layoutEdges,
    width,
    height: TOPOLOGY_LANES.length * (CARD_HEIGHT + LANE_GAP) - LANE_GAP,
  }
}
