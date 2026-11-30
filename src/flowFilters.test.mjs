// 筛选项解析的单测：零依赖，`npm test` 走 Node 自带的 test runner（Node ≥ 24 直接跑 .ts）。
//
// 锁两件事：
// 1) 半截输入（`183.` / `2001:d`）不会被当成完整 IP 发出去 —— 否则服务端回 400；
// 2) 完整地址原样保留（不改写），逗号 / 空白都能分隔。

import assert from 'node:assert/strict'
import test from 'node:test'

import { isIPv4, isIPv6, parseExclude } from './flowFilters.ts'

test('isIPv4 只认完整的点分十进制', () => {
  assert.equal(isIPv4('183.60.83.19'), true)
  assert.equal(isIPv4('0.0.0.0'), true)
  assert.equal(isIPv4('183.60.83'), false)
  assert.equal(isIPv4('183.60.83.'), false)
  assert.equal(isIPv4('183.60.83.19.1'), false)
  assert.equal(isIPv4('256.1.1.1'), false)
  assert.equal(isIPv4('::1'), false)
})

test('isIPv6 用 URL 解析器判合法：半截地址不算完整', () => {
  assert.equal(isIPv6('2001:db8::1'), true)
  assert.equal(isIPv6('::1'), true)
  assert.equal(isIPv6('fe80::1'), true)
  assert.equal(isIPv6('::ffff:192.0.2.1'), true)
  assert.equal(isIPv6('2001:d'), false)
  assert.equal(isIPv6('1:2'), false)
  assert.equal(isIPv6('2001:db8::1::2'), false)
  assert.equal(isIPv6('foo:bar'), false)
  assert.equal(isIPv6('183.60.83.19'), false)
})

test('parseExclude 丢掉半截输入，完整地址原样保留', () => {
  assert.deepEqual(parseExclude(''), [])
  assert.deepEqual(parseExclude('   '), [])

  assert.deepEqual(parseExclude('183.60.83.19'), ['183.60.83.19'])
  assert.deepEqual(parseExclude('183.'), [])
  assert.deepEqual(parseExclude('2001:db8::1'), ['2001:db8::1'])
  assert.deepEqual(parseExclude('2001:d'), [])

  // 逗号 / 空白都算分隔符。
  assert.deepEqual(parseExclude('183.60.83.19, 10.0.0.1'), ['183.60.83.19', '10.0.0.1'])
  assert.deepEqual(parseExclude('1.1.1.1 2.2.2.2\n3.3.3.3'), [
    '1.1.1.1',
    '2.2.2.2',
    '3.3.3.3',
  ])

  // 非 IP 的碎片不影响同一行里的合法地址。
  assert.deepEqual(parseExclude('not-an-ip, 4.4.4.4'), ['4.4.4.4'])
})
