// 动态库展示口径的单测：三态 loaded / 类别名 / 版本未知。

import assert from 'node:assert/strict'
import test from 'node:test'

import {
  libraryCategoryLabels,
  libraryLoadedLabel,
  libraryVersionText,
} from './libraryView.ts'

test('loaded 三态各自翻译，unknown 不折叠成未加载', () => {
  assert.equal(libraryLoadedLabel('true'), '已加载')
  assert.equal(libraryLoadedLabel('false'), '未加载')
  assert.equal(libraryLoadedLabel('unknown'), '未知')
  assert.equal(libraryLoadedLabel(' TRUE '), '已加载')
  assert.equal(libraryLoadedLabel(null), '未知')
  assert.equal(libraryLoadedLabel('unexpected'), '未知')
})

test('类别按服务端顺序去重并映射中文，未知类别原样保留', () => {
  assert.deepEqual(
    libraryCategoryLabels(['crypto', 'auth', 'crypto', ' ']),
    ['密码学 / TLS', '认证 / 目录'],
  )
  assert.deepEqual(libraryCategoryLabels(['custom-cat']), ['custom-cat'])
  assert.deepEqual(libraryCategoryLabels(null), [])
})

test('版本为空或 unknown 显示未知，其余去空白原样返回', () => {
  assert.equal(libraryVersionText(null), '未知')
  assert.equal(libraryVersionText(''), '未知')
  assert.equal(libraryVersionText('unknown'), '未知')
  assert.equal(libraryVersionText(' UNKNOWN '), '未知')
  assert.equal(libraryVersionText(' 1.59.0-1ubuntu0.4 '), '1.59.0-1ubuntu0.4')
})
