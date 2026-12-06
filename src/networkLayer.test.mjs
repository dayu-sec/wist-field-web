// 网络层路由参数的单测：`?layer=` 只接受三个已知值，其它一律回物理层。
//
// 锁两件事：
// 1) 缺省 / 空串 / 拼错的值都不会让页面落到一个空视图；
// 2) 三个合法值原样透传（服务端的层名与前端一一对应）。

import assert from 'node:assert/strict'
import test from 'node:test'

import { NETWORK_LAYERS, normalizeNetworkLayer } from './networkLayer.ts'

test('缺省与非法值都回物理层', () => {
  for (const value of [undefined, null, '', 'physical ', 'Physical', 'wan', 'docker']) {
    assert.equal(normalizeNetworkLayer(value), 'physical', `${String(value)} 应该回物理层`)
  }
})

test('三个合法值原样透传', () => {
  assert.equal(normalizeNetworkLayer('physical'), 'physical')
  assert.equal(normalizeNetworkLayer('container'), 'container')
  assert.equal(normalizeNetworkLayer('overlay'), 'overlay')
})

test('下拉里的每一项都必须是合法层且文案非空', () => {
  assert.deepEqual(
    NETWORK_LAYERS.map((item) => item.id),
    ['physical', 'container', 'overlay'],
  )
  for (const item of NETWORK_LAYERS) {
    assert.ok(item.label.trim().length > 0, `${item.id} 缺 label`)
    assert.ok(item.hint.trim().length > 0, `${item.id} 缺 hint`)
    assert.equal(normalizeNetworkLayer(item.id), item.id)
  }
})
