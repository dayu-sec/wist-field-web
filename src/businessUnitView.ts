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

export const TOPOLOGY_LANES = [
  { kind: 'network_domain', label: '网域' },
  { kind: 'network_segment', label: '网段' },
  { kind: 'host', label: '主机' },
  { kind: 'service', label: '服务' },
] as const

const CARD_WIDTH = 190
const CARD_HEIGHT = 34
const ROW_GAP = 8
const LANE_GAP = 76

function propertyText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null
}

function topologySublabel(node: TopologyNodeLike): string | null {
  const properties = node.properties ?? {}
  switch (node.kind) {
    case 'network_domain':
      return propertyText(properties.cidr)
    case 'network_segment':
      return propertyText(properties.cidr) ?? propertyText(properties.domainName)
    case 'host':
      return propertyText(properties.machineId)
    case 'service':
      return propertyText(properties.serviceType)
    default:
      return null
  }
}

/**
 * 把节点按泳道排好、把边算成 SVG path。
 *
 * 未知类型不画（接口是闭集，但多一个类型不该把整张图打挂）；
 * 端点缺失的边直接丢掉，避免画出悬空线。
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

  const positioned = new Map<string, TopologyLayoutNode>()
  const layoutNodes: TopologyLayoutNode[] = []
  let maxRows = 0
  lanes.forEach((lane, index) => {
    maxRows = Math.max(maxRows, lane.length)
    lane.forEach((node, row) => {
      const positionedNode: TopologyLayoutNode = {
        ...node,
        lane: index,
        row,
        x: index * (CARD_WIDTH + LANE_GAP),
        y: row * (CARD_HEIGHT + ROW_GAP),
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
    const forward = target.lane > source.lane
    const startX = forward ? source.x + source.width : source.x
    const endX = forward ? target.x : target.x + target.width
    const startY = source.y + source.height / 2
    const endY = target.y + target.height / 2
    const bend = Math.max(28, Math.abs(endX - startX) / 2)
    layoutEdges.push({
      id: edge.id,
      kind: edge.kind,
      path: `M ${startX} ${startY} C ${startX + bend} ${startY}, ${endX - bend} ${endY}, ${endX} ${endY}`,
    })
  }

  return {
    nodes: layoutNodes,
    edges: layoutEdges,
    width: TOPOLOGY_LANES.length * CARD_WIDTH + (TOPOLOGY_LANES.length - 1) * LANE_GAP,
    height: maxRows === 0 ? 0 : maxRows * (CARD_HEIGHT + ROW_GAP) - ROW_GAP,
  }
}
