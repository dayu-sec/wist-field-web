import { useCallback, useEffect, useState } from 'react'
import { getAtlasHosts, retireHost, type AtlasHostItem } from '../api'
import { formatDateTime, formatRelativeTime } from '../format'
import { Block, Card, Empty, ErrorBanner, PageShell } from '../components/ui'

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/**
 * 资产退役。
 *
 * 两段：
 * - 待确认）：服务端口径 `lifecycle=unobserved` —— 未退役，且 3 天内没有任何来源
 *   （agent 上报 / 云资产采集）刷新过。
 * - 已退役：`stale_at` 已写的行，保留供查历史；采集再次看到会自动复活。
 *
 * 阈值与判定都在服务端，这一页只负责展示与确认，不自己算「多久算久」。
 */
export function RetirementPage({ onOpenHost }: { onOpenHost?: (hostId: string) => void }) {
  const [candidates, setCandidates] = useState<AtlasHostItem[]>([])
  const [retired, setRetired] = useState<AtlasHostItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [pendingId, setPendingId] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const [pending, gone] = await Promise.all([
        getAtlasHosts('unobserved'),
        getAtlasHosts('retired'),
      ])
      setCandidates(pending)
      setRetired(gone)
    } catch (err) {
      setError(errorText(err))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const retire = async (host: AtlasHostItem) => {
    const confirmed = window.confirm(
      `确认把「${host.hostName}」标记为退役？\n\n` +
        '口径：最近 3 天既没有 agent 上报、也没有云资产采集。\n' +
        '如果采集之后再次看到它，会自动复活。',
    )
    if (!confirmed) return

    setPendingId(host.id)
    setError(null)
    try {
      await retireHost(host.id)
      setCandidates((current) => current.filter((item) => item.id !== host.id))
      // 重新拉一次：退役时间是服务端写的，不能本地编。
      setRetired(await getAtlasHosts('retired'))
    } catch (err) {
      setError(errorText(err))
    } finally {
      setPendingId(null)
    }
  }

  const hostCell = (host: AtlasHostItem) =>
    onOpenHost ? (
      <button
        type="button"
        className="link-button"
        onClick={() => onOpenHost(host.id)}
        title="在资产拓扑里看这台主机"
      >
        {host.hostName}
      </button>
    ) : (
      host.hostName
    )

  return (
    <PageShell
      title="资产退役"
      summary="既没有 agent 上报、也不在云资产快照里的主机，在这里确认退役。退役不是删除：采集再次看到它会自动复活。"
      actions={
        <button type="button" className="button button--sm" onClick={() => void load()} disabled={loading}>
          {loading ? '刷新中…' : '刷新'}
        </button>
      }
    >
      {error ? (
        <Block wide>
          <ErrorBanner>{error}</ErrorBanner>
        </Block>
      ) : null}

      <Block wide>
        <Card
          title={`待确认退役（${candidates.length}）`}
          subtitle="3 天内没有任何来源刷新过；确认后写入退役标记。"
        >
          {candidates.length === 0 ? (
            <Empty
              title={loading ? '正在核对…' : '没有待退役的主机'}
              hint="候选在每次采集后自动重算，不需要手工维护名单。"
            />
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>主机</th>
                    <th>最近观测</th>
                    <th>云账号</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {candidates.map((host) => (
                    <tr key={host.id}>
                      <td>{hostCell(host)}</td>
                      <td>{formatRelativeTime(host.lastInventoryAt)}</td>
                      <td>{host.cloudAccount ?? '端侧'}</td>
                      <td>
                        <button
                          type="button"
                          className="button button--danger button--sm"
                          onClick={() => void retire(host)}
                          disabled={pendingId === host.id}
                        >
                          {pendingId === host.id ? '退役中…' : '设为退役'}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </Block>

      <Block wide>
        <Card
          title={`已退役（${retired.length}）`}
          subtitle="保留行供查历史；如果采集再次看到，会自动从这份清单里消失。"
        >
          {retired.length === 0 ? (
            <Empty
              title={loading ? '正在核对…' : '还没有退役的主机'}
              hint="云侧连续三份完整快照都缺失的主机，会自动进入这里。"
            />
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>主机</th>
                    <th>最近观测</th>
                    <th>退役时间</th>
                    <th>云账号</th>
                  </tr>
                </thead>
                <tbody>
                  {retired.map((host) => (
                    <tr key={host.id}>
                      <td>{hostCell(host)}</td>
                      <td>{formatRelativeTime(host.lastInventoryAt)}</td>
                      <td>{formatDateTime(host.staleAt)}</td>
                      <td>{host.cloudAccount ?? '端侧'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </Block>
    </PageShell>
  )
}
