// 云网络 V2 对象的纯派生：标签 / 颜色 / 摘要。
// 页面只负责渲染；判断集中在这里，单测锁住（见 cloudNetworkView.test.mjs）。

export type CloudViewBadgeTone = 'green' | 'amber' | 'red' | 'gray' | 'blue'

export interface RulesStateLike {
  state: string
  parts?: Record<string, string>
}

const RULES_PART_LABELS: Record<string, string> = {
  ingress: '入站',
  egress: '出站',
  snat: 'SNAT',
  dnat: 'DNAT',
  route_tables: '路由表',
  routes: '路由条目',
}

export function rulesPartLabel(part: string): string {
  return RULES_PART_LABELS[part] ?? part
}

export function rulesStateLabel(state: string): string {
  switch (state) {
    case 'complete':
      return '已采集'
    case 'not_collected':
      return '规则未采集'
    case 'not_applicable':
      return '不适用'
    case 'partial':
      return '部分采集'
    case 'failed':
      return '采集失败'
    default:
      return state
  }
}

export function rulesStateTone(state: string): CloudViewBadgeTone {
  switch (state) {
    case 'complete':
      return 'green'
    case 'not_collected':
      return 'amber'
    case 'failed':
      return 'red'
    case 'not_applicable':
      return 'gray'
    default:
      return 'blue'
  }
}

export function rulesStateSummary(state: RulesStateLike | null | undefined): string {
  if (!state) return '未知'
  const label = rulesStateLabel(state.state)
  const parts = Object.keys(state.parts ?? {}).map(rulesPartLabel)
  return parts.length > 0 ? `${label}（${parts.join(' / ')}）` : label
}

/** 云侧状态 → 徽标颜色。未知状态不做乐观判断。 */
export function resourceStatusTone(status: string | null | undefined): CloudViewBadgeTone {
  const normalized = (status ?? '').trim().toUpperCase()
  if (
    ['AVAILABLE', 'ACTIVE', 'ACTIVATED', 'IN_USE', 'INUSE', 'BOUND', 'RUNNING'].includes(normalized)
  ) {
    return 'green'
  }
  if (['PENDING', 'CREATING', 'UPDATING', 'ACCEPTING', 'ATTACHING'].includes(normalized)) {
    return 'amber'
  }
  if (['DELETED', 'REJECTED', 'EXPIRED', 'FAILED', 'ERROR'].includes(normalized)) {
    return 'red'
  }
  return 'gray'
}

export function addressKindLabel(kind: string | null | undefined): string {
  switch (kind) {
    case 'eip':
      return '弹性公网 IP'
    case 'wan_ip':
      return '普通公网 IP'
    case 'nat_public_ip':
      return 'NAT 公网 IP'
    case 'eni_public_ip':
      return '网卡公网 IP'
    case 'unknown':
      return '未知类型'
    default:
      return kind ?? '—'
  }
}

export function targetResourceTypeLabel(type: string | null | undefined): string {
  switch (type) {
    case 'host':
      return '主机'
    case 'network_interface':
      return '弹性网卡'
    case 'nat_gateway':
      return 'NAT 网关'
    case 'network_domain':
      return 'VPC 域'
    case 'network_segment':
      return '子网'
    case 'public_address':
      return '公网地址'
    case 'elastic_ip':
      return '弹性公网 IP'
    case 'vpc_peering':
      return '对等连接'
    case 'cloud_network':
      return '云联网'
    case 'security_group':
      return '安全组'
    case 'network_acl':
      return '网络 ACL'
    case 'unknown':
      return '未知对象'
    default:
      return type ?? '—'
  }
}

export function privateIpText(
  ips: { address: string; is_primary?: boolean | null }[],
): string {
  if (ips.length === 0) return '—'
  return [...ips]
    .sort((left, right) => Number(Boolean(right.is_primary)) - Number(Boolean(left.is_primary)))
    .map((ip) => ip.address)
    .join(' / ')
}

export function privatePublicIpText(
  ips: { public_ip_address?: string | null }[],
): string {
  const values = ips
    .map((ip) => ip.public_ip_address)
    .filter((value): value is string => Boolean(value))
  return values.length > 0 ? values.join(' / ') : '—'
}

/** 绑定关系摘要：按目标类型计数，例如 `主机 15 / 弹性网卡 20`。 */
export function bindingSummary(
  bindings: { target_resource_type: string }[],
): string {
  if (bindings.length === 0) return '—'
  const counts = new Map<string, number>()
  for (const binding of bindings) {
    counts.set(
      binding.target_resource_type,
      (counts.get(binding.target_resource_type) ?? 0) + 1,
    )
  }
  return [...counts.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([type, count]) => `${targetResourceTypeLabel(type)} ${count}`)
    .join(' / ')
}

export function peeringIsCrossAccount(peering: {
  vpc_account_external_id: string | null
  peer_account_external_id: string | null
}): boolean {
  return Boolean(
    peering.vpc_account_external_id &&
      peering.peer_account_external_id &&
      peering.vpc_account_external_id !== peering.peer_account_external_id,
  )
}

/** 账号长串只显示短尾（`100041355715`），完整值放 title。 */
export function shortAccount(account: string | null | undefined): string {
  if (!account) return '—'
  const at = account.lastIndexOf(':')
  return at >= 0 ? account.slice(at + 1) : account
}
