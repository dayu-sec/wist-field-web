/**
 * 网络观测的层级。
 *
 * 现场把三层网络画进一张图，兜底域看起来有十几个「子网」，其实九个是容器运行时
 * 自己造的二层桥（`docker0` / `br-*`），两个是 VPN overlay（`wt0`）—— 它们都不是
 * 这台机在物理 / 云上网络里的位置。
 *
 * 层由服务端定（`host_net_assoc.layer`），这里只负责把路由参数收敛成合法值。
 */
export type NetworkLayer = 'physical' | 'container' | 'overlay'

export const NETWORK_LAYERS: { id: NetworkLayer; label: string; hint: string }[] = [
  { id: 'physical', label: '物理', hint: '主机在物理 / 云上网络里的位置' },
  { id: 'container', label: '容器桥', hint: 'docker0 / br-* / cni0 这些运行时造的桥' },
  { id: 'overlay', label: 'VPN / overlay', hint: 'wt0 / wg0 / tun* / tailscale* 这些隧道' },
]

/** 路由里的 `?layer=`：不认识的值（含缺省）一律回物理层。 */
export function normalizeNetworkLayer(value: string | null | undefined): NetworkLayer {
  return value === 'container' || value === 'overlay' ? value : 'physical'
}
