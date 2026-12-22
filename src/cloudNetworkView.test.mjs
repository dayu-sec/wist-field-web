import assert from 'node:assert/strict'
import test from 'node:test'

import {
  addressKindLabel,
  bindingSummary,
  peeringIsCrossAccount,
  privateIpText,
  privatePublicIpText,
  resourceStatusTone,
  rulesStateLabel,
  rulesStateSummary,
  rulesStateTone,
  shortAccount,
  targetResourceTypeLabel,
} from './cloudNetworkView.ts'

test('rulesState 标签 / 颜色 / 摘要', () => {
  assert.equal(rulesStateLabel('not_collected'), '规则未采集')
  assert.equal(rulesStateLabel('not_applicable'), '不适用')
  assert.equal(rulesStateLabel('complete'), '已采集')
  assert.equal(rulesStateLabel('future'), 'future')
  assert.equal(rulesStateTone('complete'), 'green')
  assert.equal(rulesStateTone('not_collected'), 'amber')
  assert.equal(rulesStateTone('failed'), 'red')
  assert.equal(rulesStateTone('not_applicable'), 'gray')
  assert.equal(
    rulesStateSummary({
      state: 'not_collected',
      parts: { ingress: 'not_collected', egress: 'not_collected' },
    }),
    '规则未采集（入站 / 出站）',
  )
  assert.equal(rulesStateSummary({ state: 'not_applicable' }), '不适用')
})

test('addressKindLabel / targetResourceTypeLabel', () => {
  assert.equal(addressKindLabel('eip'), '弹性公网 IP')
  assert.equal(addressKindLabel('wan_ip'), '普通公网 IP')
  assert.equal(addressKindLabel('nat_public_ip'), 'NAT 公网 IP')
  assert.equal(addressKindLabel('eni_public_ip'), '网卡公网 IP')
  assert.equal(addressKindLabel('weird'), 'weird')
  assert.equal(targetResourceTypeLabel('host'), '主机')
  assert.equal(targetResourceTypeLabel('network_interface'), '弹性网卡')
  assert.equal(targetResourceTypeLabel('nat_gateway'), 'NAT 网关')
  assert.equal(targetResourceTypeLabel('weird'), 'weird')
})

test('privateIpText 主私网在前，公网地址只取非空值', () => {
  const ips = [
    { address: '10.0.0.11', is_primary: false, public_ip_address: null },
    { address: '10.0.0.10', is_primary: true, public_ip_address: '203.0.113.10' },
  ]
  assert.equal(privateIpText(ips), '10.0.0.10 / 10.0.0.11')
  assert.equal(privateIpText([]), '—')
  assert.equal(privatePublicIpText(ips), '203.0.113.10')
  assert.equal(privatePublicIpText([{ address: '10.0.0.1' }]), '—')
})

test('bindingSummary 按目标类型计数', () => {
  assert.equal(bindingSummary([]), '—')
  assert.equal(
    bindingSummary([
      { target_resource_type: 'host' },
      { target_resource_type: 'host' },
      { target_resource_type: 'network_interface' },
    ]),
    '主机 2 / 弹性网卡 1',
  )
})

test('peeringIsCrossAccount 只比较两端都有的账号', () => {
  assert.equal(
    peeringIsCrossAccount({
      vpc_account_external_id: '100041355715',
      peer_account_external_id: '100051111597',
    }),
    true,
  )
  assert.equal(
    peeringIsCrossAccount({
      vpc_account_external_id: '100041355715',
      peer_account_external_id: '100041355715',
    }),
    false,
  )
  assert.equal(
    peeringIsCrossAccount({
      vpc_account_external_id: null,
      peer_account_external_id: '100051111597',
    }),
    false,
  )
})

test('resourceStatusTone 与 shortAccount', () => {
  assert.equal(resourceStatusTone('AVAILABLE'), 'green')
  assert.equal(resourceStatusTone('CREATING'), 'amber')
  assert.equal(resourceStatusTone('DELETED'), 'red')
  assert.equal(resourceStatusTone(null), 'gray')
  assert.equal(shortAccount('tencent:100041355715'), '100041355715')
  assert.equal(shortAccount(null), '—')
})
