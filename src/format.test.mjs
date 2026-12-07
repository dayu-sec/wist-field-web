// 单位换算的单测：`npm test` 走 Node 自带的 test runner（`format.ts` 只有 `import type`，可直接跑）。
//
// 只钉这两件事：字节单位阶梯到 TiB（数据库卡的 WAL / 磁盘容量靠它），
// 非法值统一是「—」而不是 `NaN MiB`。

import assert from 'node:assert/strict'
import test from 'node:test'

import { formatBytes, formatUptime } from './format.ts'

test('字节单位按 1024 逐级进位到 TiB', () => {
  assert.equal(formatBytes(512), '512 B')
  assert.equal(formatBytes(2048), '2.0 KiB')
  assert.equal(formatBytes(1024 * 1024 * 3), '3.0 MiB')
  assert.equal(formatBytes(1.2e9), '1.1 GiB')
  assert.equal(formatBytes(2 * 1024 ** 4), '2.0 TiB')
  // 再大也不越界成 PB，仍按 TiB 显示。
  assert.equal(formatBytes(5000 * 1024 ** 4), '5000.0 TiB')
})

test('缺值 / 非数是「—」，不是 NaN 字符串', () => {
  assert.equal(formatBytes(null), '—')
  assert.equal(formatBytes(undefined), '—')
  assert.equal(formatBytes(Number.NaN), '—')
})

test('运行时长：天 / 小时 / 分三档', () => {
  assert.equal(formatUptime(90_061), '1 天 1 小时')
  assert.equal(formatUptime(4 * 3600 + 12 * 60), '4 小时 12 分')
  assert.equal(formatUptime(12 * 60), '12 分')
  assert.equal(formatUptime(null), '—')
})
