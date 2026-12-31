// 主机完整数据的 JSON 导出：给「复制数据 JSON」按钮 / 外部 AI 分析用。
//
// 导出的是当前主机页面已有的数据（`GET /api/topology/host/{id}` 的完整响应），
// 不重新拉接口、不裁剪字段：主机信息、网络接口、进程/服务、容器、暴露面事实都在
// `host_topology` 里。外层包一层 schema / exported_at，便于分析方识别这份 JSON。

import type { HostTopologyDto } from '@dayu-sec/wist-atlas-graph'

export const HOST_DATA_EXPORT_SCHEMA = 'wist.host_data.export/v1'

export type HostDataExport = {
  schema: typeof HOST_DATA_EXPORT_SCHEMA
  exported_at: string
  host_id: string
  host_name: string
  host_topology: HostTopologyDto
}

/** 组装主机完整数据导出对象（纯函数，便于直接跑契约测试）。 */
export function buildHostDataExport(
  hostTopology: HostTopologyDto,
  exportedAt: string,
): HostDataExport {
  return {
    schema: HOST_DATA_EXPORT_SCHEMA,
    exported_at: exportedAt,
    host_id: hostTopology.host.id,
    host_name: hostTopology.host.hostName,
    host_topology: hostTopology,
  }
}

/** 导出为 2 空格缩进的 JSON 字符串。 */
export function hostDataExportJson(hostTopology: HostTopologyDto, exportedAt: string): string {
  return JSON.stringify(buildHostDataExport(hostTopology, exportedAt), null, 2)
}
