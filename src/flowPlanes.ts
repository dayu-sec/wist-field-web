/**
 * 流记录的「观测面」，与证据服务 `plane` 参数同一套取值。
 *
 * - `internet`：公网面 —— 只留「一端是公网」，内网东西向在聚合前就丢弃（历史默认）；
 * - `full`：网卡全流量面 —— 平台指定的网卡上**不做地址过滤**（东西向也算）；
 * - `all`：两个面都回，**仅列表**用；对端反查不允许（同一批字节会被算两遍）。
 *
 * 同一张卡可能被两个面同时观测：两条记录的 `bytes` / `packets` 逐字段相同，
 * 但它们是两行、两族指标，**不得相加**。页面文案必须把这件事说清楚。
 */
export type FlowPlane = 'internet' | 'full'
export type FlowPlaneFilter = FlowPlane | 'all'

export const PLANE_OPTIONS: { value: FlowPlaneFilter; label: string }[] = [
  { value: 'internet', label: '公网面' },
  { value: 'full', label: '全流量面（指定网卡）' },
  { value: 'all', label: '两个面都看' },
]

/** 行内/徽标用的短名。
 *
 * `plane` 缺失时按**公网面**算：这个页面从前只查公网面，而证据服务早期的响应没有这个字段
 * （老版本不返回 `plane`）—— 显示空白徽标会让读者以为是第三种形态。
 */
export function planeLabel(plane?: string): string {
  if (plane === 'full') return '全流量'
  if (plane && plane !== 'internet') return plane
  return '公网'
}

/** 页头那句「口径」：跟着筛选变，别让人拿公网面的口径去读全流量面。 */
export function planeCaption(filter: FlowPlaneFilter): string {
  switch (filter) {
    case 'full':
      return '全流量面：平台指定的网卡上不做地址过滤（东西向也算）。'
    case 'all':
      return '两个面都看：同一张卡两个面各一份记录，字节不可相加。'
    default:
      return '公网面：只保留一端是公网地址的连接。'
  }
}

/** 空态解释：不同平面「零记录」的含义不一样。 */
export function planeEmptyHint(filter: FlowPlaneFilter): string {
  switch (filter) {
    case 'full':
      return '全流量面只采平台指定的那张网卡：没配网卡、或那张卡没有流量，都会是空的（看主机上 agentd 的 flows.status）。'
    case 'all':
      return '两个面都没有记录：先确认数据面有没有把 flow 投递进来，再看主机上 agentd 的 flows.status。'
    default:
      return '公网面只留「一端是公网」的连接：只有内网流量的主机没有记录是正常的；采集有没有在跑，看主机上 agentd 的 flows.status。'
  }
}

/** 对端反查只允许单个平面（`all` 会被证据服务 400）。 */
export function peerPlane(filter: FlowPlaneFilter): FlowPlane {
  return filter === 'full' ? 'full' : 'internet'
}
