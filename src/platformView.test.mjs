// 软件资产「分平台呈现」展示口径的单测：平台标签 / 筛选命中 / 分布去重。

import assert from 'node:assert/strict'
import test from 'node:test'

import {
  PLATFORM_FILTERS,
  matchesPlatform,
  platformLabel,
  platformLabels,
} from './platformView.ts'

test('平台标签：三平台大小写归一，空值显示未知平台，未知取值原样保留', () => {
  assert.equal(platformLabel('linux'), 'Linux')
  assert.equal(platformLabel(' WINDOWS '), 'Windows')
  assert.equal(platformLabel('macos'), 'macOS')
  assert.equal(platformLabel(null), '未知平台')
  assert.equal(platformLabel(''), '未知平台')
  assert.equal(platformLabel('freebsd'), 'freebsd')
})

test('平台筛选：空筛选放行全部，其余按平台精确匹配且不把未知当命中', () => {
  assert.equal(matchesPlatform('linux', ''), true)
  assert.equal(matchesPlatform(null, ''), true)
  assert.equal(matchesPlatform('linux', 'Linux'), true)
  assert.equal(matchesPlatform('windows', 'linux'), false)
  // 老快照没有平台：选了某个平台时不能靠猜命中。
  assert.equal(matchesPlatform(null, 'linux'), false)
  assert.equal(matchesPlatform(undefined, 'linux'), false)
})

test('平台分布标签去空去重保序', () => {
  assert.deepEqual(platformLabels(['linux', 'windows', 'linux']), ['Linux', 'Windows'])
  assert.deepEqual(platformLabels(['macos', ' ', null]), ['macOS', '未知平台'])
  assert.deepEqual(platformLabels([]), [])
  assert.deepEqual(platformLabels(null), [])
})

test('筛选选项含三平台与全部', () => {
  assert.deepEqual(
    PLATFORM_FILTERS.map((item) => item.id),
    ['', 'linux', 'windows', 'macos'],
  )
})
