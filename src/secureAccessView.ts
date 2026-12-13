// 安全访问页的纯派生：标签 / 颜色 / 过滤 / 汇总。
//
// 页面只负责渲染；这些判断集中在这里，单测锁住（见 secureAccessView.test.mjs）。

export interface SecureAccessUnitLike {
  name: string
  purpose: string | null
  code: string | null
  state: string
}

export type BadgeTone = 'green' | 'amber' | 'red' | 'gray' | 'blue'

/** 单元所属系统的显示名；未归系统 / 系统不在列表里时返回 null。 */
export function secureAccessSystemName(
  systems: { id: string; name: string }[] | null | undefined,
  systemId: string | null | undefined,
): string | null {
  if (!systemId) return null
  return systems?.find((system) => system.id === systemId)?.name ?? null
}

/** 按名称 / 用途 / code 过滤单元；大小写不敏感，忽略首尾空格。 */
export function filterSecureAccessUnits<T extends SecureAccessUnitLike>(
  units: T[],
  query: string,
): T[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return units
  return units.filter((unit) =>
    [unit.name, unit.purpose ?? '', unit.code ?? ''].some((field) =>
      field.toLowerCase().includes(needle),
    ),
  )
}

export function unitStateLabel(state: string): string {
  return state === 'active' ? '生效' : state === 'retired' ? '已退役' : state
}

export function unitStateTone(state: string): BadgeTone {
  return state === 'active' ? 'green' : 'red'
}

export function evalModeLabel(mode: string): string {
  switch (mode) {
    case 'pinned':
      return '快照'
    case 'tracking':
      return '跟随'
    default:
      return mode
  }
}

export function originLabel(origin: string): string {
  switch (origin) {
    case 'manual':
      return '手工'
    case 'imported':
      return '导入'
    default:
      return origin
  }
}

export function targetKindLabel(kind: string): string {
  switch (kind) {
    case 'host':
      return '主机'
    case 'ip':
      return 'IP'
    case 'cidr':
      return '网段'
    default:
      return kind
  }
}

export function memberSourceLabel(source: string): string {
  return source === 'imported' ? '导入' : '手工'
}

export function memberSourceTone(source: string): BadgeTone {
  return source === 'imported' ? 'blue' : 'gray'
}

/** `excluded` 是「显式剔除、抑制重新导入」；其余按关闭与否区分。 */
export function memberStateLabel(member: { state: string; validTo: string | null }): string {
  if (member.state === 'excluded') return '已剔除'
  if (member.state !== 'active' || member.validTo) return '已关闭'
  return '生效'
}

export function memberStateTone(member: { state: string; validTo: string | null }): BadgeTone {
  if (member.state === 'excluded') return 'amber'
  if (member.state !== 'active' || member.validTo) return 'gray'
  return 'green'
}

export function addressClassLabel(addressClass: string): string {
  switch (addressClass) {
    case 'private':
      return '私网'
    case 'public':
      return '公网'
    case 'elastic':
      return '弹性'
    case 'unknown':
      return '未分类'
    default:
      return addressClass
  }
}

/** 成员上声明的地址类别；空数组按「私网」默认（与后端一致）。 */
export function addressClassesLabel(classes: string[]): string {
  const list = classes.length > 0 ? classes : ['private']
  return list.map(addressClassLabel).join(' / ')
}

export function ipOriginLabel(origin: string): string {
  switch (origin) {
    case 'observed':
      return '观测'
    case 'cloud':
      return '云侧'
    case 'elastic':
      return '弹性'
    case 'manual':
      return '手工'
    default:
      return origin
  }
}

export interface SecureAccessMemberLike {
  unitId: string
  targetKind: string
  hostId: string | null
  state: string
  validTo: string | null
}

export interface HostLike {
  id: string
  hostName: string
  machineId: string | null
  stale?: boolean
}

/** 这个单元里仍然生效的主机成员 id（`validTo` 有值 = 已移出）。 */
export function activeHostMemberIds(
  members: SecureAccessMemberLike[],
  unitId: string,
): Set<string> {
  const ids = new Set<string>()
  for (const member of members) {
    if (member.unitId !== unitId) continue
    if (member.targetKind !== 'host') continue
    if (member.state !== 'active' || member.validTo) continue
    if (member.hostId) ids.add(member.hostId)
  }
  return ids
}

/**
 * 「未纳入」候选主机：没退役、且还不是这个单元的主机成员。
 *
 * 不排除「已在别的安全访问单元」的主机 —— 地址集合允许复用，与业务单元的
 * 「一个主机只归一个单元」不同。按名称排好序返回（新数组，不改入参）。
 */
export function candidateHosts<T extends HostLike>(
  hosts: T[],
  members: SecureAccessMemberLike[],
  unitId: string,
): T[] {
  const used = activeHostMemberIds(members, unitId)
  return hosts
    .filter((host) => !host.stale && !used.has(host.id))
    .sort((left, right) => left.hostName.localeCompare(right.hostName, 'zh-Hans-CN'))
}

/** 生效集合按 hostId 归并；字面 IP / CIDR 没有 hostId，不进这张表。 */
export function effectiveAddrsByHost(
  entries: { hostId: string | null; addr: string }[],
): Map<string, string[]> {
  const map = new Map<string, string[]>()
  for (const entry of entries) {
    if (!entry.hostId) continue
    const list = map.get(entry.hostId) ?? []
    if (!list.includes(entry.addr)) list.push(entry.addr)
    map.set(entry.hostId, list)
  }
  return map
}

/** 成员表「生效地址」列：主机成员显示解析地址，字面地址已在目标列，返回「—」。 */
export function hostAddrText(
  member: { targetKind: string; hostId: string | null },
  byHost: Map<string, string[]>,
): string {
  if (member.targetKind !== 'host') return '—'
  const addrs = member.hostId ? byHost.get(member.hostId) : undefined
  return addrs && addrs.length > 0 ? addrs.join('、') : '—'
}

export interface EffectiveIpSummary {
  total: number
  private: number
  public: number
  manual: number
}

/** 生效 IP 的小结：总数 + 私网 / 公网 + 手工地址数（给标题栏一句人话）。 */
export function effectiveIpSummary(
  entries: { addressClass: string; origin: string }[],
): EffectiveIpSummary {
  const summary: EffectiveIpSummary = { total: entries.length, private: 0, public: 0, manual: 0 }
  for (const entry of entries) {
    if (entry.addressClass === 'private') summary.private += 1
    else if (entry.addressClass === 'public' || entry.addressClass === 'elastic') summary.public += 1
    if (entry.origin === 'manual') summary.manual += 1
  }
  return summary
}
