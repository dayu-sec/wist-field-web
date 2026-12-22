/**
 * 软件资产页「按软件看」的软件云图数据派生（零依赖，`npm test` 直接跑）。
 *
 * 云图只做导航：按机器数取 Top N，字号分 5 档；页面负责渲染和点击跳转。
 */

export const SOFTWARE_CLOUD_LIMIT = 60

export interface SoftwareCloudSource {
  key: string
  packageName: string | null
  hostCount: number
  exposedHostCount: number
  versions: { version: string; hostCount: number }[]
}

export type SoftwareCloudSize = 1 | 2 | 3 | 4 | 5

export interface SoftwareCloudItem {
  key: string
  /** 展示名：包名优先，缺省回退 key（小写化的软件键）。 */
  label: string
  hostCount: number
  exposedHostCount: number
  exposed: boolean
  size: SoftwareCloudSize
  versionCount: number
}

export interface SoftwareCloud {
  items: SoftwareCloudItem[]
  /** 被 Top N 截掉、只出现在下方列表里的软件数。 */
  hiddenCount: number
  maxHostCount: number
}

export interface LibraryCloudSource {
  key: string
  name: string
  packageName: string | null
  hostCount: number
  loadedHostCount: number
  versions: { version: string; hostCount: number }[]
}

export interface LibraryCloudItem {
  key: string
  /** 展示名：动态库名优先，缺省回退包名 / key。 */
  label: string
  packageName: string | null
  hostCount: number
  loadedHostCount: number
  loaded: boolean
  size: SoftwareCloudSize
  versionCount: number
}

export interface LibraryCloud {
  items: LibraryCloudItem[]
  hiddenCount: number
  maxHostCount: number
}

function cloudSize(count: number, min: number, max: number): SoftwareCloudSize {
  if (max <= 0) return 1
  if (max === min) return 3
  // sqrt 归一化：长尾里中等机器数也不至于全部挤在最小字号。
  const ratio =
    (Math.sqrt(count) - Math.sqrt(min)) / (Math.sqrt(max) - Math.sqrt(min))
  if (ratio >= 0.8) return 5
  if (ratio >= 0.55) return 4
  if (ratio >= 0.3) return 3
  if (ratio >= 0.1) return 2
  return 1
}

/**
 * 生成软件云图条目。
 *
 * - 机器数降序、同数按 key 字典序（与后端列表同口径），确定性排序；
 * - 过滤空 key 与机器数为 0 的脏数据；
 * - 只取前 `limit` 条，其余用 `hiddenCount` 如实告知，不静默丢数据。
 */
export function buildSoftwareCloud(
  groups: SoftwareCloudSource[],
  limit: number = SOFTWARE_CLOUD_LIMIT,
): SoftwareCloud {
  const valid = groups.filter((group) => group.key.trim() !== '' && group.hostCount > 0)
  const sorted = [...valid].sort(
    (left, right) =>
      right.hostCount - left.hostCount ||
      (left.key < right.key ? -1 : left.key > right.key ? 1 : 0),
  )
  const maxHostCount = sorted.reduce(
    (max, group) => Math.max(max, group.hostCount),
    0,
  )
  const minHostCount = sorted.reduce(
    (min, group) => Math.min(min, group.hostCount),
    maxHostCount,
  )
  const take = Math.max(0, limit)
  const picked = sorted.slice(0, take)
  const items: SoftwareCloudItem[] = picked.map((group) => ({
    key: group.key,
    label: (group.packageName ?? '').trim() || group.key,
    hostCount: group.hostCount,
    exposedHostCount: group.exposedHostCount,
    exposed: group.exposedHostCount > 0,
    size: cloudSize(group.hostCount, minHostCount, maxHostCount),
    versionCount: group.versions.length,
  }))
  return {
    items,
    hiddenCount: Math.max(0, sorted.length - items.length),
    maxHostCount,
  }
}

/**
 * 生成动态库名字云。
 *
 * 与软件云图同一套口径：按机器数降序、同数按 key 字典序、字号 5 档、
 * 只取前 `limit` 条并如实给出 `hiddenCount`。
 */
export function buildLibraryCloud(
  groups: LibraryCloudSource[],
  limit: number = SOFTWARE_CLOUD_LIMIT,
): LibraryCloud {
  const valid = groups.filter((group) => group.key.trim() !== '' && group.hostCount > 0)
  const sorted = [...valid].sort(
    (left, right) =>
      right.hostCount - left.hostCount ||
      (left.key < right.key ? -1 : left.key > right.key ? 1 : 0),
  )
  const maxHostCount = sorted.reduce(
    (max, group) => Math.max(max, group.hostCount),
    0,
  )
  const minHostCount = sorted.reduce(
    (min, group) => Math.min(min, group.hostCount),
    maxHostCount,
  )
  const take = Math.max(0, limit)
  const picked = sorted.slice(0, take)
  const items: LibraryCloudItem[] = picked.map((group) => ({
    key: group.key,
    label: group.name.trim() || (group.packageName ?? '').trim() || group.key,
    packageName: group.packageName,
    hostCount: group.hostCount,
    loadedHostCount: group.loadedHostCount,
    loaded: group.loadedHostCount > 0,
    size: cloudSize(group.hostCount, minHostCount, maxHostCount),
    versionCount: group.versions.length,
  }))
  return {
    items,
    hiddenCount: Math.max(0, sorted.length - items.length),
    maxHostCount,
  }
}
