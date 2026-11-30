// 流量筛选项的解析：纯函数，不依赖 React —— 这样能被 `node --test` 直接单测。
//
// 这里只做**形状校验**，不改写地址：库里存的是采集侧写入的原始文本，
// 读侧若把 IPv6 大小写 / 前导零规范化，等值比较会无缘无故不命中（与后端同一条纪律）。

/** 点分十进制 IPv4：四段、每段 ≤ 255。 */
export function isIPv4(value: string): boolean {
  const parts = value.split('.')
  return (
    parts.length === 4 &&
    parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)
  )
}

/**
 * IPv6 合法性：交给标准 `URL` 解析器判（`[…]` 里的字面量是严格校验的）。
 * 不能用 `includes(':')` 代替 —— 输入到一半的 `2001:d` 会被当成完整地址发给服务端，
 * 换来一个 400，看起来就像「筛选坏了」。
 */
export function isIPv6(value: string): boolean {
  if (!value.includes(':')) return false
  try {
    new URL(`http://[${value}]`)
    return true
  } catch {
    return false
  }
}

/** 只把看起来完整的 IP 交给服务端：输入过程中（如 `183.`、`2001:d`）不触发 400。 */
export function parseExclude(raw: string): string[] {
  return raw
    .split(/[,\s]+/)
    .map((item) => item.trim())
    .filter((item) => Boolean(item) && (isIPv4(item) || isIPv6(item)))
}
