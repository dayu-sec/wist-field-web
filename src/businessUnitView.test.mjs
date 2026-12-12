// 业务单元页视图派生的单测：过滤 / 索引 / 排序都在这里锁住，
// 页面只负责渲染，避免把条件散在 JSX 里。
//
// 跑法：`npm test`（Node 自带 test runner，直接加载 .ts）。

import assert from 'node:assert/strict'
import test from 'node:test'

import {
  filterHosts,
  indexMembershipsByTarget,
  membersOfUnit,
  sortHostsByName,
  unassignedHosts,
} from './businessUnitView.ts'

const memberships = [
  { id: 'm1', businessUnitId: 'u1', targetKind: 'host', targetId: 'h1' },
  { id: 'm2', businessUnitId: 'u2', targetKind: 'host', targetId: 'h2' },
  { id: 'm3', businessUnitId: 'u1', targetKind: 'service', targetId: 'h1' },
  { id: 'm4', businessUnitId: 'u1', targetKind: 'host', targetId: 'h1' },
]

const hosts = [
  { id: 'h1', hostName: 'dev-int-datafield-01', machineId: 'AAA111' },
  { id: 'h2', hostName: 'ent-bas-pwd-01', machineId: 'BBB222' },
  { id: 'h3', hostName: 'ent-rdd-nexus-01', machineId: null },
]

test('只索引 host 归属，重复目标以后出现的为准', () => {
  const map = indexMembershipsByTarget(memberships)
  assert.equal(map.size, 2)
  assert.equal(map.get('h1').id, 'm4')
  assert.equal(map.has('h2'), true)
})

test('membersOfUnit 过滤单元与目标类型，空选中返回空数组', () => {
  assert.deepEqual(
    membersOfUnit(memberships, 'u1').map((item) => item.id),
    ['m1', 'm4'],
  )
  assert.deepEqual(membersOfUnit(memberships, null), [])
})

test('unassignedHosts 只留没有任何归属的主机，且不改入参', () => {
  const original = [...hosts]
  const result = unassignedHosts(hosts, indexMembershipsByTarget(memberships))
  assert.deepEqual(
    result.map((host) => host.id),
    ['h3'],
  )
  assert.deepEqual(hosts, original)
})

test('filterHosts 匹配主机名 / machine_id，大小写不敏感且忽略首尾空格', () => {
  assert.deepEqual(
    filterHosts(hosts, 'DEV').map((host) => host.id),
    ['h1'],
  )
  assert.deepEqual(
    filterHosts(hosts, 'bbb222').map((host) => host.id),
    ['h2'],
  )
  assert.deepEqual(
    filterHosts(hosts, '  ').map((host) => host.id),
    ['h1', 'h2', 'h3'],
  )
  // machineId 为 null 时不把字符串 "null" 拼进搜索文本。
  assert.deepEqual(filterHosts(hosts, 'null'), [])
})

test('sortHostsByName 返回新数组、按拼音序、不动入参', () => {
  const input = [
    { id: '3', hostName: '开发机-02' },
    { id: '1', hostName: '阿里云-01' },
    { id: '2', hostName: '开发机-01' },
  ]
  const sorted = sortHostsByName(input)
  assert.deepEqual(
    sorted.map((host) => host.id),
    ['1', '2', '3'],
  )
  assert.deepEqual(
    input.map((host) => host.id),
    ['3', '1', '2'],
  )
})
