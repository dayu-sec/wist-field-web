// BFF（`wist-field-api`）的客户端。
//
// 浏览器**只跟 BFF 说话**：证据的 mTLS、租户/敏感度闸、预签名代签都在 BFF 里完成；
// 这个文件不持有任何**服务**凭据（证据服务的证书、COS 的密钥都不在这里）。
// 唯一的凭据是操作员自己的访问令牌（`wcr_…`），由 `auth.ts` 管，进 `Authorization` 头。

import type { HostProcessTopologyGraph } from '@dayu-sec/wist-atlas-graph'
import { getToken, notifyTenantRejected, notifyUnauthorized } from './auth'
import type { FlowPlane, FlowPlaneFilter } from './flowPlanes'
import { hostListPath, retireHostPath, type HostLifecycle } from './hostLifecycle'
import type { NetworkLayer } from './networkLayer'
import { withTenant } from './tenant'

/**
 * 网络观测的层级：主机在物理网络里的位置 / 容器运行时造的桥 / 隧道与 VPN。
 *
 * 服务端默认 `physical`；容器桥（`docker0` / `br-*`）和 overlay（`wt0` / `wg0`）
 * 是真实的网络，但不是「这台机在哪个 VPC」—— 分开看，别混进一张图。
 */
export type { NetworkLayer } from './networkLayer'
export { NETWORK_LAYERS, normalizeNetworkLayer } from './networkLayer'

/** 每个数据源的可用状态。`not_configured` 不是错误 —— 是「这个域还没接」。 */
export type SourceStateName = 'ok' | 'unavailable' | 'not_configured'

export interface SourceState {
  status: SourceStateName
  detail?: string
}

export interface ConsoleHealth {
  status: string
  version?: string
  /** 站点栈（`wist-field-stack`）的版本号：由编排注入，手动跑时为 undefined。 */
  stack_version?: string | null
  sources: Record<string, SourceState>
  /** 逐条接口探活：BFF 自己看到的那一面。 */
  interfaces?: InterfaceState[]
}

/**
 * 单条接口的可用性。`not_configured` 表示这个地址还没配（不是故障）；
 * `not_configured` 时没有 `url` / 延迟 / 检查时间。
 */
export interface InterfaceState {
  id: string
  label: string
  url?: string
  status: SourceStateName
  detail?: string
  /** 这一次探活到底验到了哪一层（BFF 侧写的，不是前端猜的）。 */
  covers?: string
  latency_ms?: number
  checked_at_ms?: number
}

/**
 * `GET /api/api-status`：管理面单快照（探活 + spec + 对外地址 + 身份要求）。
 *
 * 页面上只靠这一个接口就能渲染「接口状态」和「接口定义」，不再分别拉 spec；
 * `openapi` 是 BFF 自己那张清单，`specs` 额外带上游 atlas（多一个上游时按页签分）。
 */
export interface ApiStatus {
  enabled: boolean
  listen_addr: string
  base_url: string | null
  credentials_enabled: boolean
  auth_mode: 'cred' | 'ingress'
  /** 主角色（单个）；完整列表在 `required_roles`。 */
  required_role: string
  required_roles?: string[]
  checked_at_ms: number
  version: string
  stack_version: string | null
  interfaces?: InterfaceState[]
  sources?: Record<string, SourceState>
  openapi?: OpenApiDocument | null
  specs?: { evidence?: OpenApiDocument | null; atlas?: OpenApiDocument | null }
}

/** 一条自检结果：调哪几条写死在服务端，调用方只能给令牌。 */
export interface SelfCheckResult {
  id: string
  label: string
  method: string
  path: string
  expect: number
  /** 连接失败时是 null（不是 0）。 */
  http_status: number | null
  /** `null` = 跳过（例如没有样机），与失败区分。 */
  ok: boolean | null
  latency_ms: number
  detail: string
  body?: unknown
  /** 返回体超过 4 KB，只回了前一段（文档 §4.4）。 */
  body_truncated?: boolean
}

export interface SelfCheckReport {
  checked_at_ms: number
  listen_addr: string
  base_url: string | null
  auth_mode: 'cred' | 'ingress'
  required_role: string
  required_roles?: string[]
  results: SelfCheckResult[]
}

/** 管理面单快照：探活 + 两套 spec。 */
export function getApiStatus(): Promise<ApiStatus> {
  return request<ApiStatus>('/api/api-status')
}

/**
 * 主动自检：用一把令牌在本机回环真调几条固定接口。
 *
 * `token` 只放在请求体里，不进 URL / storage；留空 = 用当前登录身份。
 */
export function runSelfCheck(token?: string): Promise<SelfCheckReport> {
  const trimmed = token?.trim() ?? ''
  return request<SelfCheckReport>('/api/api-self-check', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(trimmed ? { token: trimmed } : {}),
  })
}

/** 与 `wist-evidence` 的索引行一致（见 evidence-service.md §5.1）。 */
export interface EvidenceArtifact {
  artifact_id: string
  tenant_id: string
  customer_id: string
  kind: string
  subtype: string | null
  subject_type: string
  subject_id: string
  gateway_id: string | null
  agent_id: string | null
  command_id: string | null
  dedupe_key: string
  schema_id: string
  sensitivity: string
  retention_class: string
  bucket: string
  object_key: string
  size_bytes: number
  sha256: string
  verdict: string
  marker_ids: string[]
  source_ref: string | null
  source_sha256: string | null
  durability: string
  reported_at: string
  stored_at: string
  retention_until: string
  legal_hold: boolean
  state: string
}

export interface EvidenceListPage {
  artifacts: EvidenceArtifact[]
  next_cursor: string | null
}

export interface PresignResult {
  artifact_id: string
  url: string
  expires_in_seconds: number
  expires_at: string
}

export class ApiError extends Error {
  readonly code: string
  readonly status: number

  constructor(status: number, code: string, message: string) {
    super(message)
    this.name = 'ApiError'
    this.code = code
    this.status = status
  }
}

async function sendRequest(path: string, init: RequestInit | undefined, accept: string): Promise<Response> {
  const token = getToken()
  let response: Response
  try {
    // 所有 `/api/*` 都从这里出去：客户选择在 `withTenant` 里统一拼上（漏一个就是查错客户）。
    response = await fetch(withTenant(path), {
      ...init,
      headers: {
        Accept: accept,
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(init?.headers ?? {}),
      },
      credentials: 'same-origin',
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw new ApiError(0, 'network_error', `无法连接计算区 BFF：${message}`)
  }

  if (!response.ok) {
    const text = await response.text()
    let payload: unknown = null
    if (text) {
      try {
        payload = JSON.parse(text)
      } catch {
        payload = null
      }
    }
    // 两种错误体：BFF 自身是 `{ error: { code, message } }`，atlas 代理回来是
    // `{ status, code, message }`。两种都认，否则 atlas 的 409/500 只剩一个状态码。
    const envelope = payload as {
      error?: { code?: string; message?: string }
      code?: string
      message?: string
    } | null
    const code = envelope?.error?.code ?? envelope?.code ?? String(response.status)
    if (response.status === 401) {
      // token 没了 / 过期 / 被撤销：清掉本地副本并让 App 弹出输入框。
      notifyUnauthorized()
    }
    if (code === 'tenant_not_allowed' || code === 'tenant_required') {
      // 当前选中的客户不可用了（或这套栈要求先选）：清掉选择，回选客户页。
      notifyTenantRejected()
    }
    throw new ApiError(
      response.status,
      code,
      envelope?.error?.message ?? envelope?.message ?? response.statusText,
    )
  }

  return response
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await sendRequest(path, init, 'application/json')
  const text = await response.text()
  let payload: unknown = null
  if (text) {
    try {
      payload = JSON.parse(text)
    } catch {
      payload = null
    }
  }
  return payload as T
}

export function getHealth(): Promise<ConsoleHealth> {
  return request<ConsoleHealth>('/api/health')
}

/** `GET /api/session`：本令牌能看的客户集合。
 *
 * **没有默认客户**：BFF 故意不回 —— 前端不许自己猜一个，那类退化正是看错客户的来源。
 * `tenants.length > 1` 时页面必须先让用户选。
 *
 * 凭据声明了 `resources.tenants`、但与本站点一个客户都不相交时，BFF 回
 * `403 credential_tenant_scope_empty` —— 那不是「单客户站点」，调用方要单独拦。
 */
export interface SessionInfo {
  subject: string
  roles: string[]
  tenants: string[]
}

export function getSession(): Promise<SessionInfo> {
  return request<SessionInfo>('/api/session')
}

/** `GET /api/distribution/history`：分发目标概览（不含 token）与历史记录。 */
export interface DistributionTargetSummary {
  id: string
  source: string
  kind: string
  snapshot_base_url: string
}

export interface DistributionResult {
  target: string
  source: string
  kind: string
  tenant: string
  ok: boolean
  detail: string
}

export interface DistributionRunRecord {
  id: number
  started_at_ms: number
  finished_at_ms: number
  trigger: string
  subject: string | null
  ok: boolean
  results: DistributionResult[]
}

export interface DistributionHistory {
  configured: boolean
  interval_secs: number
  targets: DistributionTargetSummary[]
  records: DistributionRunRecord[]
}

export function getDistributionHistory(): Promise<DistributionHistory> {
  return request<DistributionHistory>('/api/distribution/history')
}

/** `POST /api/distribution/run`：手动跑一轮分发（会写入历史）。 */
export function runDistribution(): Promise<{ record: DistributionRunRecord }> {
  return request<{ record: DistributionRunRecord }>('/api/distribution/run', {
    method: 'POST',
  })
}

/** 登录的结果：把令牌换成「你是谁 + 给了什么角色」。 */
export interface LoginResult {
  credential_id: string
  subject: string
  roles: string[]
  audience: string
  /** Unix 秒。 */
  expires_at: number
}

/**
 * 校验访问令牌（`POST /api/login`，契约由 `wist-cred-peer` 统一）。
 *
 * 以前前端是“拿 `/api/health` 试一下”来验证令牌 —— 那只能知道能不能进，
 * 不知道进来的是谁；失败时也只能按状态码猜原因。
 */
export function login(token: string): Promise<LoginResult> {
  return request<LoginResult>('/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token }),
  })
}

/**
 * 确认这把令牌能进本服务；能拿到身份就返回身份，拿不到就返回 `null`。
 *
 * **为什么要回退**：`/api/login` 是 BFF 0.3 起的端点。
 * - 部署里 web 先升、BFF 还是 0.2.x → 404；
 * - `auth.mode = ingress` 时 BFF 根本没有令牌这回事 → 也没有这个端点。
 * 不回退的话，一次前端更新就会把所有这类部署挡在令牌输入框外面，
 * 而它们本来只需要“发个真请求试试”（旧行为）。
 */
export async function authenticate(token: string): Promise<LoginResult | null> {
  try {
    return await login(token)
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) {
      await getHealth()
      return null
    }
    throw err
  }
}

export interface EvidenceCapabilities {
  /** 证据服务的对象后端：`file` / `s3`；老服务不报 `objects` 时为 null。 */
  objects_kind: string | null
  /** 后端是否签发单对象 URL；`file` 为 false（正文只能走 BFF 代理读）。 */
  presign_supported: boolean
}

/**
 * 证据页的正文通路：让后端自己说清楚怎么读，页面不再先发一个必然 501 的签名请求。
 * 探测失败 / 老证据服务不报 `objects` 时 `objects_kind` 为 null，
 * 页面退回到「先试签名、失败再回落」的老行为。
 */
export function getEvidenceCapabilities(): Promise<EvidenceCapabilities> {
  return request<EvidenceCapabilities>('/api/evidence/capabilities')
}

export interface EvidenceQuery {
  /** 调查命令 id：发起调查的人手里只有这个，也是页面上的主筛选位。 */
  cmdId?: string
  subjectId?: string
  kind?: string
  since?: string
  limit?: number
  cursor?: string
}

export function listEvidence(query: EvidenceQuery = {}): Promise<EvidenceListPage> {
  const params = new URLSearchParams()
  if (query.cmdId) params.set('cmd_id', query.cmdId)
  if (query.subjectId) params.set('subject_id', query.subjectId)
  if (query.kind) params.set('kind', query.kind)
  if (query.since) params.set('since', query.since)
  if (query.limit) params.set('limit', String(query.limit))
  if (query.cursor) params.set('cursor', query.cursor)
  const suffix = params.size > 0 ? `?${params.toString()}` : ''
  return request<EvidenceListPage>(`/api/evidence${suffix}`)
}

/**
 * 按 id 读一条证据的索引行。
 *
 * `id` 可以是**调查命令 id**（`cmd_id`，发起调查的人手里只有这个），
 * 也可以是列表行里的 `artifact_id`（`art_…`）：证据服务先按后者、再按前者找，
 * 两者指向同一行（定位规则不在前端）。
 */
export function getEvidence(id: string): Promise<EvidenceArtifact> {
  return request<EvidenceArtifact>(`/api/evidence/${encodeURIComponent(id)}`)
}

/** 让 BFF 向证据服务要一个 60s、单对象的 URL（`id` 同上：cmd_id 或 artifact_id）。 */
export function presignEvidence(id: string): Promise<PresignResult> {
  return request<PresignResult>(
    `/api/evidence/${encodeURIComponent(id)}:presign`,
    { method: 'POST' },
  )
}

export interface EvidenceContent {
  blob: Blob
  contentType: string
}

/**
 * 代理读正文：本地文件存储（`objects.kind = file`）没有预签名 URL，
 * 由 BFF 带身份去证据服务取原文（`id` 同上）。
 *
 * 不能直接把 `/api/evidence/{id}/content` 交给浏览器新标签页：
 * 导航请求不会带 `Authorization` 头（会 401 `field_credential_missing`），
 * 所以页面先带当前访问令牌 fetch 成 Blob，再生成 `blob:` URL 打开/预览。
 */
export async function getEvidenceContent(id: string): Promise<EvidenceContent> {
  const response = await sendRequest(
    `/api/evidence/${encodeURIComponent(id)}/content`,
    undefined,
    '*/*',
  )
  const contentType = response.headers.get('content-type') ?? 'application/json'
  const raw = await response.blob()
  return {
    blob: raw.type ? raw : new Blob([raw], { type: contentType }),
    contentType,
  }
}

// ── 主机流记录（`wist.host_flow/v1` 与 `v2`） ──────────────────────────────────
//
// 只读：写在数据面直投（wparse → 证据服务的 `/internal/flows`），浏览器只看结果。
// `direction` 是**相对主机**的（外发 out / 入站 in），不是相对对端。
// v2 新增 `traffic_role` / `instigated_by` / `initiated_direction` / 可选 `tcp_flags`；
// v1 历史行缺这些字段，读侧按 `unknown` 处理（服务端也这么返回）。

export type TrafficRole = 'endpoint' | 'forwarded' | 'unknown'
export type InstigatedBy = 'local' | 'remote' | 'unknown'
export type InitiatedDirection = 'in' | 'out' | 'unknown'

export interface FlowRow {
  /**
   * 观测面：`internet`（公网面）/ `full`（网卡全流量面）。两族**不可相加**。
   *
   * 可选：证据服务 0.7.0 之前不返回这个字段（那时只有公网面）。页面按「公网面」展示。
   */
  plane?: string
  host_id: string
  host_name: string | null
  /** 唯一键的一部分：同一五元组在两块网卡上就是两行。 */
  ifname: string
  direction: string
  protocol: string
  srcaddr: string
  srcport: string
  dstaddr: string
  dstport: string
  /** 仅 ICMP / ICMPv6：type / code。 */
  icmp_type: string | null
  icmp_code: string | null
  /** 窗口起点（UTC，RFC3339）。窗口是半开区间 `[window_start, window_start + window_seconds)`。 */
  window_start: string
  window_seconds: number
  packets: number
  bytes: number
  /** 窗口在采集侧被截断（计数偏低，不是精确值）。 */
  truncated: boolean
  /** 本窗口只覆盖了一部分（进程启动 / 读表竞态），`partial_reason` 说原因。 */
  partial: boolean
  partial_reason: string | null
  /** 连接来源（v2）：本机是端点还是转发者；旧证据服务 / v1 行为 `unknown`。 */
  traffic_role?: TrafficRole
  /** 发起方（v2）：仅 endpoint 可为 `local` / `remote`。 */
  instigated_by?: InstigatedBy
  /** 发起握手包方向（v2）。 */
  initiated_direction?: InitiatedDirection
  /** 握手证据串（`syn` / `syn+ack`）；无证据或旧版本为 `null` / `undefined`。 */
  tcp_flags?: string | null
}

export interface FlowListPage {
  rows: FlowRow[]
  next_cursor: string | null
}

/** 「谁连过这个地址」：入站看 `srcaddr`、出站看 `dstaddr`，按主机汇总。 */
export interface FlowPeerRow {
  host_id: string
  host_name: string | null
  flows_in: number
  bytes_in: number
  flows_out: number
  bytes_out: number
}

export interface FlowQuery {
  /** 观测面：缺省由服务端决定（`internet`）。`all` 仅列表可用。 */
  plane?: FlowPlaneFilter
  hostId?: string
  /** 对端地址：源 / 宿任一侧命中。 */
  peer?: string
  direction?: '' | 'in' | 'out'
  /** `1` / `6` / `17` / `58`。 */
  protocol?: string
  /** 端口：源或宿任一侧命中。 */
  port?: string
  /** 对端端口：出站看 dstport、入站看 srcport（边下钻用）。 */
  peerPort?: string
  /** 逗号分隔的排除地址：源或宿命中任一地址的行不返回。 */
  exclude?: string
  /** 字节下限：只返回 `bytes` **严格大于**该值的行。 */
  bytesGt?: number
  /** 连接来源（v2 筛选）；v1 历史行归 `unknown`。 */
  trafficRole?: TrafficRole
  /** 发起方（v2 筛选）。 */
  instigatedBy?: InstigatedBy
  /** 发起握手包方向（v2 筛选）。 */
  initiatedDirection?: InitiatedDirection
  since?: string
  until?: string
  limit?: number
  cursor?: string | null
}

function flowParams(query: FlowQuery): string {
  const params = new URLSearchParams()
  if (query.plane) params.set('plane', query.plane)
  if (query.hostId) params.set('host_id', query.hostId)
  if (query.peer) params.set('peer', query.peer)
  if (query.direction) params.set('direction', query.direction)
  if (query.protocol) params.set('protocol', query.protocol)
  if (query.port) params.set('port', query.port)
  if (query.peerPort) params.set('peer_port', query.peerPort)
  if (query.exclude) params.set('exclude', query.exclude)
  if (query.bytesGt !== undefined) params.set('bytes_gt', String(query.bytesGt))
  if (query.trafficRole) params.set('traffic_role', query.trafficRole)
  if (query.instigatedBy) params.set('instigated_by', query.instigatedBy)
  if (query.initiatedDirection) params.set('initiated_direction', query.initiatedDirection)
  if (query.since) params.set('since', query.since)
  if (query.until) params.set('until', query.until)
  if (query.limit) params.set('limit', String(query.limit))
  if (query.cursor) params.set('cursor', query.cursor)
  return params.size > 0 ? `?${params.toString()}` : ''
}

export function listFlows(query: FlowQuery = {}): Promise<FlowListPage> {
  return request<FlowListPage>(`/api/flows${flowParams(query)}`)
}

/** 内网关注会话（`wist.internal_flow/v1`，独立表；会话级而非 60s 窗口）。 */
export interface InternalFlowRow {
  host_id: string
  host_name: string | null
  ifname: string
  rule_id: string
  direction: string
  protocol: string
  srcaddr: string
  srcport: string
  dstaddr: string
  dstport: string
  icmp_type: string | null
  icmp_code: string | null
  traffic_role: TrafficRole
  instigated_by: InstigatedBy
  initiated_direction: InitiatedDirection
  tcp_flags: string | null
  first_seen: string
  last_seen: string
  packets: number
  bytes: number
  truncated: boolean
  dropped: number
  partial: boolean
  partial_reason: string | null
}

export interface InternalFlowListPage {
  rows: InternalFlowRow[]
  next_cursor: string | null
}

export interface InternalFlowQuery {
  hostId?: string
  ruleId?: string
  peer?: string
  direction?: '' | 'in' | 'out'
  protocol?: string
  port?: string
  peerPort?: string
  exclude?: string
  trafficRole?: TrafficRole
  instigatedBy?: InstigatedBy
  initiatedDirection?: InitiatedDirection
  since?: string
  until?: string
  limit?: number
  cursor?: string | null
}

export function listInternalFlows(query: InternalFlowQuery = {}): Promise<InternalFlowListPage> {
  const params = new URLSearchParams()
  if (query.hostId) params.set('host_id', query.hostId)
  if (query.ruleId) params.set('rule_id', query.ruleId)
  if (query.peer) params.set('peer', query.peer)
  if (query.direction) params.set('direction', query.direction)
  if (query.protocol) params.set('protocol', query.protocol)
  if (query.port) params.set('port', query.port)
  if (query.peerPort) params.set('peer_port', query.peerPort)
  if (query.exclude) params.set('exclude', query.exclude)
  if (query.trafficRole) params.set('traffic_role', query.trafficRole)
  if (query.instigatedBy) params.set('instigated_by', query.instigatedBy)
  if (query.initiatedDirection) params.set('initiated_direction', query.initiatedDirection)
  if (query.since) params.set('since', query.since)
  if (query.until) params.set('until', query.until)
  if (query.limit) params.set('limit', String(query.limit))
  if (query.cursor) params.set('cursor', query.cursor)
  return request<InternalFlowListPage>(`/api/flows/internal${params.size > 0 ? `?${params.toString()}` : ''}`)
}

export function listFlowPeers(query: {
  addr: string
  /** 只看一个面：`all` 会把同一批字节算两遍，服务端会拒。 */
  plane?: FlowPlane
  since?: string
  until?: string
}): Promise<{ hosts: FlowPeerRow[] }> {
  const params = new URLSearchParams({ addr: query.addr })
  if (query.plane) params.set('plane', query.plane)
  if (query.since) params.set('since', query.since)
  if (query.until) params.set('until', query.until)
  return request<{ hosts: FlowPeerRow[] }>(`/api/flows/peers?${params.toString()}`)
}

/** 拓扑聚合的一条边：主机 ↔ 对端（协议 + 对端端口）。`in`/`out` 相对被观测网卡。 */
export interface FlowEdgeRow {
  host_id: string
  host_name: string | null
  peer_addr: string
  protocol: string
  /** 对端端口：出站看 dstport、入站看 srcport；ICMP 固定 `0`。 */
  peer_port: string
  bytes_in: number
  bytes_out: number
  packets_in: number
  packets_out: number
  windows_in: number
  windows_out: number
  first_seen: string
  last_seen: string
  /** v2 预留；v1 恒为 `unknown`。 */
  initiator?: 'local' | 'remote' | 'unknown'
}

export interface FlowBucketRow {
  start: string
  bytes_in: number
  bytes_out: number
  packets_in: number
  packets_out: number
  windows: number
  peers: number
}

export interface FlowCoverage {
  truncated_windows: number
  partial_windows: number
}

export interface FlowAggregatePage {
  plane: string
  /** 满足筛选的分组总数（阈值与 Top-N 之前）。 */
  total_edges: number
  /** 因 `min_bytes` 被隐藏的边数。 */
  hidden_edges: number
  /** 达到阈值的边超过 limit（只返回了前 limit 条）。 */
  truncated: boolean
  edges: FlowEdgeRow[]
  buckets: FlowBucketRow[]
  coverage: FlowCoverage
}

export interface FlowAggregateQuery {
  /** 必须指定单个平面：`all` 会把两族字节加在一起，服务端会拒。 */
  plane?: FlowPlane
  hostId?: string
  peer?: string
  direction?: '' | 'in' | 'out'
  protocol?: string
  /** 端口：源或宿任一侧命中。 */
  port?: string
  /** 对端端口：出站看 dstport、入站看 srcport。 */
  peerPort?: string
  /** 逗号分隔的排除地址。 */
  exclude?: string
  /** 边总字节（in+out）下限；低于它的边只计入 hidden_edges。 */
  minBytes?: number
  since?: string
  until?: string
  limit?: number
  /** 时间桶宽度（秒），60..86400，桶数上限 1000。 */
  bucketSeconds?: number
}

/** 流量拓扑聚合（服务端 Top-N 边 + 时间桶）。 */
export function getFlowAggregate(query: FlowAggregateQuery = {}): Promise<FlowAggregatePage> {
  const params = new URLSearchParams()
  if (query.plane) params.set('plane', query.plane)
  if (query.hostId) params.set('host_id', query.hostId)
  if (query.peer) params.set('peer', query.peer)
  if (query.direction) params.set('direction', query.direction)
  if (query.protocol) params.set('protocol', query.protocol)
  if (query.port) params.set('port', query.port)
  if (query.peerPort) params.set('peer_port', query.peerPort)
  if (query.exclude) params.set('exclude', query.exclude)
  if (query.minBytes !== undefined) params.set('min_bytes', String(query.minBytes))
  if (query.since) params.set('since', query.since)
  if (query.until) params.set('until', query.until)
  if (query.limit) params.set('limit', String(query.limit))
  if (query.bucketSeconds) params.set('bucket_seconds', String(query.bucketSeconds))
  const search = params.toString()
  return request<FlowAggregatePage>(`/api/flows/aggregate${search ? `?${search}` : ''}`)
}

export interface IntegrationInfo {
  evidence: {
    write_url: string
    /** `none`：现在不校验（内网可信）；将来换成 HTTPS 双向认证。 */
    auth: string
    /** 客户 id —— 租户与客户已经合并成一个维度。 */
    customer: string
    allowed_kinds: string[]
    /** 三字段示例：`cust_id` / `cmd_id` / `content`。 */
    record: Record<string, unknown>
  }
  /**
   * 资产拓扑写端点（两字段：`cust_id` / `content`）。
   * BFF 没配 `atlas.sink_url` 时为 `null` —— 那是「没接入」，不是错误。
   */
  atlas?: {
    write_url: string
    auth: string
    /** atlas 的租户 UUID（不是客户号）：一个 wparse 可以写多个租户。 */
    customer: string
    record: Record<string, unknown>
  } | null
  /**
   * 主机流记录写端点：与证据**同一写端口、不同路径**（`/internal/flows`）。
   * 两字段：`cust_id` / `body`（`wist.host_flow/v1` 的 JSON 文本）。
   * 老 BFF 不返回这个键时为 `undefined`。
   */
  flows?: {
    write_url: string
    auth: string
    customer: string
    record: Record<string, unknown>[]
    limits: { records_per_request: number; body_bytes_per_request: number }
    /** 页面生成 sink 片段用的建议批量（BFF 给，前端不自己写死）。 */
    suggested_batch_size: number
    /** 站点侧复用的连接器 id（复用证据的，不另建）。 */
    connector: string
  } | null
  /**
   * 运行指标写端点（**数据面视角**）。
   * BFF 没配 `[metrics] write_url` 时为 `null` —— 不编造占位地址。
   */
  metrics?: {
    write_url: string
    /** VM 的 JSON line 导入路径（`/api/v1/import`）。 */
    import_path: string
    /** 数据面读地址用的环境变量名（`CONSOLE_VM_ENDPOINT`）。 */
    env: string
    /** BFF 视角的查询入口（栈内），仅用于说明探活归属。 */
    base_url: string
  } | null
  warp_parse: {
    /** 数据面进程要看到的环境变量（写端点地址）。 */
    env: Record<string, string>
    /**
     * 旧的连接器 / sink 分组样板。BFF 不再下发它们（接入页统一复用现有的
     * `http_sink`，不再新建 connectors）；可选只是为了容下老 BFF 的响应。
     */
    connector?: string
    sink_group?: string
  }
}

export function getIntegration(): Promise<IntegrationInfo> {
  return request<IntegrationInfo>('/api/integration')
}

/**
 * 运行指标：**读的是计算区自己那份 VictoriaMetrics**。
 *
 * 数据面（wparse）把 agent 采集指标镜像进来（网关栈的 `CONSOLE_VM_ENDPOINT`）；
 * 网关栈那份 VM 只服务控制面观测页，两份存储互不聚合 —— 所以这里没有引擎/管道统计
 * （`wparse_*` 只写网关栈）。单位由 BFF 换算好（百分比 / 毫秒 / 字节），页面不做算术。
 */
/** 主机侧（`system_*` / `process_*`）：宿主资源，不是 agent 进程自己的。 */
export interface MetricsHost {
  hostname: string | null
  ip_addresses: string[]
  os: string | null
  arch: string | null
  kernel: string | null
  load_1m: number | null
  load_5m: number | null
  load_15m: number | null
  memory_total_bytes: number | null
  memory_available_bytes: number | null
  /** 百分比。 */
  memory_usage_percent: number | null
  /** 系统盘（`disk_role=system`）使用率，百分比。 */
  disk_usage_percent: number | null
  disk_total_bytes: number | null
  disk_available_bytes: number | null
  /** 最紧张的挂载点（可能不是系统盘根分区），百分比。 */
  filesystem_usage_percent: number | null
  filesystem_mount: string | null
  /**
   * 公网**入**向速率，字节/秒（BFF 按采样窗口换算好的 `rate`）。
   *
   * 只含「一端是公网」的流量（agentd 的 eBPF 流采集口径）；流采集没跑、或窗口内
   * 还没有 settled 样本时为 `null` —— 那是「未采集」，不是「没有流量」。
   */
  internet_receive_bytes_per_second: number | null
  /** 公网**出**向速率，字节/秒。口径同 `internet_receive_bytes_per_second`。 */
  internet_transmit_bytes_per_second: number | null
  uptime_seconds: number | null
  /** 采集到的进程数。 */
  processes: number | null
}

export interface MetricsAgent {
  agent_id: string
  /** 选择类 label（`env` / `cluster` / …），由网关下发、贴在每条序列上。 */
  labels: Record<string, string>
  /** 这台 agent 在存储里的序列总数（含 `system_*` / `process_*`）。 */
  series: number
  /** 观察窗口内 `agent_cpu_ratio` 的样本数：`0` = 采集静默。 */
  samples: number
  cpu_percent: number | null
  cpu_cores: number | null
  memory_bytes: number | null
  admin_latency_ms: number | null
  /** 采集记账：按 `target_kind` × `outcome` 报的目标数（这里按 outcome 汇总）。 */
  collect_targets: number | null
  collect_dropped: number | null
  uplink_failed_total: number | null
  discovery_policy_version: number | null
  /** 主机侧资源；老 agentd 只报自观测时为空值。 */
  host: MetricsHost
}

export interface MetricsCatalogEntry {
  name: string
  /** 名字前缀（`agent` / `system` / `process` / …）。 */
  group: string
  series: number
}

/**
 * 业务层：一个「命名的逻辑单元」（归属记账，来自 `field-api.toml` 的 `[[business.units]]`）。
 *
 * 与 `app` label 不是一回事：`app` 表达用途，业务单元表达归属，一个业务可以跨多台主机。
 * 聚合口径由 BFF 给出：内存 / 进程 / 采集数求和，负载 / 磁盘取峰值。
 */
export interface MetricsBusiness {
  id: string
  name: string
  /** 配置里声明的归属主机（按配置顺序）。 */
  agents: string[]
  /** 存储里有序列的台数。 */
  agents_present: number
  /** 观察窗口内还在报的台数。 */
  agents_reporting: number
  /** 配置里有、存储里没有：离线 / 从没接入 / id 写错。 */
  agents_missing: string[]
  series: number
  processes: number | null
  cpu_cores: number | null
  load_1m_max: number | null
  memory_used_bytes: number | null
  memory_total_bytes: number | null
  disk_usage_max: number | null
  filesystem_usage_max: number | null
  collect_targets: number | null
  collect_dropped: number | null
}

export interface MetricsOverview {
  generated_at_ms: number
  /** 样本数 / 静默判定的观察窗口（秒）。 */
  window_seconds: number
  source: { base_url: string }
  totals: { names: number; series: number; agents: number }
  /** 业务层（按配置的顺序）。空数组 = 这个计算区还没做归属记账。 */
  business: MetricsBusiness[]
  /** 不在任何业务里的主机：单列出来，不默默漏掉。 */
  unassigned_agents: string[]
  agents: MetricsAgent[]
  catalog: MetricsCatalogEntry[]
}

/**
 * 中间件一族的当前读数（Kafka / MySQL / PG / Doris / 容器）。
 *
 * 后端只给「家族 → 序列 → 当前值」，布局在页面：`instance` / `state` / `group` / `topic`
 * 这些 label 原样带出来，前端按 `instance` 透视。空数组 = 这族契约在、采集没开。
 */
export interface MiddlewareSample {
  metric: string
  value: number
  labels: Record<string, string>
}

export interface MiddlewareFamily {
  /** `kafka` / `mysql` / `pg` / `doris` / `container`。 */
  kind: string
  label: string
  prefix: string
  metrics: MiddlewareSample[]
}

export interface MiddlewareOverview {
  families: MiddlewareFamily[]
}

export function getMetricsMiddleware(): Promise<MiddlewareOverview> {
  return request<MiddlewareOverview>('/api/metrics/middleware')
}

/**
 * 一条数据面通道**累计**写入了多少、最后一次是什么时候。
 *
 * 三条通道的单元本来就不一样（证据按条、Atlas 按快照条数、指标按样本），
 * 所以 `unit` 跟着数据走，页面不做换算。
 * `total === null` 表示这个通道没有累计概念（指标只有样本流）或没拿到，原因在 `note` 里。
 */
export interface IngestChannel {
  id: 'evidence' | 'flows' | 'atlas' | 'metrics'
  label: string
  unit: string
  /** 累计写入量（服务端进程内计数器，O(1)）。 */
  total: number | null
  /** 窗口内的量，只在显式传 `window_seconds > 0` 时给。 */
  received: number | null
  /** 最后一次接收时间（unix 毫秒）。 */
  last_at_ms: number | null
  note: string | null
}

export interface IngestStats {
  window_seconds: number
  checked_at_ms: number
  channels: IngestChannel[]
}

/**
 * 看板实时轮询传 `0` = 只要累计与「最后一次」，服务端不做任何窗口 count。
 */
export function getIngestStats(windowSeconds = 0): Promise<IngestStats> {
  return request<IngestStats>(`/api/ingest/stats?window_seconds=${windowSeconds}`)
}

/**
 * 资产拓扑（`wist-atlas`）自己输出的 OpenAPI 文档。
 *
 * 只取页面要用的子集：路径 / 参数 / 响应 / 被引用的 schema。
 * 经 BFF 拉取（`/api/atlas/openapi.json` → atlas `/api/openapi.json`），
 * 因此令牌校验只看一道门，浏览器不直连 atlas。
 */
export interface OpenApiSchema {
  $ref?: string
  type?: string | string[]
  format?: string
  nullable?: boolean
  enum?: unknown[]
  items?: OpenApiSchema
  properties?: Record<string, OpenApiSchema>
  required?: string[]
  oneOf?: OpenApiSchema[]
  anyOf?: OpenApiSchema[]
}

export interface OpenApiParameter {
  name: string
  in: string
  required?: boolean
  description?: string
  schema?: OpenApiSchema
}

export interface OpenApiResponse {
  description?: string
  content?: Record<string, { schema?: OpenApiSchema }>
}

export interface OpenApiSecurityScheme {
  type?: string
  scheme?: string
  bearerFormat?: string
  in?: string
  name?: string
}

export interface OpenApiOperation {
  summary?: string
  description?: string
  tags?: string[]
  parameters?: OpenApiParameter[]
  responses?: Record<string, OpenApiResponse>
  /** 操作级鉴权（不写就继承文档级 `security`）。 */
  security?: Record<string, string[]>[]
}

export interface OpenApiDocument {
  openapi: string
  info: { title: string; version: string; description?: string }
  /** `{ [path]: { get: OpenApiOperation, … } }` */
  paths: Record<string, Record<string, OpenApiOperation>>
  /** 文档级鉴权：`[{ bearer: [] }]` 表示“所有操作都要这个方案”。 */
  security?: Record<string, string[]>[]
  components?: {
    schemas?: Record<string, OpenApiSchema>
    securitySchemes?: Record<string, OpenApiSecurityScheme>
  }
}

export function getAtlasOpenApi(): Promise<OpenApiDocument> {
  return request<OpenApiDocument>('/api/atlas/openapi.json')
}

/**
 * 证据读取接口的清单（BFF 自己输出的 OpenAPI 3.1）。
 *
 * 与 atlas 那份同一个用法：页面不维护第二份清单。区别在归属 —— atlas 的 spec 由 atlas 出；
 * 浏览器能调的证据读接口就是 BFF 的 `/api/evidence*`（证据服务的 `/internal/*` 浏览器到不了），
 * 所以这份由 BFF 出。
 */
export function getEvidenceOpenApi(): Promise<OpenApiDocument> {
  return request<OpenApiDocument>('/api/evidence/openapi.json')
}

export function getMetrics(): Promise<MetricsOverview> {
  return request<MetricsOverview>('/api/metrics')
}

// ---------------------------------------------------------------------------
// 网络资产（VPC / 子网 / 公网 IP）
//
// 数据来自 atlas 的读接口，经 BFF 的 `/api/atlas/*` 通配代理（令牌与客户选择都在
// 那一道门里完成）。**不走 graph 包的 client**：那是给画布用的，这两个是列表接口，
// 而且 baseUrl / 令牌口径与这里不同 —— 混用会让「客户」漏传一次。
// ---------------------------------------------------------------------------

/** atlas 的统一信封（`status` 不是 `ok` 就说明是错误体）。 */
interface AtlasEnvelope<T> {
  status: string
  data?: T
  code?: string
  message?: string
}

function unwrapAtlas<T>(body: AtlasEnvelope<T>): T {
  if (body.status !== 'ok' || body.data === undefined) {
    throw new ApiError(200, body.code ?? 'atlas_error', body.message ?? 'atlas 返回了非 ok 的响应')
  }
  return body.data
}

export interface NetworkSegmentItem {
  id: string
  externalRef: string | null
  name: string
  cidr: string | null
  gatewayIp: string | null
  addressFamily: string
  cloudAccount: string | null
  stale: boolean
  /** 还挂在这个子网上的主机数（atlas 只数未封口的关联）。 */
  hostCount: number
}

export interface NetworkDomainItem {
  id: string
  /** 云侧 `VpcId`。名字不是身份：腾讯云每个地域都送建 `Default-VPC`。 */
  externalRef: string | null
  name: string
  cidr: string | null
  cloudAccount: string | null
  stale: boolean
  staleAt: string | null
  /** 这个域里**不同**的主机数（多网卡主机只算一次）。子网的 hostCount 相加会重复计。 */
  hostCount: number
  segments: NetworkSegmentItem[]
}

export interface PublicIpItem {
  id: string
  externalRef: string
  address: string
  /** `bound` / `unbound` / `unknown`。 */
  status: string
  /** `eip`（弹性公网 IP）/ `wan_ip`（普通公网 IP）/ `unknown`；null = 本帧未观测。 */
  addressType: string | null
  region: string | null
  provider: string | null
  chargeType: string | null
  bandwidthMbps: number | null
  cloudAccount: string | null
  boundTargetKind: string | null
  boundHostId: string | null
  boundExternalTargetRef: string | null
  boundSince: string | null
  lastInventoryAt: string
  stale: boolean
  staleAt: string | null
}

/** VPC + 子网（含每段主机数）。 */
export async function getNetworkDomains(
  layer: NetworkLayer = 'physical',
): Promise<NetworkDomainItem[]> {
  const body = await request<AtlasEnvelope<{ networkDomains: NetworkDomainItem[] }>>(
    `/api/atlas/network-domains?limit=200&layer=${layer}`,
  )
  return unwrapAtlas(body).networkDomains
}

/** 公网 IP（EIP + 普通公网 IP，靠 `addressType` 区分）。默认隐藏云上已释放的。 */
export async function getPublicIps(): Promise<PublicIpItem[]> {
  const body = await request<AtlasEnvelope<{ publicIps: PublicIpItem[] }>>(
    '/api/atlas/public-ips?limit=500',
  )
  return unwrapAtlas(body).publicIps
}

// ---------------------------------------------------------------------------
// 第一梯队云网络对象（atlas v2）
//
// 字段名与 atlas 的 V2 DTO 保持 snake_case，不做二次映射 —— 这样文档、接口和页面
// 永远只有一套名字；变更时由 OpenAPI/字段检查先暴露出来。
// 所有列表走 cursor 分页，前端按需拉完（单页 500，足够覆盖第一梯队的规模护栏）。
// ---------------------------------------------------------------------------

export interface AtlasV2RulesState {
  state: string
  parts?: Record<string, string>
}

export interface AtlasV2Identity {
  resource_id: string
  src_resource_id: string
  resource_type: string
  resource_name: string
  cloud_account: string | null
  region: string | null
  zone: string | null
  status: string | null
  first_seen_at: string
  last_seen_at: string
  updated_at: string
  deleted: boolean
  deleted_at: string | null
  rules_state: AtlasV2RulesState
}

export interface V2CloudTag {
  key: string
  value: string
}

export interface V2NetworkInterfacePrivateIp {
  address: string
  is_primary?: boolean | null
  public_ip_address?: string | null
}

export interface V2NetworkInterface extends AtlasV2Identity {
  external_ref: string
  vpc_external_ref: string | null
  network_domain_id: string | null
  subnet_external_ref: string | null
  network_segment_id: string | null
  network_segment_name?: string | null
  attached_instance_external_ref: string | null
  attached_host_id: string | null
  attached_host_name?: string | null
  mac_address: string | null
  is_primary: boolean | null
  region_name: string | null
  description: string | null
  created_time: string | null
  tags?: V2CloudTag[] | null
  private_ips: V2NetworkInterfacePrivateIp[]
  ipv6_addresses: string[]
  security_group_external_refs: string[]
  security_group_ids: string[]
  security_group_names?: string[]
}

export interface V2VpcPeering extends AtlasV2Identity {
  external_ref: string
  vpc_external_ref: string | null
  vpc_account_external_id: string | null
  vpc_region: string | null
  peer_vpc_external_ref: string | null
  peer_account_external_id: string | null
  peer_region: string | null
  local_domain_id: string | null
  peer_domain_id: string | null
  bandwidth_mbps: number | null
  description: string | null
  created_time: string | null
}

export interface V2CloudNetworkAttachment {
  attachment_id: string
  external_ref: string
  instance_type: string
  instance_external_ref: string
  instance_name: string | null
  instance_region: string | null
  instance_account_external_id: string | null
  status: string | null
  target_resource_type: string | null
  target_resource_id: string | null
  valid_from: string
}

export interface V2CloudNetwork extends AtlasV2Identity {
  external_ref: string
  owner_account_external_id: string | null
  bandwidth_mode: string | null
  route_mode: string | null
  description: string | null
  created_time: string | null
  tags?: V2CloudTag[] | null
  attachments: V2CloudNetworkAttachment[]
}

export interface V2SecurityGroupBinding {
  binding_id: string
  target_resource_type: string
  target_resource_id: string | null
  target_external_ref: string
  observed_at: string
  valid_from: string
}

export interface V2SecurityGroup extends AtlasV2Identity {
  external_ref: string
  description: string | null
  region_name: string | null
  resource_group_external_ref: string | null
  created_time: string | null
  tags?: V2CloudTag[] | null
  bindings: V2SecurityGroupBinding[]
}

export interface V2NatGateway extends AtlasV2Identity {
  external_ref: string
  vpc_external_ref: string | null
  network_domain_id: string | null
  region_name: string | null
  nat_type: string | null
  spec: string | null
  bandwidth_mbps: number | null
  public_ip_addresses: string[]
  security_group_external_refs: string[]
  description: string | null
  created_time: string | null
  tags?: V2CloudTag[] | null
}

export interface V2NetworkAclSegment {
  network_segment_id: string
  external_ref: string | null
  name: string
  cidr: string | null
}

export interface V2NetworkAclAssociation {
  association_id: string
  network_segment_id: string
  segment: V2NetworkAclSegment | null
  valid_from: string
}

export interface V2NetworkAcl extends AtlasV2Identity {
  external_ref: string
  vpc_external_ref: string | null
  network_domain_id: string | null
  region_name: string | null
  reported_subnet_external_refs: string[]
  description: string | null
  created_time: string | null
  tags?: V2CloudTag[] | null
  associations: V2NetworkAclAssociation[]
}

export interface V2PublicAddressBinding {
  binding_id: string
  target_resource_type: string
  target_resource_id: string | null
  target_external_ref: string
  target_private_address: string | null
  observed_at: string
  valid_from: string
}

export interface V2PublicAddress extends AtlasV2Identity {
  identity_key: string
  external_ref: string | null
  address: string
  address_kind: string
  address_family: string
  reported_status: string | null
  provider: string | null
  charge_type: string | null
  bandwidth_mbps: number | null
  created_time: string | null
  tags?: V2CloudTag[] | null
  binding: V2PublicAddressBinding | null
}

interface AtlasV2Page<T> {
  items: T[]
  next_cursor: string | null
}

async function getAtlasV2All<T>(path: string): Promise<T[]> {
  const items: T[] = []
  let cursor: string | null = null
  for (let page = 0; page < 100; page += 1) {
    const params = new URLSearchParams({ limit: '500' })
    if (cursor) params.set('cursor', cursor)
    const body = await request<AtlasEnvelope<AtlasV2Page<T>>>(
      `${path}?${params.toString()}`,
    )
    const data = unwrapAtlas(body)
    items.push(...data.items)
    if (!data.next_cursor) return items
    cursor = data.next_cursor
  }
  throw new ApiError(0, 'pagination_limit', 'atlas v2 分页超过上限')
}

export function getV2NetworkInterfaces(): Promise<V2NetworkInterface[]> {
  return getAtlasV2All('/api/atlas/v2/network-interfaces')
}

export function getV2VpcPeerings(): Promise<V2VpcPeering[]> {
  return getAtlasV2All('/api/atlas/v2/vpc-peerings')
}

export function getV2CloudNetworks(): Promise<V2CloudNetwork[]> {
  return getAtlasV2All('/api/atlas/v2/cloud-networks')
}

export function getV2SecurityGroups(): Promise<V2SecurityGroup[]> {
  return getAtlasV2All('/api/atlas/v2/security-groups')
}

export function getV2NatGateways(): Promise<V2NatGateway[]> {
  return getAtlasV2All('/api/atlas/v2/nat-gateways')
}

export function getV2NetworkAcls(): Promise<V2NetworkAcl[]> {
  return getAtlasV2All('/api/atlas/v2/network-acls')
}

export function getV2PublicAddresses(): Promise<V2PublicAddress[]> {
  return getAtlasV2All('/api/atlas/v2/public-addresses')
}

// ---------------------------------------------------------------------------
// V2 拓扑图（单 VPC / 云互联）
// ---------------------------------------------------------------------------
//
// 节点 id 带类型前缀（`host:<uuid>` / `network_segment:<uuid>` / `network_domain:external:<vpc-id>`）；
// `resource_id` 只有已入库对象才有，外部 stub（对端 VPC 未纳管）为 null。
// 边的方向以服务端为准，节点/边类型由 `resource_type` / `edge_type` 区分。

export interface V2TopologyNode {
  id: string
  resource_type: string
  resource_id: string | null
  label: string
  cloud_account: string | null
  region: string | null
  zone: string | null
  status: string | null
  properties: Record<string, unknown>
}

export interface V2TopologyEdge {
  id: string
  edge_type: string
  source: string
  target: string
  label: string | null
  properties?: Record<string, unknown>
}

export interface V2TopologyGraph {
  nodes: V2TopologyNode[]
  edges: V2TopologyEdge[]
}

/** 单个网络域（VPC）的 v2 拓扑：主机 / 子网 / 网卡 / 安全组 / NAT / ACL / 统一公网地址。 */
export async function getV2NetworkDomainTopology(domainId: string): Promise<V2TopologyGraph> {
  const body = await request<AtlasEnvelope<V2TopologyGraph>>(
    `/api/atlas/v2/topology/network-domain/${encodeURIComponent(domainId)}`,
  )
  return unwrapAtlas(body)
}

/** 云互联拓扑：VPC ↔ 对等连接 ↔ 对端 VPC，以及云联网挂载关系。 */
export async function getV2CloudNetworkTopology(): Promise<V2TopologyGraph> {
  const body = await request<AtlasEnvelope<V2TopologyGraph>>(
    '/api/atlas/v2/topology/cloud-network',
  )
  return unwrapAtlas(body)
}

// ---------------------------------------------------------------------------
// 业务单元（归属维度）
//
// 与业务域（架构树）正交：业务单元回答「这笔资源算谁的账」。
// 写请求经 BFF 显式路由，BFF 负责注入 X-Actor 与 tenant。
// ---------------------------------------------------------------------------

export interface BusinessUnitItem {
  id: string
  name: string
  externalId: string | null
  sourceSystem: string | null
  origin: string
  parentId: string | null
  state: string
  hostCount: number
  serviceCount: number
  createdAt: string
  updatedAt: string
}

export interface BusinessMembershipItem {
  id: string
  businessUnitId: string
  targetKind: string
  targetId: string
  targetName: string | null
  source: string
  confidence: string
  primary: boolean
  allocationWeight: number | null
  rule: string | null
  validFrom: string
  validTo: string | null
}

export async function getBusinessUnits(): Promise<BusinessUnitItem[]> {
  const body = await request<AtlasEnvelope<{ units: BusinessUnitItem[] }>>(
    '/api/atlas/business-units?limit=500',
  )
  return unwrapAtlas(body).units
}

export async function getBusinessMemberships(): Promise<BusinessMembershipItem[]> {
  const body = await request<AtlasEnvelope<{ memberships: BusinessMembershipItem[] }>>(
    '/api/atlas/business-memberships?limit=500',
  )
  return unwrapAtlas(body).memberships
}

/** 业务单元结构图：主机 / 服务 / 网段 / 网域。 */
export interface BusinessUnitTopologyNode {
  /** `"<kind>:<uuid>"`，跨类型不撞 id。 */
  id: string
  kind: 'host' | 'service' | 'network_segment' | 'network_domain' | string
  label: string
  properties?: Record<string, unknown> | null
}

export interface BusinessUnitTopologyEdge {
  id: string
  kind: 'host_network_assoc' | 'network_domain_assoc' | 'host_service_assoc' | string
  source: string
  target: string
}

export interface BusinessUnitTopology {
  businessUnit: { id: string; name: string }
  nodes: BusinessUnitTopologyNode[]
  edges: BusinessUnitTopologyEdge[]
  metadata: {
    hostCount: number
    serviceCount: number
    segmentCount: number
    domainCount: number
    generatedAt: string
    truncated: boolean
  }
}

export async function getBusinessUnitTopology(id: string): Promise<BusinessUnitTopology> {
  const body = await request<AtlasEnvelope<BusinessUnitTopology>>(
    `/api/atlas/business-units/${encodeURIComponent(id)}/topology`,
  )
  return unwrapAtlas(body)
}

export async function getBusinessUnit(
  id: string,
): Promise<{ unit: BusinessUnitItem; memberships: BusinessMembershipItem[] }> {
  const body = await request<
    AtlasEnvelope<{ unit: BusinessUnitItem; memberships: BusinessMembershipItem[] }>
  >(`/api/atlas/business-units/${encodeURIComponent(id)}`)
  return unwrapAtlas(body)
}

export async function createBusinessUnit(input: {
  name: string
  externalId?: string | null
  sourceSystem?: string | null
  parentId?: string | null
}): Promise<BusinessUnitItem> {
  const body = await request<AtlasEnvelope<BusinessUnitItem>>('/api/atlas/business-units', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
  return unwrapAtlas(body)
}

export async function updateBusinessUnit(
  id: string,
  input: { name?: string; parentId?: string | null },
): Promise<BusinessUnitItem> {
  const body = await request<AtlasEnvelope<BusinessUnitItem>>(
    `/api/atlas/business-units/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    },
  )
  return unwrapAtlas(body)
}

export async function retireBusinessUnit(id: string): Promise<void> {
  await request<AtlasEnvelope<unknown>>(
    `/api/atlas/business-units/${encodeURIComponent(id)}/retire`,
    { method: 'POST' },
  )
}

export async function upsertBusinessMembership(input: {
  businessUnitId: string
  targetKind: string
  targetId: string
  primary?: boolean
  allocationWeight?: number | null
}): Promise<BusinessMembershipItem> {
  const body = await request<AtlasEnvelope<BusinessMembershipItem>>(
    '/api/atlas/business-memberships',
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    },
  )
  return unwrapAtlas(body)
}

export async function closeBusinessMembership(id: string): Promise<void> {
  await request<AtlasEnvelope<unknown>>(
    `/api/atlas/business-memberships/${encodeURIComponent(id)}`,
    { method: 'DELETE' },
  )
}

// ---------------------------------------------------------------------------
// 安全访问单元（命名的地址集合）
//
// 单元只表达「一组源地址」：成员可以是主机（按主机当前的私网地址解析）、
// 字面 IP 或 CIDR；端口 / 协议 / 方向交给下游策略。生效集合为空 = 拒绝全部
// （fail-closed），不能当作「不限制」。写请求同样经 BFF 显式路由，
// `X-Actor` 与客户由 BFF 注入。
// ---------------------------------------------------------------------------

export interface SecureAccessUnitItem {
  id: string
  name: string
  purpose: string | null
  /** 单元编码（业务键，人类可读），创建后不可改；导出 ZTNA 时的节点 id 后缀。 */
  code: string | null
  sourceSystem: string | null
  /** `manual` / `imported`。 */
  origin: string
  /** 由业务单元导入时记录的种子；`manual` 单元为 null。 */
  sourceBusinessUnitId: string | null
  /** 所属安全访问系统（导出的上一层分组）；未归系统为 null。 */
  systemId: string | null
  /** `pinned`（导入时快照，默认）/ `tracking`（跟随，预留）。 */
  evalMode: string
  /** `active` / `retired`。 */
  state: string
  memberCount: number
  createdAt: string
  updatedAt: string
}

export interface SecureAccessMemberItem {
  id: string
  unitId: string
  /** `host` / `ip` / `cidr`。 */
  targetKind: string
  hostId: string | null
  addr: string | null
  addressFamily: string | null
  /** `private` / `public` / `elastic` / `unknown`。 */
  addressClasses: string[]
  ifaceName: string | null
  segmentId: string | null
  /** `manual` / `imported`。 */
  source: string
  sourceBusinessUnitId: string | null
  /** `active` / `excluded`；已关闭的成员由 `validTo` 表达。 */
  state: string
  validFrom: string
  validTo: string | null
}

export interface SecureAccessEffectiveIpItem {
  addr: string
  /** `ipv4` / `ipv6`。 */
  family: string
  /** `private` / `public` / `elastic` / `unknown`。 */
  addressClass: string
  hostId: string | null
  /** `observed` / `cloud` / `elastic` / `manual`。 */
  origin: string
}

export interface SecureAccessEffectiveIps {
  unitId: string
  /** `pinned` / `tracking`。 */
  mode: string
  resolvedAt: string
  /** 始终为 `deny`：空集合 = 拒绝全部。 */
  emptyMeans: string
  entries: SecureAccessEffectiveIpItem[]
}

export async function getSecureAccessUnits(): Promise<SecureAccessUnitItem[]> {
  const body = await request<AtlasEnvelope<{ units: SecureAccessUnitItem[] }>>(
    '/api/atlas/secure-access-units?limit=500',
  )
  return unwrapAtlas(body).units
}

export async function getSecureAccessUnit(
  id: string,
): Promise<{ unit: SecureAccessUnitItem; members: SecureAccessMemberItem[] }> {
  const body = await request<
    AtlasEnvelope<{ unit: SecureAccessUnitItem; members: SecureAccessMemberItem[] }>
  >(`/api/atlas/secure-access-units/${encodeURIComponent(id)}`)
  return unwrapAtlas(body)
}

export async function createSecureAccessUnit(input: {
  name: string
  purpose?: string | null
  code?: string | null
  sourceSystem?: string | null
  evalMode?: string
  systemId?: string | null
}): Promise<SecureAccessUnitItem> {
  const body = await request<AtlasEnvelope<SecureAccessUnitItem>>(
    '/api/atlas/secure-access-units',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    },
  )
  return unwrapAtlas(body)
}

export async function updateSecureAccessUnit(
  id: string,
  input: { name?: string; purpose?: string | null; evalMode?: string; systemId?: string | null },
): Promise<SecureAccessUnitItem> {
  const body = await request<AtlasEnvelope<SecureAccessUnitItem>>(
    `/api/atlas/secure-access-units/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    },
  )
  return unwrapAtlas(body)
}

export async function retireSecureAccessUnit(id: string): Promise<void> {
  await request<AtlasEnvelope<unknown>>(
    `/api/atlas/secure-access-units/${encodeURIComponent(id)}/retire`,
    { method: 'POST' },
  )
}

/** 安全访问系统：环境（单元）的上一层分组，导 ZTNA 资产模型时用。 */
export interface SecureAccessSystemItem {
  id: string
  name: string
  /** `active` / `retired`。 */
  state: string
  unitCount: number
  createdAt: string
  updatedAt: string
}

export async function getSecureAccessSystems(): Promise<SecureAccessSystemItem[]> {
  const body = await request<AtlasEnvelope<{ systems: SecureAccessSystemItem[] }>>(
    '/api/atlas/secure-access-systems?limit=500',
  )
  return unwrapAtlas(body).systems
}

export async function createSecureAccessSystem(input: {
  name: string
}): Promise<SecureAccessSystemItem> {
  const body = await request<AtlasEnvelope<SecureAccessSystemItem>>(
    '/api/atlas/secure-access-systems',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    },
  )
  return unwrapAtlas(body)
}

export async function updateSecureAccessSystem(
  id: string,
  input: { name: string },
): Promise<SecureAccessSystemItem> {
  const body = await request<AtlasEnvelope<SecureAccessSystemItem>>(
    `/api/atlas/secure-access-systems/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    },
  )
  return unwrapAtlas(body)
}

export async function retireSecureAccessSystem(id: string): Promise<void> {
  await request<AtlasEnvelope<unknown>>(
    `/api/atlas/secure-access-systems/${encodeURIComponent(id)}/retire`,
    { method: 'POST' },
  )
}

export async function getSecureAccessEffectiveIps(
  id: string,
  mode?: 'pinned' | 'live',
): Promise<SecureAccessEffectiveIps> {
  const suffix = mode ? `?mode=${mode}` : ''
  const body = await request<AtlasEnvelope<SecureAccessEffectiveIps>>(
    `/api/atlas/secure-access-units/${encodeURIComponent(id)}/effective-ips${suffix}`,
  )
  return unwrapAtlas(body)
}

/** 确认并固化 `pinned` 快照；返回固化后的生效集合。 */
export async function pinSecureAccessUnit(id: string): Promise<SecureAccessEffectiveIps> {
  const body = await request<AtlasEnvelope<SecureAccessEffectiveIps>>(
    `/api/atlas/secure-access-units/${encodeURIComponent(id)}/pin`,
    { method: 'POST' },
  )
  return unwrapAtlas(body)
}

export async function importSecureAccessFromBusinessUnit(input: {
  unitId: string
  businessUnitId: string
  ifaceName?: string | null
  segmentId?: string | null
  addressClasses?: string[]
}): Promise<{ imported: number; skipped: number }> {
  const body = await request<AtlasEnvelope<{ imported: number; skipped: number }>>(
    '/api/atlas/secure-access-units/import-from-business-unit',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    },
  )
  return unwrapAtlas(body)
}

export async function upsertSecureAccessMember(input: {
  unitId: string
  targetKind: string
  hostId?: string | null
  addr?: string | null
  addressClasses?: string[]
  ifaceName?: string | null
  segmentId?: string | null
  state?: string
}): Promise<SecureAccessMemberItem> {
  const body = await request<AtlasEnvelope<SecureAccessMemberItem>>(
    '/api/atlas/secure-access-members',
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    },
  )
  return unwrapAtlas(body)
}

export async function closeSecureAccessMember(id: string): Promise<void> {
  await request<AtlasEnvelope<unknown>>(
    `/api/atlas/secure-access-members/${encodeURIComponent(id)}`,
    { method: 'DELETE' },
  )
}

export async function excludeSecureAccessMember(id: string): Promise<SecureAccessMemberItem> {
  const body = await request<AtlasEnvelope<SecureAccessMemberItem>>(
    `/api/atlas/secure-access-members/${encodeURIComponent(id)}/exclude`,
    { method: 'POST' },
  )
  return unwrapAtlas(body)
}

/**
 * 资产拓扑里的一台主机（只取「怎么区分云资产」和「最近一次观测」要用的字段）。
 *
 * `cloudAccount` 才是云账号采集的标记；`cloudInstanceId` 端侧也会带，不能当判据。
 */
export interface AtlasHostItem {
  id: string
  hostName: string
  machineId: string | null
  /** 系统产品名（`Ubuntu` / `macOS`）；老快照没有就是 null。 */
  osName?: string | null
  osVersion?: string | null
  arch?: string | null
  /** 平台（`linux` / `macos` / `windows`）；服务端按 `os.type` 归一，老快照为 null。 */
  platform?: string | null
  cloudInstanceId: string | null
  cloudAccount: string | null
  observationState: string
  /** 最近一次（云侧或端侧的）库存观测时间；没有就是 null。 */
  lastInventoryAt: string | null
  stale: boolean
  /** 退役时间（`staleAt`）；未退役为 null。 */
  staleAt: string | null
  /**
   * 退役候选：未退役，且长期（服务端定为 3 天）没有任何来源刷新。
   *
   * 阈值由服务端定，前端不要拿 `lastInventoryAt` 再算一遍。
   */
  unobserved: boolean
}

/**
 * 一个 VPC 的网络/设备图：VPC → 子网 → 主机 + 绑在主机上的公网 IP。
 *
 * 与列表接口的区别：列表给的是「有哪些」，这张图给的是「谁在哪个子网、谁有公网入口」。
 * 退役对象不上图（后端已按 `stale_at` 过滤）。
 */
export async function getNetworkDomainTopology(
  domainId: string,
  layer: NetworkLayer = 'physical',
): Promise<HostProcessTopologyGraph> {
  const body = await request<AtlasEnvelope<HostProcessTopologyGraph>>(
    `/api/atlas/topology/network-domain/${domainId}?layer=${layer}`,
  )
  return unwrapAtlas(body)
}

/** 主机列表的生命周期口径。闭集，与服务端 `lifecycle` 参数一一对应。 */
export type { HostLifecycle } from './hostLifecycle'

/** 主机列表：网络资产页用它算「云侧最近观测 / 端侧最近上报」。 */
export async function getAtlasHosts(lifecycle?: HostLifecycle): Promise<AtlasHostItem[]> {
  const body = await request<AtlasEnvelope<{ hosts: AtlasHostItem[] }>>(hostListPath(lifecycle))
  return unwrapAtlas(body).hosts
}

/**
 * 人工确认退役：用于「既不在 agent 上报、也不在云资产快照里」的主机。
 *
 * 幂等；退役后若采集再次看到这台机会自动复活（与云侧自动退役同一语义）。
 * 服务端会拒绝仍在被观测的主机（409），所以调用方不用再判一遍。
 */
export async function retireHost(hostId: string): Promise<void> {
  await request<AtlasEnvelope<unknown>>(retireHostPath(hostId), {
    method: 'POST',
  })
}

// ---------------------------------------------------------------------------
// 软件资产（按主机 / 按软件）
//
// 数据来自 atlas 的只读接口，经 BFF 的 `/api/atlas/*` 代理。
// **口径**：只算现役实例（此刻在跑/在用的软件），不是“装过”；
// 列表里没有某项**不等于**机器上没装（只有对外监听 / 属于治理类别才进清单）。
// ---------------------------------------------------------------------------

export interface HostSoftwareItem {
  instanceId: string
  anchorKind: string
  anchorValue: string
  packageName: string | null
  productId: string | null
  version: string | null
  source: string | null
  role: string[]
  reason: string[]
  status: string
  /** 算不出权威 ID（hash）时的原因；有它就说明这条没有可信指纹。 */
  identityMissingReason: string | null
  firstSeenAt: string
  lastSeenAt: string
}

/** 一台主机上值得管的软件。 */
export async function getHostSoftware(hostId: string): Promise<HostSoftwareItem[]> {
  const body = await request<AtlasEnvelope<{ software: HostSoftwareItem[] }>>(
    `/api/atlas/hosts/${encodeURIComponent(hostId)}/software?limit=500`,
  )
  return unwrapAtlas(body).software
}

export interface SoftwareVersionCount {
  version: string
  hostCount: number
}

export interface SoftwareGroupItem {
  /** “同一个软件”的键（包名优先，其次产品 id，已小写）。 */
  key: string
  packageName: string | null
  productId: string | null
  hostCount: number
  exposedHostCount: number
  /** 这些主机分布在哪些平台（`linux` / `macos` / `windows`，按字母序）。 */
  platforms: string[]
  versions: SoftwareVersionCount[]
  lastSeenAt: string
}

export interface SoftwareGroupPage {
  software: SoftwareGroupItem[]
  /** 聚合后的总条数（分页前）；与 `software.length` 不同就说明只显示了前一批。 */
  total: number
  /** 有现役实例、但认不出包名/产品 id 的主机数（不进列表）。 */
  unnamedHostCount: number
  /** 扫到了上限：结果不是全量。 */
  truncated: boolean
}

/** 按软件看机器（跨主机聚合；机器数降序）。 */
export async function getSoftwareGroups(params?: {
  q?: string
  exposed?: boolean
  platform?: string
}): Promise<SoftwareGroupPage> {
  const query = new URLSearchParams()
  query.set('limit', '500')
  if (params?.q) query.set('q', params.q)
  if (params?.exposed) query.set('exposed', 'true')
  if (params?.platform) query.set('platform', params.platform)
  const body = await request<AtlasEnvelope<SoftwareGroupPage>>(
    `/api/atlas/software?${query.toString()}`,
  )
  return unwrapAtlas(body)
}

export interface SoftwareHostItem {
  hostId: string
  hostName: string
  /** 这台主机的平台（`linux` / `macos` / `windows`）；老快照为 null。 */
  platform: string | null
  anchorKind: string
  anchorValue: string
  version: string | null
  role: string[]
  reason: string[]
  status: string
  lastSeenAt: string
}

/** 某个软件出现在哪些机器上。 */
export interface SoftwareHostPage {
  hosts: SoftwareHostItem[]
  /** 持有该软件的部署位总数（分页前）。 */
  total: number
  truncated: boolean
}

/** 某个软件出现在哪些机器上。 */
export async function getSoftwareHosts(
  key: string,
  platform?: string,
): Promise<SoftwareHostPage> {
  const query = new URLSearchParams()
  query.set('key', key)
  query.set('limit', '500')
  if (platform) query.set('platform', platform)
  const body = await request<AtlasEnvelope<SoftwareHostPage>>(
    `/api/atlas/software/hosts?${query.toString()}`,
  )
  return unwrapAtlas(body)
}

// ---------------------------------------------------------------------------
// 安全相关共享库（动态库）
//
// 数据同样来自 atlas 经 BFF 代理；只包含 Linux 白名单动态库（agentd 0.77+ 上报）。
// ---------------------------------------------------------------------------

export interface LibraryVersionCount {
  version: string
  hostCount: number
}

export interface LibraryGroupItem {
  /** 小写化的 soname，用于再查「在哪些机器上」。 */
  key: string
  name: string
  packageName: string | null
  categories: string[]
  hostCount: number
  loadedHostCount: number
  /** 这些主机分布在哪些平台（`linux` / `macos` / `windows`，按字母序）。 */
  platforms: string[]
  versions: LibraryVersionCount[]
  lastSeenAt: string
}

export interface LibraryGroupPage {
  libraries: LibraryGroupItem[]
  total: number
  truncated: boolean
}

export type LibraryLoadedFilter = 'true' | 'false' | 'unknown'

/** 按动态库看机器（跨主机聚合；机器数降序）。 */
export async function getLibraries(params?: {
  q?: string
  category?: string
  loaded?: LibraryLoadedFilter
  platform?: string
}): Promise<LibraryGroupPage> {
  const query = new URLSearchParams()
  query.set('limit', '500')
  if (params?.q) query.set('q', params.q)
  if (params?.category) query.set('category', params.category)
  if (params?.loaded) query.set('loaded', params.loaded)
  if (params?.platform) query.set('platform', params.platform)
  const body = await request<AtlasEnvelope<LibraryGroupPage>>(
    `/api/atlas/libraries?${query.toString()}`,
  )
  return unwrapAtlas(body)
}

export interface LibraryHostItem {
  hostId: string
  hostName: string
  /** 这台主机的平台（`linux` / `macos` / `windows`）；老快照为 null。 */
  platform: string | null
  libraryId: string
  name: string
  path: string
  realPath: string
  category: string
  packageName: string | null
  version: string | null
  loaded: string
  loadedProcessCount: number | null
  loadedBy: string[]
  lastSeenAt: string
}

export interface LibraryHostPage {
  key: string
  name: string
  packageName: string | null
  hosts: LibraryHostItem[]
  total: number
  truncated: boolean
}

/** 某个动态库出现在哪些机器上。 */
export async function getLibraryHosts(
  key: string,
  platform?: string,
): Promise<LibraryHostPage> {
  const query = new URLSearchParams()
  query.set('key', key)
  query.set('limit', '500')
  if (platform) query.set('platform', platform)
  const body = await request<AtlasEnvelope<LibraryHostPage>>(
    `/api/atlas/libraries/hosts?${query.toString()}`,
  )
  return unwrapAtlas(body)
}
