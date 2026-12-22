import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type {
  HostProcessTopologyGraph,
  HostProcessTopologyNode,
} from '@dayu-sec/wist-atlas-graph'
import { computeNetworkDomainLayout, NETWORK_DOMAIN_TILE } from '@dayu-sec/wist-atlas-graph'
import type { V2TopologyGraph, V2VpcPeering } from '../api'
import {
  addressKindLabel,
  privateIpText,
  resourceStatusTone,
  shortAccount,
} from '../cloudNetworkView'
import {
  buildInterconnectTopologyModel,
  hostSecurityGroupIds,
  layoutInterconnectTopology,
  publicAddressGroups,
  v1HostPublicAddresses,
  type HostTopologyView,
  type InterconnectLayoutEdge,
  type InterconnectNetworkView,
  type InterconnectPeeringView,
  type InterconnectTopologyModel,
  type InterconnectVpcView,
  type TopologyEniView,
  type TopologyPublicAddress,
  type VpcTopologyEnrichment,
} from '../cloudTopology'
import { Badge, Card, Empty } from '../components/ui'

// ---------------------------------------------------------------------------
// 图标：细线 24 视框，与页面其它图标同一套语言。
// ---------------------------------------------------------------------------

function SvgIcon({ size = 12, children }: { size?: number; children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  )
}

function HostGlyph({ size }: { size?: number }) {
  return (
    <SvgIcon size={size}>
      <rect x="3" y="4.5" width="18" height="11.5" rx="2" />
      <path d="M2 19.5h20" />
    </SvgIcon>
  )
}

function SegmentGlyph({ size }: { size?: number }) {
  return (
    <SvgIcon size={size}>
      <circle cx="5.5" cy="12" r="2.2" />
      <circle cx="18.5" cy="6" r="2.2" />
      <circle cx="18.5" cy="18" r="2.2" />
      <path d="M7.6 11.1 16.4 6.9M7.6 12.9l8.8 4.2" />
    </SvgIcon>
  )
}

function DomainGlyph({ size }: { size?: number }) {
  return (
    <SvgIcon size={size}>
      <rect x="2.8" y="4.2" width="18.4" height="15.6" rx="3" strokeDasharray="3.2 2.4" />
      <rect x="7.6" y="9.2" width="8.8" height="5.6" rx="1.6" />
    </SvgIcon>
  )
}

function GlobeGlyph({ size }: { size?: number }) {
  return (
    <SvgIcon size={size}>
      <circle cx="12" cy="12" r="8.4" />
      <path d="M3.6 12h16.8" />
      <ellipse cx="12" cy="12" rx="3.8" ry="8.4" />
    </SvgIcon>
  )
}

function CloudGlyph({ size }: { size?: number }) {
  return (
    <SvgIcon size={size}>
      <path d="M7 18.5h10.2a3.6 3.6 0 0 0 .5-7.2 5.4 5.4 0 0 0-10.3-1.5A4.4 4.4 0 0 0 7 18.5Z" />
    </SvgIcon>
  )
}

function LinkGlyph({ size }: { size?: number }) {
  return (
    <SvgIcon size={size}>
      <path d="M9.5 14.5 14.5 9.5" />
      <path d="M8 11 6.2 12.8a3.2 3.2 0 0 0 4.5 4.5L12.5 15.5" />
      <path d="M16 13l1.8-1.8a3.2 3.2 0 0 0-4.5-4.5L11.5 8.5" />
    </SvgIcon>
  )
}

// ---------------------------------------------------------------------------
// 公共小工具
// ---------------------------------------------------------------------------

const ADDRESS_KIND_CLASS: Record<string, string> = {
  eip: 'eip',
  wan_ip: 'wan_ip',
  eni_public_ip: 'eni_public_ip',
  nat_public_ip: 'nat_public_ip',
}

function addressKindClass(kind: string): string {
  return ADDRESS_KIND_CLASS[kind] ?? 'unknown'
}

const ADDRESS_KIND_SHORT: Record<string, string> = {
  eip: 'EIP',
  wan_ip: 'WAN',
  eni_public_ip: 'ENI',
  nat_public_ip: 'NAT',
  unknown: 'IP',
}

function kindShort(kind: string): string {
  return ADDRESS_KIND_SHORT[kind] ?? 'IP'
}

function hostPrivateIp(
  node: HostProcessTopologyNode,
  host: HostTopologyView | undefined,
  enrichment: VpcTopologyEnrichment | null,
  fallback: string,
): string {
  if (host && enrichment) {
    const enis = host.eniIds
      .map((eniId) => enrichment.enis.get(eniId))
      .filter((eni): eni is TopologyEniView => Boolean(eni))
    const primary = enis.find((eni) => eni.isPrimary === true) ?? enis[0]
    const address =
      primary?.privateIps.find((item) => item.isPrimary)?.address ??
      primary?.privateIps[0]?.address
    if (address) return address
    if (host.ipAddr) return host.ipAddr
  }
  if (fallback) return fallback
  return typeof node.properties.ipAddr === 'string' ? node.properties.ipAddr : ''
}

function PublicAddressChip({
  kind,
  addresses,
  compact = false,
}: {
  kind: string
  addresses: string[]
  compact?: boolean
}) {
  if (addresses.length === 0) return null
  const title = `${addressKindLabel(kind)}：${addresses.join('、')}`
  return (
    <span
      className={`cloud-topo__pa cloud-topo__pa--${addressKindClass(kind)}${compact ? ' cloud-topo__pa--compact' : ''}`}
      title={title}
    >
      <span className="cloud-topo__pa-kind">{kindShort(kind)}</span>
      <span className="cloud-topo__pa-addr">
        {addresses[0]}
        {addresses.length > 1 ? ` +${addresses.length - 1}` : ''}
      </span>
    </span>
  )
}

function DetailSection({
  title,
  count,
  children,
}: {
  title: string
  count?: number
  children: ReactNode
}) {
  return (
    <section className="cloud-topo__detail-section">
      <h3 className="cloud-topo__detail-title">
        {title}
        {typeof count === 'number' ? ` · ${count}` : ''}
      </h3>
      {children}
    </section>
  )
}

// ---------------------------------------------------------------------------
// VPC 拓扑富画布
// ---------------------------------------------------------------------------

export function VpcTopologyDiagram({
  graph,
  enrichment,
  selectedNodeId,
  onSelectNode,
  onOpenHost,
  onOpenNetwork,
}: {
  graph: HostProcessTopologyGraph
  enrichment: VpcTopologyEnrichment | null
  selectedNodeId: string | null
  onSelectNode: (nodeId: string | null) => void
  onOpenHost?: (hostObjectId: string) => void
  onOpenNetwork?: (segmentObjectId: string) => void
}) {
  const [showEmpty, setShowEmpty] = useState(false)
  const domainKey = useMemo(
    () =>
      graph.nodes
        .filter((node) => node.objectKind === 'NetworkDomain')
        .map((node) => node.id)
        .sort()
        .join(','),
    [graph.nodes],
  )
  useEffect(() => setShowEmpty(false), [domainKey])

  const layout = useMemo(
    () => computeNetworkDomainLayout(graph, { hideEmptySegments: !showEmpty }),
    [graph, showEmpty],
  )
  const nodesById = useMemo(
    () => new Map(graph.nodes.map((node) => [node.id, node])),
    [graph],
  )

  // 多网卡主机卡片上显示它所在泳道的地址（旧 v1 图 / 无 ENI 时兜底）。
  const hostEndpoint = useMemo(() => {
    const assigned = layout?.segmentByHost ?? {}
    const map = new Map<string, string>()
    for (const edge of graph.edges) {
      if (edge.edgeKind !== 'host_network_assoc') continue
      const ipAddr = edge.properties?.ipAddr
      if (typeof ipAddr !== 'string' || !ipAddr) continue
      const current = map.get(edge.source)
      if (!current || assigned[edge.source] === edge.target) {
        map.set(edge.source, ipAddr)
      }
    }
    return map
  }, [graph.edges, layout])

  // 多网卡主机：没有 v2 网卡数据时标「×N 网段」。
  const nicCount = useMemo(() => {
    const map = new Map<string, number>()
    for (const edge of graph.edges) {
      if (edge.edgeKind !== 'host_network_assoc') continue
      map.set(edge.source, (map.get(edge.source) ?? 0) + 1)
    }
    return map
  }, [graph.edges])

  const segmentCountByDomain = useMemo(() => {
    const counts = new Map<string, number>()
    const domainIds = new Set(
      graph.nodes
        .filter((node) => node.objectKind === 'NetworkDomain')
        .map((node) => node.id),
    )
    for (const edge of graph.edges) {
      if (edge.edgeKind !== 'network_domain_assoc') continue
      if (!domainIds.has(edge.target)) continue
      counts.set(edge.target, (counts.get(edge.target) ?? 0) + 1)
    }
    if (counts.size === 0 && domainIds.size === 1) {
      const [only] = [...domainIds]
      counts.set(
        only,
        graph.nodes.filter((node) => node.objectKind === 'NetworkSegment').length,
      )
    }
    return counts
  }, [graph])

  const hostRef = useRef<HTMLDivElement | null>(null)
  const [scale, setScale] = useState(1)

  const MARGIN = 16
  const geometry = useMemo(() => {
    if (!layout) return null
    const { containers, positions } = layout
    if (containers.length === 0) {
      return { width: 0, height: 0, offsetX: 0, offsetY: 0, positions }
    }
    const minX = Math.min(...containers.map((box) => box.x))
    const minY = Math.min(...containers.map((box) => box.y))
    const maxX = Math.max(...containers.map((box) => box.x + box.width))
    const maxY = Math.max(...containers.map((box) => box.y + box.height))
    return {
      width: maxX - minX + MARGIN * 2,
      height: maxY - minY + MARGIN * 2,
      offsetX: MARGIN - minX,
      offsetY: MARGIN - minY,
      positions,
    }
  }, [layout])

  useEffect(() => {
    const element = hostRef.current
    if (!element || !geometry) return
    const update = () => {
      const available = element.clientWidth - 24
      if (available <= 0 || geometry.width <= 0) return
      setScale(Math.min(1, available / geometry.width))
    }
    update()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(update)
    observer.observe(element)
    return () => observer.disconnect()
  }, [geometry])

  const selectedNode = selectedNodeId ? (nodesById.get(selectedNodeId) ?? null) : null

  if (!layout || !geometry) {
    return <Empty title="这张图不是单个 VPC 的网络视图" />
  }

  const { containers, emptySegments } = layout
  const { width, height, offsetX, offsetY, positions } = geometry
  const domainContainers = containers.filter((box) => box.objectKind === 'NetworkDomain')
  const segmentContainers = containers.filter((box) => box.objectKind === 'NetworkSegment')

  return (
    <div className="cloud-topo">
      <div className="cloud-topo__legend">
        <span className="cloud-topo__legend-item">
          <span className="cloud-topo__dot cloud-topo__dot--eip" />EIP
        </span>
        <span className="cloud-topo__legend-item">
          <span className="cloud-topo__dot cloud-topo__dot--wan" />普通公网 IP
        </span>
        <span className="cloud-topo__legend-item">
          <span className="cloud-topo__dot cloud-topo__dot--eni" />网卡公网 IP
        </span>
        <span className="cloud-topo__legend-item">
          <span className="cloud-topo__dot cloud-topo__dot--nat" />NAT 公网 IP
        </span>
        <span className="cloud-topo__legend-item">
          <LinkGlyph size={11} />
          ACL / NAT / 安全组摘要在框标题，点主机卡看明细
        </span>
      </div>

      <div className="cloud-topo__body">
        <div ref={hostRef} className="cloud-topo__scroll">
          <div className="cloud-topo__inner" style={{ width: width * scale, height: height * scale }}>
            <div
              className="cloud-topo__frame"
              style={{
                width,
                height,
                transform: `scale(${scale})`,
                transformOrigin: 'top left',
              }}
            >
              {domainContainers.map((box) => {
                const node = nodesById.get(box.id)
                const domainEnrich =
                  node && enrichment ? enrichment.domains.get(node.objectId) : undefined
                const natGateways =
                  domainEnrich?.natGatewayIds
                    .map((natId) => enrichment?.natGateways.get(natId))
                    .filter((nat): nat is NonNullable<typeof nat> => Boolean(nat)) ?? []
                const aclNames =
                  domainEnrich?.aclIds
                    .map((aclId) => enrichment?.acls.get(aclId)?.name ?? aclId) ?? []
                const natTitle = natGateways
                  .map(
                    (nat) =>
                      `${nat.name}${nat.publicIps.length > 0 ? `（${nat.publicIps.join(' / ')}）` : ''}`,
                  )
                  .join('、')
                const firstNat = natGateways[0]
                const natText = firstNat
                  ? `NAT ${firstNat.name}${firstNat.publicIps[0] ? ` · ${firstNat.publicIps[0]}` : ''}${natGateways.length > 1 ? ` +${natGateways.length - 1}` : ''}`
                  : ''
                return (
                  <div
                    key={box.id}
                    className="cloud-topo__domain"
                    style={{
                      left: box.x + offsetX,
                      top: box.y + offsetY,
                      width: box.width,
                      height: box.height,
                    }}
                  >
                    <div className="cloud-topo__domain-head">
                      <span className="cloud-topo__box-icon cloud-topo__box-icon--domain">
                        <DomainGlyph size={13} />
                      </span>
                      <span className="cloud-topo__domain-name" title={box.label}>
                        {box.label}
                      </span>
                      <span className="cloud-topo__domain-meta">
                        <span>
                          {segmentCountByDomain.get(box.id) ?? 0} 子网 · {box.hostCount} 台主机
                        </span>
                        {natText ? (
                          <span className="cloud-topo__chip cloud-topo__chip--nat" title={natTitle}>
                            {natText}
                          </span>
                        ) : null}
                        {domainEnrich && domainEnrich.aclIds.length > 0 ? (
                          <span
                            className="cloud-topo__chip cloud-topo__chip--acl"
                            title={aclNames.join('、')}
                          >
                            ACL {domainEnrich.aclIds.length}
                          </span>
                        ) : null}
                        {domainEnrich && domainEnrich.eniIds.length > 0 ? (
                          <span className="cloud-topo__chip cloud-topo__chip--eni">
                            ENI {domainEnrich.eniIds.length}
                          </span>
                        ) : null}
                        {domainEnrich && domainEnrich.securityGroupIds.length > 0 ? (
                          <span className="cloud-topo__chip">
                            SG {domainEnrich.securityGroupIds.length}
                          </span>
                        ) : null}
                      </span>
                    </div>
                  </div>
                )
              })}

              {segmentContainers.map((box) => {
                const node = nodesById.get(box.id)
                const segmentEnrich =
                  node && enrichment ? enrichment.segments.get(node.objectId) : undefined
                const aclNames =
                  segmentEnrich?.aclIds.map(
                    (aclId) => enrichment?.acls.get(aclId)?.name ?? aclId,
                  ) ?? []
                const eniCount = segmentEnrich?.eniIds.length ?? 0
                const cidr =
                  typeof node?.properties.cidr === 'string' ? node.properties.cidr : undefined
                const isUnassigned = box.id === 'network-domain:unassigned'
                return (
                  <div
                    key={box.id}
                    className="cloud-topo__segment"
                    style={{
                      left: box.x + offsetX,
                      top: box.y + offsetY,
                      width: box.width,
                      height: box.height,
                    }}
                  >
                    <div className="cloud-topo__segment-head">
                      {isUnassigned || !node || !onOpenNetwork ? (
                        <span className="cloud-topo__seg-name" title={box.label}>
                          {box.label}
                        </span>
                      ) : (
                        <button
                          type="button"
                          className="cloud-topo__seg-name cloud-topo__seg-name--link"
                          onClick={() => onOpenNetwork(node.objectId)}
                          title="进入这个网段的焦点视图"
                        >
                          {box.label}
                        </button>
                      )}
                      <span className="cloud-topo__seg-meta">
                        {cidr && cidr !== box.label ? `${cidr} · ` : ''}
                        {box.hostCount} 台
                      </span>
                      {aclNames.length > 0 ? (
                        <span
                          className="cloud-topo__chip cloud-topo__chip--acl"
                          title={`网络 ACL：${aclNames.join('、')}`}
                        >
                          ACL {aclNames[0]}
                          {aclNames.length > 1 ? ` +${aclNames.length - 1}` : ''}
                        </span>
                      ) : null}
                      {eniCount > 0 ? (
                        <span
                          className="cloud-topo__chip cloud-topo__chip--eni"
                          title={`${eniCount} 张弹性网卡`}
                        >
                          ENI {eniCount}
                        </span>
                      ) : null}
                    </div>
                  </div>
                )
              })}

              {graph.nodes.map((node) => {
                if (node.objectKind !== 'HostInventory') return null
                const point = positions[node.id]
                if (!point) return null
                const selected = selectedNodeId === node.id
                const host = enrichment?.hosts.get(node.objectId)
                const eniViews =
                  host && enrichment
                    ? host.eniIds
                        .map((eniId) => enrichment.enis.get(eniId))
                        .filter((eni): eni is TopologyEniView => Boolean(eni))
                    : []
                const privateIp = hostPrivateIp(
                  node,
                  host,
                  enrichment,
                  hostEndpoint.get(node.id) ?? '',
                )
                const groups = host
                  ? publicAddressGroups(host.publicAddresses)
                  : v1HostPublicAddresses(graph, node.id)
                const sgIds = hostSecurityGroupIds(host, enrichment)
                const sgNames = sgIds.map(
                  (sgId) => enrichment?.securityGroups.get(sgId)?.name ?? sgId,
                )
                const primaryCount = eniViews.filter((eni) => eni.isPrimary === true).length
                const nics = nicCount.get(node.id) ?? 0
                const segments = host?.segmentIds.length ?? 0
                const multiSegment = segments > 1 || (eniViews.length === 0 && nics > 1)
                const title = [
                  node.label,
                  privateIp ? `私网 ${privateIp}` : null,
                  eniViews.length > 0 ? `网卡 ${eniViews.length} 张` : null,
                  sgNames.length > 0 ? `安全组 ${sgNames.join(' / ')}` : null,
                ]
                  .filter(Boolean)
                  .join('\n')
                return (
                  <button
                    key={node.id}
                    type="button"
                    className={`cloud-topo__host${selected ? ' is-selected' : ''}`}
                    style={{
                      left: point.x - NETWORK_DOMAIN_TILE.width / 2 + offsetX,
                      top: point.y - NETWORK_DOMAIN_TILE.height / 2 + offsetY,
                      width: NETWORK_DOMAIN_TILE.width,
                      height: NETWORK_DOMAIN_TILE.height,
                    }}
                    title={title}
                    onClick={() => onSelectNode(node.id)}
                    onDoubleClick={onOpenHost ? () => onOpenHost(node.objectId) : undefined}
                  >
                    <span className="cloud-topo__host-head">
                      <span className="cloud-topo__host-icon">
                        <HostGlyph size={11} />
                      </span>
                      <span className="cloud-topo__host-name">{node.label}</span>
                    </span>
                    <span className="cloud-topo__host-ip">{privateIp || '未上报地址'}</span>
                    {groups.slice(0, 2).map((group) => (
                      <PublicAddressChip
                        key={group.kind}
                        kind={group.kind}
                        addresses={group.addresses}
                        compact
                      />
                    ))}
                    <span className="cloud-topo__host-meta">
                      {eniViews.length > 0 ? (
                        <span title={eniViews.map((eni) => eni.name).join(' / ')}>
                          ENI {eniViews.length}
                          {primaryCount > 0 ? ` · ${primaryCount}主` : ''}
                        </span>
                      ) : multiSegment ? (
                        <span
                          title={
                            segments > 0 ? `${segments} 个网段` : `${nics} 个网段（多网卡）`
                          }
                        >
                          ×{segments || nics} 网段
                        </span>
                      ) : null}
                      {sgIds.length > 0 ? (
                        <span title={sgNames.join(' / ')}>SG {sgIds.length}</span>
                      ) : null}
                    </span>
                  </button>
                )
              })}
            </div>
          </div>

          {emptySegments.length > 0 ? (
            <div className="cloud-topo__empty" style={{ maxWidth: width }}>
              <button
                type="button"
                className="button button--ghost button--sm"
                onClick={() => setShowEmpty((value) => !value)}
              >
                {showEmpty ? '收起' : '展开'} {emptySegments.length} 个空子网
              </button>
              <span className="cloud-topo__empty-list">
                {emptySegments.map((segment) => {
                  const node = nodesById.get(segment.id)
                  const segmentEnrich =
                    node && enrichment ? enrichment.segments.get(node.objectId) : undefined
                  const aclNames =
                    segmentEnrich?.aclIds.map(
                      (aclId) => enrichment?.acls.get(aclId)?.name ?? aclId,
                    ) ?? []
                  const eniCount = segmentEnrich?.eniIds.length ?? 0
                  return (
                    <span
                      key={segment.id}
                      className="cloud-topo__empty-item"
                      title={[
                        segment.label,
                        segment.cidr,
                        aclNames.length > 0 ? `ACL ${aclNames.join('、')}` : null,
                        eniCount > 0 ? `ENI ${eniCount}` : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    >
                      {segment.label}
                      {segment.cidr ? ` · ${segment.cidr}` : ''}
                      {aclNames.length > 0 ? ` · ACL ${aclNames[0]}` : ''}
                    </span>
                  )
                })}
              </span>
            </div>
          ) : null}
        </div>

        {selectedNode ? (
          <TopologyDetailPanel
            node={selectedNode}
            graph={graph}
            enrichment={enrichment}
            onClose={() => onSelectNode(null)}
            onOpenHost={onOpenHost}
          />
        ) : null}
      </div>
    </div>
  )
}

function TopologyDetailPanel({
  node,
  graph,
  enrichment,
  onClose,
  onOpenHost,
}: {
  node: HostProcessTopologyNode
  graph: HostProcessTopologyGraph
  enrichment: VpcTopologyEnrichment | null
  onClose: () => void
  onOpenHost?: (hostObjectId: string) => void
}) {
  const enrichmentHost = enrichment?.hosts.get(node.objectId)
  const segmentById = useMemo(
    () =>
      new Map(
        graph.nodes
          .filter((item) => item.objectKind === 'NetworkSegment')
          .map((item) => [item.objectId, item]),
      ),
    [graph.nodes],
  )
  const hostById = useMemo(
    () =>
      new Map(
        graph.nodes
          .filter((item) => item.objectKind === 'HostInventory')
          .map((item) => [item.objectId, item]),
      ),
    [graph.nodes],
  )

  let body: ReactNode
  if (node.objectKind === 'HostInventory') {
    const host = enrichmentHost
    const enis =
      host && enrichment
        ? host.eniIds
            .map((eniId) => enrichment.enis.get(eniId))
            .filter((eni): eni is TopologyEniView => Boolean(eni))
        : []
    const sgIds = hostSecurityGroupIds(host, enrichment)
    const sgNames = sgIds.map((sgId) => enrichment?.securityGroups.get(sgId)?.name ?? sgId)
    const fallbackSegments = graph.edges
      .filter((edge) => edge.edgeKind === 'host_network_assoc' && edge.source === node.id)
      .map((edge) => edge.target)
    const segmentIds = host?.segmentIds.length ? host.segmentIds : fallbackSegments
    const segmentNames = segmentIds
      .map((segmentId) => {
        const segment = segmentById.get(segmentId)
        return segment?.label ?? segmentId
      })
    const publicGroups = host
      ? publicAddressGroups(host.publicAddresses)
      : v1HostPublicAddresses(graph, node.id)
    body = (
      <>
        <div className="cloud-topo__detail-head">
          <div>
            <strong className="cloud-topo__detail-name">{node.label}</strong>
            <div className="cloud-topo__detail-sub">
              {host?.account ? shortAccount(host.account) : '主机'}
              {host?.region ? ` · ${host.region}` : ''}
              {host?.zone ? ` / ${host.zone}` : ''}
            </div>
          </div>
          <button
            type="button"
            className="button button--ghost button--sm"
            onClick={onClose}
            aria-label="关闭明细"
          >
            ×
          </button>
        </div>

        <div className="cloud-topo__detail-kv">
          <span>私有地址</span>
          <span>{hostPrivateIp(node, host, enrichment, '') || '—'}</span>
          <span>所属子网</span>
          <span>{segmentNames.length > 0 ? segmentNames.join(' / ') : '—'}</span>
        </div>

        <DetailSection title="公网地址" count={publicGroups.length}>
          {publicGroups.length === 0 ? (
            <p className="cloud-topo__muted">没有公网入口</p>
          ) : (
            <>
              {(host ? host.publicAddresses : []).map((address) => (
                <PublicAddressDetailRow key={address.id} address={address} />
              ))}
              {!host
                ? publicGroups.map((group) => (
                    <PublicAddressChip
                      key={group.kind}
                      kind={group.kind}
                      addresses={group.addresses}
                    />
                  ))
                : null}
            </>
          )}
        </DetailSection>

        <DetailSection title="弹性网卡" count={enis.length}>
          {enis.length === 0 ? (
            <p className="cloud-topo__muted">未采集到网卡（v2）</p>
          ) : (
            <div className="cloud-topo__eni-list">
              {enis.map((eni) => {
                const publicIps = eni.privateIps
                  .map((item) => item.publicIp)
                  .filter((value): value is string => Boolean(value))
                const eniSgNames =
                  eni.securityGroupIds.length > 0
                    ? eni.securityGroupIds.map(
                        (sgId) => enrichment?.securityGroups.get(sgId)?.name ?? sgId,
                      )
                    : eni.securityGroupNames
                return (
                  <div key={eni.id} className="cloud-topo__eni">
                    <div className="cloud-topo__eni-head">
                      <strong>{eni.name}</strong>
                      {eni.isPrimary === true ? (
                        <Badge tone="green">主网卡</Badge>
                      ) : eni.isPrimary === false ? (
                        <Badge tone="gray">辅助</Badge>
                      ) : null}
                    </div>
                    <div className="cloud-topo__eni-meta">
                      <code className="mono">{eni.externalRef ?? eni.id}</code>
                      {eni.status ? ` · ${eni.status}` : ''}
                    </div>
                    <div className="cloud-topo__eni-meta">
                      私网{' '}
                      {privateIpText(
                        eni.privateIps.map((item) => ({
                          address: item.address,
                          is_primary: item.isPrimary,
                        })),
                      )}
                      {publicIps.length > 0 ? ` · 公网 ${publicIps.join(' / ')}` : ''}
                    </div>
                    {eniSgNames.length > 0 ? (
                      <div className="cloud-topo__eni-meta">
                        安全组 {eniSgNames.join(' / ')}
                      </div>
                    ) : null}
                    {eni.mac ? (
                      <div className="cloud-topo__eni-meta">MAC {eni.mac}</div>
                    ) : null}
                  </div>
                )
              })}
            </div>
          )}
        </DetailSection>

        <DetailSection title="安全组" count={sgIds.length}>
          {sgIds.length === 0 ? (
            <p className="cloud-topo__muted">还没有安全组绑定数据</p>
          ) : (
            <div className="cloud-topo__chip-row">
              {sgIds.map((sgId, index) => {
                const sg = enrichment?.securityGroups.get(sgId)
                return (
                  <span
                    key={sgId}
                    className="cloud-topo__chip"
                    title={sg?.externalRef ?? sgId}
                  >
                    {sg?.name ?? sgNames[index] ?? sgId}
                  </span>
                )
              })}
            </div>
          )}
        </DetailSection>

        {onOpenHost ? (
          <button
            type="button"
            className="button button--ghost button--sm"
            onClick={() => onOpenHost(node.objectId)}
          >
            进入主机详情
          </button>
        ) : null}
      </>
    )
  } else if (node.objectKind === 'NetworkSegment') {
    const segment = enrichment?.segments.get(node.objectId)
    const fallbackHostIds = graph.edges
      .filter((edge) => edge.edgeKind === 'host_network_assoc' && edge.target === node.id)
      .map((edge) => edge.source)
    const hostNames = (segment?.hostIds ?? fallbackHostIds.map((hostId) => hostId.slice(6)))
      .map((hostId) => hostById.get(hostId)?.label ?? hostId)
    const aclNames =
      segment?.aclIds.map((aclId) => enrichment?.acls.get(aclId)?.name ?? aclId) ?? []
    body = (
      <>
        <div className="cloud-topo__detail-head">
          <div>
            <strong className="cloud-topo__detail-name">{node.label}</strong>
            <div className="cloud-topo__detail-sub">
              {typeof node.properties.cidr === 'string' ? node.properties.cidr : '网段'}
            </div>
          </div>
          <button
            type="button"
            className="button button--ghost button--sm"
            onClick={onClose}
            aria-label="关闭明细"
          >
            ×
          </button>
        </div>
        <div className="cloud-topo__detail-kv">
          <span>主机</span>
          <span>{hostNames.length > 0 ? hostNames.join(' / ') : '—'}</span>
          <span>弹性网卡</span>
          <span>{segment ? `${segment.eniIds.length} 张` : '—'}</span>
          <span>网络 ACL</span>
          <span>{aclNames.length > 0 ? aclNames.join(' / ') : '—'}</span>
        </div>
      </>
    )
  } else if (node.objectKind === 'NetworkDomain') {
    const domain = enrichment?.domains.get(node.objectId)
    const natGateways =
      domain?.natGatewayIds
        .map((natId) => enrichment?.natGateways.get(natId))
        .filter((nat): nat is NonNullable<typeof nat> => Boolean(nat)) ?? []
    const aclNames =
      domain?.aclIds.map((aclId) => enrichment?.acls.get(aclId)?.name ?? aclId) ?? []
    const sgNames =
      domain?.securityGroupIds.map(
        (sgId) => enrichment?.securityGroups.get(sgId)?.name ?? sgId,
      ) ?? []
    body = (
      <>
        <div className="cloud-topo__detail-head">
          <div>
            <strong className="cloud-topo__detail-name">{node.label}</strong>
            <div className="cloud-topo__detail-sub">
              {typeof node.properties.cidr === 'string' ? node.properties.cidr : 'VPC'}
              {domain?.externalRef ? ` · ${domain.externalRef}` : ''}
            </div>
          </div>
          <button
            type="button"
            className="button button--ghost button--sm"
            onClick={onClose}
            aria-label="关闭明细"
          >
            ×
          </button>
        </div>
        <div className="cloud-topo__detail-kv">
          <span>子网 / 主机</span>
          <span>
            {domain ? `${domain.segmentIds.length} 子网 · ${domain.hostIds.length} 台` : '—'}
          </span>
          <span>网卡 / 安全组</span>
          <span>{domain ? `${domain.eniIds.length} ENI · ${domain.securityGroupIds.length} SG` : '—'}</span>
          <span>公网地址</span>
          <span>{domain ? `${domain.publicAddressIds.length} 个` : '—'}</span>
        </div>
        <DetailSection title="NAT 网关" count={natGateways.length}>
          {natGateways.length === 0 ? (
            <p className="cloud-topo__muted">没有 NAT 网关</p>
          ) : (
            <div className="cloud-topo__eni-list">
              {natGateways.map((nat) => (
                <div key={nat.id} className="cloud-topo__eni">
                  <div className="cloud-topo__eni-head">
                    <strong>{nat.name}</strong>
                    {nat.status ? (
                      <Badge tone={resourceStatusTone(nat.status)}>{nat.status}</Badge>
                    ) : null}
                  </div>
                  <div className="cloud-topo__eni-meta">
                    <code className="mono">{nat.externalRef ?? nat.id}</code>
                  </div>
                  <div className="cloud-topo__eni-meta">
                    公网 IP {nat.publicIps.length > 0 ? nat.publicIps.join(' / ') : '—'}
                  </div>
                </div>
              ))}
            </div>
          )}
        </DetailSection>
        <DetailSection title="网络 ACL" count={aclNames.length}>
          {aclNames.length === 0 ? (
            <p className="cloud-topo__muted">没有关联的网络 ACL</p>
          ) : (
            <div className="cloud-topo__chip-row">
              {aclNames.map((name) => (
                <span key={name} className="cloud-topo__chip cloud-topo__chip--acl">
                  {name}
                </span>
              ))}
            </div>
          )}
        </DetailSection>
        <DetailSection title="安全组" count={sgNames.length}>
          {sgNames.length === 0 ? (
            <p className="cloud-topo__muted">没有安全组绑定数据</p>
          ) : (
            <div className="cloud-topo__chip-row">
              {sgNames.map((name) => (
                <span key={name} className="cloud-topo__chip">
                  {name}
                </span>
              ))}
            </div>
          )}
        </DetailSection>
      </>
    )
  } else {
    body = (
      <div className="cloud-topo__detail-head">
        <strong className="cloud-topo__detail-name">{node.label}</strong>
        <button
          type="button"
          className="button button--ghost button--sm"
          onClick={onClose}
          aria-label="关闭明细"
        >
          ×
        </button>
      </div>
    )
  }

  return <aside className="cloud-topo__detail">{body}</aside>
}

function PublicAddressDetailRow({ address }: { address: TopologyPublicAddress }) {
  const target =
    address.targetType === 'host'
      ? '绑定主机'
      : address.targetType === 'network_interface'
        ? '绑定网卡'
        : address.targetType === 'nat_gateway'
          ? '绑定 NAT'
          : null
  const meta = [
    addressKindLabel(address.kind),
    target,
    address.status,
    address.chargeType,
    typeof address.bandwidthMbps === 'number' ? `${address.bandwidthMbps} Mbps` : null,
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <div className="cloud-topo__pa-row">
      <PublicAddressChip kind={address.kind} addresses={[address.address]} />
      <span className="cloud-topo__muted">{meta}</span>
    </div>
  )
}

// ---------------------------------------------------------------------------
// 互联拓扑（VPC ↔ 对等连接 ↔ 对端 VPC / 云联网）
// ---------------------------------------------------------------------------

export function InterconnectTopologyCard({
  graph,
  loading,
  peerings,
}: {
  graph: V2TopologyGraph | null
  loading: boolean
  peerings?: V2VpcPeering[] | null
}) {
  const model = useMemo(
    () => (graph ? buildInterconnectTopologyModel(graph) : null),
    [graph],
  )
  const layout = useMemo(
    () => (model ? layoutInterconnectTopology(model) : null),
    [model],
  )
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null)
  const [selectedPeeringId, setSelectedPeeringId] = useState<string | null>(null)
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null)

  const peeringMeta = useMemo(() => {
    const map = new Map<string, V2VpcPeering>()
    for (const item of peerings ?? []) map.set(item.external_ref, item)
    return map
  }, [peerings])

  const activeNodeId = hoveredNodeId ?? selectedNodeId
  const highlight = useMemo(() => {
    if (!model || !layout) return null
    if (selectedPeeringId) {
      const peering = model.peerings.get(selectedPeeringId)
      if (peering) {
        const set = new Set<string>()
        if (peering.localVpcId) set.add(peering.localVpcId)
        if (peering.peerVpcId) set.add(peering.peerVpcId)
        return set
      }
    }
    if (!activeNodeId) return null
    const set = new Set<string>([activeNodeId])
    for (const edge of layout.edges) {
      if (edge.source === activeNodeId) set.add(edge.target)
      if (edge.target === activeNodeId) set.add(edge.source)
    }
    return set
  }, [activeNodeId, layout, model, selectedPeeringId])

  const isEdgeActive = (edge: InterconnectLayoutEdge) => {
    if (selectedPeeringId && edge.peeringId === selectedPeeringId) return true
    if (!activeNodeId) return false
    return edge.source === activeNodeId || edge.target === activeNodeId
  }

  // 对等连接标签只在选中某条对等连接时出现：
  // 密集图里同时显示十来个标签会叠在一起；选 VPC 时先高亮相关连线，
  // 名称在下方明细里，点某一行后再在画布上标出那条线。
  const labelVisible = (edge: InterconnectLayoutEdge) =>
    Boolean(selectedPeeringId && edge.peeringId === selectedPeeringId)

  const summary = model
    ? (() => {
        const crossCount = [...model.peerings.values()].filter((p) => p.crossAccount).length
        return `${model.vpcs.size} 个 VPC · ${model.peerings.size} 条对等连接（${crossCount} 跨账号） · ${model.networks.size} 个云联网`
      })()
    : undefined

  const selectedVpc = selectedNodeId ? model?.vpcs.get(selectedNodeId) : undefined
  const selectedNetwork = selectedNodeId ? model?.networks.get(selectedNodeId) : undefined
  const selectedPeering = selectedPeeringId
    ? model?.peerings.get(selectedPeeringId)
    : undefined

  return (
    <Card
      title="互联拓扑"
      subtitle="VPC ↔ 对等连接 ↔ 对端 VPC：跨账号对等连接用橙色，外部 / 未纳管 VPC 是虚线框；云联网作为中枢挂载 VPC。点击 VPC 看相邻对等连接与挂载关系。"
      aside={summary ? <span className="muted">{summary}</span> : undefined}
    >
      {graph === null ? (
        <p className="muted">{loading ? '正在读取…' : '尚未读取'}</p>
      ) : layout === null || layout.nodes.length === 0 ? (
        <Empty
          title="还没有互联关系"
          hint="确认 wist-harvest 已采集 VPC 对等连接或云联网，并且已写入 atlas。"
        />
      ) : (
        <div className="interconnect-topo">
          <div className="interconnect-topo__legend">
            <span className="interconnect-topo__legend-item">
              <span className="interconnect-topo__line interconnect-topo__line--same" />
              同账号对等
            </span>
            <span className="interconnect-topo__legend-item">
              <span className="interconnect-topo__line interconnect-topo__line--cross" />
              跨账号对等
            </span>
            <span className="interconnect-topo__legend-item">
              <span className="interconnect-topo__line interconnect-topo__line--ccn" />
              云联网挂载
            </span>
            <span className="interconnect-topo__legend-item">
              <span className="interconnect-topo__box" />
              本账号 VPC
            </span>
            <span className="interconnect-topo__legend-item">
              <span className="interconnect-topo__box interconnect-topo__box--external" />
              外部 / 未纳管 VPC
            </span>
          </div>

          <div className="interconnect-topo__scroll">
            <div
              className="interconnect-topo__canvas"
              style={{ width: layout.width, height: layout.height }}
            >
              {layout.groups.map((group) => (
                <div
                  key={group.id}
                  className="interconnect-topo__group"
                  style={{
                    left: group.x,
                    top: group.y,
                    width: group.width,
                    height: group.height,
                  }}
                >
                  <div className="interconnect-topo__group-head">
                    <span className="interconnect-topo__group-region">{group.label}</span>
                    <span
                      className="interconnect-topo__group-account"
                      title={group.account ?? undefined}
                    >
                      {shortAccount(group.account)}
                    </span>
                  </div>
                </div>
              ))}

              <svg
                className="interconnect-topo__edges"
                width={layout.width}
                height={layout.height}
                aria-hidden="true"
              >
                {layout.edges.map((edge) => {
                  const active = isEdgeActive(edge)
                  const dimmed = highlight !== null && !active
                  return (
                    <path
                      key={edge.id}
                      d={edge.path}
                      className={`interconnect-topo__edge interconnect-topo__edge--${edge.kind}${active ? ' is-active' : ''}${dimmed ? ' is-dimmed' : ''}`}
                    />
                  )
                })}
              </svg>

              {layout.edges.map((edge) => {
                if (!edge.peeringId) return null
                const peering = model?.peerings.get(edge.peeringId)
                if (!peering) return null
                const active = isEdgeActive(edge)
                const visible = labelVisible(edge)
                return (
                  <button
                    key={`label:${edge.id}`}
                    type="button"
                    className={`interconnect-topo__edge-label${edge.kind === 'peering_cross' ? ' interconnect-topo__edge-label--cross' : ''}${active ? ' is-active' : ''}${visible ? '' : ' is-hidden'}`}
                    style={{ left: edge.labelX, top: edge.labelY }}
                    onClick={() => {
                      setSelectedPeeringId((value) =>
                        value === peering.id ? null : peering.id,
                      )
                      setSelectedNodeId(null)
                    }}
                    title={`${peering.name} · ${peering.status ?? '未知状态'}`}
                  >
                    <span className="interconnect-topo__edge-dot" />
                    <span className="interconnect-topo__edge-name">{peering.name}</span>
                  </button>
                )
              })}

              {layout.nodes.map((layoutNode) => {
                const dimmed = highlight !== null && !highlight.has(layoutNode.id)
                const selected = selectedNodeId === layoutNode.id
                if (layoutNode.kind === 'cloud_network') {
                  const network = model?.networks.get(layoutNode.id)
                  if (!network) return null
                  return (
                    <button
                      key={layoutNode.id}
                      type="button"
                      className={`interconnect-topo__node interconnect-topo__node--ccn${selected ? ' is-selected' : ''}${dimmed ? ' is-dimmed' : ''}`}
                      style={{
                        left: layoutNode.x,
                        top: layoutNode.y,
                        width: layoutNode.width,
                        height: layoutNode.height,
                      }}
                      onClick={() => {
                        setSelectedNodeId((value) =>
                          value === layoutNode.id ? null : layoutNode.id,
                        )
                        setSelectedPeeringId(null)
                      }}
                      onMouseEnter={() => setHoveredNodeId(layoutNode.id)}
                      onMouseLeave={() => setHoveredNodeId(null)}
                      title={`${network.name}${network.externalRef ? ` · ${network.externalRef}` : ''}`}
                    >
                      <span className="interconnect-topo__node-head">
                        <span className="interconnect-topo__node-icon">
                          <CloudGlyph size={12} />
                        </span>
                        <span className="interconnect-topo__node-name">{network.name}</span>
                        <span className="interconnect-topo__tag interconnect-topo__tag--ccn">
                          云联网
                        </span>
                      </span>
                      <span className="interconnect-topo__node-sub">
                        {network.externalRef ?? '—'} · 挂载 {network.vpcIds.length} VPC
                      </span>
                      <span className="interconnect-topo__node-meta">
                        {network.status ? <span>{network.status}</span> : null}
                        {network.otherTargets.length > 0 ? (
                          <span>其他附件 {network.otherTargets.length}</span>
                        ) : null}
                      </span>
                    </button>
                  )
                }
                const vpc = model?.vpcs.get(layoutNode.id)
                if (!vpc) return null
                return (
                  <button
                    key={layoutNode.id}
                    type="button"
                    className={`interconnect-topo__node interconnect-topo__node--vpc${vpc.external ? ' interconnect-topo__node--external' : ''}${vpc.defaultVpc ? ' interconnect-topo__node--default' : ''}${selected ? ' is-selected' : ''}${dimmed ? ' is-dimmed' : ''}`}
                    style={{
                      left: layoutNode.x,
                      top: layoutNode.y,
                      width: layoutNode.width,
                      height: layoutNode.height,
                    }}
                    onClick={() => {
                      setSelectedNodeId((value) =>
                        value === layoutNode.id ? null : layoutNode.id,
                      )
                      setSelectedPeeringId(null)
                    }}
                    onMouseEnter={() => setHoveredNodeId(layoutNode.id)}
                    onMouseLeave={() => setHoveredNodeId(null)}
                    title={`${vpc.name}${vpc.cidr ? ` · ${vpc.cidr}` : ''}${vpc.externalRef ? ` · ${vpc.externalRef}` : ''}`}
                  >
                    <span className="interconnect-topo__node-head">
                      <span className="interconnect-topo__node-icon">
                        <DomainGlyph size={12} />
                      </span>
                      <span className="interconnect-topo__node-name">{vpc.name}</span>
                      {vpc.external ? (
                        <span className="interconnect-topo__tag interconnect-topo__tag--external">
                          外部
                        </span>
                      ) : vpc.defaultVpc ? (
                        <span className="interconnect-topo__tag">Default</span>
                      ) : null}
                    </span>
                    <span className="interconnect-topo__node-sub">
                      {vpc.cidr ?? vpc.externalRef ?? '—'}
                    </span>
                    <span className="interconnect-topo__node-meta">
                      {vpc.externalRef && !vpc.external ? (
                        <span className="interconnect-topo__mono">{vpc.externalRef}</span>
                      ) : null}
                      {vpc.peeringIds.length > 0 ? <span>对等 {vpc.peeringIds.length}</span> : null}
                      {vpc.networkIds.length > 0 ? <span>云联网 {vpc.networkIds.length}</span> : null}
                    </span>
                  </button>
                )
              })}
            </div>
          </div>

          {selectedPeering ? (
            <PeeringDetail
              peering={selectedPeering}
              model={model}
              meta={
                selectedPeering.externalRef
                  ? peeringMeta.get(selectedPeering.externalRef)
                  : undefined
              }
              onClose={() => setSelectedPeeringId(null)}
            />
          ) : null}

          {selectedVpc ? (
            <VpcInterconnectDetail
              vpc={selectedVpc}
              model={model}
              onClose={() => setSelectedNodeId(null)}
              onSelectPeering={(peeringId) => {
                setSelectedPeeringId(peeringId)
                setSelectedNodeId(null)
              }}
              onSelectNode={(nodeId) => {
                setSelectedNodeId(nodeId)
                setSelectedPeeringId(null)
              }}
            />
          ) : null}

          {selectedNetwork ? (
            <CloudNetworkDetail
              network={selectedNetwork}
              model={model}
              onClose={() => setSelectedNodeId(null)}
              onSelectNode={(nodeId) => {
                setSelectedNodeId(nodeId)
                setSelectedPeeringId(null)
              }}
            />
          ) : null}
        </div>
      )}
    </Card>
  )
}

function PeeringDetail({
  peering,
  model,
  meta,
  onClose,
}: {
  peering: InterconnectPeeringView
  model: InterconnectTopologyModel | null
  meta?: V2VpcPeering
  onClose: () => void
}) {
  const localVpc = peering.localVpcId ? model?.vpcs.get(peering.localVpcId) : undefined
  const peerVpc = peering.peerVpcId ? model?.vpcs.get(peering.peerVpcId) : undefined
  return (
    <div className="interconnect-topo__detail">
      <div className="interconnect-topo__detail-head">
        <div>
          <strong className="interconnect-topo__detail-name">{peering.name}</strong>
          <div className="interconnect-topo__detail-sub">
            {peering.externalRef ?? '对等连接'}
            {peering.crossAccount ? ' · 跨账号' : ''}
          </div>
        </div>
        <button
          type="button"
          className="button button--ghost button--sm"
          onClick={onClose}
          aria-label="关闭对等连接明细"
        >
          ×
        </button>
      </div>
      <div className="interconnect-topo__detail-grid">
        <span>状态</span>
        <span>
          {peering.status ? (
            <Badge tone={resourceStatusTone(peering.status)}>{peering.status}</Badge>
          ) : (
            '—'
          )}
        </span>
        <span>本端 VPC</span>
        <span>
          {localVpc
            ? `${localVpc.name}${localVpc.cidr ? ` · ${localVpc.cidr}` : ''}`
            : (peering.localVpcId ?? '—')}
        </span>
        <span>对端 VPC</span>
        <span>
          {peerVpc
            ? `${peerVpc.name}${peerVpc.cidr ? ` · ${peerVpc.cidr}` : ''}${peerVpc.external ? '（外部 / 未纳管）' : ''}`
            : (peering.peerVpcId ?? '—')}
        </span>
        <span>对端账号</span>
        <span>
          {shortAccount(peering.peerAccount)}
          {peering.crossAccount ? (
            <>
              {' '}
              <Badge tone="amber">跨账号</Badge>
            </>
          ) : null}
        </span>
        <span>对端地域</span>
        <span>{peering.peerRegion ?? peerVpc?.region ?? '—'}</span>
        {meta?.bandwidth_mbps != null ? (
          <>
            <span>带宽</span>
            <span>{meta.bandwidth_mbps} Mbps</span>
          </>
        ) : null}
        {meta?.description ? (
          <>
            <span>说明</span>
            <span>{meta.description}</span>
          </>
        ) : null}
      </div>
    </div>
  )
}

function VpcInterconnectDetail({
  vpc,
  model,
  onClose,
  onSelectPeering,
  onSelectNode,
}: {
  vpc: InterconnectVpcView
  model: InterconnectTopologyModel | null
  onClose: () => void
  onSelectPeering: (peeringId: string) => void
  onSelectNode: (nodeId: string) => void
}) {
  const peerings = vpc.peeringIds
    .map((id) => model?.peerings.get(id))
    .filter((peering): peering is NonNullable<typeof peering> => Boolean(peering))
  const networks = vpc.networkIds
    .map((id) => model?.networks.get(id))
    .filter((network): network is NonNullable<typeof network> => Boolean(network))
  return (
    <div className="interconnect-topo__detail">
      <div className="interconnect-topo__detail-head">
        <div>
          <strong className="interconnect-topo__detail-name">{vpc.name}</strong>
          <div className="interconnect-topo__detail-sub">
            {vpc.external ? '外部 / 未纳管 VPC' : '本账号 VPC'}
            {vpc.externalRef ? ` · ${vpc.externalRef}` : ''}
          </div>
        </div>
        <button
          type="button"
          className="button button--ghost button--sm"
          onClick={onClose}
          aria-label="关闭 VPC 明细"
        >
          ×
        </button>
      </div>
      <div className="interconnect-topo__detail-grid">
        <span>CIDR</span>
        <span>{vpc.cidr ?? '—'}</span>
        <span>账号</span>
        <span title={vpc.account ?? undefined}>{shortAccount(vpc.account)}</span>
        <span>地域</span>
        <span>{vpc.region ?? '—'}</span>
        {vpc.external ? (
          <>
            <span>云侧 id</span>
            <span>{vpc.externalRef ?? '—'}</span>
          </>
        ) : vpc.externalRef ? (
          <>
            <span>云侧 id</span>
            <span>{vpc.externalRef}</span>
          </>
        ) : null}
      </div>

      <DetailSection title="对等连接" count={peerings.length}>
        {peerings.length === 0 ? (
          <p className="interconnect-topo__muted">没有对等连接</p>
        ) : (
          <div className="interconnect-topo__detail-list">
            {peerings.map((peering) => {
              const peer =
                peering.localVpcId === vpc.id
                  ? peering.peerVpcId
                    ? model?.vpcs.get(peering.peerVpcId)
                    : undefined
                  : peering.localVpcId
                    ? model?.vpcs.get(peering.localVpcId)
                    : undefined
              return (
                <button
                  key={peering.id}
                  type="button"
                  className="interconnect-topo__detail-row"
                  onClick={() => onSelectPeering(peering.id)}
                >
                  <span className="interconnect-topo__detail-row-main">
                    <strong>{peering.name}</strong>
                    {peering.crossAccount ? <Badge tone="amber">跨账号</Badge> : null}
                  </span>
                  <span className="interconnect-topo__detail-row-sub">
                    ↔ {peer?.name ?? '对端 VPC 未纳管'}
                    {peering.status ? ` · ${peering.status}` : ''}
                  </span>
                </button>
              )
            })}
          </div>
        )}
      </DetailSection>

      <DetailSection title="云联网" count={networks.length}>
        {networks.length === 0 ? (
          <p className="interconnect-topo__muted">没有挂载云联网</p>
        ) : (
          <div className="interconnect-topo__detail-list">
            {networks.map((network) => (
              <button
                key={network.id}
                type="button"
                className="interconnect-topo__detail-row"
                onClick={() => onSelectNode(network.id)}
              >
                <span className="interconnect-topo__detail-row-main">
                  <strong>{network.name}</strong>
                </span>
                <span className="interconnect-topo__detail-row-sub">
                  {network.externalRef ?? '—'}
                  {network.status ? ` · ${network.status}` : ''}
                </span>
              </button>
            ))}
          </div>
        )}
      </DetailSection>
    </div>
  )
}

function CloudNetworkDetail({
  network,
  model,
  onClose,
  onSelectNode,
}: {
  network: InterconnectNetworkView
  model: InterconnectTopologyModel | null
  onClose: () => void
  onSelectNode: (nodeId: string) => void
}) {
  const attachedVpcs = network.vpcIds
    .map((id) => model?.vpcs.get(id))
    .filter((vpc): vpc is InterconnectVpcView => Boolean(vpc))
  return (
    <div className="interconnect-topo__detail">
      <div className="interconnect-topo__detail-head">
        <div>
          <strong className="interconnect-topo__detail-name">{network.name}</strong>
          <div className="interconnect-topo__detail-sub">
            {network.externalRef ?? '云联网'}
            {network.status ? ` · ${network.status}` : ''}
          </div>
        </div>
        <button
          type="button"
          className="button button--ghost button--sm"
          onClick={onClose}
          aria-label="关闭云联网明细"
        >
          ×
        </button>
      </div>
      <div className="interconnect-topo__detail-grid">
        <span>路由模式</span>
        <span>{network.routeMode ?? '—'}</span>
        <span>带宽模式</span>
        <span>{network.bandwidthMode ?? '—'}</span>
        <span>挂载 VPC</span>
        <span>{network.vpcIds.length} 个</span>
        <span>其他附件</span>
        <span>{network.otherTargets.length} 个</span>
      </div>
      <DetailSection title="挂载的 VPC" count={attachedVpcs.length}>
        {attachedVpcs.length === 0 ? (
          <p className="interconnect-topo__muted">没有 VPC 附件</p>
        ) : (
          <div className="interconnect-topo__detail-list">
            {attachedVpcs.map((vpc) => (
              <button
                key={vpc.id}
                type="button"
                className="interconnect-topo__detail-row"
                onClick={() => onSelectNode(vpc.id)}
              >
                <span className="interconnect-topo__detail-row-main">
                  <strong>{vpc.name}</strong>
                  {vpc.external ? <Badge tone="amber">外部</Badge> : null}
                </span>
                <span className="interconnect-topo__detail-row-sub">
                  {vpc.cidr ?? vpc.externalRef ?? '—'}
                  {vpc.region ? ` · ${vpc.region}` : ''}
                </span>
              </button>
            ))}
          </div>
        )}
      </DetailSection>
      {network.otherTargets.length > 0 ? (
        <DetailSection title="其他附件" count={network.otherTargets.length}>
          <div className="interconnect-topo__detail-list">
            {network.otherTargets.map((target) => (
              <div key={target.id} className="interconnect-topo__detail-row">
                <span className="interconnect-topo__detail-row-main">
                  <strong>{target.label}</strong>
                </span>
                <span className="interconnect-topo__detail-row-sub">
                  {[target.instanceType, target.externalRef, target.region]
                    .filter(Boolean)
                    .join(' · ') || '—'}
                </span>
              </div>
            ))}
          </div>
        </DetailSection>
      ) : null}
    </div>
  )
}
