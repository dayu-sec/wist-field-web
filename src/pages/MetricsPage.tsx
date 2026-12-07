import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  ApiError,
  getMetrics,
  getMetricsMiddleware,
  type MetricsAgent,
  type MetricsBusiness,
  type MetricsCatalogEntry,
  type MetricsOverview,
  type MiddlewareFamily,
  type MiddlewareSample,
} from '../api'
import { formatBytes, formatByteRate, formatCount, formatRelativeTime, formatUptime } from '../format'
import {
  dbCardRows,
  dbInstances,
  dbOnline,
  dbSeriesTags,
  isDbKind,
  type DbInstance,
  type DbKind,
} from '../middlewareDb'
import {
  Badge,
  Block,
  Card,
  Empty,
  ErrorBanner,
  PageShell,
  type BadgeTone,
} from '../components/ui'

const REFRESH_MS = 30_000

/**
 * 公网流量展示下限。
 *
 * 流采集的口径是「一端是公网」，所以每台联网机器都有几十 B/s 的底噪（DNS 查询、
 * 被扫后回的 RST）。这些数是真的，但在「看这台机跑多少」这个尺子上没有意义。
 * 这里只过滤**展示**，不碰数据：阈值以上的主机照常显示，下面的行不画、并在
 * 控件旁边告诉你有几台被拦下了。
 */
const TRAFFIC_FLOORS = [
  { value: 0, label: '全部' },
  { value: 1024, label: '低于 1 KiB/s 不显示' },
  { value: 10 * 1024, label: '低于 10 KiB/s 不显示' },
  { value: 100 * 1024, label: '低于 100 KiB/s 不显示' },
  { value: 1024 * 1024, label: '低于 1 MiB/s 不显示' },
] as const

/** 中间件 tab 只数这些家族（Kafka / 容器）；数据库单开一个 tab，见 `DATABASE_GROUPS`。
 *  两者都从 `wist-metrics` spec 的家族名来，漏掉会让页签副标题误报「采集未开」。 */
const MIDDLEWARE_GROUPS = ['container', 'kafka']
const DATABASE_GROUPS = ['mysql', 'pg', 'doris']

function errorText(err: unknown): string {
  return err instanceof ApiError ? `${err.message}（${err.code}）` : String(err)
}

function formatValue(value: number | null, unit: string): string {
  if (value === null || !Number.isFinite(value)) return '—'
  switch (unit) {
    case 'percent':
      return `${value.toFixed(2)}%`
    case 'bytes':
      return formatBytes(value)
    case 'milliseconds':
      return `${value.toFixed(1)} ms`
    default:
      return Number.isInteger(value) ? String(value) : value.toFixed(2)
  }
}

/**
 * 把若干台的同一个字段加起来。
 *
 * `null` 与 `0` 是两回事：一台都没报这个维度时保持 `null`（页面显示「—」），
 * 而不是伪装成「合计为 0」。
 */
function sumDefined(
  agents: MetricsAgent[],
  pick: (agent: MetricsAgent) => number | null,
): number | null {
  let total: number | null = null
  for (const agent of agents) {
    const value = pick(agent)
    if (value === null || !Number.isFinite(value)) continue
    total = (total ?? 0) + value
  }
  return total
}

/** 采集是否在跳：窗口内一个样本都没有 = 静默（不是「值为 0」）。 */
function reportingState(agent: MetricsAgent): { tone: BadgeTone; label: string } {
  // 角标说的是 **agentd 的采集**，不是主机本身。名字里带「采集」就是为了不被误读成主机状态。
  if (agent.samples > 0) return { tone: 'green', label: '采集在报' }
  // 有序列但窗口内没有新样本：典型是 agent 停了 / 链路断了，老序列还在存储里。
  if (agent.series > 0) return { tone: 'amber', label: '采集已停' }
  return { tone: 'gray', label: '未接入' }
}

/** 四层监控：主机 → 服务 → 中间件 → 数据库，顶部 tab 切换，不堆成一整页。 */
type LayerId = 'hosts' | 'services' | 'middleware' | 'databases'

/** 采集侧的三档（tab 提示与首屏读数共用同一份口径）。 */
function fleetCounts(agents: MetricsAgent[]): {
  reporting: number
  silent: number
  noSeries: number
} {
  return {
    reporting: agents.filter((agent) => agent.samples > 0).length,
    silent: agents.filter((agent) => agent.samples === 0 && agent.series > 0).length,
    noSeries: agents.filter((agent) => agent.series === 0).length,
  }
}

/** 名字前缀分组：目录里 `system_*` 会占掉大半，分组后一眼能看出「哪几类在写」。 */
function CatalogGroup({ group, entries }: { group: string; entries: MetricsCatalogEntry[] }) {
  const series = entries.reduce((total, entry) => total + entry.series, 0)
  return (
    <details className="catalog-group" open={group === 'agent'}>
      <summary>
        <span className="catalog-group__name">{group}_*</span>
        <span className="catalog-group__meta">
          {entries.length} 个指标 · {series} 条序列
        </span>
      </summary>
      <ul className="catalog-list">
        {entries.map((entry) => (
          <li key={entry.name}>
            <code className="mono">{entry.name}</code>
            <span className="catalog-list__series">{entry.series}</span>
          </li>
        ))}
      </ul>
    </details>
  )
}

// ── 主机层：一台机一张卡，按严重程度排 ────────────────────────────────────────

type GaugeTone = 'ok' | 'warn' | 'crit' | 'none'

/** 百分比条。负载可以超过 100%（核数被跑满），条夹在 100% 不溢出。 */
function Gauge({ percent, tone }: { percent: number | null; tone: GaugeTone }) {
  const width = percent === null ? 0 : Math.max(0, Math.min(100, percent))
  return (
    <span className="gauge" aria-hidden="true">
      {percent !== null && Number.isFinite(percent) ? (
        <span className={`gauge__fill gauge__fill--${tone}`} style={{ width: `${width}%` }} />
      ) : null}
    </span>
  )
}

function percentTone(percent: number | null): GaugeTone {
  if (percent === null || !Number.isFinite(percent)) return 'none'
  if (percent >= 85) return 'crit'
  if (percent >= 70) return 'warn'
  return 'ok'
}

/** 卡片里只留整数百分比：272px 宽的卡放不下 `92.00% / 16.00 GB`。 */
function formatPercentCompact(value: number | null): string {
  return value === null || !Number.isFinite(value) ? '—' : `${Math.round(value)}%`
}

/** 负载的参照是核数：1.0 = 刚好跑满，2.0 = 平均每个核排着两个任务。 */
function loadTone(ratio: number | null): GaugeTone {
  if (ratio === null || !Number.isFinite(ratio)) return 'none'
  if (ratio >= 2) return 'crit'
  if (ratio >= 1) return 'warn'
  return 'ok'
}

function hostLabel(agent: MetricsAgent): string {
  return agent.host.hostname ?? agent.host.ip_addresses[0] ?? agent.agent_id
}

/**
 * 摘要卡上的身份：主机名 → IP → agent id。
 *
 * agent id 是关联键（和下面的主机卡对得上），但人认不出它，所以只在
 * 「名字是真的」（有 hostname 或 IP）时才把它放第二行。
 */
function hostIdentity(agent: MetricsAgent): { name: string; sub: string | null } {
  const ip = agent.host.ip_addresses.join(', ')
  if (agent.host.hostname) return { name: agent.host.hostname, sub: ip || agent.agent_id }
  if (ip) return { name: ip, sub: agent.agent_id }
  return { name: agent.agent_id, sub: null }
}

/** 1m 负载 / 核数。核数未知时不拿原始负载假装成利用率。 */
function loadRatio(agent: MetricsAgent): number | null {
  const load = agent.host.load_1m
  const cores = agent.cpu_cores
  if (load === null || cores === null || !Number.isFinite(cores) || cores <= 0) return null
  return load / cores
}

/**
 * 挂载点的说法。
 *
 * agentd 报最紧的文件系统时，`/` 与系统盘是同一个东西 —— 直接画出来就成了「61% / /」。
 * 空字符串同理（不能当 `null` 处理，否则 `??` 不会兜底）。
 */
function mountName(mount: string | null): string {
  const trimmed = (mount ?? '').trim()
  return trimmed && trimmed !== '/' ? trimmed : '系统盘'
}

/** 公网读数的「较大方向」（字节/秒）：两个方向都没采集时为 `null`。 */
function trafficPeak(agent: MetricsAgent): number | null {
  const rx = agent.host.internet_receive_bytes_per_second ?? null
  const tx = agent.host.internet_transmit_bytes_per_second ?? null
  if (rx === null && tx === null) return null
  return Math.max(rx ?? 0, tx ?? 0)
}

/** 这台机最坏的一个读数（负载按核数折算成百分比），用于排序与摘要。 */
function hostPressure(agent: MetricsAgent): number | null {
  const ratio = loadRatio(agent)
  const readings = [
    ratio === null ? null : ratio * 100,
    agent.host.memory_usage_percent,
    agent.host.disk_usage_percent,
    agent.host.filesystem_usage_percent,
  ].filter((value): value is number => value !== null && Number.isFinite(value))
  return readings.length === 0 ? null : Math.max(...readings)
}

/**
 * 主机墙的顺序就是严重程度：静默/无序列在前，然后按最坏读数降序。
 *
 * 「有问题的永远在前几台」是这一层的核心承诺 —— 所以不把排序交给用户点。
 */
function sortBySeverity(agents: MetricsAgent[]): MetricsAgent[] {
  const silent = (agent: MetricsAgent) => (agent.samples > 0 ? 1 : 0)
  const score = (agent: MetricsAgent) => hostPressure(agent) ?? -1
  return [...agents].sort(
    (left, right) =>
      silent(left) - silent(right) ||
      score(right) - score(left) ||
      hostLabel(left).localeCompare(hostLabel(right)),
  )
}

/**
 * 一台主机卡：身份（主机名 + IP）+ 三条读数。
 *
 * 读数用**实心条**（与中间件卡的 gauge 同一个组件、同一套规格）：条的长度是「多满」，
 * 颜色是严重度，右边对齐的读数是精确值。
 *
 * 卡本身不是按钮：它的职责是「一眼看清」，不承担导航。从服务页 / 上方读数卡点过来时，
 * 用 `--selected` 高亮加 `scrollIntoView` 把那张卡带到视野里。
 */
function HostCard({
  agent,
  selected,
  trafficFloor,
}: {
  agent: MetricsAgent
  selected: boolean
  /** 公网读数的展示下限（字节/秒）；0 = 不过滤。 */
  trafficFloor: number
}) {
  const host = agent.host
  const silent = agent.samples === 0
  const neverReported = agent.series === 0
  const ratio = loadRatio(agent)
  const memory = host.memory_usage_percent
  // 磁盘看「最紧的那个」：系统盘满了是事故，/data 满了也是事故。
  const disk = host.disk_usage_percent
  const filesystem = host.filesystem_usage_percent
  const tightest = Math.max(disk ?? -1, filesystem ?? -1)
  const diskPercent = tightest < 0 ? null : tightest
  const diskHint =
    filesystem !== null && filesystem >= (disk ?? -1) ? mountName(host.filesystem_mount) : '系统盘'
  const hasFacts = host.hostname !== null || host.load_1m !== null || memory !== null
  // 主标题给人认的名字（主机名 / IP），agent id 退到右边当关联键（见 `hostIdentity`）。
  const identity = hostIdentity(agent)
  const addr = identity.sub ?? ''
  // 三条读数各自的严重度：条、读数和标签是同一个颜色，一个语义只给一处颜色。
  const loadLevel = loadTone(ratio)
  const memoryLevel = percentTone(memory)
  const diskLevel = percentTone(diskPercent)
  // 公网出入流量：只含「一端是公网」的流量（agentd 的 eBPF 流采集口径）；
  // 流采集没跑时没有序列，这时整行不出现 —— 不把「没采集」画成「0」。
  // `?? null` 兜住老 BFF 不返回这两个键的情形（滚动升级期间）。
  const internetRx = host.internet_receive_bytes_per_second ?? null
  const internetTx = host.internet_transmit_bytes_per_second ?? null
  const peak = trafficPeak(agent)
  // 过滤只影响这一行的「画不画」，不影响卡片其它读数。
  const hasTraffic = peak !== null && peak >= trafficFloor

  return (
    <div
      id={`host-card-${agent.agent_id}`}
      className={selected ? 'host-card host-card--selected' : 'host-card'}
    >
      <span className="host-card__head">
        <strong className="host-card__name">{identity.name}</strong>
        {addr ? <span className="host-card__addr mono">{addr}</span> : null}
      </span>

      <span className="host-card__os">
        {[host.os, host.arch, host.kernel].filter(Boolean).join(' / ') || 'OS / 内核未上报'}
      </span>

      {silent && !neverReported ? (
        <span className="host-card__stale">采集已停：下面是最后一次上报的值</span>
      ) : null}

      {hasFacts ? (
        <span className="host-card__rows">
          <span className="host-row">
            <span className="host-row__label">负载 1m</span>
            <Gauge percent={ratio === null ? null : ratio * 100} tone={loadLevel} />
            <span className={`host-row__num host-row__num--${loadLevel}`}>
              {host.load_1m === null ? '—' : host.load_1m.toFixed(2)}
            </span>
            <span className="host-row__hint">
              {host.load_1m !== null && agent.cpu_cores ? `/ ${Math.round(agent.cpu_cores)} 核` : ''}
            </span>
          </span>
          <span className="host-row">
            <span className="host-row__label">内存</span>
            <Gauge percent={memory} tone={memoryLevel} />
            <span className={`host-row__num host-row__num--${memoryLevel}`}>{formatPercentCompact(memory)}</span>
            <span className="host-row__hint">
              {host.memory_total_bytes === null ? '' : `/ ${formatBytes(host.memory_total_bytes)}`}
            </span>
          </span>
          <span className="host-row">
            <span className="host-row__label">磁盘</span>
            <Gauge percent={diskPercent} tone={diskLevel} />
            <span className={`host-row__num host-row__num--${diskLevel}`}>{formatPercentCompact(diskPercent)}</span>
            <span className="host-row__hint">{diskPercent === null ? '' : `/ ${diskHint}`}</span>
          </span>
        </span>
      ) : (
        <span className="host-card__norows">
          {neverReported
            ? '还没有采到这台机的任何指标（agent 未接入 / 未推数据）。'
            : '只有自观测：这台 agentd 没报宿主侧指标（system_* / process_*）。'}
        </span>
      )}

      {hasTraffic ? (
        <span className="host-traffic">
          <span className="host-traffic__label">公网</span>
          <span className="host-traffic__item">
            <span className="host-traffic__dir">↓ 入</span>
            <span className="host-traffic__num">{formatByteRate(internetRx)}</span>
          </span>
          <span className="host-traffic__item">
            <span className="host-traffic__dir">↑ 出</span>
            <span className="host-traffic__num">{formatByteRate(internetTx)}</span>
          </span>
        </span>
      ) : null}

      <span className="host-card__foot">
        <span>{formatUptime(host.uptime_seconds)}</span>
        <span>{host.processes === null ? '进程数未采集' : `${Math.round(host.processes)} 进程`}</span>
      </span>
    </div>
  )
}

/** 首屏四个读数：全部是运维口径，点一下把那张主机卡滚到视野中央。 */
function FleetSummary({
  agents,
  counts,
  windowMinutes,
  onSelect,
}: {
  agents: MetricsAgent[]
  counts: { reporting: number; silent: number; noSeries: number }
  windowMinutes: number
  onSelect: (agentId: string) => void
}) {
  const { reporting, silent, noSeries } = counts

  const pick = (score: (agent: MetricsAgent) => number | null): MetricsAgent | null => {
    let best: MetricsAgent | null = null
    let bestScore = Number.NEGATIVE_INFINITY
    for (const agent of agents) {
      const value = score(agent)
      if (value === null || !Number.isFinite(value)) continue
      if (value > bestScore) {
        best = agent
        bestScore = value
      }
    }
    return best
  }

  const topLoad = pick(loadRatio)
  const topMemory = pick((agent) => agent.host.memory_usage_percent)
  const topDisk = pick((agent) =>
    Math.max(agent.host.disk_usage_percent ?? -1, agent.host.filesystem_usage_percent ?? -1) < 0
      ? null
      : Math.max(
          agent.host.disk_usage_percent ?? -1,
          agent.host.filesystem_usage_percent ?? -1,
        ),
  )

  const hostCard = (
    label: string,
    agent: MetricsAgent | null,
    detail: (agent: MetricsAgent) => string,
    tone?: 'warn' | 'crit',
  ) => {
    if (!agent) {
      return (
        <div className="metric">
          <span className="metric__label">{label}</span>
          <span className="metric__value">—</span>
          <span className="metric__hint">这一维还没有数据</span>
        </div>
      )
    }
    const identity = hostIdentity(agent)
    return (
      <button type="button" className="metric metric--action" onClick={() => onSelect(agent.agent_id)}>
        <span className="metric__label">{label}</span>
        <span className={`metric__value metric__value--mono${tone ? ` metric__value--${tone}` : ''}`}>
          {identity.name}
        </span>
        {identity.sub ? <span className="metric__sub mono">{identity.sub}</span> : null}
        <span className="metric__hint">{detail(agent)}</span>
      </button>
    )
  }

  const critOrNone = (tone: GaugeTone): 'crit' | undefined => (tone === 'crit' ? 'crit' : undefined)
  const diskPercentOf = (agent: MetricsAgent) => {
    const tightest = Math.max(
      agent.host.disk_usage_percent ?? -1,
      agent.host.filesystem_usage_percent ?? -1,
    )
    return tightest < 0 ? null : tightest
  }

  return (
    <div className="metrics">
      <div className="metric">
        <span className="metric__label">采集状态</span>
        <span className="metric__value">
          {reporting}
          <span className="metric__unit">/ {agents.length} 台在报</span>
        </span>
        <span className="metric__hint">
          静默 {silent} · 无序列 {noSeries} · 采样窗口 {windowMinutes} 分钟（窗口内没有样本 = 断了一块，不是「值为 0」）
        </span>
      </div>
      {hostCard(
        '负载最高',
        topLoad,
        (agent) => {
          const ratio = loadRatio(agent)
          const cores = agent.cpu_cores ? `${Math.round(agent.cpu_cores)} 核` : '核数未知'
          const load = agent.host.load_1m === null ? '—' : agent.host.load_1m.toFixed(2)
          return ratio === null
            ? `1m ${load} · ${cores}`
            : `1m ${load} / ${cores} · ${(ratio * 100).toFixed(0)}%`
        },
        critOrNone(loadTone(topLoad ? loadRatio(topLoad) : null)),
      )}
      {hostCard(
        '内存最紧',
        topMemory,
        (agent) => {
          const used = agent.host.memory_usage_percent
          const total = agent.host.memory_total_bytes
          return total === null
            ? formatValue(used, 'percent')
            : `${formatValue(used, 'percent')} · 共 ${formatBytes(total)}`
        },
        critOrNone(percentTone(topMemory?.host.memory_usage_percent ?? null)),
      )}
      {hostCard(
        '磁盘最紧',
        topDisk,
        (agent) => {
          const disk = agent.host.disk_usage_percent
          const filesystem = agent.host.filesystem_usage_percent
          const where =
            filesystem !== null && filesystem >= (disk ?? -1)
              ? mountName(agent.host.filesystem_mount)
              : '系统盘'
          return `${formatValue(diskPercentOf(agent), 'percent')} · ${where}`
        },
        critOrNone(percentTone(topDisk ? diskPercentOf(topDisk) : null)),
      )}
    </div>
  )
}

/** 服务层的一行：按 `app`（用途）分组后的一组实例。 */
interface ServiceRow {
  app: string
  hosts: number
  reporting: number
  processes: number | null
  cpuPercent: number | null
  memoryBytes: number | null
  series: number
}

/** 服务层：`app` 表达用途，同一用途可能落在多台主机上。 */
function serviceRows(agents: MetricsAgent[]): ServiceRow[] {
  const groups = new Map<string, MetricsAgent[]>()
  for (const agent of agents) {
    const app = agent.labels.app ?? ''
    const bucket = groups.get(app) ?? []
    bucket.push(agent)
    groups.set(app, bucket)
  }
  return [...groups.entries()]
    .map(([app, members]) => ({
      app,
      hosts: members.length,
      reporting: members.filter((agent) => agent.samples > 0).length,
      processes: sumDefined(members, (agent) => agent.host.processes),
      cpuPercent: sumDefined(members, (agent) => agent.cpu_percent),
      memoryBytes: sumDefined(members, (agent) => agent.memory_bytes),
      series: members.reduce((total, agent) => total + agent.series, 0),
    }))
    // 有缺口的排前面：某套服务少了一台在报，比它占多少 CPU 更值得先看。
    .sort(
      (left, right) =>
        left.reporting - left.hosts - (right.reporting - right.hosts) ||
        (right.cpuPercent ?? -1) - (left.cpuPercent ?? -1) ||
        left.app.localeCompare(right.app),
    )
}

/**
 * 中间件层：Kafka 按 broker 画卡，其余家族（容器）走通用指标表。
 *
 * 数据库不在这里 —— 它有独立的 tab（`DatabasesPanel`）：一个实例一张卡，
 * 与 broker 同一套视觉，但读数口径完全不同，混在一个 tab 里两边都不好读。
 */
function MiddlewarePanel({
  families,
  hostNames,
}: {
  families: MiddlewareFamily[]
  hostNames: Map<string, string>
}) {
  const kafka = families.find((family) => family.kind === 'kafka')
  // 剩下的家族（容器等）仍然是一张通用表：它们没有「实例」这个概念可拼。
  const tables = families.filter(
    (family) => !isDbKind(family.kind) && family.kind !== 'kafka' && family.metrics.length > 0,
  )
  const quiet = families.filter(
    (family) => !isDbKind(family.kind) && family.kind !== 'kafka' && family.metrics.length === 0,
  )

  return (
    <div className="stack">
      {kafka && kafka.metrics.length > 0 ? (
        <KafkaPanel rows={kafka.metrics} hostNames={hostNames} />
      ) : (
        <Empty
          title="Kafka 还没有数据"
          hint="契约在、采集没开：需要 agentd 开 Kafka provider（协议探针，不依赖 exporter）。"
        />
      )}

      {tables.map((family) => (
        <div key={family.kind}>
          <h3 className="mw__title">{family.label}</h3>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>指标</th>
                  <th>实例</th>
                  <th>值</th>
                </tr>
              </thead>
              <tbody>
                {family.metrics.map((row, index) => (
                  <tr key={`${row.metric}-${row.labels.instance ?? index}`}>
                    <td>
                      <code className="mono">{row.metric}</code>
                    </td>
                    <td>
                      <code className="mono">{row.labels.instance ?? '—'}</code>
                    </td>
                    <td>{formatNumber(row.value)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ))}

      {quiet.length > 0 ? (
        <p className="muted section-note">
          未采集：{quiet.map((family) => family.label).join(' · ')} ——
          契约（wist-metrics 的 spec 表）已经在，agentd 打开对应 provider 后这里会自动出现。
        </p>
      ) : null}
    </div>
  )
}

/** 数据库 tab：每个有数据的引擎一段，一实例一张卡；没数据的引擎单列一句。 */
function DatabasesPanel({
  families,
  hostNames,
}: {
  families: MiddlewareFamily[]
  hostNames: Map<string, string>
}) {
  const live = families.filter((family) => isDbKind(family.kind) && family.metrics.length > 0)
  const quiet = families.filter((family) => isDbKind(family.kind) && family.metrics.length === 0)
  return (
    <div className="stack">
      {live.map((family) => (
        <DatabasePanel key={family.kind} family={family} hostNames={hostNames} />
      ))}
      {quiet.length > 0 ? (
        <p className="muted section-note">
          未采集：{quiet.map((family) => family.label).join(' · ')} ——
          契约（wist-metrics 的 spec 表）已经在，agentd 打开对应 provider 后这里会自动出现。
        </p>
      ) : null}
    </div>
  )
}

/** 一个数据库家族：头部汇总 + 一实例一张卡 + 明细折叠。 */
function DatabasePanel({
  family,
  hostNames,
}: {
  family: MiddlewareFamily
  hostNames: Map<string, string>
}) {
  const kind = family.kind as DbKind
  const instances = dbInstances(kind, family.metrics)
  const online = instances.filter((db) => dbOnline(db) === true).length
  return (
    <div>
      <div className="mw__title">
        {family.label}
        <span className="mw__summary" style={{ margin: '0 0 0 12px' }}>
          <span>
            <strong>{instances.length}</strong> 实例
          </span>
          <span className={online < instances.length ? 'mw__bad' : undefined}>
            <strong>{online}</strong> 在线
          </span>
          <span>
            <strong>{formatCount(family.metrics.length)}</strong> 条序列
          </span>
        </span>
      </div>
      <div className="mw-grid">
        {instances.map((db) => (
          <DatabaseCard
            key={db.key}
            db={db}
            hostName={db.agent ? hostNames.get(db.agent) ?? null : null}
          />
        ))}
      </div>
      <details className="details">
        <summary className="details__summary">全部指标（{family.metrics.length} 条序列）</summary>
        <div className="details__body table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>指标</th>
                <th>实例</th>
                <th>标签</th>
                <th>值</th>
              </tr>
            </thead>
            <tbody>
              {family.metrics.map((row, index) => (
                <tr key={`${row.metric}-${index}`}>
                  <td>
                    <code className="mono">{row.metric}</code>
                  </td>
                  <td>
                    <code className="mono">{row.labels.instance ?? row.labels.be ?? '—'}</code>
                  </td>
                  <td>
                    <code className="mono muted">{dbSeriesTags(row) || '—'}</code>
                  </td>
                  <td>{formatNumber(row.value)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  )
}

/** 一个数据库实例的卡（与 `KafkaPanel` 的 broker 卡同一套视觉）。 */
function DatabaseCard({ db, hostName }: { db: DbInstance; hostName: string | null }) {
  const up = dbOnline(db)
  const readings = dbCardRows(db)
  // 只画一条占用条（目前只有连接饱和度）：条是「多满」，与主机卡同一规格。
  const gauge = readings.find((reading) => reading.gauge !== undefined)?.gauge
  const states = db.byLabel.get('state')
  return (
    <div className="mw-card">
      <div className="mw-card__head">
        <strong className="mw-card__name">
          {db.name}
          <span className="mw-card__owner mono">{DB_KIND_LABEL[db.kind]}</span>
        </strong>
        <span className="mw-card__side">
          {hostName ?? db.agent ? (
            <span className="mw-card__host mono" title={db.agent ?? undefined}>
              {hostName ?? db.agent}
            </span>
          ) : null}
          {up === null ? null : (
            <span className={up ? 'mw-dot mw-dot--ok' : 'mw-dot mw-dot--crit'}>
              {up ? '在线' : '离线'}
            </span>
          )}
        </span>
      </div>
      <div className="mw-card__rows">
        {readings.map((reading) => (
          <div className="mw-row" key={reading.label}>
            <span>{reading.label}</span>
            {reading.hint ? (
              <span className={reading.bad ? 'mw__bad' : undefined}>
                <span className="mw-row__parts">
                  <span>{reading.value}</span>
                  <span className="muted">{reading.hint}</span>
                </span>
              </span>
            ) : (
              <span className={reading.bad ? 'mw__bad' : undefined}>{reading.value}</span>
            )}
          </div>
        ))}
      </div>
      {gauge === undefined ? null : (
        <span className="gauge" aria-hidden="true">
          <span
            className={`gauge__fill gauge__fill--${percentTone(gauge)}`}
            style={{ width: `${Math.min(100, Math.max(0, gauge))}%` }}
          />
        </span>
      )}
      {states && states.size > 0 ? (
        <div className="mw-card__states">
          {[...states.entries()]
            .sort(([left], [right]) => left.localeCompare(right))
            .map(([state, count]) => (
              <Badge
                key={state}
                // `idle in transaction` 是拿着事务不提交的现场，单独标黄；其余只作分布参考。
                tone={state === 'idle in transaction' ? 'amber' : 'gray'}
              >
                {state} {formatCount(count)}
              </Badge>
            ))}
        </div>
      ) : null}
    </div>
  )
}

/** 卡头里的引擎短标签：分组标题已经写了全名，这里只做扫视用的标记。 */
const DB_KIND_LABEL: Record<DbInstance['kind'], string> = {
  mysql: 'MySQL',
  pg: 'PG',
  doris: 'Doris',
}

/**
 * 一个 Kafka broker 的视图模型。
 *
 * `instance` 有两种形状：broker 级带 broker 号（`kafka:<cluster>:0`），集群级不带
 * （`kafka:<cluster>`，consumer group / 离线分区就长这样）。按 instance 直接分组会把
 * 同一台 broker 拆成两张卡，所以这里按「节点 + 集群」聚合，集群级指标回填到该节点上的
 * 每个 broker。
 */
interface KafkaBroker {
  key: string
  cluster: string
  brokerId: string
  agent: string | null
  values: Map<string, number>
  states: string[]
}

function splitKafkaInstance(instance: string): { cluster: string; brokerId: string | null } {
  const parts = instance.split(':')
  // `kafka:<cluster>:<broker>` → [kafka, cluster, broker]；集群级只有两段。
  const cluster = parts[1] ?? instance
  const brokerId = parts.length > 2 ? (parts[2] ?? '') : null
  return { cluster, brokerId }
}

function kafkaBrokers(rows: MiddlewareSample[]): KafkaBroker[] {
  const brokers = new Map<string, KafkaBroker>()
  const clusterRows: MiddlewareSample[] = []

  for (const row of rows) {
    const instance = row.labels.instance
    if (!instance) continue
    const agent = row.labels.agent ?? null
    const { cluster, brokerId } = splitKafkaInstance(instance)
    if (brokerId === null) {
      // 集群级：先记下，等 broker 都建好再回填。
      clusterRows.push(row)
      continue
    }
    const key = `${agent ?? '?'}|${cluster}|${brokerId}`
    const broker = brokers.get(key) ?? {
      key,
      cluster,
      brokerId,
      agent,
      values: new Map<string, number>(),
      states: [],
    }
    broker.values.set(row.metric, row.value)
    brokers.set(key, broker)
  }

  for (const row of clusterRows) {
    const instance = row.labels.instance as string
    const agent = row.labels.agent ?? null
    const { cluster } = splitKafkaInstance(instance)
    let targets = [...brokers.values()].filter(
      (broker) => broker.cluster === cluster && broker.agent === agent,
    )
    // 没对上任何 broker（只有集群级序列）：造一张「集群」卡，不丢数据。
    if (targets.length === 0) {
      const key = `${agent ?? '?'}|${cluster}|`
      let created = brokers.get(key)
      if (!created) {
        created = {
          key,
          cluster,
          brokerId: '',
          agent,
          values: new Map<string, number>(),
          states: [],
        }
        brokers.set(key, created)
      }
      targets = [created]
    }
    for (const broker of targets) {
      if (row.metric === 'kafka_consumergroup_state') {
        if (row.labels.state && !broker.states.includes(row.labels.state)) {
          broker.states.push(row.labels.state)
        }
      } else {
        broker.values.set(row.metric, row.value)
      }
    }
  }

  return [...brokers.values()].sort((left, right) => left.key.localeCompare(right.key))
}

/** 一个 Kafka broker 的状态卡（按「节点 + 集群」透视，见 `kafkaBrokers`）。 */
function KafkaPanel({
  rows,
  hostNames,
}: {
  rows: MiddlewareSample[]
  hostNames: Map<string, string>
}) {
  const brokers = kafkaBrokers(rows)
  const partitions = brokers.reduce(
    (total, broker) => total + (broker.values.get('kafka_partition_count') ?? 0),
    0,
  )
  const offline = brokers.reduce(
    (total, broker) => total + (broker.values.get('kafka_partition_offline') ?? 0),
    0,
  )
  // 每个集群应当恰好一个 controller。多个集群并列时不能直接数总数（每个集群各有一个）。
  const clusters = new Map<string, number>()
  for (const broker of brokers) {
    const controllers = broker.values.get('kafka_broker_role_is_controller') === 1 ? 1 : 0
    clusters.set(broker.cluster, (clusters.get(broker.cluster) ?? 0) + controllers)
  }
  const blindClusters = [...clusters.values()].filter((count) => count === 0).length

  return (
    <div className="stack">
      <div className="mw__summary">
        <span>
          <strong>{brokers.length}</strong> broker
        </span>
        <span>
          <strong>{clusters.size}</strong> 集群
        </span>
        <span>
          <strong>{formatNumber(partitions)}</strong> 分区
        </span>
        <span className={offline > 0 ? 'mw__bad' : undefined}>
          <strong>{formatNumber(offline)}</strong> 离线分区
        </span>
        {blindClusters > 0 ? (
          <span className="mw__bad">
            <strong>{blindClusters}</strong> 个集群无 controller
          </span>
        ) : null}
      </div>

      <div className="mw-grid">
        {brokers.map((broker) => {
          const up = broker.values.get('kafka_broker_up') === 1
          const controller = broker.values.get('kafka_broker_role_is_controller') === 1
          const urp = broker.values.get('kafka_partition_under_replicated') ?? 0
          const lag = broker.values.get('kafka_consumergroup_lag')
          const size = broker.values.get('kafka_log_dir_size_bytes')
          const usable = broker.values.get('kafka_log_dir_usable_bytes')
          const usedPercent =
            size !== undefined && usable !== undefined && size + usable > 0
              ? (size / (size + usable)) * 100
              : null
          return (
            <div className="mw-card" key={broker.key}>
              <div className="mw-card__head">
                <strong className="mw-card__name">
                  {broker.brokerId ? `broker ${broker.brokerId}` : 'broker'}
                  <span className="mw-card__owner mono">{broker.cluster}</span>
                </strong>
                <span className="mw-card__side">
                  {broker.agent ? (
                    <span
                      className="mw-card__host mono"
                      title={broker.agent}
                    >
                      {hostNames.get(broker.agent) ?? broker.agent}
                    </span>
                  ) : null}
                  <span className={up ? 'mw-dot mw-dot--ok' : 'mw-dot mw-dot--crit'}>
                    {up ? '在线' : '离线'}
                  </span>
                </span>
              </div>
              <div className="mw-card__rows">
                <div className="mw-row">
                  <span>角色</span>
                  <span className={controller ? 'mw__ok' : undefined}>
                    {controller ? 'controller' : 'follower'}
                  </span>
                </div>
                <div className="mw-row">
                  <span>分区</span>
                  <span className="mw-row__parts">
                    <span>{formatNumber(broker.values.get('kafka_partition_count') ?? null)}</span>
                    {urp > 0 ? <em className="mw__bad">副本不足 {formatNumber(urp)}</em> : null}
                  </span>
                </div>
                <div className="mw-row">
                  <span>日志目录</span>
                  {/* 已用 / 可用 分两列：挤成一句右对齐的长串，两个数在卡之间都对不上。 */}
                  <span className="mw-row__parts">
                    <span>{formatBytes(size ?? null)}</span>
                    <span className="muted">可用 {formatBytes(usable ?? null)}</span>
                  </span>
                </div>
                <div className="mw-row">
                  <span>消费积压</span>
                  <span className={lag !== undefined && lag > 10_000 ? 'mw__bad' : undefined}>
                    {formatNumber(lag ?? null)}
                  </span>
                </div>
              </div>
              {usedPercent === null ? null : (
                <span className="gauge" aria-hidden="true">
                  <span
                    className={`gauge__fill gauge__fill--${percentTone(usedPercent)}`}
                    style={{ width: `${Math.min(100, Math.max(0, usedPercent))}%` }}
                  />
                </span>
              )}
              {broker.states.length > 0 ? (
                <div className="mw-card__states">
                  {broker.states.sort().map((state) => (
                    <Badge key={state} tone={state === 'stable' ? 'green' : 'amber'}>
                      {state}
                    </Badge>
                  ))}
                </div>
              ) : null}
            </div>
          )
        })}
      </div>
    </div>
  )
}

/** 大数字：`111889` → `111,889`；小数保留两位。 */
function formatNumber(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—'
  return Number.isInteger(value) ? value.toLocaleString('en-US') : value.toFixed(2)
}

export function MetricsPage() {
  const [overview, setOverview] = useState<MetricsOverview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [selected, setSelected] = useState<string | null>(null)
  const [tab, setTab] = useState<LayerId>('hosts')
  // 默认就把 DNS / 扫描这类几十 B/s 的底噪摄下去：网关上真正有流量的主机照常显示。
  const [trafficFloor, setTrafficFloor] = useState<number>(TRAFFIC_FLOORS[1].value)
  // `undefined` = 首轮还没回来，`null` = 接口失败：两者都不能当成「没采集」。
  const [middleware, setMiddleware] = useState<MiddlewareFamily[] | null | undefined>(undefined)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const value = await getMetrics()
      setOverview(value)
      setError(null)
    } catch (err) {
      setOverview(null)
      setError(errorText(err))
    } finally {
      setLoading(false)
    }
  }, [])

  // 概览 30 秒一轮：这一页看的是「现在」，手动刷新只是不想等。
  useEffect(() => {
    void load()
    const timer = window.setInterval(() => void load(), REFRESH_MS)
    return () => window.clearInterval(timer)
  }, [load])

  // 主机墙的排序：静默的、压力最大的排前面。
  const agents = useMemo(() => sortBySeverity(overview?.agents ?? []), [overview])
  // 选中的 agent 可能已经从存储里消失（换了环境 / 改名）：回落最靠前的一台。
  const activeAgentId =
    selected && agents.some((agent) => agent.agent_id === selected)
      ? selected
      : (agents[0]?.agent_id ?? null)

  // 被阈值拦下的主机数：控件旁边要说清「不是没采集，是你让它别显示」。
  const hiddenTraffic = useMemo(
    () =>
      trafficFloor <= 0
        ? 0
        : agents.filter((agent) => {
            const peak = trafficPeak(agent)
            return peak !== null && peak < trafficFloor
          }).length,
    [agents, trafficFloor],
  )
  const trafficFloorLabel =
    TRAFFIC_FLOORS.find((option) => option.value === trafficFloor)?.label ?? '全部'

  // 中间件三层的读数都不大（一次几行），跟概览一起轮询：tab 副标题要随时能说“2 broker”。
  const loadMiddleware = useCallback(async () => {
    try {
      const value = await getMetricsMiddleware()
      setMiddleware(value.families)
    } catch {
      setMiddleware(null)
    }
  }, [])

  useEffect(() => {
    void loadMiddleware()
    const timer = window.setInterval(() => void loadMiddleware(), REFRESH_MS)
    return () => window.clearInterval(timer)
  }, [loadMiddleware])

  // 选中某台机（点上方读数卡 / 服务行）→ 把那张卡滚到视野中间，不然等于没点。
  useEffect(() => {
    if (!selected) return
    document
      .getElementById(`host-card-${selected}`)
      ?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }, [selected])

  const catalogGroups = new Map<string, MetricsCatalogEntry[]>()
  for (const entry of overview?.catalog ?? []) {
    const bucket = catalogGroups.get(entry.group) ?? []
    bucket.push(entry)
    catalogGroups.set(entry.group, bucket)
  }

  const activeAgent = agents.find((agent) => agent.agent_id === activeAgentId) ?? null

  const business = overview?.business ?? []
  const unassigned = overview?.unassigned_agents ?? []
  const services = serviceRows(agents)
  const counts = useMemo(() => fleetCounts(agents), [agents])
  // tab 副标题用的 catalogue 计数（中间件接口没回来之前也能显示）。
  const middlewareCatalog = (overview?.catalog ?? []).filter((entry) =>
    MIDDLEWARE_GROUPS.includes(entry.group),
  )
  // 数据库 tab 的 catalog 计数：没数据时用来区分「契约在但采集没开」和「根本没契约」。
  const databaseCatalog = (overview?.catalog ?? []).filter((entry) =>
    DATABASE_GROUPS.includes(entry.group),
  )
  const kafkaBrokersLive = useMemo(() => {
    const kafka = middleware?.find((family) => family.kind === 'kafka')
    return kafka ? kafkaBrokers(kafka.metrics) : null
  }, [middleware])
  // 数据库有了自己的 tab：实例 / 在线数一次算清，tab 角标和面板共用。
  const databaseFamilies = useMemo(
    () => (middleware ?? []).filter((family) => isDbKind(family.kind)),
    [middleware],
  )
  const databaseCounts = useMemo(() => {
    let instances = 0
    let online = 0
    for (const family of databaseFamilies) {
      if (!isDbKind(family.kind) || family.metrics.length === 0) continue
      const kind = family.kind
      for (const db of dbInstances(kind, family.metrics)) {
        instances += 1
        if (dbOnline(db) === true) online += 1
      }
    }
    return { instances, online }
  }, [databaseFamilies])
  // 卡上写主机名而不是 `agent-host-…`：读起来才知道是哪台机器。
  const hostNames = useMemo(() => {
    const map = new Map<string, string>()
    for (const agent of agents) {
      const name = agent.host.hostname
      if (name) map.set(agent.agent_id, name)
    }
    return map
  }, [agents])
  const middlewareHint = (() => {
    if (kafkaBrokersLive && kafkaBrokersLive.length > 0) {
      const offline = kafkaBrokersLive.some(
        (broker) => (broker.values.get('kafka_partition_offline') ?? 0) > 0,
      )
      return `${kafkaBrokersLive.length} broker${offline ? ' · 有离线分区' : ''}`
    }
    return middlewareCatalog.length > 0 ? `${middlewareCatalog.length} 个指标` : '采集未开'
  })()
  const databasesHint = (() => {
    if (middleware === undefined) return '读取中'
    if (middleware === null || databaseCounts.instances === 0) {
      return databaseCatalog.length > 0 ? `${databaseCatalog.length} 个指标 · 采集未开` : '采集未开'
    }
    return `${databaseCounts.instances} 实例 · ${databaseCounts.online} 在线`
  })()
  const windowMinutes = (overview?.window_seconds ?? 300) / 60

  // 点上方读数卡 / 服务行 → 切回主机页并高亮那台（滚动由 `selected` 的 effect 负责）。
  const selectHost = useCallback((agentId: string) => {
    setTab('hosts')
    setSelected(agentId)
  }, [])

  return (
    <PageShell
      title="运行指标"
      summary="主机 → 服务 → 中间件 → 数据库四层；每 30 秒从计算区 VictoriaMetrics 刷一次。"
      actions={
        <button
          type="button"
          className="button button--ghost"
          onClick={() => void load()}
          disabled={loading}
        >
          {loading ? '加载中…' : '刷新'}
        </button>
      }
    >
      <Block wide>
        <div className="stack">
          {error ? (
            <ErrorBanner>
              {error}
              <span className="muted">
                {' '}
                —— 确认计算区的 <code className="mono">metrics</code> 起着，且数据面把
                <code className="mono">CONSOLE_VM_ENDPOINT</code> 指到了它。
              </span>
            </ErrorBanner>
          ) : null}

          {overview && agents.length === 0 ? (
            <Card title="主机">
              <Empty
                title="还没有 agent 指标"
                hint="数据面的 wparse 要把 `agent-metrics` 分组镜像到 `CONSOLE_VM_ENDPOINT`，否则这里一直是空的。"
              />
            </Card>
          ) : null}

          {agents.length > 0 ? (
            <div className="tabs" role="tablist" aria-label="监控分层">
              <button
                type="button"
                role="tab"
                id="layer-tab-hosts"
                aria-selected={tab === 'hosts'}
                aria-controls="layer-panel-hosts"
                className={`tabs__item${tab === 'hosts' ? ' tabs__item--active' : ''}`}
                onClick={() => setTab('hosts')}
              >
                <span className="tabs__label">主机</span>
                <span className="tabs__hint">
                  {agents.length} 台 · 在报 {counts.reporting}
                  {counts.silent > 0 ? ` · 静默 ${counts.silent}` : ''}
                  {counts.noSeries > 0 ? ` · 无序列 ${counts.noSeries}` : ''}
                </span>
              </button>
              <button
                type="button"
                role="tab"
                id="layer-tab-services"
                aria-selected={tab === 'services'}
                aria-controls="layer-panel-services"
                className={`tabs__item${tab === 'services' ? ' tabs__item--active' : ''}`}
                onClick={() => setTab('services')}
              >
                <span className="tabs__label">服务</span>
                <span className="tabs__hint">
                  {services.length} 条
                  {services.some((service) => service.reporting < service.hosts)
                    ? ' · 有主机不在报'
                    : ' · 全部在报'}
                </span>
              </button>
              <button
                type="button"
                role="tab"
                id="layer-tab-middleware"
                aria-selected={tab === 'middleware'}
                aria-controls="layer-panel-middleware"
                className={`tabs__item${tab === 'middleware' ? ' tabs__item--active' : ''}`}
                onClick={() => setTab('middleware')}
              >
                <span className="tabs__label">中间件</span>
                <span className="tabs__hint">{middlewareHint}</span>
              </button>
              <button
                type="button"
                role="tab"
                id="layer-tab-databases"
                aria-selected={tab === 'databases'}
                aria-controls="layer-panel-databases"
                className={`tabs__item${tab === 'databases' ? ' tabs__item--active' : ''}`}
                onClick={() => setTab('databases')}
              >
                <span className="tabs__label">数据库</span>
                <span className="tabs__hint">{databasesHint}</span>
              </button>
            </div>
          ) : null}

          {agents.length > 0 && tab === 'hosts' ? (
            <Card
              id="layer-panel-hosts"
              role="tabpanel"
              labelledBy="layer-tab-hosts"
              subtitle="卡里是主机的读数（宿主侧 system_* / process_*）：负载按核数折算（1.0 = 跑满）、内存、最紧的磁盘，每条一条实心条 + 对齐的读数；有流采集的主机多一行「公网 ↓入 / ↑出」（5 分钟均值）；采集停了会多一行提示（读数是最后一次上报的值）。卡片顺序 = 严重程度，压力大的与采集断的永远排在前面。"
            >
              <FleetSummary
                agents={agents}
                counts={counts}
                windowMinutes={windowMinutes}
                onSelect={selectHost}
              />

              <div className="traffic-filter">
                <label className="traffic-filter__field">
                  <span className="field__label">公网流量</span>
                  <select
                    value={trafficFloor}
                    onChange={(event) => setTrafficFloor(Number(event.target.value))}
                  >
                    {TRAFFIC_FLOORS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </label>
                <span className="muted">
                  {hiddenTraffic > 0
                    ? `已隐藏 ${hiddenTraffic} 台的公网读数（${trafficFloorLabel}）；其余读数不受影响。`
                    : '每台机一行「公网 ↓入 / ↑出」，5 分钟均值；只含一端是公网的流量（DNS 与扫描底噪也算）。'}
                </span>
              </div>

              <div className="host-grid">
                {agents.map((agent) => (
                  <HostCard
                    key={agent.agent_id}
                    agent={agent}
                    selected={agent.agent_id === selected}
                    trafficFloor={trafficFloor}
                  />
                ))}
              </div>

              {business.length > 0 ? (
                <div className="table-wrap">
                  <table className="table">
                    <thead>
                      <tr>
                        <th>业务归属</th>
                        <th>主机</th>
                        <th>负载 1m 峰值</th>
                        <th>内存</th>
                        <th>磁盘峰值</th>
                        <th>进程</th>
                        <th>采集目标</th>
                        <th>序列</th>
                      </tr>
                    </thead>
                    <tbody>
                      {business.map((unit) => (
                        <BusinessRowView key={unit.id} unit={unit} />
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="muted section-note">
                  还没有业务归属配置：在 <code className="mono">field-api.toml</code> 的{' '}
                  <code className="mono">[[business.units]]</code> 里把主机集合归到业务，就能按业务
                  汇总（不影响上面的读数）。
                </p>
              )}
              {unassigned.length > 0 ? (
                <div className="chips">
                  <span className="chip">
                    未归类 <strong>{unassigned.length}</strong> 台
                  </span>
                  {unassigned.map((agentId) => (
                    <span key={agentId} className="chip">
                      <code className="mono">{agentId}</code>
                    </span>
                  ))}
                </div>
              ) : null}
            </Card>
          ) : null}

          {agents.length > 0 && tab === 'services' ? (
            <Card
              id="layer-panel-services"
              role="tabpanel"
              labelledBy="layer-tab-services"
              subtitle="按 app（用途）分组：一条服务落在几台主机、有几台在报、各占多少 CPU / 内存。有缺口的排在前面。点一行跳到那台主机。"
            >
              <div className="table-wrap">
                <table className="table table--clickable">
                  <thead>
                    <tr>
                      <th>服务（app）</th>
                      <th>主机</th>
                      <th>状态</th>
                      <th>CPU</th>
                      <th>内存</th>
                      <th>进程</th>
                      <th>序列</th>
                    </tr>
                  </thead>
                  <tbody>
                    {services.map((service) => {
                      // 一行可能对应多台机：点它 = 看其中压力最大的那台。
                      const members = agents.filter(
                        (agent) => (agent.labels.app ?? '') === service.app,
                      )
                      const focus = sortBySeverity(members)[0]
                      const tone: BadgeTone =
                        service.reporting === service.hosts
                          ? 'green'
                          : service.reporting === 0
                            ? 'red'
                            : 'amber'
                      return (
                        <tr
                          key={service.app || '(未标注)'}
                          onClick={() => {
                            if (!focus) return
                            // 趋势卡已去掉：点一行 = 切回主机页并高亮那台机。
                            setTab('hosts')
                            setSelected(focus.agent_id)
                          }}
                        >
                          <td>
                            {service.app ? (
                              <code className="mono">{service.app}</code>
                            ) : (
                              <span className="muted">未标注 app</span>
                            )}
                          </td>
                          <td>{service.hosts}</td>
                          <td>
                            <Badge tone={tone}>
                              {service.reporting}/{service.hosts} 在报
                            </Badge>
                          </td>
                          <td>{formatValue(service.cpuPercent, 'percent')}</td>
                          <td>{formatValue(service.memoryBytes, 'bytes')}</td>
                          <td>{service.processes === null ? '—' : Math.round(service.processes)}</td>
                          <td>{service.series}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            </Card>
          ) : null}

          {agents.length > 0 && tab === 'middleware' ? (
            <Card
              id="layer-panel-middleware"
              role="tabpanel"
              labelledBy="layer-tab-middleware"
              subtitle="消息队列按 broker 画卡（角色 / 分区 / 副本 / 消费组 / 日志盘），卡上写清楚跑在哪台主机；每张卡的明细都能展开。"
            >
              {middleware === null ? (
                <Empty
                  title="中间件读数拿不到"
                  hint="后端 /api/metrics/middleware 没响应；先看下面的指标统计里存储是否正常。"
                />
              ) : middleware === undefined ? (
                <Empty title="正在读取中间件读数" hint="首次加载，通常一秒内回来。" />
              ) : (
                <MiddlewarePanel families={middleware} hostNames={hostNames} />
              )}
            </Card>
          ) : null}

          {agents.length > 0 && tab === 'databases' ? (
            <Card
              id="layer-panel-databases"
              role="tabpanel"
              labelledBy="layer-tab-databases"
              subtitle="一个实例一张卡：在线、连接（带饱和度条）、锁与阻塞、检查点、WAL / IO、容量与内存；多序列指标先汇总（IO 按读/写/驱逐，连接按状态），明细收进「全部指标」。"
            >
              {middleware === null ? (
                <Empty
                  title="数据库读数拿不到"
                  hint="后端 /api/metrics/middleware 没响应；先看「指标统计」里的存储状态。"
                />
              ) : middleware === undefined ? (
                <Empty title="正在读取数据库读数" hint="首次加载，通常一秒内回来。" />
              ) : (
                <DatabasesPanel families={middleware} hostNames={hostNames} />
              )}
            </Card>
          ) : null}

          {overview ? (
            <Card
              title="指标统计"
              subtitle="写入自检：指标名、序列数、采集侧开销。"
              aside={<Badge tone="gray">{overview.totals.names} 个指标 · {overview.totals.series} 序列</Badge>}
            >
              <div className="metrics">
                <div className="metric">
                  <span className="metric__label">指标名</span>
                  <span className="metric__value">{overview.totals.names}</span>
                  <span className="metric__hint">存储里出现过的名字总数</span>
                </div>
                <div className="metric">
                  <span className="metric__label">序列</span>
                  <span className="metric__value">{overview.totals.series}</span>
                  <span className="metric__hint">
                    本栈 VM 的全部序列；比网关栈少的那部分是只写那边的引擎统计
                  </span>
                </div>
                <div className="metric">
                  <span className="metric__label">在报 agent</span>
                  <span className="metric__value">{overview.totals.agents}</span>
                  <span className="metric__hint">
                    {`最近一次刷新 ${formatRelativeTime(overview.generated_at_ms)}`}
                  </span>
                </div>
                <div className="metric">
                  <span className="metric__label">采样窗口</span>
                  <span className="metric__value">
                    {windowMinutes}
                    <span className="metric__unit">分钟</span>
                  </span>
                  <span className="metric__hint">判断「在报 / 静默」用的窗口</span>
                </div>
              </div>

              {agents.length > 0 ? (
                <details className="catalog-more">
                  <summary>
                    采集侧（agent 自观测）：{agents.length} 个 agent 的 CPU / 内存 / 管理面时延
                  </summary>
                  <div className="table-wrap">
                    <table className="table table--clickable">
                      <thead>
                        <tr>
                          <th>Agent</th>
                          <th>环境</th>
                          <th>CPU</th>
                          <th>内存</th>
                          <th>核数</th>
                          <th>管理面时延</th>
                          <th>采集</th>
                          <th>序列</th>
                          <th>状态</th>
                        </tr>
                      </thead>
                      <tbody>
                        {agents.map((agent) => {
                          const state = reportingState(agent)
                          return (
                            <tr
                              key={agent.agent_id}
                              className={
                                agent.agent_id === activeAgentId ? 'table__row--selected' : undefined
                              }
                              onClick={() => setSelected(agent.agent_id)}
                            >
                              <td>
                                <code className="mono">{agent.agent_id}</code>
                              </td>
                              <td>
                                {agent.labels.env ? (
                                  <Badge tone="gray">{agent.labels.env}</Badge>
                                ) : (
                                  <span className="muted">—</span>
                                )}
                              </td>
                              <td>{formatValue(agent.cpu_percent, 'percent')}</td>
                              <td>{formatValue(agent.memory_bytes, 'bytes')}</td>
                              <td>{agent.cpu_cores ?? '—'}</td>
                              <td>{formatValue(agent.admin_latency_ms, 'milliseconds')}</td>
                              <td>
                                {agent.samples}
                                <span className="muted"> 样本</span>
                              </td>
                              <td>{agent.series}</td>
                              <td>
                                <Badge tone={state.tone}>{state.label}</Badge>
                              </td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                </details>
              ) : null}

              {overview.catalog.length > 0 ? (
                <details className="catalog-more">
                  <summary>
                    指标目录：{overview.catalog.length} 个指标名 · {overview.totals.series} 条序列（按前缀分组）
                  </summary>
                  <div className="catalog">
                    {[...catalogGroups.entries()].map(([group, entries]) => (
                      <CatalogGroup key={group} group={group} entries={entries} />
                    ))}
                  </div>
                </details>
              ) : null}
            </Card>
          ) : null}
        </div>
      </Block>
    </PageShell>
  )
}

/** 业务层的一行。`agents_missing` 是有话要说的：配置里有、存储里没有。 */
function BusinessRowView({ unit }: { unit: MetricsBusiness }) {
  return (
    <tr>
      <td>
        <strong>{unit.name}</strong>
        {unit.name !== unit.id ? <div className="table__meta">{unit.id}</div> : null}
      </td>
      <td>
        {unit.agents_present}
        {unit.agents.length > 0 ? <span className="muted">/{unit.agents.length}</span> : null}
        {unit.agents_reporting !== unit.agents_present ? (
          <div className="table__meta">在报 {unit.agents_reporting}</div>
        ) : null}
        {unit.agents_missing.length > 0 ? (
          <div className="table__meta">
            缺 <code className="mono">{unit.agents_missing.join(', ')}</code>
          </div>
        ) : null}
      </td>
      <td>{unit.load_1m_max === null ? '—' : unit.load_1m_max.toFixed(2)}</td>
      <td>
        {formatValue(unit.memory_used_bytes, 'bytes')}
        {unit.memory_total_bytes !== null ? (
          <div className="table__meta">共 {formatBytes(unit.memory_total_bytes)}</div>
        ) : null}
      </td>
      <td>{formatValue(unit.disk_usage_max, 'percent')}</td>
      <td>{unit.processes === null ? '—' : Math.round(unit.processes)}</td>
      <td>
        {unit.collect_targets === null ? '—' : Math.round(unit.collect_targets)}
        {unit.collect_dropped ? (
          <div className="table__meta">丢弃 {Math.round(unit.collect_dropped)}</div>
        ) : null}
      </td>
      <td>{unit.series}</td>
    </tr>
  )
}
