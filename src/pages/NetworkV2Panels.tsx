import type { ReactNode } from 'react'
import type {
  AtlasV2RulesState,
  V2CloudNetwork,
  V2NatGateway,
  V2NetworkAcl,
  V2NetworkInterface,
  V2PublicAddress,
  V2SecurityGroup,
  V2VpcPeering,
} from '../api'
import {
  addressKindLabel,
  bindingSummary,
  peeringIsCrossAccount,
  privateIpText,
  privatePublicIpText,
  resourceStatusTone,
  rulesPartLabel,
  rulesStateLabel,
  rulesStateTone,
  shortAccount,
  targetResourceTypeLabel,
} from '../cloudNetworkView'
import { Badge, Card, Empty, Mono } from '../components/ui'

function LoadingNote({ loading }: { loading: boolean }) {
  return <p className="muted">{loading ? '正在读取…' : '尚未读取'}</p>
}

function StatusBadge({ status }: { status: string | null | undefined }) {
  if (!status) return <span className="muted">—</span>
  return <Badge tone={resourceStatusTone(status)}>{status}</Badge>
}

function RulesStateCell({ state }: { state: AtlasV2RulesState }) {
  const parts = Object.keys(state.parts ?? {})
  return (
    <div title={parts.map(rulesPartLabel).join(' / ')}>
      <Badge tone={rulesStateTone(state.state)}>{rulesStateLabel(state.state)}</Badge>
      {parts.length > 0 ? (
        <div className="muted" style={{ marginTop: 4 }}>
          {parts.map(rulesPartLabel).join(' / ')}
        </div>
      ) : null}
    </div>
  )
}

function RefChips({ items, empty = '—' }: { items: string[]; empty?: string }): ReactNode {
  if (items.length === 0) return <span className="muted">{empty}</span>
  return (
    <div className="chips">
      {items.map((item, index) => (
        <span key={`${index}:${item}`} className="chip">
          {item}
        </span>
      ))}
    </div>
  )
}

/** 网络接口（ENI）：网卡 → 主机 / 子网 / 安全组。 */
export function NetworkInterfacesCard({
  items,
  loading,
}: {
  items: V2NetworkInterface[] | null
  loading: boolean
}) {
  return (
    <Card
      title="弹性网卡"
      subtitle="atlas v2：网卡 → 所属 VPC / 子网 / 主机 / 安全组。"
      aside={items ? <Badge tone="blue">{items.length} 张</Badge> : undefined}
    >
      {items === null ? (
        <LoadingNote loading={loading} />
      ) : items.length === 0 ? (
        <Empty title="还没有采集到弹性网卡" hint="确认 wist-harvest 已采集 NETWORK_INTERFACE。" />
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>网卡</th>
                <th>类型</th>
                <th>所属 VPC / 子网</th>
                <th>关联主机</th>
                <th>私网 IP / 公网</th>
                <th>安全组</th>
                <th>状态</th>
                <th>云侧 id</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => {
                const publicIp = privatePublicIpText(item.private_ips)
                return (
                  <tr key={item.resource_id}>
                    <td>
                      <strong>{item.resource_name}</strong>
                      {item.description ? <div className="muted">{item.description}</div> : null}
                    </td>
                    <td>
                      {item.is_primary === true ? (
                        <Badge tone="green">主网卡</Badge>
                      ) : item.is_primary === false ? (
                        <Badge tone="gray">辅助</Badge>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                    <td>
                      {item.vpc_external_ref ? <Mono>{item.vpc_external_ref}</Mono> : '—'}
                      <div className="muted">
                        {[item.network_segment_name, item.subnet_external_ref]
                          .filter(Boolean)
                          .join(' · ') || '—'}
                      </div>
                    </td>
                    <td>
                      {item.attached_host_name ? (
                        <strong>{item.attached_host_name}</strong>
                      ) : item.attached_instance_external_ref ? (
                        <span className="muted">未归集主机</span>
                      ) : (
                        <span className="muted">未关联</span>
                      )}
                      <div className="muted">
                        <Mono>{item.attached_instance_external_ref ?? '—'}</Mono>
                      </div>
                    </td>
                    <td>
                      <Mono>{privateIpText(item.private_ips)}</Mono>
                      {publicIp !== '—' ? <div className="muted">公网：{publicIp}</div> : null}
                      {item.ipv6_addresses.length > 0 ? (
                        <div className="muted">IPv6：{item.ipv6_addresses.join(' / ')}</div>
                      ) : null}
                    </td>
                    <td>
                      {item.security_group_names?.length ? (
                        <div>{item.security_group_names.join(' / ')}</div>
                      ) : null}
                      {item.security_group_external_refs.length > 0 ? (
                        <div className="muted">
                          {item.security_group_external_refs.join(' / ')}
                        </div>
                      ) : item.security_group_names?.length ? null : (
                        <span className="muted">—</span>
                      )}
                    </td>
                    <td>
                      <StatusBadge status={item.status} />
                    </td>
                    <td>
                      <Mono>{item.src_resource_id}</Mono>
                      {item.mac_address ? (
                        <div className="muted">{item.mac_address}</div>
                      ) : null}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  )
}

/** VPC 对等连接。 */
export function VpcPeeringsCard({
  items,
  loading,
}: {
  items: V2VpcPeering[] | null
  loading: boolean
}) {
  return (
    <Card
      title="VPC 对等连接"
      subtitle="本端 VPC ↔ 对端 VPC；跨账号连接保留双方账号与原始 id。"
      aside={items ? <Badge tone="blue">{items.length} 条</Badge> : undefined}
    >
      {items === null ? (
        <LoadingNote loading={loading} />
      ) : items.length === 0 ? (
        <Empty title="还没有采集到对等连接" hint="确认 wist-harvest 已采集 VPC_PEERING。" />
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>对等连接</th>
                <th>本端 VPC / 账号</th>
                <th>对端 VPC / 账号</th>
                <th>地域</th>
                <th>关联域</th>
                <th>带宽</th>
                <th>状态</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.resource_id}>
                  <td>
                    <strong>{item.resource_name}</strong>
                    {peeringIsCrossAccount(item) ? (
                      <div style={{ marginTop: 4 }}>
                        <Badge tone="amber">跨账号</Badge>
                      </div>
                    ) : null}
                    <div className="muted">
                      <Mono>{item.src_resource_id}</Mono>
                    </div>
                  </td>
                  <td>
                    <Mono>{item.vpc_external_ref ?? '—'}</Mono>
                    <div className="muted" title={item.vpc_account_external_id ?? undefined}>
                      {shortAccount(item.vpc_account_external_id)}
                    </div>
                  </td>
                  <td>
                    <Mono>{item.peer_vpc_external_ref ?? '—'}</Mono>
                    <div className="muted" title={item.peer_account_external_id ?? undefined}>
                      {shortAccount(item.peer_account_external_id)}
                    </div>
                  </td>
                  <td>
                    {item.vpc_region ?? '—'}
                    {item.peer_region ? ` → ${item.peer_region}` : ''}
                  </td>
                  <td>
                    <div className="muted">
                      本端：
                      {item.local_domain_id ? (
                        <Mono title={item.local_domain_id}>{item.local_domain_id.slice(0, 8)}</Mono>
                      ) : (
                        '未归集'
                      )}
                    </div>
                    <div className="muted">
                      对端：
                      {item.peer_domain_id ? (
                        <Mono title={item.peer_domain_id}>{item.peer_domain_id.slice(0, 8)}</Mono>
                      ) : (
                        '未归集'
                      )}
                    </div>
                  </td>
                  <td>
                    {item.bandwidth_mbps === null ? '—' : `${item.bandwidth_mbps} Mbps`}
                  </td>
                  <td>
                    <StatusBadge status={item.status} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  )
}

/** 云联网（CCN / CEN）与挂载。 */
export function CloudNetworksCard({
  items,
  loading,
}: {
  items: V2CloudNetwork[] | null
  loading: boolean
}) {
  return (
    <Card
      title="云联网"
      subtitle="CCN / CEN 及其 VPC 挂载；账号级资源不归属单个地域。"
      aside={items ? <Badge tone="blue">{items.length} 个</Badge> : undefined}
    >
      {items === null ? (
        <LoadingNote loading={loading} />
      ) : items.length === 0 ? (
        <Empty title="还没有采集到云联网" hint="确认 wist-harvest 已采集 CLOUD_NETWORK。" />
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>云联网</th>
                <th>状态</th>
                <th>账号 / 模式</th>
                <th>挂载目标</th>
                <th>规则状态</th>
                <th>云侧 id</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.resource_id}>
                  <td>
                    <strong>{item.resource_name}</strong>
                    {item.description ? <div className="muted">{item.description}</div> : null}
                  </td>
                  <td>
                    <StatusBadge status={item.status} />
                  </td>
                  <td>
                    <div title={item.owner_account_external_id ?? undefined}>
                      {shortAccount(item.owner_account_external_id)}
                    </div>
                    <div className="muted">
                      {[item.route_mode, item.bandwidth_mode].filter(Boolean).join(' / ') ||
                        '—'}
                    </div>
                  </td>
                  <td>
                    {item.attachments.length === 0 ? (
                      <span className="muted">无挂载</span>
                    ) : (
                      <div className="chips">
                        {item.attachments.map((attachment) => (
                          <span
                            key={attachment.attachment_id}
                            className="chip"
                            title={attachment.external_ref}
                          >
                            <strong>
                              {attachment.instance_name ?? attachment.instance_external_ref}
                            </strong>
                            {attachment.instance_region
                              ? ` · ${attachment.instance_region}`
                              : ''}
                            {attachment.status ? ` · ${attachment.status}` : ''}
                            {attachment.target_resource_id ? '' : ' · 未归集'}
                          </span>
                        ))}
                      </div>
                    )}
                  </td>
                  <td>
                    <RulesStateCell state={item.rules_state} />
                  </td>
                  <td>
                    <Mono>{item.src_resource_id}</Mono>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  )
}

/** 安全组与绑定关系。 */
export function SecurityGroupsCard({
  items,
  loading,
}: {
  items: V2SecurityGroup[] | null
  loading: boolean
}) {
  return (
    <Card
      title="安全组"
      subtitle="对象与绑定关系；规则明细按第一梯队范围后置（rules_state 占位）。"
      aside={items ? <Badge tone="blue">{items.length} 个</Badge> : undefined}
    >
      {items === null ? (
        <LoadingNote loading={loading} />
      ) : items.length === 0 ? (
        <Empty title="还没有采集到安全组" hint="确认 wist-harvest 已采集 SECURITY_GROUP。" />
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>安全组</th>
                <th>云侧 id</th>
                <th>地域</th>
                <th>绑定对象</th>
                <th>规则状态</th>
                <th>描述</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => {
                const sample = item.bindings.slice(0, 4).map((binding) => binding.target_external_ref)
                return (
                  <tr key={item.resource_id}>
                    <td>
                      <strong>{item.resource_name}</strong>
                      {item.resource_group_external_ref ? (
                        <div className="muted">资源组 {item.resource_group_external_ref}</div>
                      ) : null}
                    </td>
                    <td>
                      <Mono>{item.src_resource_id}</Mono>
                    </td>
                    <td>{item.region ?? '—'}</td>
                    <td>
                      <div>{bindingSummary(item.bindings)}</div>
                      {item.bindings.length > 0 ? (
                        <div className="muted">
                          {sample.join(' / ')}
                          {item.bindings.length > sample.length
                            ? ` … +${item.bindings.length - sample.length}`
                            : ''}
                        </div>
                      ) : null}
                    </td>
                    <td>
                      <RulesStateCell state={item.rules_state} />
                    </td>
                    <td>{item.description ?? '—'}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  )
}

/** NAT 网关。 */
export function NatGatewaysCard({
  items,
  loading,
}: {
  items: V2NatGateway[] | null
  loading: boolean
}) {
  return (
    <Card
      title="NAT 网关"
      subtitle="公网地址由统一 PublicAddress 模型与会话绑定派生；SNAT / DNAT 规则明细后置。"
      aside={items ? <Badge tone="blue">{items.length} 个</Badge> : undefined}
    >
      {items === null ? (
        <LoadingNote loading={loading} />
      ) : items.length === 0 ? (
        <Empty title="还没有采集到 NAT 网关" hint="确认 wist-harvest 已采集 NAT_GATEWAY。" />
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>NAT 网关</th>
                <th>云侧 id</th>
                <th>所属 VPC</th>
                <th>类型 / 规格</th>
                <th>公网 IP</th>
                <th>规则状态</th>
                <th>状态</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.resource_id}>
                  <td>
                    <strong>{item.resource_name}</strong>
                    {item.description ? <div className="muted">{item.description}</div> : null}
                  </td>
                  <td>
                    <Mono>{item.src_resource_id}</Mono>
                  </td>
                  <td>
                    <Mono>{item.vpc_external_ref ?? '—'}</Mono>
                  </td>
                  <td>
                    {[item.nat_type, item.spec].filter(Boolean).join(' / ') || '—'}
                    {item.bandwidth_mbps === null ? null : (
                      <div className="muted">{item.bandwidth_mbps} Mbps</div>
                    )}
                  </td>
                  <td>
                    <RefChips items={item.public_ip_addresses} />
                  </td>
                  <td>
                    <RulesStateCell state={item.rules_state} />
                  </td>
                  <td>
                    <StatusBadge status={item.status} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  )
}

/** 网络 ACL 与子网关联。 */
export function NetworkAclsCard({
  items,
  loading,
}: {
  items: V2NetworkAcl[] | null
  loading: boolean
}) {
  return (
    <Card
      title="网络 ACL"
      subtitle="只展示 ACL 与子网关联；入站 / 出站规则明细后置。"
      aside={items ? <Badge tone="blue">{items.length} 个</Badge> : undefined}
    >
      {items === null ? (
        <LoadingNote loading={loading} />
      ) : items.length === 0 ? (
        <Empty title="还没有采集到网络 ACL" hint="确认 wist-harvest 已采集 NETWORK_ACL。" />
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>网络 ACL</th>
                <th>云侧 id</th>
                <th>所属 VPC</th>
                <th>关联子网</th>
                <th>规则状态</th>
                <th>描述</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.resource_id}>
                  <td>
                    <strong>{item.resource_name}</strong>
                  </td>
                  <td>
                    <Mono>{item.src_resource_id}</Mono>
                  </td>
                  <td>
                    <Mono>{item.vpc_external_ref ?? '—'}</Mono>
                  </td>
                  <td>
                    {item.associations.length > 0 ? (
                      <div>
                        {item.associations.map((association) => (
                          <div key={association.association_id}>
                            {association.segment ? (
                              <>
                                {association.segment.name}
                                {association.segment.external_ref ? (
                                  <span className="muted">
                                    {' '}
                                    · {association.segment.external_ref}
                                  </span>
                                ) : null}
                              </>
                            ) : (
                              <Mono>{association.network_segment_id}</Mono>
                            )}
                          </div>
                        ))}
                      </div>
                    ) : item.reported_subnet_external_refs.length > 0 ? (
                      <RefChips items={item.reported_subnet_external_refs} />
                    ) : (
                      <span className="muted">未关联子网</span>
                    )}
                  </td>
                  <td>
                    <RulesStateCell state={item.rules_state} />
                  </td>
                  <td>{item.description ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  )
}

/** 统一公网地址与绑定目标（EIP / WanIP → host / ENI / NAT）。 */
export function PublicAddressesCard({
  items,
  loading,
}: {
  items: V2PublicAddress[] | null
  loading: boolean
}) {
  return (
    <Card
      title="公网地址绑定"
      subtitle="atlas v2 统一地址模型：EIP / WanIP / ENI / NAT 绑定关系与私网地址。"
      aside={items ? <Badge tone="blue">{items.length} 个</Badge> : undefined}
    >
      {items === null ? (
        <LoadingNote loading={loading} />
      ) : items.length === 0 ? (
        <Empty
          title="还没有公网地址"
          hint="确认 wist-harvest 已采集 EIP 或主机公网地址。"
        />
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>地址</th>
                <th>类型</th>
                <th>状态</th>
                <th>绑定目标</th>
                <th>目标私网地址</th>
                <th>账号 / 地域</th>
                <th>云侧 id</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.resource_id}>
                  <td>
                    <Mono>{item.address}</Mono>
                    {item.provider ? <div className="muted">{item.provider}</div> : null}
                  </td>
                  <td>{addressKindLabel(item.address_kind)}</td>
                  <td>
                    <StatusBadge status={item.status} />
                  </td>
                  <td>
                    {item.binding ? (
                      <>
                        <div>{targetResourceTypeLabel(item.binding.target_resource_type)}</div>
                        <div className="muted">
                          <Mono>{item.binding.target_external_ref}</Mono>
                        </div>
                      </>
                    ) : (
                      <span className="muted">未绑定</span>
                    )}
                  </td>
                  <td>
                    {item.binding?.target_private_address ? (
                      <Mono>{item.binding.target_private_address}</Mono>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                  <td>
                    <div title={item.cloud_account ?? undefined}>
                      {shortAccount(item.cloud_account)}
                    </div>
                    <div className="muted">{item.region ?? '—'}</div>
                  </td>
                  <td>
                    <Mono>{item.src_resource_id}</Mono>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  )
}
