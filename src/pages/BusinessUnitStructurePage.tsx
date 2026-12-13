import { useEffect, useMemo, useState } from 'react'
import {
  ApiError,
  getBusinessUnitTopology,
  getBusinessUnits,
  type BusinessUnitItem,
  type BusinessUnitTopology,
} from '../api'
import { BusinessUnitTopologyDiagram } from '../components/BusinessUnitTopology'
import { Block, Card, Empty, ErrorBanner, PageShell } from '../components/ui'

function errorText(err: unknown): string {
  return err instanceof ApiError ? `${err.message}（${err.code}）` : String(err)
}

/**
 * 业务单元结构（独立页）。
 *
 * 放在独立路由而不是单元页的小卡片里：网域 → 网段 → 主机 → 服务 四列需要宽度，
 * 塞进右栏只能看到一半。路由是 `#/business/structure?unit=<id>`，刷新/分享都能回来。
 */
export function BusinessUnitStructurePage({
  unitId,
  onMaintain,
  onSelect,
}: {
  unitId: string | null
  onMaintain: () => void
  onSelect: (unitId: string) => void
}) {
  const [units, setUnits] = useState<BusinessUnitItem[] | null>(null)
  const [topology, setTopology] = useState<BusinessUnitTopology | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [version, setVersion] = useState(0)
  const [onlyBusinessServices, setOnlyBusinessServices] = useState(true)

  const selectedId = useMemo(() => {
    if (!units || units.length === 0) return null
    if (unitId && units.some((unit) => unit.id === unitId)) return unitId
    return units.find((unit) => unit.state === 'active')?.id ?? units[0].id
  }, [units, unitId])

  const selectedUnit = useMemo(
    () => units?.find((unit) => unit.id === selectedId) ?? null,
    [units, selectedId],
  )

  // 单元列表只拉一次；结构图按选中单元 + 刷新次数拉。
  useEffect(() => {
    let alive = true
    getBusinessUnits()
      .then((items) => {
        if (alive) setUnits(items)
      })
      .catch((err) => {
        if (alive) setError(errorText(err))
      })
    return () => {
      alive = false
    }
  }, [])

  useEffect(() => {
    if (!selectedId) return
    let alive = true
    setLoading(true)
    setError(null)
    getBusinessUnitTopology(selectedId)
      .then((data) => {
        if (alive) setTopology(data)
      })
      .catch((err) => {
        if (!alive) return
        setTopology(null)
        setError(errorText(err))
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [selectedId, version])

  const metadata = topology?.metadata

  return (
    <PageShell
      title="业务单元结构"
      summary="自下而上：网域 → 网段 → 主机 → 服务。只取物理网络层；一个单元单次最多展开 200 台主机。"
      actions={
        <>
          <button
            type="button"
            className="button button--ghost button--sm"
            onClick={() => setVersion((current) => current + 1)}
            disabled={loading || !selectedId}
          >
            {loading ? '刷新中…' : '刷新'}
          </button>
          <label className="toggle-inline">
            <input
              type="checkbox"
              checked={onlyBusinessServices}
              onChange={(event) => setOnlyBusinessServices(event.target.checked)}
            />
            只看业务服务
          </label>
          <button type="button" className="button button--primary button--sm" onClick={onMaintain}>
            <svg
              viewBox="0 0 16 16"
              width="14"
              height="14"
              aria-hidden="true"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinecap="round"
            >
              <path d="M2 4h6.4M11.6 4H14M2 8h2.4M7.6 8H14M2 12h8.4M13.6 12H14" />
              <circle cx="10" cy="4" r="1.6" />
              <circle cx="6" cy="8" r="1.6" />
              <circle cx="12" cy="12" r="1.6" />
            </svg>
            业务单元维护
          </button>
        </>
      }
    >
      {error ? <ErrorBanner>{error}</ErrorBanner> : null}

      <Block wide>
        <div className="stack">
          {units && units.length > 0 ? (
            <div className="tabs" role="tablist" aria-label="业务单元">
              {units.map((unit) => (
                <button
                  key={unit.id}
                  type="button"
                  role="tab"
                  aria-selected={unit.id === selectedId}
                  className={`tabs__item${unit.id === selectedId ? ' tabs__item--active' : ''}`}
                  onClick={() => onSelect(unit.id)}
                >
                  <span className="tabs__label">{unit.name}</span>
                  <span className="tabs__hint">
                    {unit.state === 'active' ? `${unit.hostCount} 台主机` : '已退役'}
                  </span>
                </button>
              ))}
            </div>
          ) : null}

          <Card
            title={selectedUnit?.name ?? '业务单元结构'}
            subtitle={
              metadata
                ? `服务 ${metadata.serviceCount} · 主机 ${metadata.hostCount} · 网段 ${metadata.segmentCount} · 网域 ${metadata.domainCount}${
                    onlyBusinessServices ? ' · 已隐藏系统服务' : '（灰色是系统服务）'
                  }`
                : selectedUnit
                  ? '正在加载结构…'
                  : '先在列表里建一个业务单元。'
            }
          >
            {!selectedId ? (
              <Empty title="还没有业务单元" hint="回到列表页新建一个，再把主机归进去。" />
            ) : !topology ? (
              loading ? (
                <Empty title="正在加载结构…" />
              ) : (
                <Empty title="没有拿到结构数据" hint="稍后重试，或检查这个单元是否有主机。" />
              )
            ) : topology.nodes.length === 0 ? (
              <Empty
                title="这个单元还没有可画的节点"
                hint="还没有归属主机，或主机没有网络 / 服务信息。"
              />
            ) : (
              <BusinessUnitTopologyDiagram
                topology={topology}
                fullHeight
                onlyBusinessServices={onlyBusinessServices}
              />
            )}
          </Card>
        </div>
      </Block>
    </PageShell>
  )
}
