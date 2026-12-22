// 云网络拓扑的纯派生逻辑：V2 拓扑图 → 画布用的富信息模型 / 互联模型与版式。
//
// 页面只负责画；这里锁住「谁是主网卡、哪台机在哪些子网、子网挂着哪个 ACL、
// VPC 的 NAT/公网地址是什么、对等连接是不是跨账号、云联网挂了哪些 VPC」。
// 单测见 cloudTopology.test.mjs。

import type {
  HostProcessTopologyEdge,
  HostProcessTopologyGraph,
  HostProcessTopologyNode,
} from '@dayu-sec/wist-atlas-graph'
import type {
  V2NatGateway,
  V2NetworkAcl,
  V2NetworkInterface,
  V2PublicAddress,
  V2SecurityGroup,
  V2TopologyEdge,
  V2TopologyGraph,
  V2TopologyNode,
} from './api'

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === 'string' && item.length > 0)
}

function pushUnique<T>(list: T[], value: T): void {
  if (!list.includes(value)) list.push(value)
}

// ---------------------------------------------------------------------------
// V2 拓扑 → 富信息模型
// ---------------------------------------------------------------------------

export interface TopologyPublicAddress {
  id: string
  address: string
  /** `eip` / `wan_ip` / `eni_public_ip` / `nat_public_ip` / `unknown`。 */
  kind: string
  status: string | null
  targetType: 'host' | 'network_interface' | 'nat_gateway' | 'other'
  targetId: string | null
  chargeType?: string | null
  bandwidthMbps?: number | null
}

export interface TopologyEniPrivateIp {
  address: string
  isPrimary: boolean | null
  publicIp: string | null
}

export interface TopologyEniView {
  id: string
  nodeId: string
  name: string
  externalRef: string | null
  isPrimary: boolean | null
  mac: string | null
  status: string | null
  privateIps: TopologyEniPrivateIp[]
  segmentId: string | null
  securityGroupIds: string[]
  securityGroupNames: string[]
}

export interface TopologySecurityGroupView {
  id: string
  nodeId: string
  name: string
  externalRef: string | null
}

export interface TopologyNatGatewayView {
  id: string
  nodeId: string
  name: string
  externalRef: string | null
  status: string | null
  publicIps: string[]
}

export interface TopologyAclView {
  id: string
  nodeId: string
  name: string
  externalRef: string | null
}

export interface HostTopologyView {
  id: string
  nodeId: string
  name: string
  ipAddr: string | null
  account: string | null
  region: string | null
  zone: string | null
  eniIds: string[]
  segmentIds: string[]
  securityGroupIds: string[]
  publicAddresses: TopologyPublicAddress[]
}

export interface SegmentTopologyView {
  id: string
  nodeId: string
  name: string
  cidr: string | null
  externalRef: string | null
  domainId: string | null
  hostIds: string[]
  eniIds: string[]
  aclIds: string[]
}

export interface DomainTopologyView {
  id: string
  nodeId: string
  name: string
  cidr: string | null
  externalRef: string | null
  account: string | null
  region: string | null
  segmentIds: string[]
  hostIds: string[]
  eniIds: string[]
  natGatewayIds: string[]
  aclIds: string[]
  securityGroupIds: string[]
  publicAddressIds: string[]
}

export interface VpcTopologyEnrichment {
  hosts: Map<string, HostTopologyView>
  segments: Map<string, SegmentTopologyView>
  domains: Map<string, DomainTopologyView>
  enis: Map<string, TopologyEniView>
  securityGroups: Map<string, TopologySecurityGroupView>
  natGateways: Map<string, TopologyNatGatewayView>
  acls: Map<string, TopologyAclView>
  publicAddresses: Map<string, TopologyPublicAddress>
}

export interface VpcTopologySupplemental {
  networkInterfaces?: V2NetworkInterface[]
  publicAddresses?: V2PublicAddress[]
  securityGroups?: V2SecurityGroup[]
  natGateways?: V2NatGateway[]
  networkAcls?: V2NetworkAcl[]
}

/** 多张单 VPC 的有向图合并一张：节点 / 边按 id 去重（共享安全组会重复出现）。 */
export function mergeV2TopologyGraphs(graphs: V2TopologyGraph[]): V2TopologyGraph {
  const nodes = new Map<string, V2TopologyNode>()
  const edges = new Map<string, V2TopologyEdge>()
  for (const graph of graphs) {
    for (const node of graph.nodes) if (!nodes.has(node.id)) nodes.set(node.id, node)
    for (const edge of graph.edges) if (!edges.has(edge.id)) edges.set(edge.id, edge)
  }
  return { nodes: [...nodes.values()], edges: [...edges.values()] }
}

function parsePrivateIps(value: unknown): TopologyEniPrivateIp[] {
  if (!Array.isArray(value)) return []
  const list: TopologyEniPrivateIp[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    const address = text(record.address)
    if (!address) continue
    list.push({
      address,
      isPrimary: typeof record.is_primary === 'boolean' ? record.is_primary : null,
      publicIp: text(record.public_ip_address),
    })
  }
  return list
}

type TopologyEdgeEnds = {
  leftNode: V2TopologyNode
  rightNode: V2TopologyNode
}

/**
 * 按节点类型找边的两端，不依赖服务端边的方向。
 * 服务端目前方向固定，但方向在图上只是约定；这里按 `resource_type` 对齐，
 * 免得某天反向序列化后整张图的关联静默消失。
 */
function endsOf(
  edge: V2TopologyEdge,
  leftType: string,
  rightType: string,
  nodeById: Map<string, V2TopologyNode>,
): TopologyEdgeEnds | null {
  const source = nodeById.get(edge.source)
  const target = nodeById.get(edge.target)
  if (!source || !target) return null
  if (source.resource_type === leftType && target.resource_type === rightType) {
    return { leftNode: source, rightNode: target }
  }
  if (source.resource_type === rightType && target.resource_type === leftType) {
    return { leftNode: target, rightNode: source }
  }
  return null
}

function keyOf(node: V2TopologyNode): string {
  return node.resource_id ?? node.id
}

/** 把一张（或多张合并后的）V2 拓扑图变成画布用的富信息模型。 */
export function buildVpcTopologyEnrichment(
  graph: V2TopologyGraph,
  supplemental: VpcTopologySupplemental = {},
): VpcTopologyEnrichment {
  const nodeById = new Map(graph.nodes.map((node) => [node.id, node]))

  const hosts = new Map<string, HostTopologyView>()
  const segments = new Map<string, SegmentTopologyView>()
  const domains = new Map<string, DomainTopologyView>()
  const enis = new Map<string, TopologyEniView>()
  const securityGroups = new Map<string, TopologySecurityGroupView>()
  const natGateways = new Map<string, TopologyNatGatewayView>()
  const acls = new Map<string, TopologyAclView>()
  const publicAddresses = new Map<string, TopologyPublicAddress>()

  for (const node of graph.nodes) {
    const key = keyOf(node)
    const props = node.properties ?? {}
    switch (node.resource_type) {
      case 'network_domain':
        domains.set(key, {
          id: key,
          nodeId: node.id,
          name: node.label,
          cidr: text(props.cidr),
          externalRef: text(props.external_ref),
          account: node.cloud_account,
          region: node.region,
          segmentIds: [],
          hostIds: [],
          eniIds: [],
          natGatewayIds: [],
          aclIds: [],
          securityGroupIds: [],
          publicAddressIds: [],
        })
        break
      case 'network_segment':
        segments.set(key, {
          id: key,
          nodeId: node.id,
          name: node.label,
          cidr: text(props.cidr),
          externalRef: text(props.external_ref),
          domainId: null,
          hostIds: [],
          eniIds: [],
          aclIds: [],
        })
        break
      case 'host':
        hosts.set(key, {
          id: key,
          nodeId: node.id,
          name: node.label,
          ipAddr: text(props.ip_addr),
          account: node.cloud_account,
          region: node.region,
          zone: node.zone,
          eniIds: [],
          segmentIds: [],
          securityGroupIds: [],
          publicAddresses: [],
        })
        break
      case 'network_interface':
        enis.set(key, {
          id: key,
          nodeId: node.id,
          name: node.label,
          externalRef: text(props.external_ref),
          isPrimary: null,
          mac: text(props.mac_address),
          status: node.status,
          privateIps: parsePrivateIps(props.private_ips),
          segmentId: null,
          securityGroupIds: [],
          securityGroupNames: [],
        })
        break
      case 'security_group':
        securityGroups.set(key, {
          id: key,
          nodeId: node.id,
          name: node.label,
          externalRef: text(props.external_ref),
        })
        break
      case 'nat_gateway':
        natGateways.set(key, {
          id: key,
          nodeId: node.id,
          name: node.label,
          externalRef: text(props.external_ref),
          status: node.status,
          publicIps: stringList(props.public_ip_addresses),
        })
        break
      case 'network_acl':
        acls.set(key, {
          id: key,
          nodeId: node.id,
          name: node.label,
          externalRef: text(props.external_ref),
        })
        break
      case 'public_address':
        publicAddresses.set(key, {
          id: key,
          address: text(props.address) ?? node.label,
          kind: text(props.address_kind) ?? 'unknown',
          status: node.status,
          targetType: 'other',
          targetId: null,
        })
        break
      default:
        break
    }
  }

  type PendingPublicBinding = {
    publicKey: string
    targetType: 'host' | 'network_interface' | 'nat_gateway'
    targetKey: string
  }
  const pendingPublicBindings: PendingPublicBinding[] = []
  const hostOfEni = new Map<string, string>()

  for (const edge of graph.edges) {
    switch (edge.edge_type) {
      case 'network_domain_assoc': {
        const ends = endsOf(edge, 'network_domain', 'network_segment', nodeById)
        if (!ends) break
        const domainKey = keyOf(ends.leftNode)
        const segmentKey = keyOf(ends.rightNode)
        const domain = domains.get(domainKey)
        const segment = segments.get(segmentKey)
        if (domain && segment) {
          if (!segment.domainId) segment.domainId = domainKey
          pushUnique(domain.segmentIds, segmentKey)
        }
        break
      }
      case 'host_network_assoc': {
        const ends = endsOf(edge, 'host', 'network_segment', nodeById)
        if (!ends) break
        const host = hosts.get(keyOf(ends.leftNode))
        const segment = segments.get(keyOf(ends.rightNode))
        if (!host || !segment) break
        pushUnique(host.segmentIds, segment.id)
        pushUnique(segment.hostIds, host.id)
        break
      }
      case 'subnet_to_network_interface': {
        const ends = endsOf(edge, 'network_segment', 'network_interface', nodeById)
        if (!ends) break
        const segment = segments.get(keyOf(ends.leftNode))
        const eni = enis.get(keyOf(ends.rightNode))
        if (!segment || !eni) break
        eni.segmentId = segment.id
        pushUnique(segment.eniIds, eni.id)
        break
      }
      case 'network_interface_to_host': {
        const ends = endsOf(edge, 'network_interface', 'host', nodeById)
        if (!ends) break
        const eni = enis.get(keyOf(ends.leftNode))
        const host = hosts.get(keyOf(ends.rightNode))
        if (!eni || !host) break
        pushUnique(host.eniIds, eni.id)
        hostOfEni.set(eni.id, host.id)
        break
      }
      case 'security_group_binding': {
        const source = nodeById.get(edge.source)
        const target = nodeById.get(edge.target)
        const sgNode =
          source?.resource_type === 'security_group'
            ? source
            : target?.resource_type === 'security_group'
              ? target
              : null
        const resourceNode = sgNode === source ? target : source
        if (!sgNode || !resourceNode) break
        const sgKey = keyOf(sgNode)
        const resourceKey = keyOf(resourceNode)
        if (resourceNode.resource_type === 'host') {
          const host = hosts.get(resourceKey)
          if (host) pushUnique(host.securityGroupIds, sgKey)
        } else if (resourceNode.resource_type === 'network_interface') {
          const eni = enis.get(resourceKey)
          if (eni) pushUnique(eni.securityGroupIds, sgKey)
        }
        break
      }
      case 'public_address_binding': {
        const source = nodeById.get(edge.source)
        const target = nodeById.get(edge.target)
        const paNode =
          source?.resource_type === 'public_address'
            ? source
            : target?.resource_type === 'public_address'
              ? target
              : null
        const targetNode = paNode === source ? target : source
        if (!paNode || !targetNode) break
        if (
          targetNode.resource_type === 'host' ||
          targetNode.resource_type === 'network_interface' ||
          targetNode.resource_type === 'nat_gateway'
        ) {
          pendingPublicBindings.push({
            publicKey: keyOf(paNode),
            targetType: targetNode.resource_type,
            targetKey: keyOf(targetNode),
          })
        }
        break
      }
      case 'network_acl_association': {
        const ends = endsOf(edge, 'network_segment', 'network_acl', nodeById)
        if (!ends) break
        const segment = segments.get(keyOf(ends.leftNode))
        const acl = acls.get(keyOf(ends.rightNode))
        if (!segment || !acl) break
        pushUnique(segment.aclIds, acl.id)
        break
      }
      case 'network_domain_nat_gateway': {
        const ends = endsOf(edge, 'network_domain', 'nat_gateway', nodeById)
        if (!ends) break
        const domain = domains.get(keyOf(ends.leftNode))
        const nat = natGateways.get(keyOf(ends.rightNode))
        if (!domain || !nat) break
        pushUnique(domain.natGatewayIds, nat.id)
        break
      }
      default:
        break
    }
  }

  // 网卡 → 主机 → 子网：从 ENI 反推子网，保证多网卡主机在布局里也能落到它的每个网段。
  for (const [eniId, hostId] of hostOfEni) {
    const eni = enis.get(eniId)
    const host = hosts.get(hostId)
    if (!eni || !host) continue
    pushUnique(host.eniIds, eniId)
    if (eni.segmentId) pushUnique(host.segmentIds, eni.segmentId)
  }

  // 用 v2 列表补齐拓扑里常缺的展示字段：主/辅网卡、安全组名称、未关联 ACL 等。
  for (const item of supplemental.networkInterfaces ?? []) {
    const eni = enis.get(item.resource_id)
    if (!eni) continue
    if (typeof item.is_primary === 'boolean') eni.isPrimary = item.is_primary
    if (item.resource_name) eni.name = item.resource_name
    if (!eni.externalRef && item.external_ref) eni.externalRef = item.external_ref
    if (!eni.segmentId && item.network_segment_id) {
      eni.segmentId = item.network_segment_id
      const segment = segments.get(item.network_segment_id)
      if (segment) pushUnique(segment.eniIds, eni.id)
    }
    for (const sgId of item.security_group_ids ?? []) pushUnique(eni.securityGroupIds, sgId)
    for (const sgName of item.security_group_names ?? []) {
      pushUnique(eni.securityGroupNames, sgName)
    }
    if (item.attached_host_id) {
      const host = hosts.get(item.attached_host_id)
      if (host) {
        pushUnique(host.eniIds, eni.id)
        hostOfEni.set(eni.id, host.id)
        if (eni.segmentId) pushUnique(host.segmentIds, eni.segmentId)
      }
    }
  }
  for (const item of supplemental.securityGroups ?? []) {
    const existing = securityGroups.get(item.resource_id)
    const next: TopologySecurityGroupView = {
      id: item.resource_id,
      nodeId: existing?.nodeId ?? `security_group:${item.resource_id}`,
      name: item.resource_name || existing?.name || item.resource_id,
      externalRef: item.external_ref ?? existing?.externalRef ?? null,
    }
    securityGroups.set(item.resource_id, next)
  }

  // 回填子网 → 主机、域 → 主机。
  for (const host of hosts.values()) {
    const domainIds = new Set<string>()
    for (const segmentId of host.segmentIds) {
      const segment = segments.get(segmentId)
      if (!segment) continue
      pushUnique(segment.hostIds, host.id)
      if (segment.domainId) domainIds.add(segment.domainId)
    }
    for (const domainId of domainIds) {
      const domain = domains.get(domainId)
      if (domain) pushUnique(domain.hostIds, host.id)
    }
  }

  // 公网地址绑定：node 的 target 可能是主机 / 网卡 / NAT。
  for (const binding of pendingPublicBindings) {
    const address = publicAddresses.get(binding.publicKey)
    if (!address) continue
    address.targetType = binding.targetType
    address.targetId = binding.targetKey
    if (binding.targetType === 'host') {
      const host = hosts.get(binding.targetKey)
      if (host && !host.publicAddresses.some((item) => item.id === address.id)) {
        host.publicAddresses.push(address)
      }
    } else if (binding.targetType === 'network_interface') {
      const hostId = hostOfEni.get(binding.targetKey)
      const host = hostId ? hosts.get(hostId) : undefined
      if (host && !host.publicAddresses.some((item) => item.id === address.id)) {
        host.publicAddresses.push(address)
      }
    } else if (binding.targetType === 'nat_gateway') {
      const nat = natGateways.get(binding.targetKey)
      if (nat) pushUnique(nat.publicIps, address.address)
    }
  }
  for (const item of supplemental.publicAddresses ?? []) {
    const existing = publicAddresses.get(item.resource_id)
    if (!existing) continue
    existing.kind = item.address_kind || existing.kind
    if (item.address) existing.address = item.address
    if (item.reported_status) existing.status = item.reported_status
    existing.chargeType = item.charge_type
    existing.bandwidthMbps = item.bandwidth_mbps
  }
  for (const item of supplemental.natGateways ?? []) {
    let nat = natGateways.get(item.resource_id)
    if (!nat) {
      nat = {
        id: item.resource_id,
        nodeId: `nat_gateway:${item.resource_id}`,
        name: item.resource_name || item.resource_id,
        externalRef: item.external_ref ?? null,
        status: item.status ?? null,
        publicIps: [],
      }
      natGateways.set(nat.id, nat)
    } else {
      if (item.resource_name) nat.name = item.resource_name
      if (!nat.externalRef && item.external_ref) nat.externalRef = item.external_ref
      if (item.status) nat.status = item.status
    }
    if (nat.publicIps.length === 0) {
      for (const address of item.public_ip_addresses ?? []) pushUnique(nat.publicIps, address)
    }
    if (item.network_domain_id) {
      const domain = domains.get(item.network_domain_id)
      if (domain) pushUnique(domain.natGatewayIds, nat.id)
    }
  }
  for (const item of supplemental.networkAcls ?? []) {
    let acl = acls.get(item.resource_id)
    if (!acl) {
      acl = {
        id: item.resource_id,
        nodeId: `network_acl:${item.resource_id}`,
        name: item.resource_name || item.resource_id,
        externalRef: item.external_ref ?? null,
      }
      acls.set(acl.id, acl)
    } else {
      if (item.resource_name) acl.name = item.resource_name
      if (!acl.externalRef && item.external_ref) acl.externalRef = item.external_ref
    }
    for (const association of item.associations ?? []) {
      const segment = segments.get(association.network_segment_id)
      if (segment) pushUnique(segment.aclIds, acl.id)
    }
    if (item.network_domain_id) {
      const domain = domains.get(item.network_domain_id)
      if (domain) pushUnique(domain.aclIds, acl.id)
    }
  }

  // 主机私有地址兜底：拓扑里 host.properties.ip_addr 只有一条关联的地址，
  // 拿不到时从主网卡 / 第一张网卡取。
  for (const host of hosts.values()) {
    if (!host.ipAddr) {
      for (const eniId of host.eniIds) {
        const eni = enis.get(eniId)
        const ip =
          eni?.privateIps.find((item) => item.isPrimary)?.address ??
          eni?.privateIps[0]?.address
        if (ip) {
          host.ipAddr = ip
          break
        }
      }
    }
  }

  // 域级聚合：ACL / 安全组 / 网卡 / 公网地址。
  for (const domain of domains.values()) {
    for (const segmentId of domain.segmentIds) {
      const segment = segments.get(segmentId)
      if (!segment) continue
      for (const aclId of segment.aclIds) pushUnique(domain.aclIds, aclId)
      for (const eniId of segment.eniIds) pushUnique(domain.eniIds, eniId)
    }
    for (const hostId of domain.hostIds) {
      const host = hosts.get(hostId)
      if (!host) continue
      for (const sgId of host.securityGroupIds) pushUnique(domain.securityGroupIds, sgId)
      for (const pa of host.publicAddresses) pushUnique(domain.publicAddressIds, pa.id)
      for (const eniId of host.eniIds) {
        const eni = enis.get(eniId)
        if (!eni) continue
        pushUnique(domain.eniIds, eniId)
        for (const sgId of eni.securityGroupIds) pushUnique(domain.securityGroupIds, sgId)
      }
    }
    for (const natId of domain.natGatewayIds) {
      for (const address of publicAddresses.values()) {
        if (address.targetType === 'nat_gateway' && address.targetId === natId) {
          pushUnique(domain.publicAddressIds, address.id)
        }
      }
    }
  }

  return {
    hosts,
    segments,
    domains,
    enis,
    securityGroups,
    natGateways,
    acls,
    publicAddresses,
  }
}

/** 公网地址按类型分组：EIP → WanIP → 网卡公网 → NAT 公网 → 未知。 */
export function publicAddressGroups(
  addresses: readonly TopologyPublicAddress[],
): { kind: string; addresses: string[] }[] {
  const grouped = new Map<string, string[]>()
  for (const item of addresses) {
    const kind = item.kind || 'unknown'
    const list = grouped.get(kind) ?? []
    if (!list.includes(item.address)) list.push(item.address)
    grouped.set(kind, list)
  }
  const order = ['eip', 'wan_ip', 'eni_public_ip', 'nat_public_ip', 'unknown']
  return [...grouped.entries()]
    .sort(([left], [right]) => {
      const leftIndex = order.indexOf(left)
      const rightIndex = order.indexOf(right)
      return (
        (leftIndex < 0 ? order.length : leftIndex) -
          (rightIndex < 0 ? order.length : rightIndex) || left.localeCompare(right)
      )
    })
    .map(([kind, list]) => ({ kind, addresses: [...list].sort() }))
}

/** 主机直接绑定的安全组 + 它名下网卡绑定的安全组（去重）。 */
export function hostSecurityGroupIds(
  host: HostTopologyView | undefined,
  enrichment: VpcTopologyEnrichment | null | undefined,
): string[] {
  if (!host || !enrichment) return []
  const ids = new Set<string>(host.securityGroupIds)
  for (const eniId of host.eniIds) {
    const eni = enrichment.enis.get(eniId)
    if (!eni) continue
    for (const sgId of eni.securityGroupIds) ids.add(sgId)
  }
  return [...ids]
}

/**
 * 旧 v1 拓扑里的主机公网地址（EIP 节点 + host.properties.publicIps 里的 WanIP）。
 * 没有 v2 拓扑（端侧兜底域 / 非物理层）时用它兜底。
 */
export function v1HostPublicAddresses(
  graph: HostProcessTopologyGraph,
  hostNodeId: string,
): { kind: string; addresses: string[] }[] {
  const eipNodes = new Map(
    graph.nodes
      .filter((node) => node.objectKind === 'ElasticIp')
      .map((node) => [node.id, node]),
  )
  const eips: string[] = []
  for (const edge of graph.edges) {
    if (edge.edgeKind !== 'eip_host_assoc' || edge.target !== hostNodeId) continue
    const eip = eipNodes.get(edge.source)
    if (eip && !eips.includes(eip.label)) eips.push(eip.label)
  }
  const hostNode = graph.nodes.find((node) => node.id === hostNodeId)
  const wanIps: string[] = []
  const raw = hostNode?.properties.publicIps
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item !== 'string' || !item) continue
      if (eips.includes(item) || wanIps.includes(item)) continue
      wanIps.push(item)
    }
  }
  const groups: { kind: string; addresses: string[] }[] = []
  if (eips.length > 0) groups.push({ kind: 'eip', addresses: eips })
  if (wanIps.length > 0) groups.push({ kind: 'wan_ip', addresses: wanIps })
  return groups
}

/**
 * 把 V2 拓扑图转成 `@dayu-sec/wist-atlas-graph` 的版式输入。
 *
 * 只保留 VPC / 子网 / 主机三类节点：ENI / 安全组 / ACL 不铺成画布节点，
 * 它们作为主机卡、子网泳道、VPC 标题上的摘要与侧栏明细出现 —— 画布上节点越少，
 * 主机越读得清。子网归属额外从 ENI 反推，多网卡主机不会落到「未归属」泳道。
 */
export function v2TopologyToLayoutGraph(graph: V2TopologyGraph): HostProcessTopologyGraph {
  const nodeById = new Map(graph.nodes.map((node) => [node.id, node]))
  const nodes: HostProcessTopologyNode[] = []
  const domainIds = new Set<string>()
  const segmentIds = new Set<string>()
  const hostIds = new Set<string>()

  for (const node of graph.nodes) {
    if (node.resource_type === 'network_domain' && node.resource_id) {
      domainIds.add(node.id)
      nodes.push({
        id: node.id,
        objectKind: 'NetworkDomain',
        objectId: node.resource_id,
        layer: 'resource',
        label: node.label,
        properties: {
          cidr: node.properties.cidr ?? null,
          externalRef: node.properties.external_ref ?? null,
        },
      })
    } else if (node.resource_type === 'network_segment' && node.resource_id) {
      segmentIds.add(node.id)
      nodes.push({
        id: node.id,
        objectKind: 'NetworkSegment',
        objectId: node.resource_id,
        layer: 'resource',
        label: node.label,
        properties: {
          cidr: node.properties.cidr ?? null,
          externalRef: node.properties.external_ref ?? null,
          networkDomainId: null,
        },
      })
    } else if (node.resource_type === 'host' && node.resource_id) {
      hostIds.add(node.id)
      nodes.push({
        id: node.id,
        objectKind: 'HostInventory',
        objectId: node.resource_id,
        layer: 'resource',
        label: node.label,
        properties: {
          hostName: node.label,
          ipAddr: node.properties.ip_addr ?? null,
        },
      })
    }
  }

  const eniSegment = new Map<string, string>()
  const eniHost = new Map<string, string>()
  for (const edge of graph.edges) {
    if (edge.edge_type === 'subnet_to_network_interface') {
      const ends = endsOf(edge, 'network_segment', 'network_interface', nodeById)
      if (ends && segmentIds.has(ends.leftNode.id)) {
        eniSegment.set(ends.rightNode.id, ends.leftNode.id)
      }
    } else if (edge.edge_type === 'network_interface_to_host') {
      const ends = endsOf(edge, 'network_interface', 'host', nodeById)
      if (ends && hostIds.has(ends.rightNode.id)) {
        eniHost.set(ends.leftNode.id, ends.rightNode.id)
      }
    }
  }

  const edges: HostProcessTopologyEdge[] = []
  const seenEdges = new Set<string>()
  const addEdge = (
    id: string,
    edgeKind: HostProcessTopologyEdge['edgeKind'],
    source: string,
    target: string,
    label?: string,
    properties?: Record<string, unknown>,
  ) => {
    const key = `${edgeKind}:${source}:${target}`
    if (seenEdges.has(key)) return
    seenEdges.add(key)
    edges.push({ id, edgeKind, source, target, label, properties: properties ?? {} })
  }

  // 版式期望 `network_domain_assoc` 是 segment → domain；V2 拓扑里方向相反。
  for (const edge of graph.edges) {
    if (edge.edge_type === 'network_domain_assoc') {
      const ends = endsOf(edge, 'network_domain', 'network_segment', nodeById)
      if (ends && domainIds.has(ends.leftNode.id) && segmentIds.has(ends.rightNode.id)) {
        addEdge(
          `layout:domain-assoc:${ends.rightNode.id}:${ends.leftNode.id}`,
          'network_domain_assoc',
          ends.rightNode.id,
          ends.leftNode.id,
        )
      }
    } else if (edge.edge_type === 'host_network_assoc') {
      const ends = endsOf(edge, 'host', 'network_segment', nodeById)
      if (ends && hostIds.has(ends.leftNode.id) && segmentIds.has(ends.rightNode.id)) {
        addEdge(
          `layout:host-assoc:${ends.leftNode.id}:${ends.rightNode.id}`,
          'host_network_assoc',
          ends.leftNode.id,
          ends.rightNode.id,
          undefined,
          { ipAddr: ends.leftNode.properties.ip_addr ?? '' },
        )
      }
    }
  }

  // 从 ENI 反推 host → segment，补上 agentd 未上报或只有云侧网卡的归属。
  for (const [eniId, segmentId] of eniSegment) {
    const hostId = eniHost.get(eniId)
    if (!hostId) continue
    const eniNode = nodeById.get(eniId)
    const hostNode = nodeById.get(hostId)
    const privateIps = parsePrivateIps(eniNode?.properties.private_ips)
    const ipAddr =
      privateIps.find((item) => item.isPrimary)?.address ??
      privateIps[0]?.address ??
      text(hostNode?.properties.ip_addr) ??
      ''
    addEdge(
      `layout:eni-assoc:${hostId}:${segmentId}`,
      'host_network_assoc',
      hostId,
      segmentId,
      undefined,
      { ipAddr },
    )
  }

  const hostWithIp = new Map(
    edges
      .filter((edge) => edge.edgeKind === 'host_network_assoc')
      .map((edge) => [edge.source, edge] as const),
  )
  for (const node of nodes) {
    if (node.objectKind !== 'HostInventory') continue
    const edge = hostWithIp.get(node.id)
    const ip = typeof edge?.properties?.ipAddr === 'string' ? edge.properties.ipAddr : ''
    if (ip && !text(node.properties.ipAddr)) node.properties.ipAddr = ip
  }

  return {
    nodes,
    edges,
    metadata: {
      queryTime: new Date().toISOString(),
      hostCount: hostIds.size,
      processCount: 0,
    },
  }
}

// ---------------------------------------------------------------------------
// 互联拓扑（VPC ↔ 对等连接 ↔ 对端 VPC / 云联网）
// ---------------------------------------------------------------------------

export interface InterconnectVpcView {
  id: string
  resourceId: string | null
  name: string
  externalRef: string | null
  cidr: string | null
  account: string | null
  region: string | null
  external: boolean
  defaultVpc: boolean
  peeringIds: string[]
  networkIds: string[]
}

export interface InterconnectPeeringView {
  id: string
  name: string
  externalRef: string | null
  status: string | null
  localVpcId: string | null
  peerVpcId: string | null
  peerAccount: string | null
  peerRegion: string | null
  crossAccount: boolean
}

export interface InterconnectAttachmentTargetView {
  id: string
  label: string
  instanceType: string | null
  region: string | null
  externalRef: string | null
}

export interface InterconnectNetworkView {
  id: string
  name: string
  externalRef: string | null
  status: string | null
  bandwidthMode: string | null
  routeMode: string | null
  vpcIds: string[]
  otherTargets: InterconnectAttachmentTargetView[]
}

export interface InterconnectTopologyModel {
  vpcs: Map<string, InterconnectVpcView>
  peerings: Map<string, InterconnectPeeringView>
  networks: Map<string, InterconnectNetworkView>
}

function accountIdOf(value: string | null | undefined): string | null {
  if (!value) return null
  const trimmed = value.trim()
  if (!trimmed) return null
  const colon = trimmed.lastIndexOf(':')
  return colon >= 0 ? trimmed.slice(colon + 1) : trimmed
}

function accountsDiffer(left: string | null | undefined, right: string | null | undefined): boolean {
  const a = accountIdOf(left)
  const b = accountIdOf(right)
  return Boolean(a && b && a !== b)
}

export function buildInterconnectTopologyModel(
  graph: V2TopologyGraph,
): InterconnectTopologyModel {
  const nodeById = new Map(graph.nodes.map((node) => [node.id, node]))
  const vpcs = new Map<string, InterconnectVpcView>()
  const peerings = new Map<string, InterconnectPeeringView>()
  const networks = new Map<string, InterconnectNetworkView>()

  for (const node of graph.nodes) {
    const props = node.properties ?? {}
    if (node.resource_type === 'network_domain') {
      const external = node.resource_id === null || props.resolved === false
      vpcs.set(node.id, {
        id: node.id,
        resourceId: node.resource_id,
        name: node.label,
        externalRef: text(props.external_ref) ?? (external ? node.label : null),
        cidr: text(props.cidr),
        account: node.cloud_account,
        region: node.region,
        external,
        defaultVpc: node.label.trim().toLowerCase() === 'default-vpc',
        peeringIds: [],
        networkIds: [],
      })
    } else if (node.resource_type === 'vpc_peering') {
      peerings.set(node.id, {
        id: node.id,
        name: node.label,
        externalRef: text(props.external_ref),
        status: node.status,
        localVpcId: null,
        peerVpcId: null,
        peerAccount: text(props.peer_account_external_id),
        peerRegion: text(props.peer_region),
        crossAccount: false,
      })
    } else if (node.resource_type === 'cloud_network') {
      networks.set(node.id, {
        id: node.id,
        name: node.label,
        externalRef: text(props.external_ref),
        status: node.status,
        bandwidthMode: text(props.bandwidth_mode),
        routeMode: text(props.route_mode),
        vpcIds: [],
        otherTargets: [],
      })
    }
  }

  for (const edge of graph.edges) {
    if (edge.edge_type === 'vpc_peering_local_domain' || edge.edge_type === 'vpc_peering_peer_domain') {
      const ends = endsOf(edge, 'vpc_peering', 'network_domain', nodeById)
      if (!ends) continue
      const peering = peerings.get(ends.leftNode.id)
      if (!peering) continue
      if (edge.edge_type === 'vpc_peering_local_domain') peering.localVpcId = ends.rightNode.id
      else peering.peerVpcId = ends.rightNode.id
    } else if (edge.edge_type === 'cloud_network_attachment') {
      const source = nodeById.get(edge.source)
      const target = nodeById.get(edge.target)
      const networkNode =
        source?.resource_type === 'cloud_network'
          ? source
          : target?.resource_type === 'cloud_network'
            ? target
            : null
      const targetNode = networkNode === source ? target : source
      if (!networkNode || !targetNode) continue
      const network = networks.get(networkNode.id)
      if (!network) continue
      if (targetNode.resource_type === 'network_domain') {
        pushUnique(network.vpcIds, targetNode.id)
        const vpc = vpcs.get(targetNode.id)
        if (vpc) pushUnique(vpc.networkIds, network.id)
      } else if (targetNode.resource_type === 'cloud_network_attachment_target') {
        network.otherTargets.push({
          id: targetNode.id,
          label: targetNode.label,
          instanceType: text(targetNode.properties.instance_type),
          region: targetNode.region,
          externalRef: text(targetNode.properties.instance_external_ref),
        })
      }
    }
  }

  for (const peering of peerings.values()) {
    const localVpc = peering.localVpcId ? vpcs.get(peering.localVpcId) : undefined
    const peerVpc = peering.peerVpcId ? vpcs.get(peering.peerVpcId) : undefined
    if (localVpc) pushUnique(localVpc.peeringIds, peering.id)
    if (peerVpc) pushUnique(peerVpc.peeringIds, peering.id)
    if (!peering.peerRegion) peering.peerRegion = peerVpc?.region ?? null
    if (!peering.peerAccount) peering.peerAccount = peerVpc?.account ?? null
    const localAccount = localVpc?.account ?? nodeById.get(peering.id)?.cloud_account ?? null
    peering.crossAccount = accountsDiffer(localAccount, peering.peerAccount)
  }

  return { vpcs, peerings, networks }
}

export interface InterconnectLayoutNode {
  id: string
  kind: 'vpc' | 'cloud_network'
  x: number
  y: number
  width: number
  height: number
}

export interface InterconnectLayoutGroup {
  id: string
  label: string
  account: string | null
  x: number
  y: number
  width: number
  height: number
}

export interface InterconnectLayoutEdge {
  id: string
  kind: 'peering_same' | 'peering_cross' | 'ccn'
  source: string
  target: string
  path: string
  labelX: number
  labelY: number
  peeringId?: string
  networkId?: string
}

export interface InterconnectTopologyLayout {
  width: number
  height: number
  nodes: InterconnectLayoutNode[]
  groups: InterconnectLayoutGroup[]
  edges: InterconnectLayoutEdge[]
}

const CARD_W = 176
const CARD_H = 68
const CARD_GAP = 22
const GROUP_PAD = 12
const GROUP_HEADER = 30
const GROUP_GAP = 22
const CCN_W = 230
const CCN_H = 64
const CCN_GAP = 16
const LANE_GAP = 34
const MAX_WIDTH = 1220
const CANVAS_PAD = 12
const ROUTE_MARGIN = 6

type Rect = { x: number; y: number; width: number; height: number }
type Point = { x: number; y: number }
type Direction = 0 | 1 | 2 | 3
const DX = [1, 0, -1, 0] as const
const DY = [0, 1, 0, -1] as const

function pointInRect(x: number, y: number, rect: Rect): boolean {
  return (
    x > rect.x + 0.01 &&
    x < rect.x + rect.width - 0.01 &&
    y > rect.y + 0.01 &&
    y < rect.y + rect.height - 0.01
  )
}

function segmentBlocked(a: Point, b: Point, obstacles: Rect[]): boolean {
  const minX = Math.min(a.x, b.x)
  const maxX = Math.max(a.x, b.x)
  const minY = Math.min(a.y, b.y)
  const maxY = Math.max(a.y, b.y)
  for (const rect of obstacles) {
    const overlapX = Math.min(maxX, rect.x + rect.width) - Math.max(minX, rect.x)
    const overlapY = Math.min(maxY, rect.y + rect.height) - Math.max(minY, rect.y)
    if (overlapX > 0.01 && overlapY > 0.01) return true
  }
  return false
}

function simplifyOrthogonalPoints(points: Point[]): Point[] {
  const dedup: Point[] = []
  for (const point of points) {
    const last = dedup[dedup.length - 1]
    if (!last || Math.abs(last.x - point.x) > 0.01 || Math.abs(last.y - point.y) > 0.01) {
      dedup.push(point)
    }
  }
  if (dedup.length <= 2) return dedup
  const out: Point[] = [dedup[0]]
  for (let index = 1; index < dedup.length - 1; index += 1) {
    const prev = out[out.length - 1]
    const current = dedup[index]
    const next = dedup[index + 1]
    const sameX = Math.abs(prev.x - current.x) < 0.01 && Math.abs(current.x - next.x) < 0.01
    const sameY = Math.abs(prev.y - current.y) < 0.01 && Math.abs(current.y - next.y) < 0.01
    if (sameX || sameY) continue
    out.push(current)
  }
  out.push(dedup[dedup.length - 1])
  return out
}

function roundedPath(points: Point[], radius: number): string {
  if (points.length === 0) return ''
  const parts = [`M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`]
  for (let index = 1; index < points.length - 1; index += 1) {
    const prev = points[index - 1]
    const current = points[index]
    const next = points[index + 1]
    const inDx = current.x - prev.x
    const inDy = current.y - prev.y
    const outDx = next.x - current.x
    const outDy = next.y - current.y
    const inLen = Math.hypot(inDx, inDy)
    const outLen = Math.hypot(outDx, outDy)
    if (inLen < 0.01 || outLen < 0.01) continue
    const cut = Math.min(radius, inLen / 2, outLen / 2)
    const bx = current.x - (inDx / inLen) * cut
    const by = current.y - (inDy / inLen) * cut
    const ax = current.x + (outDx / outLen) * cut
    const ay = current.y + (outDy / outLen) * cut
    parts.push(`L ${bx.toFixed(1)} ${by.toFixed(1)}`)
    parts.push(
      `Q ${current.x.toFixed(1)} ${current.y.toFixed(1)} ${ax.toFixed(1)} ${ay.toFixed(1)}`,
    )
  }
  const last = points[points.length - 1]
  parts.push(`L ${last.x.toFixed(1)} ${last.y.toFixed(1)}`)
  return parts.join(' ')
}

function polylineMidpoint(points: Point[]): Point {
  if (points.length === 0) return { x: 0, y: 0 }
  if (points.length === 1) return points[0]
  let total = 0
  for (let index = 1; index < points.length; index += 1) {
    total += Math.hypot(points[index].x - points[index - 1].x, points[index].y - points[index - 1].y)
  }
  let remaining = total / 2
  for (let index = 1; index < points.length; index += 1) {
    const from = points[index - 1]
    const to = points[index]
    const length = Math.hypot(to.x - from.x, to.y - from.y)
    if (remaining <= length && length > 0) {
      const ratio = remaining / length
      return { x: from.x + (to.x - from.x) * ratio, y: from.y + (to.y - from.y) * ratio }
    }
    remaining -= length
  }
  return points[points.length - 1]
}

class MinHeap {
  private items: Array<{ cost: number; state: number }> = []

  get size(): number {
    return this.items.length
  }

  push(cost: number, state: number): void {
    const items = this.items
    items.push({ cost, state })
    let index = items.length - 1
    while (index > 0) {
      const parent = (index - 1) >> 1
      if (items[parent].cost <= items[index].cost) break
      const temp = items[parent]
      items[parent] = items[index]
      items[index] = temp
      index = parent
    }
  }

  pop(): { cost: number; state: number } | undefined {
    const items = this.items
    if (items.length === 0) return undefined
    const top = items[0]
    const last = items.pop()
    if (items.length > 0 && last) {
      items[0] = last
      let index = 0
      for (;;) {
        const left = index * 2 + 1
        const right = left + 1
        let smallest = index
        if (left < items.length && items[left].cost < items[smallest].cost) smallest = left
        if (right < items.length && items[right].cost < items[smallest].cost) smallest = right
        if (smallest === index) break
        const temp = items[index]
        items[index] = items[smallest]
        items[smallest] = temp
        index = smallest
      }
    }
    return top
  }
}

function lineIndexOf(lines: number[], value: number): number | null {
  for (let index = 0; index < lines.length; index += 1) {
    if (Math.abs(lines[index] - value) < 0.01) return index
  }
  return null
}

type RoutePort = {
  point: Point
  node: number
  dir: Direction
}

function rectPorts(rect: Rect, xs: number[], ys: number[], blocked: Uint8Array): RoutePort[] {
  const centerX = rect.x + rect.width / 2
  const centerY = rect.y + rect.height / 2
  const candidates: Array<{ point: Point; gx: number; gy: number; dir: Direction }> = [
    { point: { x: rect.x, y: centerY }, gx: rect.x - ROUTE_MARGIN, gy: centerY, dir: 2 },
    {
      point: { x: rect.x + rect.width, y: centerY },
      gx: rect.x + rect.width + ROUTE_MARGIN,
      gy: centerY,
      dir: 0,
    },
    { point: { x: centerX, y: rect.y }, gx: centerX, gy: rect.y - ROUTE_MARGIN, dir: 3 },
    {
      point: { x: centerX, y: rect.y + rect.height },
      gx: centerX,
      gy: rect.y + rect.height + ROUTE_MARGIN,
      dir: 1,
    },
  ]
  const ports: RoutePort[] = []
  for (const candidate of candidates) {
    const xi = lineIndexOf(xs, candidate.gx)
    const yi = lineIndexOf(ys, candidate.gy)
    if (xi === null || yi === null) continue
    const node = yi * xs.length + xi
    if (blocked[node]) continue
    ports.push({ point: candidate.point, node, dir: candidate.dir })
  }
  return ports
}

/**
 * 正交避障路由：连线从卡片边缘出发，沿卡片之间的通道绕行，
 * 不穿过任何卡片 —— 否则「dev ↔ lab」会被中间的 ent-service 挡成两截，
 * 看起来像两条无关的短线。
 */
function orthogonalEdge(
  source: Rect,
  target: Rect,
  obstacles: Rect[],
  width: number,
  height: number,
): { path: string; labelX: number; labelY: number } {
  const xsSet = new Set<number>([0, width])
  const ysSet = new Set<number>([0, height])
  for (const rect of obstacles) {
    const centerX = rect.x + rect.width / 2
    const centerY = rect.y + rect.height / 2
    xsSet.add(rect.x - ROUTE_MARGIN)
    xsSet.add(rect.x + rect.width + ROUTE_MARGIN)
    xsSet.add(centerX)
    ysSet.add(rect.y - ROUTE_MARGIN)
    ysSet.add(rect.y + rect.height + ROUTE_MARGIN)
    ysSet.add(centerY)
  }
  const xs = [...xsSet].filter((value) => value >= 0 && value <= width).sort((a, b) => a - b)
  const ys = [...ysSet].filter((value) => value >= 0 && value <= height).sort((a, b) => a - b)
  const nx = xs.length
  const ny = ys.length
  const blocked = new Uint8Array(nx * ny)
  for (let yi = 0; yi < ny; yi += 1) {
    for (let xi = 0; xi < nx; xi += 1) {
      if (obstacles.some((rect) => pointInRect(xs[xi], ys[yi], rect))) {
        blocked[yi * nx + xi] = 1
      }
    }
  }

  const sourcePorts = rectPorts(source, xs, ys, blocked)
  const targetPorts = rectPorts(target, xs, ys, blocked)
  if (sourcePorts.length === 0 || targetPorts.length === 0) {
    return fallbackEdge(source, target)
  }

  const targetByNode = new Map<number, RoutePort[]>()
  for (const port of targetPorts) {
    const list = targetByNode.get(port.node) ?? []
    list.push(port)
    targetByNode.set(port.node, list)
  }

  const stateCount = nx * ny * 4
  const dist = new Float64Array(stateCount).fill(Number.POSITIVE_INFINITY)
  const prev = new Int32Array(stateCount).fill(-1)
  const startPointByState = new Map<number, Point>()
  const heap = new MinHeap()
  for (const port of sourcePorts) {
    const state = port.node * 4 + port.dir
    if (ROUTE_MARGIN < dist[state]) {
      dist[state] = ROUTE_MARGIN
      startPointByState.set(state, port.point)
      heap.push(ROUTE_MARGIN, state)
    }
  }

  let bestTotal = Number.POSITIVE_INFINITY
  let bestState = -1
  let bestTargetPort: RoutePort | null = null
  while (heap.size > 0) {
    const current = heap.pop()
    if (!current) break
    const { cost, state } = current
    if (cost > dist[state] + 1e-9) continue
    if (cost >= bestTotal) break
    const dir = (state % 4) as Direction
    const node = Math.floor(state / 4)
    const xi = node % nx
    const yi = Math.floor(node / nx)
    const ports = targetByNode.get(node)
    if (ports) {
      for (const port of ports) {
        const total = cost + ROUTE_MARGIN
        if (total < bestTotal) {
          bestTotal = total
          bestState = state
          bestTargetPort = port
        }
      }
    }
    const x = xs[xi]
    const y = ys[yi]
    for (const nextDir of [0, 1, 2, 3] as const) {
      const xi2 = xi + DX[nextDir]
      const yi2 = yi + DY[nextDir]
      if (xi2 < 0 || xi2 >= nx || yi2 < 0 || yi2 >= ny) continue
      const node2 = yi2 * nx + xi2
      if (blocked[node2]) continue
      const x2 = xs[xi2]
      const y2 = ys[yi2]
      if (segmentBlocked({ x, y }, { x: x2, y: y2 }, obstacles)) continue
      const step = Math.abs(x2 - x) + Math.abs(y2 - y)
      const nextCost = cost + step + (nextDir === dir ? 0 : 20)
      const nextState = node2 * 4 + nextDir
      if (nextCost + 1e-9 < dist[nextState]) {
        dist[nextState] = nextCost
        prev[nextState] = state
        heap.push(nextCost, nextState)
      }
    }
  }

  if (bestState < 0 || !bestTargetPort) return fallbackEdge(source, target)

  const gridPoints: Point[] = []
  let state = bestState
  let startState = bestState
  while (state >= 0) {
    const node = Math.floor(state / 4)
    gridPoints.push({ x: xs[node % nx], y: ys[Math.floor(node / nx)] })
    startState = state
    state = prev[state]
  }
  gridPoints.reverse()
  const startPoint = startPointByState.get(startState)
  const points = simplifyOrthogonalPoints([
    ...(startPoint ? [startPoint] : []),
    ...gridPoints,
    bestTargetPort.point,
  ])
  const midpoint = polylineMidpoint(points)
  return {
    path: roundedPath(points, 8),
    labelX: midpoint.x,
    labelY: midpoint.y,
  }
}

function fallbackEdge(source: Rect, target: Rect) {
  const points = [
    { x: source.x + source.width / 2, y: source.y + source.height / 2 },
    { x: target.x + target.width / 2, y: target.y + target.height / 2 },
  ]
  const midpoint = polylineMidpoint(points)
  return {
    path: roundedPath(points, 8),
    labelX: midpoint.x,
    labelY: midpoint.y,
  }
}

function groupColumns(count: number): number {
  if (count <= 2) return Math.max(1, count)
  if (count <= 4) return 2
  return 3
}

/**
 * 互联图版式：VPC 按「账号 + 地域」分框，组内网格排列；云联网居中放顶部车道；
 * VPC 之间 / 云联网与 VPC 之间用贝塞尔曲线连接。
 */
export function layoutInterconnectTopology(
  model: InterconnectTopologyModel,
): InterconnectTopologyLayout | null {
  if (model.vpcs.size === 0 && model.networks.size === 0) return null

  type GroupPlan = {
    id: string
    label: string
    account: string | null
    external: boolean
    vpcs: InterconnectVpcView[]
  }
  const groupMap = new Map<string, GroupPlan>()
  for (const vpc of model.vpcs.values()) {
    const account = vpc.account ?? '未知账号'
    const region = vpc.region ?? '未知地域'
    const key = `${account}\u0000${region}`
    const group = groupMap.get(key) ?? {
      id: key,
      label: region,
      account: vpc.account,
      external: vpc.external,
      vpcs: [],
    }
    group.external = group.external && vpc.external
    group.vpcs.push(vpc)
    groupMap.set(key, group)
  }
  const groups = [...groupMap.values()]
  for (const group of groups) {
    group.vpcs.sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id))
  }
  groups.sort(
    (left, right) =>
      right.vpcs.length - left.vpcs.length ||
      Number(left.external) - Number(right.external) ||
      left.label.localeCompare(right.label) ||
      (left.account ?? '').localeCompare(right.account ?? ''),
  )

  const placedGroupRects = new Map<string, Rect>()
  const placedVpcRects = new Map<string, Rect>()
  const groupLayouts: Array<{ plan: GroupPlan; rect: Rect }> = []

  let cursorX = 0
  let cursorY = 0
  let rowHeight = 0
  let contentWidth = 0
  for (const group of groups) {
    const columns = groupColumns(group.vpcs.length)
    const rows = Math.ceil(group.vpcs.length / columns)
    const width = GROUP_PAD * 2 + columns * CARD_W + (columns - 1) * CARD_GAP
    const height =
      GROUP_HEADER + rows * CARD_H + Math.max(0, rows - 1) * CARD_GAP + GROUP_PAD
    if (cursorX > 0 && cursorX + width > MAX_WIDTH) {
      cursorX = 0
      cursorY += rowHeight + GROUP_GAP
      rowHeight = 0
    }
    const rect: Rect = { x: cursorX, y: cursorY, width, height }
    placedGroupRects.set(group.id, rect)
    groupLayouts.push({ plan: group, rect })
    group.vpcs.forEach((vpc, index) => {
      const column = index % columns
      const row = Math.floor(index / columns)
      placedVpcRects.set(vpc.id, {
        x: rect.x + GROUP_PAD + column * (CARD_W + CARD_GAP),
        y: rect.y + GROUP_HEADER + row * (CARD_H + CARD_GAP),
        width: CARD_W,
        height: CARD_H,
      })
    })
    contentWidth = Math.max(contentWidth, cursorX + width)
    cursorX += width + GROUP_GAP
    rowHeight = Math.max(rowHeight, height)
  }
  const groupsHeight = cursorY + rowHeight
  const maxWidth = Math.max(contentWidth, 1)

  const networks = [...model.networks.values()].sort(
    (left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id),
  )
  const ccnBandHeight = networks.length > 0 ? CCN_H + LANE_GAP : 0
  const ccnTotalWidth =
    networks.length > 0
      ? networks.length * CCN_W + (networks.length - 1) * CCN_GAP
      : 0
  const ccnStartX = Math.max(0, (maxWidth - ccnTotalWidth) / 2)
  const placedNetworkRects = new Map<string, Rect>()
  networks.forEach((network, index) => {
    placedNetworkRects.set(network.id, {
      x: ccnStartX + index * (CCN_W + CCN_GAP),
      y: 0,
      width: CCN_W,
      height: CCN_H,
    })
  })

  // 组框整体下移，给顶部的云联网车道让位；再统一留出画布边距，
  // 让绕行连线有外侧通道可走。
  if (ccnBandHeight > 0) {
    for (const rect of placedGroupRects.values()) rect.y += ccnBandHeight
    for (const rect of placedVpcRects.values()) rect.y += ccnBandHeight
  }
  for (const rect of placedGroupRects.values()) {
    rect.x += CANVAS_PAD
    rect.y += CANVAS_PAD
  }
  for (const rect of placedVpcRects.values()) {
    rect.x += CANVAS_PAD
    rect.y += CANVAS_PAD
  }
  for (const rect of placedNetworkRects.values()) {
    rect.x += CANVAS_PAD
    rect.y += CANVAS_PAD
  }

  const width = Math.max(maxWidth, ccnTotalWidth) + CANVAS_PAD * 2
  const height = ccnBandHeight + groupsHeight + CANVAS_PAD * 2

  const nodes: InterconnectLayoutNode[] = []
  for (const vpc of model.vpcs.values()) {
    const rect = placedVpcRects.get(vpc.id)
    if (!rect) continue
    nodes.push({ id: vpc.id, kind: 'vpc', ...rect })
  }
  for (const network of networks) {
    const rect = placedNetworkRects.get(network.id)
    if (!rect) continue
    nodes.push({ id: network.id, kind: 'cloud_network', ...rect })
  }

  const obstacles: Rect[] = [
    ...placedVpcRects.values(),
    ...placedNetworkRects.values(),
  ]
  const edges: InterconnectLayoutEdge[] = []
  for (const peering of model.peerings.values()) {
    if (!peering.localVpcId || !peering.peerVpcId) continue
    const local = placedVpcRects.get(peering.localVpcId)
    const peer = placedVpcRects.get(peering.peerVpcId)
    if (!local || !peer) continue
    const route = orthogonalEdge(local, peer, obstacles, width, height)
    edges.push({
      id: `peering:${peering.id}`,
      kind: peering.crossAccount ? 'peering_cross' : 'peering_same',
      source: peering.localVpcId,
      target: peering.peerVpcId,
      path: route.path,
      labelX: route.labelX,
      labelY: route.labelY,
      peeringId: peering.id,
    })
  }
  for (const network of networks) {
    const from = placedNetworkRects.get(network.id)
    if (!from) continue
    for (const vpcId of network.vpcIds) {
      const to = placedVpcRects.get(vpcId)
      if (!to) continue
      const route = orthogonalEdge(from, to, obstacles, width, height)
      edges.push({
        id: `ccn:${network.id}:${vpcId}`,
        kind: 'ccn',
        source: network.id,
        target: vpcId,
        path: route.path,
        labelX: route.labelX,
        labelY: route.labelY,
        networkId: network.id,
      })
    }
  }

  return {
    width,
    height,
    nodes,
    groups: groupLayouts.map(({ plan, rect }) => ({
      id: plan.id,
      label: plan.label,
      account: plan.account,
      ...rect,
    })),
    edges,
  }
}
