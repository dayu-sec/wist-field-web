import { useMemo } from 'react'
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
          <svg
            className="bu-topology__edges"
            width={layout.width}
            height={layout.height}
            aria-hidden="true"
          >
            {layout.edges.map((edge) => (
              <path
                key={edge.id}
                d={edge.path}
                className={`bu-topology__edge bu-topology__edge--${edge.kind}`}
              />
            ))}
          </svg>
          {layout.nodes.map((node) => {
            const system =
              node.kind === 'service' && isSystemService(node.label)
            return (
            <div
              key={node.id}
              className={`bu-topology__node bu-topology__node--${node.kind}${system ? ' bu-topology__node--system' : ''}`}
              style={{
                left: node.x,
                top: node.y,
                width: node.width,
                height: node.height,
              }}
              title={node.sublabel ? `${node.label} · ${node.sublabel}` : node.label}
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
