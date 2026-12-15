import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { HostProcessTopologyGraph } from '@dayu-sec/wist-atlas-graph'
// 只引 VPC 图这一支：`/ui` 桶入口会带上 cytoscape，把拓扑页的懒加载拆坏。
import NetworkDomainDiagram from '@dayu-sec/wist-atlas-graph/network-domain'
import '@dayu-sec/wist-atlas-graph/styles.css'
import {
  ApiError,
  NETWORK_LAYERS,
  getAtlasHosts,
  getNetworkDomains,
  getNetworkDomainTopology,
  getPublicIps,
  normalizeNetworkLayer,
  type AtlasHostItem,
  type PublicIpItem,
  type NetworkDomainItem,
  type NetworkLayer,
  type NetworkSegmentItem,
} from '../api'
import { useAppTheme } from '../theme'
import { formatRelativeTime } from '../format'
import {
  allViewDomains,
  compareDomains,
  domainHosts,
  isUsedDomain,
  mergeDomainGraphs,
  offGraphPublicIps,
} from '../netTopologyGraph'
import {
  Badge,
  Block,
  Card,
  Empty,
  ErrorBanner,
  Mono,
  PageShell,
  type BadgeTone,
} from '../components/ui'

const REFRESH_MS = 60_000

function errorText(err: unknown): string {
  return err instanceof ApiError ? `${err.message}（${err.code}）` : String(err)
}

const CHARGE_TYPES: Record<string, string> = {
  TRAFFIC_POSTPAID_BY_HOUR: '按流量',
  BANDWIDTH_POSTPAID_BY_HOUR: '按带宽',
  BANDWIDTH_PREPAID: '带宽包年包月',
  BANDWIDTH_PACKAGE: '共享带宽包',
}

const TARGET_KINDS: Record<string, string> = {
  host: '主机',
  cvm: '主机',
  nat_gateway: 'NAT 网关',
  load_balancer: '负载均衡',
  clb: '负载均衡',
  unknown: '未知目标',
}

/**
 * 只有 `unbound` 算闲置。
 *
 * `unknown`（云侧状态没归一出来）不算 —— 闲置是要花钱的结论，猜错会让人去删一个
 * 还在用的地址。列表里仍显示它，只是不给黄标。
 */
function isIdle(ip: PublicIpItem): boolean {
  return ip.status === 'unbound'
}

function statusTone(ip: PublicIpItem): BadgeTone {
  if (isIdle(ip)) return 'amber'
  if (ip.status === 'bound') return 'green'
  return 'gray'
}

function addressTypeLabel(ip: PublicIpItem): string {
  switch (ip.addressType) {
    case 'eip':
      return '弹性公网 IP'
    case 'wan_ip':
      return '普通公网 IP'
    default:
      return '—'
  }
}

function statusLabel(ip: PublicIpItem): string {
  switch (ip.status) {
    case 'bound':
      return '已绑定'
    case 'unbound':
      return '闲置'
    default:
      return '状态未知'
  }
}

function targetKindLabel(ip: PublicIpItem): string | null {
  if (!ip.boundTargetKind) return null
  return TARGET_KINDS[ip.boundTargetKind] ?? ip.boundTargetKind
}

function bindingText(ip: PublicIpItem): string {
  const kind = targetKindLabel(ip)
  const target = ip.boundExternalTargetRef
  if (!kind && !target) return '未绑定'
  return [kind, target].filter(Boolean).join(' · ')
}

/**
 * 图外公网入口：VPC 图画的是「VPC → 子网 → 主机入口」，绑定在 NAT 网关 / 负载均衡
 * 或尚未绑定的地址没有可落脚的 VPC 归属（NAT 网关本身还没被 atlas 采集），列在图下方
 * 让总数能和「公网 IP」台账对上。
 */
function OffGraphPublicIps({
  ips,
  onOpenIps,
}: {
  ips: PublicIpItem[]
  onOpenIps: () => void
}) {
  const groups = offGraphPublicIps(ips)
  if (groups.length === 0) return null
  const total = groups.reduce((sum, group) => sum + group.ips.length, 0)
  return (
    <div className="off-graph-ips">
      <div className="off-graph-ips__head">
        <span className="off-graph-ips__title">图外公网入口：{total} 个</span>
        <span className="muted">
          绑定在 NAT 网关 / 负载均衡或尚未绑定的地址无法归属到具体 VPC，未画进图内
        </span>
        <button type="button" className="button button--ghost button--sm" onClick={onOpenIps}>
          查看公网 IP 台账
        </button>
      </div>
      {groups.map((group) => (
        <div key={group.key} className="off-graph-ips__group">
          <span className="off-graph-ips__kind">
            {group.label} · {group.ips.length}
          </span>
          <span className="off-graph-ips__items">
            {group.ips.map((ip) => (
              <span key={ip.id} className="off-graph-ips__item" title={bindingText(ip)}>
                <span className="mono">{ip.address}</span>
                {' → '}
                {ip.boundExternalTargetRef ?? bindingText(ip)}
              </span>
            ))}
          </span>
        </div>
      ))}
    </div>
  )
}

function accountShort(account: string | null): string {
  if (!account) return '—'
  const at = account.lastIndexOf(':')
  return at >= 0 ? account.slice(at + 1) : account
}

/**
 * CIDR 一共多少个地址（IPv4）。
 *
 * 只做量级判断用（「/16 有 6 万多个地址，只用了 3 个子网」这类），所以不扣网络地址
 * 和广播地址 —— 那是地址规划的问题，不是这张页要回答的。
 */
function cidrAddresses(cidr: string | null): number | null {
  if (!cidr) return null
  const slash = cidr.lastIndexOf('/')
  if (slash < 0) return null
  const prefix = Number(cidr.slice(slash + 1))
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) return null
  return 2 ** (32 - prefix)
}

function formatAddresses(count: number | null): string {
  if (count === null) return '—'
  if (count >= 1024) return `${Math.round(count / 1024)}K`
  return String(count)
}

/** 这个 VPC 有没有「东西」：主机或非空子网任一存在。 */

/** 排序：有主机的在前（主机多的更靠前），其次子网多的，最后才是名字。 */

/**
 * 云采集 vs 端侧发现。
 *
 * 只认 `cloudAccount` / `externalRef`：云账号采集的行一定有云侧 id（VpcId/SubnetId），
 * 端侧发现的行两者都为空。`cloudInstanceId` 端侧也会带，**不能**当判据。
 */
function provenanceOf(item: {
  cloudAccount: string | null
  externalRef: string | null
}): 'cloud' | 'edge' {
  return item.cloudAccount || item.externalRef ? 'cloud' : 'edge'
}

/** 全视角在下拉里的哨兵值：不是真的 domain id。 */
const ALL_VPC_KEY = '__all__'

/** 一组 ISO 时间里的最大值；全空返回 null（不拿当前时间硬编）。 */
function latestAt(values: (string | null | undefined)[]): string | null {
  let latest: string | null = null
  let latestMs = -Infinity
  for (const value of values) {
    if (!value) continue
    const ms = new Date(value).getTime()
    if (!Number.isFinite(ms) || ms <= latestMs) continue
    latestMs = ms
    latest = value
  }
  return latest
}

type SegmentEntry = { segment: NetworkSegmentItem; domainName: string }

/** 子网排序：空的在前（占着 CIDR 没人用才是要处理的），同一档里用得多的在前。 */
function sortSegments(entries: SegmentEntry[]): SegmentEntry[] {
  return [...entries].sort((a, b) => {
    const byEmpty = Number(b.segment.hostCount === 0) - Number(a.segment.hostCount === 0)
    if (byEmpty !== 0) return byEmpty
    const byHosts = b.segment.hostCount - a.segment.hostCount
    if (byHosts !== 0) return byHosts
    return (a.segment.cidr ?? '').localeCompare(b.segment.cidr ?? '')
  })
}

/** 一行数据的来源徽标。 */
function ProvenanceBadge({
  item,
}: {
  item: { cloudAccount: string | null; externalRef: string | null }
}) {
  const cloud = provenanceOf(item) === 'cloud'
  return <Badge tone={cloud ? 'green' : 'gray'}>{cloud ? '云采集' : '端侧发现'}</Badge>
}

type NetworkSection = 'vpc' | 'topology' | 'subnets' | 'ips' | 'idle'

const SECTIONS: { id: NetworkSection; label: string }[] = [
  { id: 'vpc', label: 'VPC' },
  { id: 'topology', label: '拓扑' },
  { id: 'subnets', label: '子网' },
  { id: 'ips', label: '公网 IP' },
  { id: 'idle', label: '闲置地址' },
]

function normalizeSection(raw: string | undefined): NetworkSection {
  const hit = SECTIONS.find((item) => item.id === raw)
  return hit ? hit.id : 'vpc'
}

/**
 * 网络资产：VPC / 子网 / 公网 IP / 闲置地址，四个 tab 各看一类。
 *
 * 为什么单独一页而不是塞进「资产拓扑」：画布只能画「被主机用到的网段」，而
 * **地址空间的边界**（VPC 的 CIDR、空子网）和**暴露面**（公网 IP 绑在哪）是
 * 列表才能回答的问题 —— 画布上再加一层节点只会把主机挤小。
 *
 * 为什么是 tab 而不是四张统计卡：这四类不是同一张表的四种计数，列义各不相同
 * （VPC 看地址规划、子网看填得多满、公网 IP 看绑给谁、闲置地址看有没有白付钱）。
 * 统计卡只能说「有 20 个子网」，tab 才能顺手把「哪几个是空的」摊开。
 *
 * tab 走路由（`#/network/subnets`）：刷新 / 分享都能回到同一屏，和「接口可用性」一致。
 */
export function NetworkPage({
  section,
  layer: layerParam,
  onSection,
  onLayer,
  onOpenTopology,
}: {
  /** 当前 tab 来自路由的路径段（`#/network/<section>`）。 */
  section?: string
  /** 看哪一层网络（路由 `?layer=`）：物理 / 容器桥 / VPN overlay。 */
  layer?: string
  onSection: (section: NetworkSection) => void
  onLayer: (layer: NetworkLayer) => void
  onOpenTopology: (target: { networkId?: string; hostId?: string }) => void
}) {
  const theme = useAppTheme()
  const [domains, setDomains] = useState<NetworkDomainItem[] | null>(null)
  // 当前 `domains` 是**哪一层**拉回来的。换层后列表还没回来时，这个值仍是旧层，
  // 用它拦住「旧列表 + 新层」的重画（否则云 VPC 在新层下全是空壳）。
  const [domainsLayer, setDomainsLayer] = useState<NetworkLayer>(normalizeNetworkLayer(layerParam))
  // `load` 的序号：快速连续切层时，先发的请求可能后回；只让最新一次写列表。
  const loadSeqRef = useRef(0)
  const [ips, setIps] = useState<PublicIpItem[] | null>(null)
  const [hosts, setHosts] = useState<AtlasHostItem[] | null>(null)
  // 层是**路由状态**：刷新 / 分享都能回到同一层。
  const layer = normalizeNetworkLayer(layerParam)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  // VPC 网络/设备图：一次只展开一个 VPC，避免多张大图同时挂载。
  const [graphDomain, setGraphDomain] = useState<NetworkDomainItem | null>(null)
  // 全视角：把多个真实 VPC 合成一张图（`graphDomain` 此时为空）。
  const [graphAll, setGraphAll] = useState(false)
  const [graph, setGraph] = useState<HostProcessTopologyGraph | null>(null)
  const [graphLoading, setGraphLoading] = useState(false)
  const [graphError, setGraphError] = useState<string | null>(null)
  // 图内选中态：单击高亮、双击进入（否则卡片点了没有任何反馈）。
  const [graphSelectedNodeId, setGraphSelectedNodeId] = useState<string | null>(null)
  // 快速连点两个 VPC 时，先发的请求可能后回；只认最后一次点击。
  const graphRequestRef = useRef<string | null>(null)

  const selectDomain = useCallback(
    (domain: NetworkDomainItem) => {
      graphRequestRef.current = domain.id
      setGraphAll(false)
      setGraphDomain(domain)
      setGraph(null)
      setGraphError(null)
      setGraphSelectedNodeId(null)
      setGraphLoading(true)
      void getNetworkDomainTopology(domain.id, layer)
        .then((value) => {
          if (graphRequestRef.current === domain.id) setGraph(value)
        })
        .catch((err) => {
          if (graphRequestRef.current === domain.id) setGraphError(errorText(err))
        })
        .finally(() => {
          if (graphRequestRef.current === domain.id) setGraphLoading(false)
        })
    },
    [layer],
  )

  // 刷新列表时把当前图也刷新（不先清空，避免闪一下）。
  const refreshGraph = useCallback(() => {
    // 列表还停在上一层：此时取图只会得到「新层下全是空壳」的结果，
    // 真正的重画交给换层那一步（等这一层的列表到齐）。
    if (domainsLayer !== layer) return
    if (graphAll) {
      graphRequestRef.current = ALL_VPC_KEY
      void Promise.all(
        allViewDomains(domains ?? []).map((domain) =>
          getNetworkDomainTopology(domain.id, layer),
        ),
      )
        .then((values) => {
          if (graphRequestRef.current === ALL_VPC_KEY) {
            setGraph(mergeDomainGraphs(values))
            setGraphError(null)
          }
        })
        .catch((err) => {
          if (graphRequestRef.current === ALL_VPC_KEY) setGraphError(errorText(err))
        })
      return
    }
    const domain = graphDomain
    if (!domain) return
    graphRequestRef.current = domain.id
    void getNetworkDomainTopology(domain.id, layer)
      .then((value) => {
        if (graphRequestRef.current === domain.id) {
          setGraph(value)
          setGraphError(null)
        }
      })
      .catch((err) => {
        if (graphRequestRef.current === domain.id) setGraphError(errorText(err))
      })
  }, [domains, domainsLayer, graphAll, graphDomain, layer])

  // 全视角：每个真实 VPC 各取一张图，再合成一张（各域的子网 / 主机互不重叠）。
  const selectAll = useCallback((list: NetworkDomainItem[]) => {
    const targets = allViewDomains(list)
    graphRequestRef.current = ALL_VPC_KEY
    setGraphAll(true)
    setGraphDomain(null)
    setGraph(null)
    setGraphError(null)
    setGraphSelectedNodeId(null)
    if (targets.length === 0) {
      setGraphLoading(false)
      return
    }
    setGraphLoading(true)
    void Promise.all(targets.map((domain) => getNetworkDomainTopology(domain.id, layer)))
      .then((values) => {
        if (graphRequestRef.current === ALL_VPC_KEY) setGraph(mergeDomainGraphs(values))
      })
      .catch((err) => {
        if (graphRequestRef.current === ALL_VPC_KEY) setGraphError(errorText(err))
      })
      .finally(() => {
        if (graphRequestRef.current === ALL_VPC_KEY) setGraphLoading(false)
      })
  }, [layer])

  // VPC 表的「拓扑」按钮：选中该 VPC 并切到独立拓扑 tab。
  const openTopology = useCallback(
    (domain: NetworkDomainItem) => {
      selectDomain(domain)
      onSection('topology')
    },
    [selectDomain, onSection],
  )

  const load = useCallback(async () => {
    const requested = layer
    const seq = ++loadSeqRef.current
    setLoading(true)
    try {
      // 三个接口互不依赖：一个失败不该把另外两个也清空。
      const [domainResult, ipResult, hostResult] = await Promise.allSettled([
        getNetworkDomains(layer),
        getPublicIps(),
        getAtlasHosts(),
      ])
      const latest = seq === loadSeqRef.current
      const failures: string[] = []
      if (domainResult.status === 'fulfilled') {
        if (latest) {
          setDomains(domainResult.value)
          setDomainsLayer(requested)
        }
      } else failures.push(`网络：${errorText(domainResult.reason)}`)
      if (ipResult.status === 'fulfilled') setIps(ipResult.value)
      else failures.push(`公网 IP：${errorText(ipResult.reason)}`)
      if (hostResult.status === 'fulfilled') setHosts(hostResult.value)
      else failures.push(`主机：${errorText(hostResult.reason)}`)
      if (latest) setError(failures.length > 0 ? failures.join('；') : null)
    } finally {
      if (seq === loadSeqRef.current) setLoading(false)
    }
  }, [layer])

  useEffect(() => {
    void load()
    const timer = window.setInterval(() => void load(), REFRESH_MS)
    return () => window.clearInterval(timer)
  }, [load])

  const model = useMemo(() => {
    const sorted = [...(domains ?? [])].sort(compareDomains)
    // 云侧 VPC 与兜底域分开：没有云数据时 atlas 会造一个 name=default 的兜底域，
    // 把所有端侧发现的地址段挂在下面 —— 它不是 VPC，不能计入 VPC 的统计。
    const cloudDomains = sorted.filter((domain) => provenanceOf(domain) === 'cloud')
    const edgeDomains = sorted.filter((domain) => provenanceOf(domain) === 'edge')
    const cloudUsed = cloudDomains.filter(isUsedDomain)
    const cloudUnused = cloudDomains.filter((domain) => !isUsedDomain(domain))

    const allSegments: SegmentEntry[] = sorted.flatMap((domain) =>
      domain.segments.map((segment) => ({ segment, domainName: domain.name })),
    )
    const cloudSegments = allSegments.filter(
      ({ segment }) => provenanceOf(segment) === 'cloud',
    )
    const observedSegments = allSegments.filter(
      ({ segment }) => provenanceOf(segment) === 'edge',
    )

    const accounts = [
      ...new Set(cloudDomains.map((domain) => domain.cloudAccount).filter(Boolean)),
    ]

    const cloudHosts = (hosts ?? []).filter((host) => Boolean(host.cloudAccount))
    const edgeHosts = (hosts ?? []).filter((host) => !host.cloudAccount)

    const bindingKinds = new Map<string, number>()
    for (const ip of ips ?? []) {
      const key = ip.boundTargetKind ?? 'none'
      bindingKinds.set(key, (bindingKinds.get(key) ?? 0) + 1)
    }

    return {
      cloudDomains,
      edgeDomains,
      cloudUsed,
      cloudUnused,
      cloudSegments: sortSegments(cloudSegments),
      observedSegments: sortSegments(observedSegments),
      accounts,
      cloudHosts,
      edgeHosts,
      // 云侧没有主机 / EIP 时就没有「最后一次观测」可说 —— 不拿当前时间硬编。
      lastCloudAt: latestAt([
        ...cloudHosts.map((host) => host.lastInventoryAt),
        ...(ips ?? []).map((ip) => ip.lastInventoryAt),
      ]),
      lastEdgeAt: latestAt(edgeHosts.map((host) => host.lastInventoryAt)),
      bindingKinds,
      idleCount: (ips ?? []).filter(isIdle).length,
      cloudHostTotal: cloudHosts.length,
      cloudEmpty:
        cloudDomains.length === 0 &&
        cloudSegments.length === 0 &&
        cloudHosts.length === 0 &&
        (ips ?? []).length === 0,
    }
  }, [domains, ips, hosts])

  const boundByHost = model.bindingKinds.get('host') ?? 0
  const boundByNat = model.bindingKinds.get('nat_gateway') ?? 0
  const active = normalizeSection(section)
  // 闲置是「只有云侧明确说未绑定」的那批；状态未知的留在公网 IP 里，不在这里报账。
  const idleIps = (ips ?? []).filter(isIdle)

  // 全视角的取数范围：下拉里的说明与请求都用这一份。
  const allTargets = useMemo(() => allViewDomains(domains ?? []), [domains])

  // 直接进「拓扑」tab（刷新 / 分享）时默认选第一个有域。
  // 优先有主机的云 VPC；容器桥 / overlay 层通常只有端侧兜底域有数据，
  // 不优先取它就会停在 vpc-dev 这种 0 子网的云 VPC 上。
  useEffect(() => {
    if (active !== 'topology' || graphAll || graphDomain) return
    const firstUsedEdge = model.edgeDomains.find(isUsedDomain)
    const first =
      model.cloudUsed[0] ?? firstUsedEdge ?? model.cloudDomains[0] ?? model.edgeDomains[0]
    if (first) selectDomain(first)
  }, [active, graphAll, graphDomain, model, selectDomain])

  // 拓扑 tab 驻留时，图跟页面一起 60s 刷新一次（不闪、不清空）。
  useEffect(() => {
    if (active !== 'topology' || (!graphDomain && !graphAll)) return
    const timer = window.setInterval(refreshGraph, REFRESH_MS)
    return () => window.clearInterval(timer)
  }, [active, graphAll, graphDomain, refreshGraph])

  // 换层：**等这一层的列表到齐**再重画当前视图。
  //
  // 不能在这里直接 `refreshGraph()`：它闭包里的 `domains` 还是上一层（物理层）的，
  // 而每个域都要按**新层**去取图 —— 云 VPC 在新层下全是空壳，合出来就是
  // 「域还在、主机全没了」，端侧真正有数据的兜底域反而没被取。
  // 所以只记下「换了层」，等 `load` 把新列表写进 state 后再按新列表重选。
  const viewLayerRef = useRef(layer)
  const pendingLayerRef = useRef<NetworkLayer | null>(null)
  useEffect(() => {
    if (viewLayerRef.current === layer) return
    viewLayerRef.current = layer
    pendingLayerRef.current = layer
  }, [layer])

  useEffect(() => {
    if (pendingLayerRef.current !== layer || domainsLayer !== layer || domains === null) return
    // 在别的 tab 换的层：等切到拓扑页再重画，待办不能提前清掉。
    if (active !== 'topology') return
    pendingLayerRef.current = null
    // 还没选过域时交给上面「默认选第一个有主机的域」的 effect，避免两边各取一次。
    if (!graphAll && !graphDomain) return
    if (graphAll) {
      // 可画的域集合会随层变化（物理层是几个 VPC，容器桥层只剩兜底域），
      // 必须用新列表重新合图，而不是沿用旧的域集合。
      selectAll(domains)
      return
    }
    // 当前域在新层下还有内容就留在它上面，否则落到第一个有内容的域，别停在空画布。
    const current = graphDomain ? domains.find((domain) => domain.id === graphDomain.id) : null
    if (current && isUsedDomain(current)) {
      selectDomain(current)
      return
    }
    const fallback = allViewDomains(domains)[0]
    if (fallback) {
      selectDomain(fallback)
      return
    }
    // 整层都没内容：留在当前域上重取一次，让「这一层没有可画的设备」说话，
    // 而不是继续显示上一层那张图。
    if (current) selectDomain(current)
  }, [active, domains, domainsLayer, graphAll, graphDomain, layer, selectAll, selectDomain])

  // tab 的副标题兼一眼摘要：原来四张统计卡上的数字挪到这里，跟着 tab 一起出现。
  const hints: Record<NetworkSection, string> = {
    vpc: domains
      ? `${model.cloudDomains.length} 个云 VPC · ${model.cloudUsed.length} 有主机 / ${model.cloudUnused.length} 空壳${model.edgeDomains.length > 0 ? ` · 兜底域 ${model.edgeDomains.length}` : ''}`
      : '按主机数排序 · 空 VPC 折叠',
    subnets: domains
      ? `云子网 ${model.cloudSegments.length}（${model.cloudSegments.filter(({ segment }) => segment.hostCount === 0).length} 空） · ${model.cloudHostTotal} 台机 · 观测网段 ${model.observedSegments.length}`
      : '空子网占着 CIDR 却没人用',
    ips: ips
      ? `${ips.length} 个 · ${boundByHost} 台主机入口 / ${boundByNat} 个 NAT`
      : '绑在主机上的就是对外入口',
    idle: ips
      ? model.idleCount === 0
        ? '0 个 · 没有白付的地址'
        : `${model.idleCount} 个 · 每小时都在计费`
      : '未绑定的地址按小时计费',
    topology: graphAll
      ? `全视角 · ${allTargets.length} 个域${graph?.metadata?.hostCount ? ` / ${graph.metadata.hostCount} 台主机` : ''}`
      : graphDomain
        ? `${graphDomain.name} · ${graphDomain.cidr ?? '—'}`
        : 'VPC → 子网 → 主机 → 公网 IP',
  }

  const accounts =
    model.accounts.length > 0 ? (
      <span className="muted">账号 {model.accounts.map(accountShort).join(' / ')}</span>
    ) : undefined

  // 「云端到底有没有数据、harvest 还在不在跑」：用云账号的行（主机 / EIP）的最近观测时间回答。
  // 没有云主机也没有云 EIP 时，明确写「未入库」，而不是显示一个看起来正常的「—」。
  // 这组数字原来是一个独立的「数据来源」条，现在并进标题下的一行摘要：省一整行高度，
  // 计数细节在各自 tab 的副标题里已经有了，这里只留「来源 + 规模 + 新鲜度」。
  const cloudSource = model.cloudEmpty
    ? '暂无云资产（wist-harvest 未写入 atlas）'
    : `${model.cloudDomains.length} VPC · ${model.cloudSegments.length} 子网 · ${model.cloudHosts.length} 云主机 · ${formatRelativeTime(model.lastCloudAt)}`
  const edgeSource = `${model.edgeHosts.length} 台 · ${formatRelativeTime(model.lastEdgeAt)}`

  return (
    <PageShell
      title="网络资产"
      summary={
        <>
          <span className="page-summary__key">云采集</span> {cloudSource}
          <span className="page-summary__sep" aria-hidden="true">
            ｜
          </span>
          <span className="page-summary__key">端侧发现</span> {edgeSource}
        </>
      }
      actions={
        <button
          type="button"
          className="button button--ghost button--sm"
          onClick={() => {
            void load()
            refreshGraph()
          }}
          disabled={loading}
        >
          {loading ? '同步中…' : '刷新'}
        </button>
      }
    >
      {error ? <ErrorBanner>{error}</ErrorBanner> : null}

      <Block wide>
        <div className="stack">
          <div className="tabs-row">
            <div className="tabs" role="tablist" aria-label="网络资产视图">
              {SECTIONS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={active === item.id}
                  className={`tabs__item${active === item.id ? ' tabs__item--active' : ''}`}
                  onClick={() => onSection(item.id)}
                >
                  <span className="tabs__label">{item.label}</span>
                  <span className="tabs__hint">{hints[item.id]}</span>
                </button>
              ))}
            </div>
            {/* 层是看画布的前置选择：贴在 tab 行右侧，切 tab / 看画布时都在视线里。
                原来放在页头 actions 里，窄窗口下标题行纵向排列，容易被挤到视线之外。 */}
            <label
              className="tabs-row__layer"
              title={
                NETWORK_LAYERS.find((item) => item.id === layer)?.hint ?? '网络观测的层级'
              }
            >
              <span className="tabs-row__layer-label">网络层</span>
              <select
                aria-label="网络层"
                value={layer}
                onChange={(event) => onLayer(event.target.value as NetworkLayer)}
              >
                {NETWORK_LAYERS.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div
            className="stack"
            role="tabpanel"
            aria-label={SECTIONS.find((item) => item.id === active)?.label}
          >
            {active === 'vpc' ? (
              <Card
                title="VPC"
                subtitle={
                  model.cloudDomains.length > 0
                    ? `按主机数排序；空 VPC 折叠在最后。端侧发现的兜底域不计入 VPC 统计，单独列在下面。`
                    : '地址规划的顶格：每个 VPC 一段 CIDR。没有云侧 VPC 时，端侧发现的网段会挂在兜底域下。'
                }
                aside={accounts}
              >
                {domains === null ? (
                  <p className="muted">{loading ? '正在读取…' : '尚未读取'}</p>
                ) : (
                  <>
                    {model.cloudDomains.length === 0 ? (
                      <Empty
                        title="还没有采集到云侧 VPC"
                        hint="云账号资产由 wist-harvest 采集后写入 atlas。下面「端侧发现」是主机网卡上看到的地址段，不是云侧 VPC。"
                      />
                    ) : (
                      <>
                        <div className="table-wrap">
                          <table className="table">
                            <thead>
                              <tr>
                                <th>VPC</th>
                                <th>来源</th>
                                <th>CIDR</th>
                                <th>地址数</th>
                                <th>子网</th>
                                <th>主机</th>
                                <th>云侧 id</th>
                                <th />
                              </tr>
                            </thead>
                            <tbody>
                              {model.cloudUsed.map((domain) => (
                                <DomainRow
                                  key={domain.id}
                                  domain={domain}
                                  graphActive={graphDomain?.id === domain.id}
                                  onOpenGraph={openTopology}
                                />
                              ))}
                            </tbody>
                          </table>
                        </div>

                        {model.cloudUnused.length > 0 ? (
                          <details className="details" style={{ marginTop: 12 }}>
                            <summary className="details__summary">
                              还有 {model.cloudUnused.length} 个空 VPC（
                              {model.cloudUnused.reduce(
                                (sum, domain) => sum + domain.segments.length,
                                0,
                              )}{' '}
                              个子网，全部没有主机）
                            </summary>
                            <div className="details__body">
                              <table className="table">
                                <tbody>
                                  {model.cloudUnused.map((domain) => (
                                    <DomainRow
                                      key={domain.id}
                                      domain={domain}
                                      graphActive={graphDomain?.id === domain.id}
                                      onOpenGraph={openTopology}
                                    />
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          </details>
                        ) : null}
                      </>
                    )}

                    {model.edgeDomains.length > 0 ? (
                      <details className="details" style={{ marginTop: 12 }}>
                        <summary className="details__summary">
                          端侧发现：{model.edgeDomains.length} 个兜底域 /{' '}
                          {model.observedSegments.length} 个观测网段（不是云侧 VPC）
                        </summary>
                        <div className="details__body">
                          <p className="muted">
                            这些段来自 agentd 在主机网卡上看到的地址。没有云侧 VPC 时 atlas 会把它们挂在一个名为{' '}
                            <Mono>default</Mono> 的兜底域下 —— 它不是 VPC，也不计入上面的统计。
                          </p>
                          <div className="table-wrap">
                            <table className="table">
                              <tbody>
                                {model.edgeDomains.map((domain) => (
                                  <DomainRow
                                    key={domain.id}
                                    domain={domain}
                                    graphActive={graphDomain?.id === domain.id}
                                    onOpenGraph={openTopology}
                                  />
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      </details>
                    ) : null}
                  </>
                )}

              </Card>
            ) : null}

            {active === 'topology' ? (
              <Card
                title="VPC 拓扑"
                aside={
                  <select
                    value={graphAll ? ALL_VPC_KEY : (graphDomain?.id ?? '')}
                    onChange={(event) => {
                      if (event.target.value === ALL_VPC_KEY) {
                        selectAll(domains ?? [])
                        return
                      }
                      const next = [...model.cloudDomains, ...model.edgeDomains].find(
                        (domain) => domain.id === event.target.value,
                      )
                      if (next) selectDomain(next)
                    }}
                    aria-label="选择 VPC"
                  >
                    <option value={ALL_VPC_KEY}>全视角 · {allTargets.length} 个域</option>
                    <option value="" disabled>
                      选择 VPC
                    </option>
                    {model.cloudDomains.map((domain) => (
                      <option key={domain.id} value={domain.id}>
                        {domain.name} · {domain.cidr ?? '—'}
                      </option>
                    ))}
                    {model.edgeDomains.length > 0 ? (
                      <optgroup label="端侧发现（非 VPC）">
                        {model.edgeDomains.map((domain) => (
                          <option key={domain.id} value={domain.id}>
                            {domain.name} · 观测网段
                          </option>
                        ))}
                      </optgroup>
                    ) : null}
                  </select>
                }
              >
                {domains === null ? (
                  <p className="muted">{loading ? '正在读取…' : '尚未读取'}</p>
                ) : model.cloudDomains.length + model.edgeDomains.length === 0 ? (
                  <Empty
                    title="还没有可展示的网络域"
                    hint="云侧 VPC 由 wist-harvest 采集；端侧发现的主机网段会落在 default 兜底域下。"
                  />
                ) : (
                  <>
                    {graphError ? <ErrorBanner>{graphError}</ErrorBanner> : null}
                    {graphLoading ? <p className="muted">正在读取拓扑…</p> : null}
                    {graph && graph.nodes.length === 0 && !graphLoading ? (
                      <Empty
                        title="这一层没有可画的设备"
                        hint="当前网络层下这个域没有主机或网段。切回其它网络层，或用「全视角」看有内容的那一层。"
                      />
                    ) : null}
                    {graph && graph.nodes.length > 0 ? (
                      <>
                        {/* 只给最小高度、不锁死高度：多 VPC 全视角下内容可能高于一屏，
                            让页面自然撑开滚动，避免图被内部滚动区裁掉下半部分。 */}
                        <div
                          style={{
                            minHeight: 'max(520px, calc(100vh - 360px))',
                            display: 'flex',
                          }}
                        >
                          <NetworkDomainDiagram
                            graph={graph}
                            theme={theme}
                            selectedNodeId={graphSelectedNodeId}
                            onSelectNode={setGraphSelectedNodeId}
                            onOpenHost={(hostObjectId) =>
                              onOpenTopology({ hostId: hostObjectId })
                            }
                            onOpenNetwork={(segmentObjectId) =>
                              onOpenTopology({ networkId: segmentObjectId })
                            }
                          />
                        </div>
                        <OffGraphPublicIps
                          ips={ips ?? []}
                          onOpenIps={() => onSection('ips')}
                        />
                      </>
                    ) : null}
                  </>
                )}
              </Card>
            ) : null}

            {active === 'subnets' ? (
              <Card
                title="子网"
                subtitle="云侧子网：空子网排最前（占着 CIDR 却没主机）。端侧观测到的地址段不是云侧子网，单列在最后。"
                aside={accounts}
              >
                {domains === null ? (
                  <p className="muted">{loading ? '正在读取…' : '尚未读取'}</p>
                ) : (
                  <>
                    {model.cloudSegments.length === 0 ? (
                      <Empty
                        title="还没有采集到云侧子网"
                        hint="确认云账号采集覆盖了 VPC / 子网类型。端侧观测到的地址段在下面单独列出，不计入子网统计。"
                      />
                    ) : (
                      <div className="table-wrap">
                        <table className="table">
                          <thead>
                            <tr>
                              <th>子网</th>
                              <th>来源</th>
                              <th>所属 VPC</th>
                              <th>CIDR</th>
                              <th>地址数</th>
                              <th>主机 / 容量</th>
                              <th>云侧 id</th>
                              <th />
                            </tr>
                          </thead>
                          <tbody>
                            {model.cloudSegments.map(({ segment, domainName }) => (
                              <SegmentRow
                                key={segment.id}
                                segment={segment}
                                domainName={domainName}
                                onOpenTopology={onOpenTopology}
                              />
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}

                    {model.observedSegments.length > 0 ? (
                      <details className="details" style={{ marginTop: 12 }}>
                        <summary className="details__summary">
                          端侧观测网段：{model.observedSegments.length} 个（不是云侧子网）
                        </summary>
                        <div className="details__body">
                          <p className="muted">
                            agentd 在主机网卡上看到的地址/前缀。单 IP 的 /32、docker 网桥都会出现在这里，
                            所以它们不计入上面的「子网」统计。
                          </p>
                          <div className="table-wrap">
                            <table className="table">
                              <thead>
                                <tr>
                                  <th>网段</th>
                                  <th>来源</th>
                                  <th>所属兜底域</th>
                                  <th>CIDR</th>
                                  <th>地址数</th>
                                  <th>主机 / 容量</th>
                                  <th>云侧 id</th>
                                  <th />
                                </tr>
                              </thead>
                              <tbody>
                                {model.observedSegments.map(({ segment, domainName }) => (
                                  <SegmentRow
                                    key={segment.id}
                                    segment={segment}
                                    domainName={domainName}
                                    onOpenTopology={onOpenTopology}
                                  />
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      </details>
                    ) : null}
                  </>
                )}
              </Card>
            ) : null}

            {active === 'ips' ? (
              <Card
                title="公网 IP"
                subtitle="包含弹性公网 IP 与普通公网 IP（靠类型列区分）。闲置的排最前：云上释放之前它每小时都在计费。绑在主机上的地址就是这台机对外的入口。"
              >
                <IpTable ips={ips} loading={loading} onOpenTopology={onOpenTopology} />
              </Card>
            ) : null}

            {active === 'idle' ? (
              <Card
                title="闲置地址"
                subtitle="只列云侧状态明确是「未绑定」的地址。状态未知的仍在「公网 IP」里，不计入计费提醒 —— 猜错会让人去删一个还在用的地址。"
                aside={
                  ips ? (
                    <Badge tone={model.idleCount > 0 ? 'amber' : 'green'}>
                      {model.idleCount} 个
                    </Badge>
                  ) : undefined
                }
              >
                <IpTable
                  ips={ips === null ? null : idleIps}
                  loading={loading}
                  onOpenTopology={onOpenTopology}
                  emptyTitle="没有闲置的公网 IP"
                  emptyHint="云上每个未绑定的地址都按小时计费；这里为空说明没有白付的地址。"
                />
              </Card>
            ) : null}
          </div>
        </div>
      </Block>
    </PageShell>
  )
}

/** 一个 VPC 一行：地址规划看的就是这一格 —— 一段 CIDR、多少个容器层子网、多少台机。 */
function DomainRow({
  domain,
  graphActive,
  onOpenGraph,
}: {
  domain: NetworkDomainItem
  graphActive: boolean
  onOpenGraph: (domain: NetworkDomainItem) => void
}) {
  return (
    <tr>
      <td>
        <strong>{domain.name}</strong>
      </td>
      <td>
        <ProvenanceBadge item={domain} />
      </td>
      <td>
        <Mono>{domain.cidr ?? '—'}</Mono>
      </td>
      <td>{formatAddresses(cidrAddresses(domain.cidr))}</td>
      <td>{domain.segments.length} 个</td>
      <td>{domainHosts(domain)} 台机</td>
      <td>
        <Mono>{domain.externalRef ?? '—'}</Mono>
      </td>
      <td>
        <button
          type="button"
          className={`button button--sm ${graphActive ? 'button--primary' : 'button--ghost'}`}
          onClick={() => onOpenGraph(domain)}
        >
          拓扑
        </button>
      </td>
    </tr>
  )
}

/**
 * 一个子网一行（子网 tab）。
 *
 * 子网 tab 是扁平的，所以在行里带「所属 VPC」：不分组也看得出它属于谁，
 * 省掉一层可折叠的嵌套表格（那会让空子网更难被扫到）。
 */
function SegmentRow({
  segment,
  domainName,
  onOpenTopology,
}: {
  segment: NetworkSegmentItem
  domainName: string
  onOpenTopology: (target: { networkId?: string; hostId?: string }) => void
}) {
  const capacity = cidrAddresses(segment.cidr)
  const ratio = capacity && capacity > 0 ? Math.min(1, segment.hostCount / capacity) : 0
  const empty = segment.hostCount === 0
  return (
    <tr>
      <td>
        <strong>{segment.name}</strong>
      </td>
      <td>
        <ProvenanceBadge item={segment} />
      </td>
      <td className="muted">{domainName}</td>
      <td>
        <Mono>{segment.cidr ?? '—'}</Mono>
      </td>
      <td>{formatAddresses(capacity)}</td>
      <td>
        {empty ? (
          <Badge tone="amber">空子网</Badge>
        ) : (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <span
              aria-hidden
              style={{
                display: 'inline-block',
                width: 44,
                height: 4,
                borderRadius: 2,
                background: 'var(--border)',
              }}
            >
              <span
                style={{
                  display: 'block',
                  // 再小也给 3%：一条看不见的线跟「0」分不出来。
                  width: `${Math.max(3, ratio * 100)}%`,
                  height: '100%',
                  borderRadius: 2,
                  background: 'var(--accent)',
                }}
              />
            </span>
            <span className="muted">
              {segment.hostCount} / {capacity ?? '—'}
            </span>
          </span>
        )}
      </td>
      <td>
        <Mono>{segment.externalRef ?? '—'}</Mono>
      </td>
      <td>
        <button
          type="button"
          className="button button--ghost button--sm"
          onClick={() => onOpenTopology({ networkId: segment.id })}
        >
          看拓扑
        </button>
      </td>
    </tr>
  )
}

/** 公网 IP 表：两个 tab（全部 / 闲置）共用一套列义，只是喂进来的行不同。 */
function IpTable({
  ips,
  loading,
  onOpenTopology,
  emptyTitle = '还没有采集到公网 IP',
  emptyHint = '确认云账号采集覆盖了 EIP 类型。',
}: {
  ips: PublicIpItem[] | null
  loading: boolean
  onOpenTopology: (target: { networkId?: string; hostId?: string }) => void
  emptyTitle?: string
  emptyHint?: string
}) {
  if (ips === null) return <p className="muted">{loading ? '正在读取…' : '尚未读取'}</p>
  if (ips.length === 0) return <Empty title={emptyTitle} hint={emptyHint} />

  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th>地址</th>
            <th>类型</th>
            <th>状态</th>
            <th>绑定目标</th>
            <th>计费 / 带宽</th>
            <th>地址 id</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {[...ips]
            .sort((a, b) => Number(isIdle(b)) - Number(isIdle(a)))
            .map((ip) => (
              <tr key={ip.id}>
                <td>
                  <Mono>{ip.address}</Mono>
                </td>
                <td>{addressTypeLabel(ip)}</td>
                <td>
                  <Badge tone={statusTone(ip)}>{statusLabel(ip)}</Badge>
                </td>
                <td>
                  {bindingText(ip)}
                  {ip.boundTargetKind && !ip.boundHostId ? (
                    <div className="muted">未归集到主机，仅保留云侧 id</div>
                  ) : null}
                </td>
                <td>
                  {[
                    ip.chargeType ? (CHARGE_TYPES[ip.chargeType] ?? ip.chargeType) : null,
                    ip.bandwidthMbps === null ? null : `${ip.bandwidthMbps} Mbps`,
                  ]
                    .filter(Boolean)
                    .join(' · ') || '—'}
                </td>
                <td>
                  <Mono>{ip.externalRef}</Mono>
                </td>
                <td>
                  {ip.boundHostId ? (
                    <button
                      type="button"
                      className="button button--ghost button--sm"
                      onClick={() => onOpenTopology({ hostId: ip.boundHostId ?? undefined })}
                    >
                      看主机
                    </button>
                  ) : null}
                </td>
              </tr>
            ))}
        </tbody>
      </table>
    </div>
  )
}
