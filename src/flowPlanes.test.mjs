// 观测面文案与取值的单测：零依赖，`npm test` 走 Node 自带的 test runner。
//
// 锁三件事：
// 1) 三个筛选取值必须与证据服务 `plane` 参数一字不差（写错就是 400）；
// 2) 对端反查不会把 `all` 发出去（那是「两族相加」，服务端会拒）；
// 3) 空态/口径文案跟着面变化 —— 否则用户会拿公网面的口径去读全流量面。

import assert from 'node:assert/strict'
import test from 'node:test'

import {
  PLANE_OPTIONS,
  peerPlane,
  planeCaption,
  planeEmptyHint,
  planeLabel,
} from './flowPlanes.ts'

test('筛选取值与证据服务的 plane 参数一致', () => {
  assert.deepEqual(
    PLANE_OPTIONS.map((item) => item.value),
    ['internet', 'full', 'all'],
  )
})

test('行内短名只区分两个平面', () => {
  assert.equal(planeLabel('internet'), '公网')
  assert.equal(planeLabel('full'), '全流量')
  // 老证据服务不返回 `plane`：按公网面展示，不能渲染成空徽标。
  assert.equal(planeLabel(undefined), '公网')
  assert.equal(planeLabel(''), '公网')
  // 未来多一个面时原样显示，不猜。
  assert.equal(planeLabel('something-new'), 'something-new')
})

test('筛选项没有重复值，且默认值在第一位', () => {
  const values = PLANE_OPTIONS.map((item) => item.value)
  assert.equal(new Set(values).size, values.length)
  assert.equal(values[0], 'internet', '默认面（公网面）排第一位')
})

test('对端反查永远只发单个平面', () => {
  assert.equal(peerPlane('internet'), 'internet')
  assert.equal(peerPlane('full'), 'full')
  assert.equal(peerPlane('all'), 'internet', '`all` 不能透给 peers：那正是两族相加')
})

test('口径与空态文案随平面变化', () => {
  assert.match(planeCaption('internet'), /一端是公网/)
  assert.match(planeCaption('full'), /不做地址过滤/)
  assert.match(planeCaption('all'), /不可相加/)

  assert.match(planeEmptyHint('full'), /指定的那张网卡/)
  assert.match(planeEmptyHint('internet'), /只有内网流量/)
  assert.match(planeEmptyHint('all'), /flows\.status/)
})
