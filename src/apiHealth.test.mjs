import assert from 'node:assert/strict'
import test from 'node:test'

import { selfCheckConclusion, selfCheckErrorCode, toneForResult } from './apiHealth.ts'

const result = (overrides) => ({ id: 'check', ok: true, http_status: 200, ...overrides })

test('带令牌检查全 401 + 无令牌基线 401 → 令牌没通过鉴权', () => {
  const report = {
    results: [
      result({ id: 'health', ok: false, http_status: 401 }),
      result({ id: 'evidence_openapi', ok: false, http_status: 401 }),
      result({ id: 'no_token', http_status: 401 }),
    ],
  }
  assert.equal(
    selfCheckConclusion(report),
    '令牌没有通过鉴权：请确认完整性 / 有效期 / 角色。',
  )
})

test('带令牌检查出现 403 → 令牌有效但角色不够', () => {
  const report = {
    results: [
      result({ id: 'health', ok: false, http_status: 403 }),
      result({ id: 'no_token', http_status: 401 }),
    ],
  }
  assert.equal(selfCheckConclusion(report), '令牌有效，但角色不够。')
})

test('无令牌基线不是 401 → 鉴权闸没在工作', () => {
  const report = {
    results: [
      result({ id: 'health' }),
      result({ id: 'no_token', ok: false, http_status: 200 }),
    ],
  }
  assert.equal(
    selfCheckConclusion(report),
    '鉴权闸没在工作：无令牌基线没有返回 401（检查路由是否挂上）。',
  )
})

test('全部符合预期（含基线 401）→ 不给结论', () => {
  const report = {
    results: [result({ id: 'health' }), result({ id: 'no_token', http_status: 401 })],
  }
  assert.equal(selfCheckConclusion(report), null)
})

test('只有部分检查 401 → 不给「令牌没用」的结论，交给逐行状态码', () => {
  const report = {
    results: [
      result({ id: 'health' }),
      result({ id: 'negative', ok: false, http_status: 401 }),
      result({ id: 'no_token', http_status: 401 }),
    ],
  }
  assert.equal(selfCheckConclusion(report), null)
})

test('没有基线时只看带令牌检查', () => {
  const report = { results: [result({ id: 'health', ok: false, http_status: 401 })] }
  assert.equal(
    selfCheckConclusion(report),
    '令牌没有通过鉴权：请确认完整性 / 有效期 / 角色。',
  )
})

test('error code：{error:{code,message}} 拼成 code: message', () => {
  assert.equal(
    selfCheckErrorCode({ error: { code: 'field_credential_invalid', message: 'token rejected' } }),
    'field_credential_invalid: token rejected',
  )
})

test('error code：只有 code / 只有 message / 非对象都按「没有」处理', () => {
  assert.equal(selfCheckErrorCode({ code: 'gateway_error' }), 'gateway_error')
  assert.equal(selfCheckErrorCode({ error: { code: 'only_code' } }), 'only_code')
  assert.equal(selfCheckErrorCode({ error: { message: 'no code' } }), null)
  assert.equal(selfCheckErrorCode('plain text'), null)
  assert.equal(selfCheckErrorCode(null), null)
})

test('ok=null 是跳过（灰），false 是失败（红），true 是可用（绿）', () => {
  assert.equal(toneForResult({ ok: null }), 'gray')
  assert.equal(toneForResult({ ok: false }), 'red')
  assert.equal(toneForResult({ ok: true }), 'green')
})
