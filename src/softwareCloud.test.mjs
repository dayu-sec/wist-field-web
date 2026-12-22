// 软件云图派生逻辑的单测：排序 / 截断 / 字号分档 / 展示名。
//
// 跑法：`npm test`（Node 自带 test runner，直接加载 .ts）。

import assert from 'node:assert/strict'
import test from 'node:test'

import {
  buildLibraryCloud,
  buildSoftwareCloud,
  SOFTWARE_CLOUD_LIMIT,
} from './softwareCloud.ts'

const group = (overrides = {}) => ({
  key: 'nginx',
  packageName: 'nginx',
  hostCount: 1,
  exposedHostCount: 0,
  versions: [],
  ...overrides,
})

const library = (overrides = {}) => ({
  key: 'libssl.so.3',
  name: 'libssl.so.3',
  packageName: 'libssl3t64',
  hostCount: 1,
  loadedHostCount: 0,
  versions: [],
  ...overrides,
})

test('空列表返回空云图', () => {
  assert.deepEqual(buildSoftwareCloud([]), {
    items: [],
    hiddenCount: 0,
    maxHostCount: 0,
  })
})

test('按机器数降序、同数按 key 字典序，展示名包名优先回退 key', () => {
  const cloud = buildSoftwareCloud([
    group({ key: 'b', packageName: 'B-pkg', hostCount: 3 }),
    group({ key: 'a', packageName: null, hostCount: 3 }),
    group({ key: 'c', packageName: '  ', hostCount: 5 }),
  ])
  assert.deepEqual(
    cloud.items.map((item) => [item.key, item.label, item.hostCount]),
    [
      ['c', 'c', 5],
      ['a', 'a', 3],
      ['b', 'B-pkg', 3],
    ],
  )
  assert.equal(cloud.hiddenCount, 0)
  assert.equal(cloud.maxHostCount, 5)
})

test('过滤空 key 与 0 机器，按 limit 截断并如实给出 hiddenCount', () => {
  const groups = [
    group({ key: '  ', hostCount: 9 }),
    group({ key: 'zero', hostCount: 0 }),
    ...Array.from({ length: 12 }, (_, index) =>
      group({ key: `pkg-${String(index).padStart(2, '0')}`, hostCount: 12 - index }),
    ),
  ]
  const cloud = buildSoftwareCloud(groups, 5)
  assert.deepEqual(
    cloud.items.map((item) => item.key),
    ['pkg-00', 'pkg-01', 'pkg-02', 'pkg-03', 'pkg-04'],
  )
  assert.equal(cloud.hiddenCount, 7)

  const defaults = buildSoftwareCloud(groups)
  assert.equal(SOFTWARE_CLOUD_LIMIT, 60)
  assert.equal(defaults.items.length, 12)
  assert.equal(defaults.hiddenCount, 0)
})

test('字号分档随机器数单调，全部相同时用中间档', () => {
  const cloud = buildSoftwareCloud([
    group({ key: 'p1', hostCount: 20 }),
    group({ key: 'p2', hostCount: 11 }),
    group({ key: 'p3', hostCount: 5 }),
    group({ key: 'p4', hostCount: 2 }),
    group({ key: 'p5', hostCount: 1 }),
  ])
  const sizes = cloud.items.map((item) => item.size)
  assert.deepEqual(sizes, [5, 4, 3, 2, 1])
  for (let index = 1; index < sizes.length; index++) {
    assert.ok(sizes[index] <= sizes[index - 1])
  }

  const flat = buildSoftwareCloud([
    group({ key: 'a', hostCount: 4 }),
    group({ key: 'b', hostCount: 4 }),
  ])
  assert.deepEqual(
    flat.items.map((item) => item.size),
    [3, 3],
  )
})

test('对外服务高亮与版本数随条目带出', () => {
  const cloud = buildSoftwareCloud([
    group({
      key: 'nginx',
      hostCount: 4,
      exposedHostCount: 2,
      versions: [
        { version: '1.24', hostCount: 4 },
        { version: '1.23', hostCount: 1 },
      ],
    }),
    group({ key: 'cron', hostCount: 4, exposedHostCount: 0 }),
  ])
  const nginx = cloud.items.find((item) => item.key === 'nginx')
  const cron = cloud.items.find((item) => item.key === 'cron')
  assert.equal(nginx.exposed, true)
  assert.equal(nginx.exposedHostCount, 2)
  assert.equal(nginx.versionCount, 2)
  assert.equal(cron.exposed, false)
  assert.equal(cron.versionCount, 0)
})

test('同机器数按字节序排序，分隔符顺序不随 locale 变化', () => {
  const cloud = buildSoftwareCloud([
    group({ key: 'a_b', hostCount: 2 }),
    group({ key: 'a-b', hostCount: 2 }),
    group({ key: 'a.b', hostCount: 2 }),
  ])
  assert.deepEqual(
    cloud.items.map((item) => item.key),
    ['a-b', 'a.b', 'a_b'],
  )
})

test('动态库名字云：按机器数排序、库名优先、已加载高亮与版本数', () => {
  const cloud = buildLibraryCloud([
    library({ key: 'libssl.so.3', name: 'libssl.so.3', hostCount: 7, loadedHostCount: 5 }),
    library({ key: 'libz.so.1', name: '  ', packageName: 'zlib1g', hostCount: 2 }),
    library({ key: 'libpng.so.16', name: 'libpng.so.16', hostCount: 2, loadedHostCount: 0 }),
    library({ key: 'empty', name: 'empty', hostCount: 0 }),
  ])
  assert.deepEqual(
    cloud.items.map((item) => [item.key, item.label, item.hostCount]),
    [
      ['libssl.so.3', 'libssl.so.3', 7],
      ['libpng.so.16', 'libpng.so.16', 2],
      ['libz.so.1', 'zlib1g', 2],
    ],
  )
  const ssl = cloud.items.find((item) => item.key === 'libssl.so.3')
  const png = cloud.items.find((item) => item.key === 'libpng.so.16')
  assert.equal(ssl.loaded, true)
  assert.equal(ssl.loadedHostCount, 5)
  assert.equal(ssl.size, 5)
  assert.equal(png.loaded, false)
  assert.equal(cloud.hiddenCount, 0)
})

test('动态库名字云：按 limit 截断并如实给出 hiddenCount', () => {
  const groups = Array.from({ length: 5 }, (_, index) =>
    library({ key: `lib-${index}`, name: `lib-${index}.so.1`, hostCount: 5 - index }),
  )
  const cloud = buildLibraryCloud(groups, 2)
  assert.deepEqual(
    cloud.items.map((item) => item.key),
    ['lib-0', 'lib-1'],
  )
  assert.equal(cloud.hiddenCount, 3)
  assert.equal(cloud.maxHostCount, 5)
})

test('limit 为 0 或负数时不返回条目但如实统计 hiddenCount，且不改入参', () => {
  const groups = [
    group({ key: 'b', hostCount: 2 }),
    group({ key: 'a', hostCount: 1 }),
  ]
  const before = groups.map((item) => item.key)
  for (const limit of [0, -3]) {
    const cloud = buildSoftwareCloud(groups, limit)
    assert.deepEqual(cloud.items, [])
    assert.equal(cloud.hiddenCount, 2)
    assert.equal(cloud.maxHostCount, 2)
  }
  assert.deepEqual(
    groups.map((item) => item.key),
    before,
  )
})
