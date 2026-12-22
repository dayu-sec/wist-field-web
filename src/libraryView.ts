/**
 * 动态库页签的展示口径（零依赖，`npm test` 直接跑）。
 *
 * `loaded` 是三态：`true` / `false` / `unknown`。`unknown` 是 `/proc` 视图不完整
 * 或非 root 看不到全进程时的诚实结果，不能折叠成「未加载」。
 */

export const LIBRARY_CATEGORY_LABELS: Record<string, string> = {
  crypto: '密码学 / TLS',
  ssh: 'SSH',
  network: '网络 / TLS 客户端',
  compression: '压缩',
  xml: 'XML',
  auth: '认证 / 目录',
  image: '图像',
  database: '数据库',
  regex: '正则',
  unknown: '其他',
}

/** 类别展示名：去空、按服务端顺序去重，未知类别原样保留。 */
export function libraryCategoryLabels(
  categories: string[] | null | undefined,
): string[] {
  const seen = new Set<string>()
  const labels: string[] = []
  for (const raw of categories ?? []) {
    const key = raw.trim()
    if (!key) continue
    const label = LIBRARY_CATEGORY_LABELS[key] ?? key
    if (seen.has(label)) continue
    seen.add(label)
    labels.push(label)
  }
  return labels
}

export type LibraryLoadedLabel = '已加载' | '未加载' | '未知'

/** `loaded` 三态展示文案；不认识的值按「未知」处理，不猜成未加载。 */
export function libraryLoadedLabel(loaded: string | null | undefined): LibraryLoadedLabel {
  switch ((loaded ?? '').trim().toLowerCase()) {
    case 'true':
    case '1':
    case 'yes':
      return '已加载'
    case 'false':
    case '0':
    case 'no':
      return '未加载'
    default:
      return '未知'
  }
}

/** 版本为空 / `unknown` 时显示「未知」，不编一个版本号。 */
export function libraryVersionText(value: string | null | undefined): string {
  const trimmed = (value ?? '').trim()
  return trimmed === '' || trimmed.toLowerCase() === 'unknown' ? '未知' : trimmed
}
