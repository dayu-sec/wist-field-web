// 数据库实例的视图模型：**一个实例一张卡**，与 Kafka 的 broker 卡同一套视觉。
//
// 为什么单独一层：这里要做的三件事都不该散进渲染分支 ——
// 1) 按实例聚合。`pg_io_bytes_total` 一个实例就有 14 backend × 3 op = 42 条序列，
//    直接摊成表格就是几百行指标名，人看不出「这台库现在怎么样」；
// 2) 把多序列指标收敛成一个读数：IO 按 `op` 汇总、连接数按 `state` 汇总；
// 3) 只挑人真会看的几个数。明细仍然可查（卡片下方的「全部指标」折叠区）。
//
// 纯函数、无 React：`npm test` 里逐条钉住，不靠页面截图验。

import type { MiddlewareSample } from './api'
// 显式带 `.ts` 扩展名：这个模块被 `npm test` 用 Node 直接跑（type stripping，不走打包器），
// Node 的 ESM 解析要求相对导入写全扩展名。`./format` 只有 `import type`，运行时无依赖。
import { formatBytes, formatCount, formatUptime } from './format.ts'

export type DbKind = 'mysql' | 'pg' | 'doris'

/** 中间件家族里哪些是数据库（其余的仍走通用指标表）。 */
export function isDbKind(kind: string): kind is DbKind {
  return kind === 'mysql' || kind === 'pg' || kind === 'doris'
}

/** 卡片上的一行读数。 */
export interface DbReading {
  label: string
  /** 主读数（已格式化）。 */
  value: string
  /** 右列的第二个数（已用/可用、当前/上限）：单值行留空。 */
  hint?: string
  /** 只有出问题才染色（阻塞会话 > 0 这种）；正常不刷绿。 */
  bad?: boolean
  /** 0~100 的占用条（连接数饱和度这类）。 */
  gauge?: number
}

export interface DbInstance {
  key: string
  kind: DbKind
  /** 卡片标题：Doris 只有 `be` 没有 `instance`，标题就用 BE 地址。 */
  name: string
  agent: string | null
  /** 只出现一次的指标：值可以直接当整库读数。 */
  single: Map<string, number>
  /**
   * 多序列指标按维度汇总。目前两个维度：
   * - `op`：`pg_io_bytes_total` 的 read / write / extend；
   * - `state`：`*_connections_client` 的连接状态分布。
   */
  byLabel: Map<string, Map<string, number>>
}

/**
 * 多序列指标的分组维度；没有这两类就当作单序列。
 *
 * 只认 `op` 与 `*_connections_client` 的 `state`：别把容器那种 `state`
 * （running / exited）也算进来，那是另一层语义。
 */
function dimensionOf(sample: MiddlewareSample): 'op' | 'state' | null {
  if (sample.labels.op) return 'op'
  if (sample.labels.state && sample.metric.endsWith('_client')) return 'state'
  return null
}

/** 把同一家族的序列按实例聚合；顺序稳定（按实例名），页面上不会跳。 */
export function dbInstances(kind: DbKind, rows: MiddlewareSample[]): DbInstance[] {
  const groups = new Map<string, MiddlewareSample[]>()
  for (const row of rows) {
    const key = `${row.labels.agent ?? ''}|${row.labels.be ?? ''}|${row.labels.instance ?? ''}`
    const list = groups.get(key)
    if (list) list.push(row)
    else groups.set(key, [row])
  }

  const instances: DbInstance[] = []
  for (const [key, samples] of groups) {
    const counts = new Map<string, number>()
    const single = new Map<string, number>()
    const byLabel = new Map<string, Map<string, number>>()
    let agent: string | null = null
    let be = ''
    let instance = ''
    for (const sample of samples) {
      agent ??= sample.labels.agent ?? null
      be ||= sample.labels.be ?? ''
      instance ||= sample.labels.instance ?? ''
      const dimension = dimensionOf(sample)
      const bucket = dimension ? sample.labels[dimension] : undefined
      if (dimension && bucket) {
        const slot = byLabel.get(dimension) ?? new Map<string, number>()
        slot.set(bucket, (slot.get(bucket) ?? 0) + sample.value)
        byLabel.set(dimension, slot)
        continue
      }
      counts.set(sample.metric, (counts.get(sample.metric) ?? 0) + 1)
      single.set(sample.metric, sample.value)
    }
    // 同一个指标出现多条序列（per-table 死元组、per-slot 堆积…）时，单值不可信：
    // 拿其中一条当整库读数比不显示更容易误导。这类指标只留在明细里。
    for (const [metric, count] of counts) {
      if (count > 1) single.delete(metric)
    }
    instances.push({
      key,
      kind,
      name: (kind === 'doris' ? be || instance : instance || be) || '—',
      agent,
      single,
      byLabel,
    })
  }
  return instances.sort((left, right) => left.name.localeCompare(right.name))
}

/**
 * 明细表里区分同名序列的标签串（`op=read backend=client backend`）。
 *
 * 身份类标签（agent / be / instance / tenant_id）已经在「实例」列里，不再重复；
 * 否则 `pg_io_bytes_total` 的 42 条序列在折叠区里长得一模一样。
 */
const IDENTITY_LABELS = new Set(['agent', 'be', 'instance', 'tenant_id'])

export function dbSeriesTags(sample: MiddlewareSample): string {
  const parts: string[] = []
  for (const [key, value] of Object.entries(sample.labels)) {
    if (!value || IDENTITY_LABELS.has(key)) continue
    parts.push(`${key}=${value}`)
  }
  return parts.sort().join(' ')
}

/** 实例在线状态：`null` = 没有 up 序列（不能当成离线）。 */
export function dbOnline(instance: DbInstance): boolean | null {
  const metric = instance.kind === 'doris' ? 'doris_be_up' : `${instance.kind}_up`
  const up = instance.single.get(metric)
  return up === undefined ? null : up === 1
}

/** 当前连接 / 上限 + 饱和度条。 */
function connectionReading(
  current: number | null,
  max: number | null,
): DbReading {
  const gauge =
    current !== null && max !== null && max > 0 ? (current / max) * 100 : undefined
  return {
    label: '连接',
    value: formatCount(current),
    hint: max === null ? undefined : `上限 ${formatCount(max)}`,
    gauge,
  }
}

/** 卡里的读数：按引擎挑，顺序就是阅读顺序（先状态，再压力，最后体量）。 */
export function dbCardRows(instance: DbInstance): DbReading[] {
  const one = (metric: string) => instance.single.get(metric) ?? null
  switch (instance.kind) {
    case 'mysql':
      return mysqlRows(one)
    case 'pg':
      return pgRows(instance, one)
    default:
      return dorisRows(one)
  }
}

function mysqlRows(one: (metric: string) => number | null): DbReading[] {
  const slow = one('mysql_slow_queries_total')
  const waits = one('mysql_innodb_row_lock_waits_total')
  const blocked = one('mysql_locks_blocked_sessions')
  return [
    { label: '运行时长', value: formatUptime(one('mysql_uptime_seconds')) },
    connectionReading(one('mysql_connections_current'), one('mysql_connections_max')),
    { label: '查询', value: formatCount(one('mysql_queries_total')) },
    { label: '慢查询', value: formatCount(slow), bad: (slow ?? 0) > 0 },
    { label: '行锁等待', value: formatCount(waits), bad: (waits ?? 0) > 0 },
    { label: '阻塞会话', value: formatCount(blocked), bad: (blocked ?? 0) > 0 },
    {
      label: '网络',
      value: formatBytes(one('mysql_received_bytes_total')),
      hint: `发出 ${formatBytes(one('mysql_sent_bytes_total'))}`,
    },
  ]
}

function pgRows(
  instance: DbInstance,
  one: (metric: string) => number | null,
): DbReading[] {
  const rollback = one('pg_xact_rollback_total')
  const deadlocks = one('pg_deadlocks_total')
  const blocked = one('pg_locks_blocked_sessions')
  const longest = one('pg_locks_max_blocked_query_seconds')
  // IO 是按 `op` 拆开的 42 条序列；卡片上只给「读 / 写」两个汇总数。
  const io = instance.byLabel.get('op')
  // `evict`（buffer 驱逐）平时是 0，一旦出现就是 shared_buffers 不够用的真信号，
  // 但不该在正常的卡上占位置：非 0 才露出来。
  const evict = io?.get('evict') ?? 0
  const ioHint = [`写 ${formatBytes(io?.get('write') ?? null)}`]
  if (evict > 0) ioHint.push(`驱逐 ${formatBytes(evict)}`)
  return [
    { label: '运行时长', value: formatUptime(one('pg_uptime_seconds')) },
    connectionReading(one('pg_connections_current'), one('pg_connections_max')),
    {
      label: '事务',
      value: formatCount(one('pg_xact_commit_total')),
      hint: `回滚 ${formatCount(rollback)}`,
    },
    { label: '死锁', value: formatCount(deadlocks), bad: (deadlocks ?? 0) > 0 },
    {
      label: '锁阻塞',
      value: formatCount(blocked),
      hint: blocked && longest ? `最久 ${Math.round(longest)} s` : undefined,
      bad: (blocked ?? 0) > 0,
    },
    {
      label: '检查点',
      value: formatCount(one('pg_checkpoint_requested_total')),
      hint: '按请求触发',
    },
    { label: 'WAL', value: formatBytes(one('pg_wal_bytes_total')) },
    {
      label: 'IO',
      value: formatBytes(io?.get('read') ?? null),
      hint: ioHint.join(' · '),
    },
  ]
}

function dorisRows(one: (metric: string) => number | null): DbReading[] {
  // `used_ratio` 是 0~1 的比值（spec 的 `unit: "1"`），不是百分数。
  const used = one('doris_be_used_ratio') ?? one('doris_be_max_disk_used_ratio')
  return [
    {
      label: '磁盘',
      value: formatBytes(one('doris_be_capacity_bytes')),
      hint: `可用 ${formatBytes(one('doris_be_available_bytes'))}`,
      gauge: used === null ? undefined : used * 100,
    },
    { label: '已用', value: formatBytes(one('doris_be_data_used_bytes')) },
    { label: 'Tablet', value: formatCount(one('doris_be_tablets')) },
    { label: '运行查询', value: formatCount(one('doris_be_running_queries')) },
    {
      label: '内存',
      value: formatBytes(one('doris_be_mem_used_bytes')),
      hint: `上限 ${formatBytes(one('doris_be_mem_limit_bytes'))}`,
    },
    { label: 'CPU', value: formatCount(one('doris_be_cpu_cores')), hint: '核' },
  ]
}
