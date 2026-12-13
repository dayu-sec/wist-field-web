// 安全访问页纯派生的单测：过滤 / 标签 / 状态 / 汇总。
// 跑法：`npm test`（Node 自带 test runner，直接加载 .ts）。

import assert from 'node:assert/strict'
import test from 'node:test'

import {
  activeHostMemberIds,
  addressClassesLabel,
  candidateHosts,
  effectiveAddrsByHost,
  effectiveIpSummary,
  filterSecureAccessUnits,
  hostAddrText,
  memberStateLabel,
  memberStateTone,
  memberSourceLabel,
  secureAccessSystemName,
  targetKindLabel,
} from './secureAccessView.ts'

const units = [
  { name: '生产办公网', purpose: '数据库白名单', code: 'sau-prod' },
  { name: '测试环境', purpose: null, code: null },
  { name: '运维跳板', purpose: 'OPS', code: 'sau-ops' },
]

test('filterSecureAccessUnits 匹配名称 / 用途 / code，忽略大小写与首尾空格', () => {
  assert.deepEqual(
    filterSecureAccessUnits(units, '  prod ').map((unit) => unit.name),
    ['生产办公网'],
  )
  assert.deepEqual(
    filterSecureAccessUnits(units, 'ops').map((unit) => unit.name),
    ['运维跳板'],
  )
  assert.deepEqual(
    filterSecureAccessUnits(units, '数据库').map((unit) => unit.name),
    ['生产办公网'],
  )
  assert.equal(filterSecureAccessUnits(units, '').length, 3)
  assert.equal(filterSecureAccessUnits(units, '没有这个').length, 0)
})

test('filterSecureAccessUnits 不修改入参', () => {
  const original = units.slice()
  filterSecureAccessUnits(units, 'x')
  assert.deepEqual(units, original)
})

test('addressClassesLabel 空数组按私网默认，多值用斜线分隔', () => {
  assert.equal(addressClassesLabel([]), '私网')
  assert.equal(addressClassesLabel(['private', 'public']), '私网 / 公网')
  assert.equal(addressClassesLabel(['elastic']), '弹性')
})

test('memberStateLabel / tone：生效、已关闭（validTo）、已剔除分开表达', () => {
  const active = { state: 'active', validTo: null }
  const closed = { state: 'active', validTo: '2026-01-01T00:00:00Z' }
  const excluded = { state: 'excluded', validTo: null }

  assert.equal(memberStateLabel(active), '生效')
  assert.equal(memberStateTone(active), 'green')

  assert.equal(memberStateLabel(closed), '已关闭')
  assert.equal(memberStateTone(closed), 'gray')

  assert.equal(memberStateLabel(excluded), '已剔除')
  assert.equal(memberStateTone(excluded), 'amber')
})

test('targetKindLabel / memberSourceLabel：未知值原样回显', () => {
  assert.equal(targetKindLabel('host'), '主机')
  assert.equal(targetKindLabel('cidr'), '网段')
  assert.equal(targetKindLabel('weird'), 'weird')
  assert.equal(memberSourceLabel('imported'), '导入')
  assert.equal(memberSourceLabel('manual'), '手工')
})

test('effectiveIpSummary 分开统计私网 / 公网 / 手工地址', () => {
  const summary = effectiveIpSummary([
    { addressClass: 'private', origin: 'observed' },
    { addressClass: 'private', origin: 'cloud' },
    { addressClass: 'public', origin: 'cloud' },
    { addressClass: 'elastic', origin: 'elastic' },
    { addressClass: 'unknown', origin: 'manual' },
  ])
  assert.deepEqual(summary, { total: 5, private: 2, public: 2, manual: 1 })
})

const secureMembers = [
  { unitId: 'u1', targetKind: 'host', hostId: 'h1', state: 'active', validTo: null },
  { unitId: 'u1', targetKind: 'host', hostId: 'h2', state: 'active', validTo: '2026-01-01T00:00:00Z' },
  { unitId: 'u1', targetKind: 'host', hostId: 'h3', state: 'excluded', validTo: null },
  { unitId: 'u1', targetKind: 'ip', hostId: null, state: 'active', validTo: null },
  { unitId: 'u2', targetKind: 'host', hostId: 'h4', state: 'active', validTo: null },
]

const candidatePool = [
  { id: 'h1', hostName: 'web-2', machineId: 'm1', stale: false },
  { id: 'h2', hostName: 'web-10', machineId: 'm2', stale: false },
  { id: 'h3', hostName: 'db-1', machineId: 'm3', stale: false },
  { id: 'h4', hostName: 'cache-1', machineId: 'm4', stale: false },
  { id: 'h5', hostName: 'gone-1', machineId: 'm5', stale: true },
  { id: 'h6', hostName: 'api-1', machineId: 'm6', stale: false },
]

test('activeHostMemberIds 只取本单元生效主机（validTo 为空且 state=active）', () => {
  const ids = activeHostMemberIds(secureMembers, 'u1')
  assert.deepEqual([...ids], ['h1'])
})

test('candidateHosts 排除已退役主机与本单元生效主机，保留已关闭 / 已剔除 / 其它单元的主机', () => {
  const ids = candidateHosts(candidatePool, secureMembers, 'u1').map((host) => host.id)
  // 排除了 h1（本单元生效）与 h5（stale）；h2/h3/h4 都可以重新纳入。
  assert.deepEqual(ids, ['h6', 'h4', 'h3', 'h2'])
})

test('candidateHosts 按名称排好序且不改入参', () => {
  const original = candidatePool.map((host) => host.id)
  const hosts = candidateHosts(candidatePool, secureMembers, 'u1')
  const names = hosts.map((host) => host.hostName)
  assert.deepEqual(names, [...names].sort((left, right) => left.localeCompare(right, 'zh-Hans-CN')))
  assert.deepEqual(
    candidatePool.map((host) => host.id),
    original,
  )
})

test('effectiveAddrsByHost 按 hostId 归并、去重，并跳过字面地址', () => {
  const map = effectiveAddrsByHost([
    { hostId: 'h1', addr: '10.0.0.10' },
    { hostId: 'h1', addr: '10.0.0.11' },
    { hostId: 'h1', addr: '10.0.0.10' },
    { hostId: 'h2', addr: '10.0.0.20' },
    { hostId: null, addr: '203.0.113.7' },
  ])
  assert.deepEqual(map.get('h1'), ['10.0.0.10', '10.0.0.11'])
  assert.deepEqual(map.get('h2'), ['10.0.0.20'])
  assert.equal(map.size, 2)
})

test('hostAddrText：主机显示解析地址，无地址 / 字面成员返回「—」', () => {
  const map = effectiveAddrsByHost([{ hostId: 'h1', addr: '10.0.0.10' }])
  assert.equal(hostAddrText({ targetKind: 'host', hostId: 'h1' }, map), '10.0.0.10')
  assert.equal(hostAddrText({ targetKind: 'host', hostId: 'h2' }, map), '—')
  assert.equal(hostAddrText({ targetKind: 'ip', hostId: null }, map), '—')
})

test('secureAccessSystemName：按 id 找系统名，未归 / 找不到返回 null', () => {
  const systems = [{ id: 's1', name: '订单系统' }]
  assert.equal(secureAccessSystemName(systems, 's1'), '订单系统')
  assert.equal(secureAccessSystemName(systems, null), null)
  assert.equal(secureAccessSystemName(systems, ''), null)
  assert.equal(secureAccessSystemName(systems, 'missing'), null)
  assert.equal(secureAccessSystemName(null, 's1'), null)
})
