/**
 * 「接口可用性」页的纯函数（不依赖 React），便于直接跑契约测试。
 *
 * 语义见 `doc/api-display/README.md` §5.6 / §6.3：
 * - 自检结果 `ok: null` 是「跳过」，不是失败；
 * - 失败时优先给出 `error.code` / message，而不是只摆状态码；
 * - 结论要把「令牌没过鉴权 / 角色不够 / 鉴权闸没工作」说清楚。
 */

export type HealthTone = 'green' | 'amber' | 'red' | 'gray' | 'blue'

export interface SelfCheckResultLike {
  id: string
  ok: boolean | null
  http_status: number | null
  body?: unknown
}

export interface SelfCheckReportLike {
  results: SelfCheckResultLike[]
}

/** 自检结果的色调：跳过是灰的，不能和失败混在一起。 */
export function toneForResult(result: Pick<SelfCheckResultLike, 'ok'>): HealthTone {
  if (result.ok === null) return 'gray'
  return result.ok ? 'green' : 'red'
}

/** 从错误体里取 `error.code` / message；取不到返回 null。 */
export function selfCheckErrorCode(body: unknown): string | null {
  if (!body || typeof body !== 'object') return null
  const record = body as Record<string, unknown>
  const error = record.error
  if (error && typeof error === 'object') {
    const nested = error as Record<string, unknown>
    const code = typeof nested.code === 'string' ? nested.code : null
    const message = typeof nested.message === 'string' ? nested.message : null
    if (code && message) return `${code}: ${message}`
    if (code) return code
  }
  return typeof record.code === 'string' ? record.code : null
}

/**
 * 把一组结果翻译成一句结论：
 * - 带令牌检查全 401 + 无令牌基线 401 → 令牌没通过鉴权；
 * - 出现 403 → 令牌有效，角色不够；
 * - 无令牌基线不是 401 → 鉴权闸没在工作（或路由没挂）；
 * - 其余情况不给结论。
 */
export function selfCheckConclusion(report: SelfCheckReportLike): string | null {
  const baseline = report.results.find((item) => item.id === 'no_token')
  const authed = report.results.filter((item) => item.id !== 'no_token')
  if (authed.length > 0 && authed.every((item) => item.http_status === 401)) {
    return '令牌没有通过鉴权：请确认完整性 / 有效期 / 角色。'
  }
  if (authed.some((item) => item.http_status === 403)) {
    return '令牌有效，但角色不够。'
  }
  if (baseline && baseline.http_status !== 401) {
    return '鉴权闸没在工作：无令牌基线没有返回 401（检查路由是否挂上）。'
  }
  return null
}
