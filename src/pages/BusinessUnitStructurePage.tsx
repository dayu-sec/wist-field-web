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
  onBack,
  onSelect,
}: {
  unitId: string | null
  onBack: () => void
  onSelect: (unitId: string) => void
}) {
  const [units, setUnits] = useState<BusinessUnitItem[] | null>(null)
  const [topology, setTopology] = useState<BusinessUnitTopology | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [version, setVersion] = useState(0)
  const [hideSystemServices, setHideSystemServices] = useState(true)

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
          <select
            value={selectedId ?? ''}
            onChange={(event) => onSelect(event.target.value)}
            disabled={!units || units.length === 0}
            aria-label="切换业务单元"
          >
            {(units ?? []).map((unit) => (
              <option key={unit.id} value={unit.id}>
                {unit.name}
                {unit.state !== 'active' ? '（已退役）' : ''}
              </option>
            ))}
          </select>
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
              checked={hideSystemServices}
              onChange={(event) => setHideSystemServices(event.target.checked)}
            />
            隐藏系统服务
          </label>
          <button type="button" className="button button--ghost button--sm" onClick={onBack}>
            返回业务单元
          </button>
        </>
      }
    >
      {error ? <ErrorBanner>{error}</ErrorBanner> : null}

      <Block wide>
        <Card
          title={selectedUnit?.name ?? '业务单元结构'}
          subtitle={
            metadata
              ? `服务 ${metadata.serviceCount} · 主机 ${metadata.hostCount} · 网段 ${metadata.segmentCount} · 网域 ${metadata.domainCount}${
                  hideSystemServices ? ' · 已隐藏系统服务' : ''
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
              hideSystemServices={hideSystemServices}
            />
          )}
        </Card>
      </Block>
    </PageShell>
  )
}
