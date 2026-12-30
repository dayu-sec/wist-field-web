/**
 * 软件资产「分平台呈现」的展示口径（零依赖，`npm test` 直接跑）。
 *
 * 平台由服务端按主机 `os.type` 归一成 `linux` / `macos` / `windows`；
 * 老快照没有该键时服务端给 `null`，这里显示「未知平台」，**不猜**。
 */

export interface PlatformFilterOption {
  /** 空串 = 不筛选（全部平台）。 */
  id: string
  label: string
}

export const PLATFORM_FILTERS: PlatformFilterOption[] = [
  { id: '', label: '全部平台' },
  { id: 'linux', label: 'Linux' },
  { id: 'windows', label: 'Windows' },
  { id: 'macos', label: 'macOS' },
]

const PLATFORM_LABELS: Record<string, string> = {
  linux: 'Linux',
  windows: 'Windows',
  macos: 'macOS',
}

/** 平台展示名；空值 = 「未知平台」，未知取值原样返回（不编造别名）。 */
export function platformLabel(platform: string | null | undefined): string {
  const raw = (platform ?? '').trim()
  if (!raw) return '未知平台'
  return PLATFORM_LABELS[raw.toLowerCase()] ?? raw
}

/** 主机是否命中平台筛选（空筛选 = 全部）。 */
export function matchesPlatform(
  platform: string | null | undefined,
  filter: string,
): boolean {
  const wanted = (filter ?? '').trim().toLowerCase()
  if (!wanted) return true
  return (platform ?? '').trim().toLowerCase() === wanted
}

/** 一组平台值 → 人读标签：去空、去重、保序。 */
export function platformLabels(platforms: string[] | null | undefined): string[] {
  const seen = new Set<string>()
  const labels: string[] = []
  for (const raw of platforms ?? []) {
    const label = platformLabel(raw)
    if (seen.has(label)) continue
    seen.add(label)
    labels.push(label)
  }
  return labels
}
