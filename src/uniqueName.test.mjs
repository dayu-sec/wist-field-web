// 「生效实体名称唯一」预检的单测：规则必须与后端 0026 / 0027 的部分唯一索引一致。

import assert from 'node:assert/strict'
import test from 'node:test'

import { activeNameTaken } from './uniqueName.ts'

const units = [
  { id: 'a', name: '基础设施', state: 'active' },
  { id: 'b', name: 'Prod', state: 'active' },
  { id: 'c', name: '基础设施', state: 'retired' },
]

test('activeNameTaken：trim + 大小写归一见重', () => {
  assert.equal(activeNameTaken(units, '基础设施'), true)
  assert.equal(activeNameTaken(units, ' 基础设施 '), true)
  assert.equal(activeNameTaken(units, 'prod'), true)
  assert.equal(activeNameTaken(units, '开发环境'), false)
})

test('activeNameTaken：退役单元保留原名但不占名字', () => {
  // 只有退役单元叫「旧环境」时，生效实体可以再用这个名字。
  const list = [{ id: 'x', name: '旧环境', state: 'retired' }]
  assert.equal(activeNameTaken(list, '旧环境'), false)
  // 退役单元自己改名时也不该被自己拦住（excludeId）。
  assert.equal(activeNameTaken(units, '基础设施', 'a'), false)
  // 但改成别人（生效）的名字仍然拦。
  assert.equal(activeNameTaken(units, 'prod', 'a'), true)
})
