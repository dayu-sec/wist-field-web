import type {
  HostFlowEdge,
  HostFlowLayout,
  HostFlowNode,
  TopologyLayout,
  TopologyOverlayEdge,
  TopologyOverlayNode,
} from '../flowTopology'
import { isCompleteIP, portLabel, protocolLabel } from '../flowTopology'
import { formatBytes } from '../format'

function truncate(text: string, max = 26): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`
}

function edgeStrokeWidth(
  bytesIn: number,
  bytesOut: number,
  maxWidth = 6,
  scale = 0.7,
): number {
  const total = bytesIn + bytesOut
  if (total <= 0) return 1.2
  return Math.min(maxWidth, 1.2 + Math.log10(1 + total) * scale)
}

function edgeLabel(bytesIn: number, bytesOut: number): string {
  return `out ${formatBytes(bytesOut)} · in ${formatBytes(bytesIn)}`
}

/** 正交折线转带圆角的 SVG path（经典网络拓扑连线风格）。 */
function roundedPath(points: { x: number; y: number }[], radius = 8): string {
  if (points.length === 0) return ''
  if (points.length === 1) return `M ${points[0].x} ${points[0].y}`
  let d = `M ${points[0].x} ${points[0].y}`
  for (let index = 1; index < points.length - 1; index += 1) {
    const prev = points[index - 1]
    const current = points[index]
    const next = points[index + 1]
    const inDx = current.x - prev.x
    const inDy = current.y - prev.y
    const outDx = next.x - current.x
    const outDy = next.y - current.y
    const inLen = Math.hypot(inDx, inDy)
    const outLen = Math.hypot(outDx, outDy)
    if (inLen === 0 || outLen === 0) continue
    const cut = Math.min(radius, inLen / 2, outLen / 2)
    const beforeX = current.x - (inDx / inLen) * cut
    const beforeY = current.y - (inDy / inLen) * cut
    const afterX = current.x + (outDx / outLen) * cut
    const afterY = current.y + (outDy / outLen) * cut
    d += ` L ${beforeX} ${beforeY} Q ${current.x} ${current.y} ${afterX} ${afterY}`
  }
  const last = points[points.length - 1]
  return `${d} L ${last.x} ${last.y}`
}

function nodeTitle(node: HostFlowNode): string {
  const parts = [node.label]
  if (node.sublabel) parts.push(node.sublabel)
  // 单 IP 对端的 label 就是地址，别再重复列一遍；折叠 / 其他节点才列出地址。
  const extraIps = (node.ips ?? []).filter((ip) => ip !== node.label)
  if (extraIps.length > 0) parts.push(extraIps.join(', '))
  parts.push(`out ${formatBytes(node.bytesOut)} / in ${formatBytes(node.bytesIn)}`)
  return parts.join('\n')
}

/** 一条视觉边可能聚合了同一对端的多个协议 / 端口；悬停时列出明细。 */
function edgeTitle(data: HostFlowEdge): string {
  const single = data.rawEdges.length <= 1
  const parts = [
    `${data.hostId} ↔ ${data.peerKey}`,
    single
      ? `${protocolLabel(data.protocol)} · port ${portLabel(data.peerPort)}`
      : `${data.rawEdges.length} 个协议/端口（点击查看明细）`,
    `out ${formatBytes(data.bytesOut)} (${data.packetsOut} pkt / ${data.windowsOut} 窗口)`,
    `in ${formatBytes(data.bytesIn)} (${data.packetsIn} pkt / ${data.windowsIn} 窗口)`,
  ]
  if (!single) {
    const top = [...data.rawEdges]
      .sort(
        (left, right) =>
          right.bytes_in + right.bytes_out - (left.bytes_in + left.bytes_out),
      )
      .slice(0, 6)
    for (const row of top) {
      parts.push(
        `· ${protocolLabel(row.protocol)}/${portLabel(row.peer_port)}  out ${formatBytes(row.bytes_out)} · in ${formatBytes(row.bytes_in)}`,
      )
    }
    if (data.rawEdges.length > top.length) {
      parts.push(`… 共 ${data.rawEdges.length} 条`)
    }
  }
  if (data.collapsed) parts.push('已折叠（点击查看原始对端）')
  return parts.join('\n')
}

/**
 * 视图一：主机 ↔ 对端图。
 *
 * 边画成**无向线 + 两侧分向标注**（out / in 相对被观测网卡）；
 * 不画箭头，避免在 v1 数据上暗示谁主动发起。
 */
export function HostFlowCanvas({
  layout,
  selectedEdgeId,
  onSelectEdge,
  onSelectPeer,
}: {
  layout: HostFlowLayout
  selectedEdgeId?: string | null
  onSelectEdge?: (edge: HostFlowEdge) => void
  onSelectPeer?: (node: HostFlowNode) => void
}) {
  return (
    <div className="flow-topology-canvas">
      <svg
        className="flow-topology-svg"
        viewBox={`0 0 ${layout.width} ${layout.height}`}
        width={layout.width}
        height={layout.height}
        role="img"
        aria-label="主机与对端流量拓扑图"
      >
        {layout.edges.map((edge) => {
          const data = edge.data
          const selected = selectedEdgeId === data.id
          const label = edgeLabel(data.bytesIn, data.bytesOut)
          const title = edgeTitle(data)
          const labelX = edge.label?.x ?? (edge.x1 + edge.x2) / 2
          const labelY = edge.label?.y ?? (edge.y1 + edge.y2) / 2 - 4
          return (
            <g key={edge.id} className={selected ? 'flow-edge-group flow-edge-group--selected' : 'flow-edge-group'}>
              <title>{title}</title>
              <line
                className={`flow-edge${selected ? ' flow-edge--selected' : ''}`}
                x1={edge.x1}
                y1={edge.y1}
                x2={edge.x2}
                y2={edge.y2}
                strokeWidth={edgeStrokeWidth(data.bytesIn, data.bytesOut)}
              />
              <line
                className="flow-edge__hit"
                x1={edge.x1}
                y1={edge.y1}
                x2={edge.x2}
                y2={edge.y2}
                onClick={() => onSelectEdge?.(data)}
              />
              <text
                className="flow-edge__label"
                x={labelX}
                y={labelY}
                textAnchor={edge.labelAnchor ?? 'middle'}
              >
                {label}
              </text>
            </g>
          )
        })}

        {layout.nodes.map((positioned) => {
          const node = positioned.data
          if (node.kind === 'host') {
            return (
              <g key={positioned.id} className="flow-node-group">
                <title>{nodeTitle(node)}</title>
                <rect
                  className="flow-node flow-node--host"
                  x={positioned.x}
                  y={positioned.y}
                  width={positioned.width}
                  height={positioned.height}
                  rx={10}
                />
                <text
                  className="flow-node__title"
                  x={positioned.x + 12}
                  y={positioned.y + 24}
                >
                  {truncate(node.label, 22)}
                </text>
                {node.sublabel ? (
                  <text
                    className="flow-node__sub"
                    x={positioned.x + 12}
                    y={positioned.y + 40}
                  >
                    {truncate(node.sublabel, 24)}
                  </text>
                ) : null}
                <text
                  className="flow-node__meta"
                  x={positioned.x + 12}
                  y={positioned.y + positioned.height - 10}
                >
                  {`out ${formatBytes(node.bytesOut)} · in ${formatBytes(node.bytesIn)}`}
                </text>
              </g>
            )
          }
          const clickable = node.kind === 'peer' && !node.collapsed && isCompleteIP(node.peerKey ?? '')
          return (
            <g
              key={positioned.id}
              className={`flow-node-group${clickable ? ' flow-node-group--clickable' : ''}`}
              onClick={clickable ? () => onSelectPeer?.(node) : undefined}
            >
              <title>{nodeTitle(node)}</title>
              <rect
                className={`flow-node flow-node--${node.kind}`}
                x={positioned.x}
                y={positioned.y}
                width={positioned.width}
                height={positioned.height}
                rx={10}
              />
              <text
                className="flow-node__title"
                x={positioned.x + 10}
                y={positioned.y + 22}
              >
                {truncate(node.label, 22)}
              </text>
              <text
                className="flow-node__meta"
                x={positioned.x + 10}
                y={positioned.y + positioned.height - 22}
              >
                {`out ${formatBytes(node.bytesOut)} · in ${formatBytes(node.bytesIn)}`}
              </text>
              <text
                className="flow-node__sub"
                x={positioned.x + 10}
                y={positioned.y + positioned.height - 8}
              >
                {node.sublabel ?? (clickable ? '点击反查主机' : '')}
              </text>
            </g>
          )
        })}
      </svg>
    </div>
  )
}

function overlayNodeClass(node: TopologyOverlayNode): string {
  if (node.kind === 'eip') return 'flow-node flow-node--eip'
  if (node.kind === 'external') return 'flow-node flow-node--external'
  return node.matched
    ? 'flow-node flow-node--host'
    : 'flow-node flow-node--unmatched'
}

function overlayNodeBarClass(node: TopologyOverlayNode): string {
  if (node.kind === 'eip') return 'flow-node__bar flow-node__bar--eip'
  if (node.kind === 'external') return 'flow-node__bar flow-node__bar--external'
  return node.matched
    ? 'flow-node__bar flow-node__bar--host'
    : 'flow-node__bar flow-node__bar--unmatched'
}

/**
 * 视图二：atlas 拓扑叠加（网域 → 网段 → 主机；外部 / EIP / 未归属放右侧与底部）。
 *
 * 跨网域 / 跨网段的网内边用高亮描边；外部对端汇聚成 Internet / 未匹配桶。
 */
export function AtlasOverlayCanvas({
  layout,
  selectedEdgeId,
  onSelectEdge,
  onSelectHost,
}: {
  layout: TopologyLayout
  selectedEdgeId?: string | null
  onSelectEdge?: (edge: TopologyOverlayEdge) => void
  onSelectHost?: (node: TopologyOverlayNode) => void
}) {
  return (
    <div className="flow-topology-canvas">
      <svg
        className="flow-topology-svg"
        viewBox={`0 0 ${layout.width} ${layout.height}`}
        width={layout.width}
        height={layout.height}
        role="img"
        aria-label="流量与资产拓扑叠加图"
      >
        {layout.containers.map((box) => (
          <g key={box.id} className="flow-container-group">
            <rect
              className={`flow-container flow-container--${box.kind}`}
              x={box.x}
              y={box.y}
              width={box.width}
              height={box.height}
              rx={12}
            />
            <text className="flow-container__label" x={box.x + 12} y={box.y + 20}>
              {box.label}
            </text>
          </g>
        ))}

        {layout.edges.map((edge) => {
          const data = edge.data
          const selected = selectedEdgeId === data.id
          const cross = data.crossDomain || data.crossSegment
          const isInternet = data.target === 'external:internet'
          const isUnmatchedPeer = data.target === 'external:unmatched-peer'
          const classes = [
            'flow-edge',
            isInternet ? 'flow-edge--internet' : '',
            isUnmatchedPeer ? 'flow-edge--unmatched' : '',
            data.matchBasis === 'eip' ? 'flow-edge--eip' : '',
            cross ? 'flow-edge--cross' : '',
            selected ? 'flow-edge--selected' : '',
          ]
            .filter(Boolean)
            .join(' ')
          const title = [
            `${data.source} ↔ ${data.target}`,
            `out ${formatBytes(data.bytesOut)} (${data.packetsOut} pkt / ${data.windowsOut} 窗口)`,
            `in ${formatBytes(data.bytesIn)} (${data.packetsIn} pkt / ${data.windowsIn} 窗口)`,
            `匹配依据：${data.matchBasis}`,
            cross ? '跨网段 / 跨网域' : '',
            data.peerAddrs.length <= 8 ? `对端：${data.peerAddrs.join(', ')}` : `${data.peerAddrs.length} 个对端地址`,
          ]
            .filter(Boolean)
            .join('\n')
          const points = edge.points ?? [
            { x: edge.x1, y: edge.y1 },
            { x: edge.x2, y: edge.y2 },
          ]
          const path = roundedPath(points)
          return (
            <g key={edge.id} className={selected ? 'flow-edge-group flow-edge-group--selected' : 'flow-edge-group'}>
              <title>{title}</title>
              <path
                className={classes}
                d={path}
                fill="none"
                strokeWidth={edgeStrokeWidth(data.bytesIn, data.bytesOut, 3.2, 0.4)}
              />
              <path
                className="flow-edge__hit"
                d={path}
                fill="none"
                onClick={() => onSelectEdge?.(data)}
              />
            </g>
          )
        })}

        {layout.nodes.map((positioned) => {
          const node = positioned.data
          const clickable = node.kind === 'host' && node.matched
          const title = [
            node.label,
            node.sublabel ?? '',
            node.matchBasis ? `匹配依据：${node.matchBasis}` : '',
            `out ${formatBytes(node.bytesOut)} / in ${formatBytes(node.bytesIn)}`,
          ]
            .filter(Boolean)
            .join('\n')
          return (
            <g
              key={positioned.id}
              className={`flow-node-group${clickable ? ' flow-node-group--clickable' : ''}`}
              onClick={clickable ? () => onSelectHost?.(node) : undefined}
            >
              <title>{title}</title>
              <rect
                className={overlayNodeClass(node)}
                x={positioned.x}
                y={positioned.y}
                width={positioned.width}
                height={positioned.height}
                rx={10}
              />
              <rect
                className={overlayNodeBarClass(node)}
                x={positioned.x + 1}
                y={positioned.y + 10}
                width={3}
                height={positioned.height - 20}
                rx={1.5}
              />
              <text
                className="flow-node__title"
                x={positioned.x + 12}
                y={positioned.y + 22}
              >
                {truncate(node.label, 23)}
              </text>
              {node.sublabel ? (
                <text
                  className="flow-node__sub"
                  x={positioned.x + 12}
                  y={positioned.y + 38}
                >
                  {truncate(node.sublabel, 25)}
                </text>
              ) : null}
              <text
                className="flow-node__meta"
                x={positioned.x + 12}
                y={positioned.y + (node.sublabel ? positioned.height - 10 : 38)}
              >
                {`out ${formatBytes(node.bytesOut)} · in ${formatBytes(node.bytesIn)}`}
              </text>
            </g>
          )
        })}
      </svg>
    </div>
  )
}
