// 数据库卡片视图模型的单测：零依赖，`npm test` 走 Node 自带的 test runner。
//
// 锁四件事（都是「看起来对、实际会骗人」的地方）：
// 1) 一个实例一张卡，不会把两台库混成一张；
// 2) 多序列指标先按维度汇总（IO 的 op、连接的 state），不能拿其中一条当整库读数；
// 3) 同一指标有多条序列（per-table 死元组）时**不进**单值读数；
// 4) 没有 up 序列时状态是「未知」（null），不是「离线」（false）。

import assert from 'node:assert/strict'
import test from 'node:test'

import { dbCardRows, dbInstances, dbOnline, dbSeriesTags, isDbKind } from './middlewareDb.ts'

const sample = (metric, labels, value) => ({ metric, value, labels })

const PG = { agent: 'agent-a', instance: 'postgres:container-pg' }

test('isDbKind 只认数据库三族', () => {
  assert.equal(isDbKind('mysql'), true)
  assert.equal(isDbKind('pg'), true)
  assert.equal(isDbKind('doris'), true)
  assert.equal(isDbKind('kafka'), false)
  assert.equal(isDbKind('container'), false)
})

test('一个实例一张卡：两台库不会混在一起', () => {
  const rows = [
    sample('pg_up', { ...PG }, 1),
    sample('pg_up', { agent: 'agent-b', instance: 'postgres:container-other' }, 1),
  ]
  const instances = dbInstances('pg', rows)
  assert.equal(instances.length, 2)
  assert.deepEqual(
    instances.map((db) => db.name),
    ['postgres:container-other', 'postgres:container-pg'],
  )
})

test('IO 按 op 汇总：42 条 backend×op 的序列收敛成三个数', () => {
  const rows = [
    sample('pg_io_bytes_total', { ...PG, op: 'read', backend: 'client backend' }, 100),
    sample('pg_io_bytes_total', { ...PG, op: 'read', backend: 'checkpointer' }, 20),
    sample('pg_io_bytes_total', { ...PG, op: 'write', backend: 'client backend' }, 7),
    sample('pg_io_bytes_total', { ...PG, op: 'extend', backend: 'client backend' }, 3),
  ]
  const [db] = dbInstances('pg', rows)
  const io = db.byLabel.get('op')
  assert.equal(io.get('read'), 120)
  assert.equal(io.get('write'), 7)
  assert.equal(io.get('extend'), 3)
  // 汇总过的指标不能同时留在单值读数里，否则卡片会显示「最后一条」。
  assert.equal(db.single.has('pg_io_bytes_total'), false)
})

test('连接按 state 汇总，其它带 state 的指标不算进来', () => {
  const rows = [
    sample('pg_connections_client', { ...PG, state: 'active' }, 2),
    sample('pg_connections_client', { ...PG, state: 'idle' }, 5),
    // 容器状态（`container_status`）不是连接维度，别混进 byLabel.state。
    sample('container_status', { ...PG, state: 'running' }, 1),
  ]
  const [db] = dbInstances('pg', rows)
  assert.deepEqual([...db.byLabel.get('state').entries()].sort(), [
    ['active', 2],
    ['idle', 5],
  ])
  assert.equal(db.single.get('container_status'), 1)
})

test('同一指标多条序列时不当单值读数（per-table 死元组）', () => {
  const rows = [
    sample('pg_dead_tuples', { ...PG, table: 'public.a' }, 10),
    sample('pg_dead_tuples', { ...PG, table: 'public.b' }, 4),
  ]
  const [db] = dbInstances('pg', rows)
  assert.equal(db.single.has('pg_dead_tuples'), false)
})

test('没有 up 序列时状态是未知，不是离线', () => {
  const [withoutUp] = dbInstances('pg', [sample('pg_uptime_seconds', { ...PG }, 60)])
  assert.equal(dbOnline(withoutUp), null)

  const [down] = dbInstances('pg', [sample('pg_up', { ...PG }, 0)])
  assert.equal(dbOnline(down), false)
})

test('PG 卡片：连接带饱和度条，IO 行给读/写两个汇总数', () => {
  const rows = [
    sample('pg_up', { ...PG }, 1),
    sample('pg_uptime_seconds', { ...PG }, 90_061),
    sample('pg_connections_current', { ...PG }, 25),
    sample('pg_connections_max', { ...PG }, 100),
    sample('pg_locks_blocked_sessions', { ...PG }, 0),
    sample('pg_io_bytes_total', { ...PG, op: 'read', backend: 'client backend' }, 2048),
    sample('pg_io_bytes_total', { ...PG, op: 'write', backend: 'client backend' }, 1024),
  ]
  const [db] = dbInstances('pg', rows)
  const readings = dbCardRows(db)
  const find = (label) => readings.find((reading) => reading.label === label)

  assert.equal(find('运行时长').value, '1 天 1 小时')
  assert.equal(find('连接').value, '25')
  assert.equal(find('连接').hint, '上限 100')
  assert.equal(find('连接').gauge, 25)
  assert.equal(find('阻塞会话'), undefined, '没有这个指标就不编一行')
  assert.equal(find('锁阻塞').value, '0')
  assert.equal(find('锁阻塞').bad, false)
  assert.equal(find('IO').value, '2.0 KiB')
  assert.equal(find('IO').hint, '写 1.0 KiB')
})

test('IO 只在真发生驱逐时才多一项（evict = 0 不占位）', () => {
  const io = (evict) => [
    sample('pg_io_bytes_total', { ...PG, op: 'read', backend: 'client backend' }, 2048),
    sample('pg_io_bytes_total', { ...PG, op: 'write', backend: 'client backend' }, 1024),
    sample('pg_io_bytes_total', { ...PG, op: 'evict', backend: 'client backend' }, evict),
  ]
  const hintOf = (evict) => {
    const [db] = dbInstances('pg', io(evict))
    return dbCardRows(db).find((reading) => reading.label === 'IO').hint
  }
  assert.equal(hintOf(0), '写 1.0 KiB')
  assert.equal(hintOf(512), '写 1.0 KiB · 驱逐 512 B')
})

test('阻塞会话 > 0 才染色', () => {
  const rows = [
    sample('pg_up', { ...PG }, 1),
    sample('pg_locks_blocked_sessions', { ...PG }, 3),
    sample('pg_locks_max_blocked_query_seconds', { ...PG }, 42),
  ]
  const [db] = dbInstances('pg', rows)
  const blocked = dbCardRows(db).find((reading) => reading.label === '锁阻塞')
  assert.equal(blocked.bad, true)
  assert.equal(blocked.hint, '最久 42 s')
})

test('明细表的标签串去掉身份标签，只留区分序列的那几个', () => {
  assert.equal(
    dbSeriesTags(
      sample(
        'pg_io_bytes_total',
        { agent: 'a', instance: 'i', tenant_id: 't', op: 'read', backend: 'client backend' },
        1,
      ),
    ),
    'backend=client backend op=read',
  )
  // 只有身份标签的序列（pg_up）没有可区分的维度，返回空串（页面显示「—」）。
  assert.equal(dbSeriesTags(sample('pg_up', { agent: 'a', instance: 'i' }, 1)), '')
})

test('Doris 卡用 be 地址当标题（它没有 instance）', () => {
  const rows = [
    sample('doris_be_up', { agent: 'agent-a', be: '10.0.0.9:9050' }, 1),
    sample('doris_be_capacity_bytes', { agent: 'agent-a', be: '10.0.0.9:9050' }, 1024),
  ]
  const [db] = dbInstances('doris', rows)
  assert.equal(db.name, '10.0.0.9:9050')
  assert.equal(dbOnline(db), true)
  const rowsOut = dbCardRows(db)
  assert.equal(rowsOut.find((reading) => reading.label === '磁盘').value, '1.0 KiB')
})
