import type {
  HostProcessTopologyEdge,
  HostProcessTopologyGraph,
  HostProcessTopologyNode,
} from '@dayu-sec/wist-atlas-graph'
import type { NetworkDomainItem, PublicIpItem } from './api'

/**
 * 网络域（VPC / 兜底域）的纯函数。
 *
 * 从 `NetworkPage` 里拆出来是为了能单测：这些判断（谁是真实 VPC、一个域有几台机、
 * 多张单 VPC 图怎么并）都是「算错了页面不报错、只是数字不对」的那种逻辑。
 */

/** 这个域里有几台机：服务端算好的**不同主机数**（子网计数相加会把多网卡主机算多次）。 */
export function domainHosts(domain: NetworkDomainItem): number {
  return domain.hostCount
}

/** 这个 VPC 有没有「东西」：主机或非空子网任一存在。 */
export function isUsedDomain(domain: NetworkDomainItem): boolean {
  return domain.segments.some((segment) => segment.hostCount > 0)
}

/** 排序：有主机的在前（主机多的更靠前），其次子网多的，最后才是名字。 */
export function compareDomains(a: NetworkDomainItem, b: NetworkDomainItem): number {
  const byHosts = domainHosts(b) - domainHosts(a)
  if (byHosts !== 0) return byHosts
  const bySegments = b.segments.length - a.segments.length
  if (bySegments !== 0) return bySegments
  return a.name.localeCompare(b.name)
}

/**
 * 全视角要画的域：有主机的真实 VPC + 端侧兜底域，**去掉 `Default-VPC`**。
 *
 * 云侧的 `Default-VPC` 是建账号时自动就有的空壳（172.17.0.0/16 这种），不代表用户规划
 * 的网络，放进总览只会多几个空框。兜底域（`default`）不是 VPC，但端侧发现的主机都挂在
 * 它下面 —— 全视角不画它就只剩云主机了。
 */
export function allViewDomains(domains: NetworkDomainItem[]): NetworkDomainItem[] {
  return domains
    .filter((domain) => domain.name !== 'Default-VPC' && isUsedDomain(domain))
    .sort(compareDomains)
}

/** 多张单 VPC 图并成一张：节点 / 边按 id 去重（多网卡主机会同时出现在两张图里）。 */
export function mergeDomainGraphs(graphs: HostProcessTopologyGraph[]): HostProcessTopologyGraph {
  const nodes = new Map<string, HostProcessTopologyNode>()
  const edges = new Map<string, HostProcessTopologyEdge>()
  let hostCount = 0
  for (const graph of graphs) {
    for (const node of graph.nodes) if (!nodes.has(node.id)) nodes.set(node.id, node)
    for (const edge of graph.edges) if (!edges.has(edge.id)) edges.set(edge.id, edge)
    hostCount += graph.metadata?.hostCount ?? 0
  }
  return {
    nodes: [...nodes.values()],
    edges: [...edges.values()],
    metadata: { queryTime: new Date().toISOString(), hostCount, processCount: 0 },
  }
}

/** 一组「没有画进 VPC 图」的公网 IP。 */
export type OffGraphPublicIpGroup = {
  key: string
  label: string
  ips: PublicIpItem[]
}

const HOST_TARGET_KINDS = new Set(['host', 'cvm'])
const GROUP_ORDER = ['nat_gateway', 'load_balancer', 'unresolved_host', 'unbound', 'unknown']

/**
 * 归集不进 VPC 图的公网入口。
 *
 * VPC 图画的是「VPC → 子网 → 主机入口」：主机上的 WanIP 与主机绑定的 EIP 画在主机卡上；
 * 绑定在 NAT 网关 / 负载均衡（atlas 还没采集它们的 VPC 归属）、主机未入库、以及未绑定的
 * 地址在图里没有可落脚的位置，这里按类别列出来，让用户能把总数和公网 IP 台账对上。
 */
export function offGraphPublicIps(ips: PublicIpItem[]): OffGraphPublicIpGroup[] {
  const groups = new Map<string, OffGraphPublicIpGroup>()
  for (const ip of ips) {
    const kind = ip.boundTargetKind
    let key: string
    let label: string
    if (kind && HOST_TARGET_KINDS.has(kind)) {
      // WanIP 即使在 EIP 台账里解析不到 host_id，也会随主机 cloud.publicIps 画在主机卡上。
      if (ip.addressType === 'wan_ip' || ip.boundHostId) continue
      key = 'unresolved_host'
      label = '主机未入库'
    } else if (kind === 'nat_gateway') {
      key = 'nat_gateway'
      label = 'NAT 网关'
    } else if (kind === 'load_balancer' || kind === 'clb') {
      key = 'load_balancer'
      label = '负载均衡'
    } else if (kind === 'unknown') {
      key = 'unknown'
      label = '绑定目标未知'
    } else if (kind) {
      key = `other:${kind}`
      label = `其他目标（${kind}）`
    } else if (ip.status === 'unbound') {
      key = 'unbound'
      label = '未绑定'
    } else {
      key = 'unknown'
      label = '绑定目标未知'
    }
    const group = groups.get(key) ?? { key, label, ips: [] }
    group.ips.push(ip)
    groups.set(key, group)
  }
  const rank = (key: string) => {
    const index = GROUP_ORDER.indexOf(key)
    return index < 0 ? GROUP_ORDER.length : index
  }
  return [...groups.values()]
    .sort(
      (left, right) =>
        rank(left.key) - rank(right.key) || left.label.localeCompare(right.label),
    )
    .map((group) => ({
      ...group,
      ips: [...group.ips].sort((left, right) => left.address.localeCompare(right.address)),
    }))
}
