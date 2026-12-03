// 主机列表 / 退役路径的单测：零依赖，`npm test` 走 Node 自带的 test runner。
//
// 锁两件事：
// 1) 不传 lifecycle 时不改变服务端默认口径（别把 `active` 默认值写死在 URL 里，
//    否则服务端改默认值时两边就分叉了）；
// 2) 退役路径里的 host id 必须编码 —— 它来自列表数据，不能直接拼。

import assert from 'node:assert/strict'
import test from 'node:test'

import { hostListPath, retireHostPath } from './hostLifecycle.ts'

test('缺省不带 lifecycle，保持服务端默认口径', () => {
  assert.equal(hostListPath(), '/api/atlas/hosts?limit=500')
})

test('显式 lifecycle 只拼一个参数，不叠 include_stale', () => {
  assert.equal(hostListPath('unobserved'), '/api/atlas/hosts?limit=500&lifecycle=unobserved')
  assert.equal(hostListPath('all'), '/api/atlas/hosts?limit=500&lifecycle=all')
})

test('退役路径对 host id 做编码', () => {
  assert.equal(
    retireHostPath('33bab514-b838-24db-ed28-9f4aee735237'),
    '/api/atlas/hosts/33bab514-b838-24db-ed28-9f4aee735237/retire',
  )
  // 即便上游给了怪字符，也不能变成路径穿越。
  assert.equal(retireHostPath('../x'), '/api/atlas/hosts/..%2Fx/retire')
})
