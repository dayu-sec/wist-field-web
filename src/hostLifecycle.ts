/**
 * 主机列表的生命周期口径与路径构造。
 *
 * 单独放一个零依赖模块：路径拼接是最容易悄悄改错、又最难在组件测试里发现的部分，
 * 用 Node 自带 test runner 直接锁住（与 `flowFilters.ts` 同一套做法）。
 */

/** 闭集，与服务端 `lifecycle` 参数一一对应。 */
export type HostLifecycle = 'active' | 'retired' | 'unobserved' | 'all'

/** 主机列表路径。不传 `lifecycle` = 服务端默认口径（active）。 */
export function hostListPath(lifecycle?: HostLifecycle): string {
  const suffix = lifecycle ? `&lifecycle=${lifecycle}` : ''
  return `/api/atlas/hosts?limit=500${suffix}`
}

/** 退役路径：主机 id 是路径段，编码后再拼。 */
export function retireHostPath(hostId: string): string {
  return `/api/atlas/hosts/${encodeURIComponent(hostId)}/retire`
}
