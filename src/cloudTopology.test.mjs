// 云网络拓扑纯函数单测：V2 拓扑富信息聚合 / 版式输入转换 / 互联模型与版式。
//
// 锁住「算错了页面不报错、只是数字和关系不对」的那些判断：
// 多网卡主机归属、统一公网地址按类型分组、ACL/NAT 聚合、跨账号判定、外部 stub。

import assert from 'node:assert/strict'
import test from 'node:test'

import {
  buildInterconnectTopologyModel,
  buildVpcTopologyEnrichment,
  hostSecurityGroupIds,
  layoutInterconnectTopology,
  mergeV2TopologyGraphs,
  publicAddressGroups,
  v1HostPublicAddresses,
  v2TopologyToLayoutGraph,
} from './cloudTopology.ts'

function node(id, resourceType, label, extra = {}) {
  return {
    id,
    resource_type: resourceType,
    resource_id: Object.prototype.hasOwnProperty.call(extra, 'resource_id')
      ? extra.resource_id
      : id.slice(id.indexOf(':') + 1),
    label,
    cloud_account: extra.cloud_account ?? 'tencent:111',
    region: extra.region ?? 'ap-guangzhou',
    zone: extra.zone ?? null,
    status: extra.status ?? null,
    properties: extra.properties ?? {},
  }
}

function edge(source, target, edgeType, extra = {}) {
  return {
    id: extra.id ?? `edge:${edgeType}:${source}:${target}`,
    edge_type: edgeType,
    source,
    target,
    label: extra.label ?? null,
    properties: extra.properties ?? {},
  }
}

function vpcTopology() {
  return {
    nodes: [
      node('network_domain:d1', 'network_domain', 'vpc-dev', {
        properties: { cidr: '10.0.0.0/16', external_ref: 'vpc-1' },
      }),
      node('network_segment:s1', 'network_segment', 'sn-a', {
        properties: { cidr: '10.0.0.0/24', external_ref: 'subnet-a' },
      }),
      node('network_segment:s2', 'network_segment', 'sn-b', {
        properties: { cidr: '10.0.1.0/24', external_ref: 'subnet-b' },
      }),
      node('host:h1', 'host', 'host-1', {
        properties: { ip_addr: '10.0.0.5' },
      }),
      node('host:h2', 'host', 'host-2', {
        properties: { ip_addr: '10.0.1.6' },
      }),
      node('network_interface:e1', 'network_interface', 'ins-1 Primary ENI', {
        properties: {
          external_ref: 'eni-1',
          mac_address: '00:11:22:33:44:55',
          private_ips: [
            { address: '10.0.0.5', is_primary: true, public_ip_address: '2.2.2.2' },
          ],
        },
      }),
      node('network_interface:e2', 'network_interface', 'ins-1 Secondary ENI', {
        properties: {
          external_ref: 'eni-2',
          private_ips: [{ address: '10.0.1.7', is_primary: true }],
        },
      }),
      node('security_group:g1', 'security_group', 'sg-host', {
        properties: { external_ref: 'sg-1' },
      }),
      node('security_group:g2', 'security_group', 'sg-eni', {
        properties: { external_ref: 'sg-2' },
      }),
      node('nat_gateway:n1', 'nat_gateway', 'nat-1', {
        properties: { external_ref: 'nat-1', public_ip_addresses: ['5.5.5.5'] },
      }),
      node('network_acl:a1', 'network_acl', 'acl-a', {
        properties: { external_ref: 'acl-1' },
      }),
      node('public_address:p1', 'public_address', '2.2.2.2', {
        status: 'bound',
        properties: { address: '2.2.2.2', address_kind: 'eip' },
      }),
      node('public_address:p2', 'public_address', '3.3.3.3', {
        status: 'bound',
        properties: { address: '3.3.3.3', address_kind: 'wan_ip' },
      }),
      node('public_address:p3', 'public_address', '5.5.5.5', {
        status: 'bound',
        properties: { address: '5.5.5.5', address_kind: 'eip' },
      }),
      node('public_address:p4', 'public_address', '4.4.4.4', {
        status: 'bound',
        properties: { address: '4.4.4.4', address_kind: 'eni_public_ip' },
      }),
    ],
    edges: [
      edge('network_domain:d1', 'network_segment:s1', 'network_domain_assoc'),
      edge('network_domain:d1', 'network_segment:s2', 'network_domain_assoc'),
      edge('host:h1', 'network_segment:s1', 'host_network_assoc'),
      edge('host:h2', 'network_segment:s2', 'host_network_assoc'),
      edge('network_segment:s1', 'network_interface:e1', 'subnet_to_network_interface'),
      edge('network_segment:s2', 'network_interface:e2', 'subnet_to_network_interface'),
      edge('network_interface:e1', 'host:h1', 'network_interface_to_host'),
      edge('network_interface:e2', 'host:h1', 'network_interface_to_host'),
      edge('host:h1', 'security_group:g1', 'security_group_binding'),
      edge('network_interface:e1', 'security_group:g2', 'security_group_binding'),
      edge('public_address:p1', 'network_interface:e1', 'public_address_binding'),
      edge('public_address:p2', 'host:h1', 'public_address_binding'),
      edge('public_address:p3', 'nat_gateway:n1', 'public_address_binding'),
      edge('public_address:p4', 'network_interface:e1', 'public_address_binding'),
      edge('network_segment:s1', 'network_acl:a1', 'network_acl_association'),
      edge('network_domain:d1', 'nat_gateway:n1', 'network_domain_nat_gateway'),
    ],
  }
}

test('V2 拓扑富信息：多网卡主机、统一公网地址、ACL/NAT/安全组聚合', () => {
  const enrichment = buildVpcTopologyEnrichment(vpcTopology())

  const host1 = enrichment.hosts.get('h1')
  assert.ok(host1)
  assert.deepEqual([...host1.eniIds].sort(), ['e1', 'e2'])
  assert.deepEqual([...host1.segmentIds].sort(), ['s1', 's2'])
  assert.equal(host1.ipAddr, '10.0.0.5')

  // 主机卡上的公网地址：主机直绑 + 网卡上的 EIP/网卡公网。
  const kinds = host1.publicAddresses.map((item) => item.kind).sort()
  assert.deepEqual(kinds, ['eip', 'eni_public_ip', 'wan_ip'])
  assert.deepEqual(publicAddressGroups(host1.publicAddresses), [
    { kind: 'eip', addresses: ['2.2.2.2'] },
    { kind: 'wan_ip', addresses: ['3.3.3.3'] },
    { kind: 'eni_public_ip', addresses: ['4.4.4.4'] },
  ])

  // 安全组：主机直绑 + 网卡上绑的。
  assert.deepEqual(hostSecurityGroupIds(host1, enrichment).sort(), ['g1', 'g2'])

  const segment1 = enrichment.segments.get('s1')
  assert.deepEqual(segment1.eniIds, ['e1'])
  assert.deepEqual(segment1.aclIds, ['a1'])
  const segment2 = enrichment.segments.get('s2')
  assert.deepEqual(segment2.eniIds, ['e2'])

  const domain = enrichment.domains.get('d1')
  assert.deepEqual([...domain.hostIds].sort(), ['h1', 'h2'])
  assert.deepEqual([...domain.eniIds].sort(), ['e1', 'e2'])
  assert.deepEqual([...domain.securityGroupIds].sort(), ['g1', 'g2'])
  assert.deepEqual(domain.aclIds, ['a1'])
  assert.deepEqual(domain.natGatewayIds, ['n1'])
  assert.deepEqual(enrichment.natGateways.get('n1').publicIps, ['5.5.5.5'])
  assert.ok(domain.publicAddressIds.includes('p3'), 'NAT 绑的公网地址也属于该 VPC')
})

test('V2 拓扑补齐：主/辅网卡、未关联 ACL 也能进域摘要', () => {
  const graph = vpcTopology()
  const enrichment = buildVpcTopologyEnrichment(graph, {
    networkInterfaces: [
      {
        resource_id: 'e1',
        resource_name: 'ins-1 Primary ENI',
        external_ref: 'eni-1',
        is_primary: true,
        network_segment_id: 's1',
        attached_host_id: 'h1',
        security_group_ids: ['g2'],
        security_group_names: ['sg-eni'],
      },
      {
        resource_id: 'e2',
        resource_name: 'ins-1 Secondary ENI',
        external_ref: 'eni-2',
        is_primary: false,
        network_segment_id: 's2',
        attached_host_id: 'h1',
        security_group_ids: [],
        security_group_names: [],
      },
    ],
    networkAcls: [
      {
        resource_id: 'a2',
        resource_name: 'acl-unassoc',
        external_ref: 'acl-2',
        network_domain_id: 'd1',
        associations: [],
      },
    ],
  })
  assert.equal(enrichment.enis.get('e1').isPrimary, true)
  assert.equal(enrichment.enis.get('e2').isPrimary, false)
  assert.equal(enrichment.enis.get('e1').name, 'ins-1 Primary ENI')
  const domain = enrichment.domains.get('d1')
  assert.deepEqual([...domain.aclIds].sort(), ['a1', 'a2'])
  assert.equal(enrichment.acls.get('a2').name, 'acl-unassoc')
})

test('合并多张 V2 拓扑图：节点 / 边按 id 去重', () => {
  const merged = mergeV2TopologyGraphs([vpcTopology(), vpcTopology()])
  assert.equal(merged.nodes.length, vpcTopology().nodes.length)
  assert.equal(merged.edges.length, vpcTopology().edges.length)
})

test('v2 拓扑 → 画布版式图：三类节点、方向对齐、ENI 反推子网归属', () => {
  const layoutGraph = v2TopologyToLayoutGraph(vpcTopology())
  assert.equal(
    layoutGraph.nodes.filter((item) => item.objectKind === 'NetworkDomain').length,
    1,
  )
  assert.equal(
    layoutGraph.nodes.filter((item) => item.objectKind === 'NetworkSegment').length,
    2,
  )
  assert.equal(layoutGraph.nodes.filter((item) => item.objectKind === 'HostInventory').length, 2)
  assert.equal(layoutGraph.metadata.hostCount, 2)

  const domainEdges = layoutGraph.edges.filter((item) => item.edgeKind === 'network_domain_assoc')
  assert.equal(domainEdges.length, 2)
  for (const item of domainEdges) {
    assert.ok(item.source.startsWith('network_segment:'))
    assert.ok(item.target.startsWith('network_domain:'))
  }

  // h1 有两张网卡、两个子网：从 ENI 反推后两条归属边都在。
  const hostEdges = layoutGraph.edges.filter(
    (item) => item.edgeKind === 'host_network_assoc' && item.source === 'host:h1',
  )
  assert.deepEqual(
    hostEdges.map((item) => item.target).sort(),
    ['network_segment:s1', 'network_segment:s2'],
  )
})

test('v1 主机公网地址兜底：EIP 节点 + publicIps 去重', () => {
  const graph = {
    nodes: [
      {
        id: 'host:h1',
        objectKind: 'HostInventory',
        objectId: 'h1',
        layer: 'resource',
        label: 'host-1',
        properties: { publicIps: ['3.3.3.3', '2.2.2.2'] },
      },
      {
        id: 'eip:1',
        objectKind: 'ElasticIp',
        objectId: '1',
        layer: 'resource',
        label: '2.2.2.2',
        properties: {},
      },
    ],
    edges: [
      {
        id: 'eip-edge',
        edgeKind: 'eip_host_assoc',
        source: 'eip:1',
        target: 'host:h1',
      },
    ],
  }
  assert.deepEqual(v1HostPublicAddresses(graph, 'host:h1'), [
    { kind: 'eip', addresses: ['2.2.2.2'] },
    { kind: 'wan_ip', addresses: ['3.3.3.3'] },
  ])
})

test('互联模型：跨账号 / 同账号对等连接、外部 VPC、云联网挂载与其它附件', () => {
  const graph = {
    nodes: [
      node('network_domain:d-local', 'network_domain', 'vpc-dev', {
        resource_id: 'd-local',
        properties: { cidr: '10.0.0.0/16', external_ref: 'vpc-1' },
      }),
      node('network_domain:d-internal', 'network_domain', 'vpc-ops', {
        resource_id: 'd-internal',
        properties: { cidr: '10.1.0.0/16', external_ref: 'vpc-2' },
      }),
      node('network_domain:external:vpc-peer', 'network_domain', 'vpc-peer', {
        resource_id: null,
        cloud_account: 'tencent:222',
        region: 'gz',
        properties: { external_ref: 'vpc-peer', resolved: false },
      }),
      node('vpc_peering:p1', 'vpc_peering', 'pcx-cross', {
        status: 'ACTIVE',
        properties: {
          external_ref: 'pcx-1',
          peer_account_external_id: '222',
          peer_region: 'gz',
        },
      }),
      node('vpc_peering:p2', 'vpc_peering', 'pcx-same', {
        status: 'ACTIVE',
        properties: { external_ref: 'pcx-2', peer_account_external_id: '111' },
      }),
      node('cloud_network:ccn1', 'cloud_network', 'ccn-a', {
        status: 'AVAILABLE',
        properties: {
          external_ref: 'ccn-1',
          route_mode: 'STAR',
          bandwidth_mode: 'INTER_REGION',
        },
      }),
      node('cloud_network_attachment_target:t1', 'cloud_network_attachment_target', 'dc-1', {
        resource_id: null,
        properties: { instance_type: 'directconnect', instance_external_ref: 'dc-xxx' },
      }),
    ],
    edges: [
      edge('network_domain:d-local', 'vpc_peering:p1', 'vpc_peering_local_domain'),
      // 反向写：验证按节点类型归一。
      edge('network_domain:external:vpc-peer', 'vpc_peering:p1', 'vpc_peering_peer_domain'),
      edge('network_domain:d-local', 'vpc_peering:p2', 'vpc_peering_local_domain'),
      edge('vpc_peering:p2', 'network_domain:d-internal', 'vpc_peering_peer_domain'),
      edge('cloud_network:ccn1', 'network_domain:d-local', 'cloud_network_attachment'),
      edge('cloud_network:ccn1', 'cloud_network_attachment_target:t1', 'cloud_network_attachment'),
    ],
  }

  const model = buildInterconnectTopologyModel(graph)
  assert.equal(model.vpcs.size, 3)
  assert.equal(model.vpcs.get('network_domain:external:vpc-peer').external, true)
  assert.equal(model.vpcs.get('network_domain:d-local').external, false)

  const cross = model.peerings.get('vpc_peering:p1')
  assert.equal(cross.localVpcId, 'network_domain:d-local')
  assert.equal(cross.peerVpcId, 'network_domain:external:vpc-peer')
  assert.equal(cross.crossAccount, true)
  const same = model.peerings.get('vpc_peering:p2')
  assert.equal(same.crossAccount, false)
  assert.equal(same.localVpcId, 'network_domain:d-local')
  assert.equal(same.peerVpcId, 'network_domain:d-internal')

  assert.deepEqual(model.vpcs.get('network_domain:d-local').peeringIds.sort(), [
    'vpc_peering:p1',
    'vpc_peering:p2',
  ])
  const network = model.networks.get('cloud_network:ccn1')
  assert.deepEqual(network.vpcIds, ['network_domain:d-local'])
  assert.equal(network.otherTargets.length, 1)
  assert.deepEqual(model.vpcs.get('network_domain:d-local').networkIds, ['cloud_network:ccn1'])

  const layout = layoutInterconnectTopology(model)
  assert.ok(layout)
  assert.equal(layout.nodes.length, 4) // 3 VPC + 1 云联网
  assert.ok(layout.groups.length >= 2)
  const peeringKinds = layout.edges.map((item) => item.kind).sort()
  assert.deepEqual(peeringKinds, ['ccn', 'peering_cross', 'peering_same'])
  for (const item of layout.edges) {
    assert.match(item.path, /^M /)
    assert.ok(item.path.includes('L '), '正交折线至少有一段直线')
    assert.ok(Number.isFinite(item.labelX) && Number.isFinite(item.labelY))
    // 路由不穿过任何卡片（端点贴在卡片边缘，向内缩 1px 判内部）。
    const numbers = [...item.path.matchAll(/-?\d+(?:\.\d+)?/g)].map((match) => Number(match[0]))
    for (let index = 0; index + 1 < numbers.length; index += 2) {
      const x = numbers[index]
      const y = numbers[index + 1]
      for (const node of layout.nodes) {
        const inside =
          x > node.x + 1 &&
          x < node.x + node.width - 1 &&
          y > node.y + 1 &&
          y < node.y + node.height - 1
        assert.ok(!inside, `边 ${item.id} 穿过了卡片 ${node.id}（${x}, ${y}）`)
      }
    }
  }
  const ccn = layout.nodes.find((item) => item.kind === 'cloud_network')
  const vpc = layout.nodes.find((item) => item.kind === 'vpc')
  assert.ok(ccn && vpc)
  assert.ok(ccn.y < vpc.y, '云联网在顶部车道，VPC 组在下方')
  for (const item of layout.nodes) {
    assert.ok(item.x >= 0 && item.y >= 0)
    assert.ok(item.x + item.width <= layout.width)
    assert.ok(item.y + item.height <= layout.height)
  }
})
