// 主机完整数据 JSON 导出的单测：结构、字段保留、2 空格缩进。

import assert from 'node:assert/strict'
import test from 'node:test'

import { HOST_DATA_EXPORT_SCHEMA, buildHostDataExport, hostDataExportJson } from './hostExport.ts'

function sampleTopology() {
  return {
    host: {
      id: 'host-1',
      hostName: 'xsg',
      machineId: 'machine-1',
      osName: 'OpenCloudOS',
      osVersion: '9.2',
      arch: 'x86_64',
      cloudInstanceId: null,
      cloudAccount: null,
    },
    networkSegments: [{ segmentId: 'seg-1', cidr: '172.17.0.0/16' }],
    networkAssocs: [],
    processGroups: [],
    processes: [{ pid: 1, executable: '/sbin/init' }],
    services: [],
    containers: [{ container_id: 'c-1', container_name: 'web' }],
    exposureFact: {
      host_id: 'host-1',
      tenant_id: 'tenant-1',
      threat_level: 'low',
      listeners: [],
      reachability: [],
      external_reachability: [],
      observed_at: '2026-12-30T07:53:46Z',
      command_id: 'cmd-1',
      topic: 'exposure',
      source_name: 'test',
    },
    assignments: [],
    generatedAt: '2026-12-30T08:00:00Z',
  }
}

test('主机数据导出保留完整 topology 并带 schema / exported_at', () => {
  const topology = sampleTopology()
  const exported = buildHostDataExport(topology, '2026-12-30T08:01:00Z')
  assert.equal(exported.schema, HOST_DATA_EXPORT_SCHEMA)
  assert.equal(exported.exported_at, '2026-12-30T08:01:00Z')
  assert.equal(exported.host_id, 'host-1')
  assert.equal(exported.host_name, 'xsg')
  assert.deepEqual(exported.host_topology, topology)
  assert.equal(exported.host_topology.containers.length, 1)
  assert.equal(exported.host_topology.exposureFact.command_id, 'cmd-1')
})

test('主机数据导出是 2 空格缩进的可解析 JSON', () => {
  const text = hostDataExportJson(sampleTopology(), '2026-12-30T08:01:00Z')
  assert.match(text, /\n  "schema":/)
  const parsed = JSON.parse(text)
  assert.equal(parsed.schema, HOST_DATA_EXPORT_SCHEMA)
  assert.equal(parsed.host_topology.host.hostName, 'xsg')
  assert.equal(parsed.host_topology.networkSegments[0].cidr, '172.17.0.0/16')
})
