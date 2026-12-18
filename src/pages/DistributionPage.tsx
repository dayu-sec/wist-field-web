import { useCallback, useEffect, useState } from 'react'
import {
  ApiError,
  getDistributionHistory,
  runDistribution,
  type DistributionHistory,
} from '../api'
import { Badge, Block, Card, Empty, ErrorBanner, InfoBanner, PageShell } from '../components/ui'
import { formatDateTime, formatRelativeTime } from '../format'

const REFRESH_MS = 10_000

function triggerLabel(trigger: string): string {
  switch (trigger) {
    case 'manual':
      return '手动'
    case 'schedule':
      return '定时'
    default:
      return trigger
  }
}

function formatMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '—'
  return formatDateTime(new Date(ms).toISOString())
}

function errorText(err: unknown): string {
  return err instanceof ApiError ? `${err.message}（${err.code}）` : String(err)
}

export function DistributionPage() {
  const [history, setHistory] = useState<DistributionHistory | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [runError, setRunError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [running, setRunning] = useState(false)

  const load = useCallback(async () => {
    try {
      const next = await getDistributionHistory()
      setHistory(next)
      setError(null)
    } catch (err) {
      setError(errorText(err))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
    const timer = window.setInterval(() => void load(), REFRESH_MS)
    return () => window.clearInterval(timer)
  }, [load])

  const trigger = useCallback(async () => {
    setRunning(true)
    setRunError(null)
    try {
      await runDistribution()
    } catch (err) {
      setRunError(errorText(err))
    } finally {
      await load()
      setRunning(false)
    }
  }, [load])

  const configured = history?.configured ?? false

  return (
    <PageShell
      title="数据分发"
      summary="把本栈数据按客户推送到中心快照端点；定时与手动触发都会记入调用历史。"
      actions={
        <button
          type="button"
          className="button button--primary"
          onClick={() => void trigger()}
          disabled={running || !configured}
        >
          {running ? '分发中…' : '立即分发'}
        </button>
      }
    >
      <Block wide>
        <div className="stack">
          {error ? <ErrorBanner>读取分发历史失败：{error}</ErrorBanner> : null}
          {runError ? <ErrorBanner>立即分发失败：{runError}</ErrorBanner> : null}

          {loading && !history ? (
            <Card>
              <Empty title="读取中…" />
            </Card>
          ) : null}

          {history && !history.configured ? (
            <InfoBanner tone="warn">
              还没有配置分发目标：在 field-api 配置中添加{' '}
              <code className="mono">[[distribution.targets]]</code> 并重启服务。
            </InfoBanner>
          ) : null}

          {history ? (
            <Card
              title="分发目标"
              subtitle={
                history.configured
                  ? `每 ${history.interval_secs} 秒自动执行一轮；共 ${history.targets.length} 个目标`
                  : '未配置目标'
              }
              aside={
                <Badge tone={history.configured ? 'green' : 'gray'}>
                  {history.configured ? '已启用' : '未启用'}
                </Badge>
              }
            >
              {history.targets.length === 0 ? (
                <Empty
                  title="没有分发目标"
                  hint="source 支持 secure-access-units / ztna-asset-model。"
                />
              ) : (
                <div className="table-wrap">
                  <table className="table">
                    <thead>
                      <tr>
                        <th>目标</th>
                        <th>数据源</th>
                        <th>快照 kind</th>
                        <th>中心快照地址</th>
                      </tr>
                    </thead>
                    <tbody>
                      {history.targets.map((target) => (
                        <tr key={target.id}>
                          <td>
                            <code className="mono">{target.id}</code>
                          </td>
                          <td>{target.source}</td>
                          <td>
                            <code className="mono">{target.kind}</code>
                          </td>
                          <td>
                            <code className="mono">
                              {target.snapshot_base_url}/api/v1/open/atlas/snapshots/
                              {target.kind}
                            </code>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
          ) : null}

          {history ? (
            <Card
              title="调用历史"
              subtitle="最近 100 轮；每轮按「目标 × 客户」列出结果"
            >
              {history.records.length === 0 ? (
                <Empty
                  title="还没有分发记录"
                  hint={
                    history.configured
                      ? '等待首轮定时执行，或点击右上角「立即分发」。'
                      : '先配置分发目标。'
                  }
                />
              ) : (
                <div className="dist-runs">
                  {history.records.map((record) => (
                    <div key={record.id} className="dist-run">
                      <div className="dist-run__head">
                        <div className="dist-run__meta">
                          <span className="dist-run__time">{formatMs(record.started_at_ms)}</span>
                          <span className="table__meta">
                            {formatRelativeTime(record.started_at_ms)}
                          </span>
                          <Badge tone={record.ok ? 'green' : 'red'}>
                            {record.ok ? '成功' : '有失败'}
                          </Badge>
                          <Badge tone="gray">{triggerLabel(record.trigger)}</Badge>
                          {record.subject ? (
                            <span className="table__meta">操作者 {record.subject}</span>
                          ) : null}
                          <span className="table__meta">
                            耗时 {Math.max(0, record.finished_at_ms - record.started_at_ms)} ms
                          </span>
                        </div>
                        <span className="table__meta">
                          #{record.id} · {record.results.length} 项
                        </span>
                      </div>
                      <div className="table-wrap">
                        <table className="table">
                          <thead>
                            <tr>
                              <th>目标</th>
                              <th>数据源</th>
                              <th>kind</th>
                              <th>客户</th>
                              <th>结果</th>
                              <th>详情</th>
                            </tr>
                          </thead>
                          <tbody>
                            {record.results.map((result, index) => (
                              <tr key={`${result.target}:${result.tenant}:${index}`}>
                                <td>
                                  <code className="mono">{result.target}</code>
                                </td>
                                <td>{result.source}</td>
                                <td>
                                  <code className="mono">{result.kind}</code>
                                </td>
                                <td>
                                  <code className="mono">{result.tenant}</code>
                                </td>
                                <td>
                                  <Badge tone={result.ok ? 'green' : 'red'}>
                                    {result.ok ? '成功' : '失败'}
                                  </Badge>
                                </td>
                                <td className={result.ok ? 'table__meta' : 'table__error'}>
                                  {result.detail}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </Card>
          ) : null}
        </div>
      </Block>
    </PageShell>
  )
}
