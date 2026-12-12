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
