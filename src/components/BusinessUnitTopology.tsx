import { useMemo, useState } from 'react'
import type { BusinessUnitTopology as BusinessUnitTopologyData } from '../api'
import {
  isSystemService,
  layoutTopology,
  TOPOLOGY_LANES,
  withoutSystemServices,
} from '../businessUnitView'

/**
 * 业务单元结构图：自下而上三层（网络 → 主机 → 服务）+ 连线。
 *
 * 布局是纯计算（`layoutTopology`），这里只负责画：
 * 节点绝对定位、边用 SVG path，容器横向/纵向都能滚动。
 */
export function BusinessUnitTopologyDiagram({
  topology,
  fullHeight = false,
  onlyBusinessServices = false,
}: {
  topology: BusinessUnitTopologyData
  /** 独立页里让画布吃掉剩余高度；卡片里保持固定上限。 */
  fullHeight?: boolean
  /** 只画业务服务：系统组件连同它的边一起收起来。 */
  onlyBusinessServices?: boolean
}) {
  const visible = useMemo(
    () =>
      onlyBusinessServices
        ? withoutSystemServices(topology.nodes, topology.edges)
        : { nodes: topology.nodes, edges: topology.edges },
    [topology, onlyBusinessServices],
  )
  const layout = useMemo(
    () => layoutTopology(visible.nodes, visible.edges),
    [visible],
  )
  // 聚焦高亮：hover 任一节点时，只保留它和它直接相连的边/节点，其余降到背景。
  // 密集图（一个单元几十个服务）靠这一招才能读数。
  const [focusedId, setFocusedId] = useState<string | null>(null)
  const relatedIds = useMemo(() => {
    if (!focusedId) return null
    const ids = new Set<string>([focusedId])
    for (const edge of layout.edges) {
      if (edge.bus) continue
      if (edge.source === focusedId) ids.add(edge.target)
      if (edge.target === focusedId) ids.add(edge.source)
    }
    return ids
  }, [focusedId, layout.edges])
  // 竖井总线没有端点：只要焦点节点的任一支线走这根竖井，整根总线就一起高亮。
  const focusedGutters = useMemo(() => {
    if (!focusedId) return null
    const gutters = new Set<number>()
    for (const edge of layout.edges) {
      if (edge.bus || edge.gutter === null) continue
      if (edge.source === focusedId || edge.target === focusedId) {
        gutters.add(edge.gutter)
      }
    }
    return gutters
  }, [focusedId, layout.edges])
  // 自上而下：服务 → 主机 → 网段 → 网域。
  const counts = TOPOLOGY_LANES.map(
    (lane) => visible.nodes.filter((node) => node.kind === lane.kind).length,
  )
  const systemServiceCount = topology.nodes.filter(
    (node) => node.kind === 'service' && isSystemService(node.label),
  ).length

  return (
    <div className={fullHeight ? 'bu-topology bu-topology--page' : 'bu-topology'}>
      <div className="bu-topology__summary">
        {TOPOLOGY_LANES.map((lane, index) => (
          <span key={lane.kind} className="bu-topology__legend">
            <span className={`bu-topology__dot bu-topology__dot--${lane.kind}`} />
            {lane.label}
            <span className="bu-topology__count">{counts[index]}</span>
          </span>
        ))}
        {systemServiceCount > 0 ? (
          <span className="bu-topology__legend">
            <span className="bu-topology__dot bu-topology__dot--system" />
            其中系统服务
            <span className="bu-topology__count">{systemServiceCount}</span>
          </span>
        ) : null}
      </div>

      <div className="bu-topology__scroll">
        <div
          className="bu-topology__canvas"
          style={{ width: layout.width, height: layout.height }}
        >
          {layout.bands.map((band) => (
            <div
              key={band.tier}
              className="bu-topology__band"
              style={{ top: band.top, height: band.bottom - band.top }}
            >
              <span className="bu-topology__band-label">{band.label}</span>
            </div>
          ))}
          <svg
            className={`bu-topology__edges${focusedId ? ' is-focused' : ''}`}
            width={layout.width}
            height={layout.height}
            aria-hidden="true"
          >
            {layout.edges.map((edge) => {
              const active =
                focusedId !== null &&
                (edge.bus
                  ? edge.gutter !== null && focusedGutters?.has(edge.gutter) === true
                  : edge.source === focusedId || edge.target === focusedId)
              return (
                <path
                  key={edge.id}
                  d={edge.path}
                  className={`bu-topology__edge bu-topology__edge--${edge.kind} bu-topology__edge--w${edge.weight}${edge.bus ? ' is-bus' : ''}${active ? ' is-active' : ''}`}
                  style={edge.width === undefined ? undefined : { strokeWidth: edge.width }}
                />
              )
            })}
          </svg>
          {layout.nodes.map((node) => {
            const system =
              node.kind === 'service' && isSystemService(node.label)
            const dimmed = relatedIds !== null && !relatedIds.has(node.id)
            return (
            <div
              key={node.id}
              className={`bu-topology__node bu-topology__node--${node.kind}${system ? ' bu-topology__node--system' : ''}${dimmed ? ' is-dimmed' : ''}`}
              style={{
                left: node.x,
                top: node.y,
                width: node.width,
                height: node.height,
              }}
              title={node.sublabel ? `${node.label} · ${node.sublabel}` : node.label}
              onMouseEnter={() => setFocusedId(node.id)}
              onMouseLeave={() => setFocusedId(null)}
            >
              <span className="bu-topology__label">{node.label}</span>
              {node.sublabel ? (
                <span className="bu-topology__sublabel">{node.sublabel}</span>
              ) : null}
            </div>
            )
          })}
        </div>
      </div>

      {topology.metadata.truncated ? (
        <p className="field__hint">
          主机数超过单次上限，结构只画了前 {topology.metadata.hostCount} 台。
        </p>
      ) : null}
    </div>
  )
}
