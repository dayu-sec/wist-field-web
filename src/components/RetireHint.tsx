import { useEffect, useState } from 'react'
import { getAtlasHosts } from '../api'

/**
 * 拓扑页的入口条：只在有「待确认退役」的主机时出现。
 *
 * 列表本身放在独立页（资产退役），画布页只留一行提示，不挤压图。
 */
export function RetireHint({ onOpen }: { onOpen?: () => void }) {
  const [count, setCount] = useState<number | null>(null)

  useEffect(() => {
    let alive = true
    getAtlasHosts('unobserved')
      .then((items) => {
        if (alive) setCount(items.length)
      })
      .catch(() => {
        // 入口条不是关键路径：拉不到就不显示，不画一个假的 0。
        if (alive) setCount(null)
      })
    return () => {
      alive = false
    }
  }, [])

  if (!count) return null

  return (
    <div className="retire-hint">
      <div className="banner banner--warn retire-hint__banner">
        <span>
          <strong>{count}</strong> 台主机 3 天没有任何来源观测（agent 与云资产都没有）。
        </span>
        <button type="button" className="button button--sm" onClick={onOpen} disabled={!onOpen}>
          前往退役管理
        </button>
      </div>
    </div>
  )
}
