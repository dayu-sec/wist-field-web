import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  ApiError,
  closeBusinessMembership,
  createBusinessUnit,
  getAtlasHosts,
  getBusinessMemberships,
  getBusinessUnits,
  retireBusinessUnit,
  updateBusinessUnit,
  upsertBusinessMembership,
  type AtlasHostItem,
  type BusinessMembershipItem,
  type BusinessUnitItem,
} from '../api'
import { formatRelativeTime } from '../format'
import { Badge, Block, Card, Empty, ErrorBanner, PageShell, type BadgeTone } from '../components/ui'

function errorText(err: unknown): string {
  return err instanceof ApiError ? `${err.message}（${err.code}）` : String(err)
}

function originTone(origin: string): BadgeTone {
  return origin === 'manual' ? 'blue' : 'gray'
}

function originLabel(origin: string): string {
  // 当前没有 CMDB 生产方；`declared` 是未来外部声明的预留值。
  return origin === 'manual' ? '手工' : origin === 'declared' ? '声明' : origin
}

function sourceTone(source: string): BadgeTone {
  switch (source) {
    case 'manual':
      return 'blue'
    case 'declared':
      return 'gray'
    case 'inferred':
      return 'amber'
    default:
      return 'gray'
  }
}

function sourceLabel(source: string): string {
  switch (source) {
    case 'manual':
      return '手工'
    case 'declared':
      return '声明'
    case 'inferred':
      return '推断'
    default:
      return source
  }
}

function stateTone(state: string): BadgeTone {
  return state === 'active' ? 'green' : 'red'
}

function stateLabel(state: string): string {
  return state === 'active' ? '生效' : '已退役'
}

export function BusinessUnitPage() {
  const [units, setUnits] = useState<BusinessUnitItem[] | null>(null)
  const [memberships, setMemberships] = useState<BusinessMembershipItem[] | null>(null)
  const [hosts, setHosts] = useState<AtlasHostItem[] | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [selectedHosts, setSelectedHosts] = useState<Set<string>>(() => new Set())
  const [rowTargets, setRowTargets] = useState<Record<string, string>>({})
  const [hostQuery, setHostQuery] = useState('')
  const [onlyUnassigned, setOnlyUnassigned] = useState(false)
  const [editingName, setEditingName] = useState('')
  const [newName, setNewName] = useState('')
  const [newExternalId, setNewExternalId] = useState('')
  const [showCreate, setShowCreate] = useState(false)
  const [loading, setLoading] = useState(false)
  const [pending, setPending] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const [nextUnits, nextMemberships, nextHosts] = await Promise.all([
        getBusinessUnits(),
        getBusinessMemberships(),
        getAtlasHosts(),
      ])
      setUnits(nextUnits)
      setMemberships(nextMemberships)
      setHosts(nextHosts)
      setSelectedId((current) => {
        if (current && nextUnits.some((unit) => unit.id === current)) return current
        return nextUnits.find((unit) => unit.state === 'active')?.id ?? nextUnits[0]?.id ?? null
      })
    } catch (err) {
      setError(errorText(err))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const selectedUnit = useMemo(
    () => units?.find((unit) => unit.id === selectedId) ?? null,
    [units, selectedId],
  )

  useEffect(() => {
    setEditingName(selectedUnit?.name ?? '')
  }, [selectedUnit])

  const unitById = useMemo(
    () => new Map((units ?? []).map((unit) => [unit.id, unit])),
    [units],
  )

  const hostMembership = useMemo(() => {
    const map = new Map<string, BusinessMembershipItem>()
    for (const membership of memberships ?? []) {
      if (membership.targetKind === 'host') {
        map.set(membership.targetId, membership)
      }
    }
    return map
  }, [memberships])

  const filteredHosts = useMemo(() => {
    const needle = hostQuery.trim().toLowerCase()
    return (hosts ?? []).filter((host) => {
      const membership = hostMembership.get(host.id)
      if (onlyUnassigned && membership) return false
      if (!needle) return true
      const unitName =
        membership ? unitById.get(membership.businessUnitId)?.name ?? '' : '未归属'
      return `${host.hostName} ${host.machineId ?? ''} ${unitName}`
        .toLowerCase()
        .includes(needle)
    })
  }, [hosts, hostMembership, unitById, hostQuery, onlyUnassigned])

  const allFilteredSelected =
    filteredHosts.length > 0 && filteredHosts.every((host) => selectedHosts.has(host.id))
  const selectedVisible = filteredHosts.filter((host) => selectedHosts.has(host.id))

  const run = async (key: string, action: () => Promise<void>) => {
    setPending(key)
    setError(null)
    setNotice(null)
    try {
      await action()
      await load()
    } catch (err) {
      setError(errorText(err))
    } finally {
      setPending(null)
    }
  }

  const onCreate = () => {
    const name = newName.trim()
    if (!name) {
      setError('业务单元名称不能为空')
      return
    }
    void run('create', async () => {
      const created = await createBusinessUnit({
        name,
        externalId: newExternalId.trim() || null,
      })
      setSelectedId(created.id)
      setNewName('')
      setNewExternalId('')
      setShowCreate(false)
      setNotice(`已创建业务单元「${created.name}」`)
    })
  }

  const onRename = () => {
    if (!selectedUnit) return
    const name = editingName.trim()
    if (!name) {
      setError('业务单元名称不能为空')
      return
    }
    void run('rename', async () => {
      await updateBusinessUnit(selectedUnit.id, { name })
      setNotice(`已更新「${name}」`)
    })
  }

  const onRetire = () => {
    if (!selectedUnit) return
    const ok = window.confirm(
      `退役「${selectedUnit.name}」？仍有主机归属时会失败，需要先把主机改归到别的单元。`,
    )
    if (!ok) return
    void run('retire', async () => {
      await retireBusinessUnit(selectedUnit.id)
      setSelectedId(null)
      setNotice(`已退役「${selectedUnit.name}」`)
    })
  }

  const assignHosts = (hostIds: string[], unitId: string, key: string) => {
    const unit = unitById.get(unitId)
    if (!unit || unit.state !== 'active') {
      setError('请选择一个生效的业务单元')
      return
    }
    void run(key, async () => {
      for (const hostId of hostIds) {
        await upsertBusinessMembership({
          businessUnitId: unitId,
          targetKind: 'host',
          targetId: hostId,
          primary: true,
        })
      }
      setSelectedHosts(new Set())
      setNotice(`已把 ${hostIds.length} 台主机归入「${unit.name}」`)
    })
  }

  const onAssignSelected = () => {
    if (!selectedUnit || selectedVisible.length === 0) return
    assignHosts(
      selectedVisible.map((host) => host.id),
      selectedUnit.id,
      'assign-selected',
    )
  }

  const onAssignRow = (hostId: string) => {
    const target = rowTargets[hostId] ?? hostMembership.get(hostId)?.businessUnitId ?? selectedId
    if (!target) {
      setError('请先在右侧选择一个业务单元')
      return
    }
    assignHosts([hostId], target, `assign-${hostId}`)
  }

  const onUnassign = (membershipId: string) => {
    void run(`unassign-${membershipId}`, async () => {
      await closeBusinessMembership(membershipId)
      setNotice('已移出该主机')
    })
  }

  const toggleHost = (hostId: string) => {
    setSelectedHosts((current) => {
      const next = new Set(current)
      if (next.has(hostId)) next.delete(hostId)
      else next.add(hostId)
      return next
    })
  }

  const toggleAllFiltered = () => {
    setSelectedHosts((current) => {
      if (allFilteredSelected) return new Set()
      const next = new Set(current)
      for (const host of filteredHosts) next.add(host.id)
      return next
    })
  }

  return (
    <PageShell
      title="业务单元"
      summary="录入业务单元，并把主机归到业务单元。业务单元是归属维度，与业务域（架构树）正交。"
      actions={
        <>
          <button
            type="button"
            className="button button--ghost button--sm"
            onClick={() => void load()}
            disabled={loading}
          >
            {loading ? '刷新中…' : '刷新'}
          </button>
          <button
            type="button"
            className="button button--primary button--sm"
            onClick={() => setShowCreate((current) => !current)}
          >
            {showCreate ? '取消新建' : '新建业务单元'}
          </button>
        </>
      }
    >
      {error ? <ErrorBanner>{error}</ErrorBanner> : null}
      {notice ? <div className="banner banner--info">{notice}</div> : null}

      <Block wide>
        <div className="grid grid--2">
          <Card
            title={`业务单元（${units?.length ?? 0}）`}
            subtitle="点一行选中；在右侧看详情、改名或退役。"
          >
            {showCreate ? (
              <div className="filter-bar filter-bar--unit-create">
                <label className="filter-field">
                  <span className="field__label">名称</span>
                  <input
                    value={newName}
                    onChange={(event) => setNewName(event.target.value)}
                    placeholder="例如：电商事业部"
                    autoFocus
                  />
                </label>
                <label className="filter-field">
                  <span className="field__label">external_id（可选，创建后不可改）</span>
                  <input
                    value={newExternalId}
                    onChange={(event) => setNewExternalId(event.target.value)}
                    placeholder="例如：bu-commerce"
                    autoComplete="off"
                    spellCheck={false}
                  />
                </label>
                <div className="filter-field">
                  <span className="field__label">&nbsp;</span>
                  <button
                    type="button"
                    className="button button--primary"
                    onClick={onCreate}
                    disabled={pending === 'create'}
                  >
                    {pending === 'create' ? '创建中…' : '创建'}
                  </button>
                </div>
              </div>
            ) : null}

            {units === null ? (
              <Empty title="正在加载…" />
            ) : units.length === 0 ? (
              <Empty title="还没有业务单元" hint="点右上角「新建业务单元」建第一个。" />
            ) : (
              <div className="table-wrap">
                <table className="table table--clickable">
                  <thead>
                    <tr>
                      <th>名称</th>
                      <th>external_id</th>
                      <th>来源</th>
                      <th className="table__num">主机</th>
                      <th className="table__num">服务</th>
                      <th>状态</th>
                    </tr>
                  </thead>
                  <tbody>
                    {units.map((unit) => (
                      <tr
                        key={unit.id}
                        className={unit.id === selectedId ? 'table__row--selected' : undefined}
                        onClick={() => setSelectedId(unit.id)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault()
                            setSelectedId(unit.id)
                          }
                        }}
                        tabIndex={0}
                      >
                        <td>{unit.name}</td>
                        <td className={unit.externalId ? 'mono' : 'muted'}>
                          {unit.externalId ?? '—'}
                        </td>
                        <td>
                          <Badge tone={originTone(unit.origin)}>{originLabel(unit.origin)}</Badge>
                        </td>
                        <td className="table__num">{unit.hostCount}</td>
                        <td className="table__num">{unit.serviceCount}</td>
                        <td>
                          <Badge tone={stateTone(unit.state)}>{stateLabel(unit.state)}</Badge>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <Card
            title={selectedUnit ? `当前单元 · ${selectedUnit.name}` : '当前单元'}
            subtitle={
              selectedUnit
                ? `更新于 ${formatRelativeTime(selectedUnit.updatedAt)}`
                : '在左侧选一个业务单元。'
            }
            aside={
              selectedUnit && selectedUnit.state === 'active' ? (
                <button
                  type="button"
                  className="button button--danger button--sm"
                  onClick={onRetire}
                  disabled={pending === 'retire'}
                >
                  {pending === 'retire' ? '退役中…' : '退役'}
                </button>
              ) : undefined
            }
          >
            {selectedUnit ? (
              <div className="stack">
                <label className="filter-field">
                  <span className="field__label">名称</span>
                  <input
                    value={editingName}
                    onChange={(event) => setEditingName(event.target.value)}
                    disabled={selectedUnit.state !== 'active'}
                  />
                </label>
                <div className="unit-stats">
                  <div className="unit-stat">
                    <span className="unit-stat__value">{selectedUnit.hostCount}</span>
                    <span className="unit-stat__label">主机</span>
                  </div>
                  <div className="unit-stat">
                    <span className="unit-stat__value">{selectedUnit.serviceCount}</span>
                    <span className="unit-stat__label">服务</span>
                  </div>
                </div>
                <div className="kv kv--compact">
                  <span className="field__label">状态</span>
                  <span className="field__value">
                    <Badge tone={stateTone(selectedUnit.state)}>
                      {stateLabel(selectedUnit.state)}
                    </Badge>
                  </span>
                  <span className="field__label">来源</span>
                  <span className="field__value">
                    <Badge tone={originTone(selectedUnit.origin)}>
                      {originLabel(selectedUnit.origin)}
                    </Badge>
                  </span>
                  <span className="field__label">external_id</span>
                  <span className="field__value">
                    {selectedUnit.externalId ?? <span className="muted">—</span>}
                  </span>
                  <span className="field__label">更新时间</span>
                  <span className="field__value">
                    {formatRelativeTime(selectedUnit.updatedAt)}
                  </span>
                </div>
                <div className="page-actions">
                  <button
                    type="button"
                    className="button button--primary"
                    onClick={onRename}
                    disabled={
                      pending === 'rename' ||
                      selectedUnit.state !== 'active' ||
                      editingName.trim() === selectedUnit.name
                    }
                  >
                    {pending === 'rename' ? '保存中…' : '保存名称'}
                  </button>
                </div>
              </div>
            ) : (
              <Empty title="还没有选中业务单元" hint="在左侧点一行；没有的话先新建一个。" />
            )}
          </Card>
        </div>
      </Block>

      <Block wide>
        <Card
          title={`主机归属（${filteredHosts.length}/${hosts?.length ?? 0}）`}
          subtitle="搜索主机 → 勾选后批量归入当前单元；每行也可以单独改归或移出。"
          aside={
            <div className="page-actions">
              <button
                type="button"
                className="button button--primary button--sm"
                onClick={onAssignSelected}
                disabled={
                  !selectedUnit || selectedVisible.length === 0 || pending === 'assign-selected'
                }
              >
                {pending === 'assign-selected'
                  ? '归入中…'
                  : `归入当前单元（${selectedVisible.length}）`}
              </button>
            </div>
          }
        >
          <div className="filter-bar filter-bar--unit-hosts">
            <label className="filter-field">
              <span className="field__label">搜索主机</span>
              <input
                value={hostQuery}
                onChange={(event) => setHostQuery(event.target.value)}
                placeholder="主机名 / machine_id / 业务单元"
                autoComplete="off"
                spellCheck={false}
              />
            </label>
            <label className="filter-field">
              <span className="field__label">筛选</span>
              <select
                value={onlyUnassigned ? 'unassigned' : 'all'}
                onChange={(event) => setOnlyUnassigned(event.target.value === 'unassigned')}
              >
                <option value="all">全部主机</option>
                <option value="unassigned">只看未归属</option>
              </select>
            </label>
            <div className="filter-field">
              <span className="field__label">批量</span>
              <button
                type="button"
                className="button button--ghost button--sm"
                onClick={toggleAllFiltered}
                disabled={filteredHosts.length === 0}
              >
                {allFilteredSelected ? '取消全选' : '全选当前结果'}
              </button>
            </div>
          </div>

          {hosts === null ? (
            <Empty title="正在加载主机…" />
          ) : filteredHosts.length === 0 ? (
            <Empty
              title={hostQuery || onlyUnassigned ? '没有符合条件的主机' : '还没有主机'}
              hint={onlyUnassigned ? '所有主机都已经有业务单元。' : undefined}
            />
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>
                      <input
                        type="checkbox"
                        checked={allFilteredSelected}
                        onChange={toggleAllFiltered}
                        aria-label="全选当前筛选结果"
                      />
                    </th>
                    <th>主机</th>
                    <th>machine_id</th>
                    <th>当前业务单元</th>
                    <th>改归 / 归入</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredHosts.map((host) => {
                    const membership = hostMembership.get(host.id)
                    const currentUnit = membership
                      ? unitById.get(membership.businessUnitId)
                      : undefined
                    const target =
                      rowTargets[host.id] ??
                      membership?.businessUnitId ??
                      (selectedUnit?.state === 'active' ? selectedUnit.id : '')
                    return (
                      <tr key={host.id}>
                        <td>
                          <input
                            type="checkbox"
                            checked={selectedHosts.has(host.id)}
                            onChange={() => toggleHost(host.id)}
                            aria-label={`选择 ${host.hostName}`}
                          />
                        </td>
                        <td>{host.hostName}</td>
                        <td>{host.machineId ?? '—'}</td>
                        <td>
                          {currentUnit ? (
                            <Badge tone={membership ? sourceTone(membership.source) : 'gray'}>
                              {currentUnit.name}
                              {membership && membership.source !== 'manual'
                                ? ` · ${sourceLabel(membership.source)}`
                                : ''}
                            </Badge>
                          ) : (
                            <span>未归属</span>
                          )}
                        </td>
                        <td>
                          <div className="page-actions">
                            <select
                              value={target}
                              onChange={(event) =>
                                setRowTargets((current) => ({
                                  ...current,
                                  [host.id]: event.target.value,
                                }))
                              }
                              aria-label={`选择 ${host.hostName} 的业务单元`}
                            >
                              <option value="">选择业务单元</option>
                              {(units ?? [])
                                .filter((unit) => unit.state === 'active')
                                .map((unit) => (
                                  <option key={unit.id} value={unit.id}>
                                    {unit.name}
                                  </option>
                                ))}
                            </select>
                            <button
                              type="button"
                              className="button button--primary button--sm"
                              onClick={() => onAssignRow(host.id)}
                              disabled={
                                !target ||
                                target === membership?.businessUnitId ||
                                pending === `assign-${host.id}`
                              }
                            >
                              {pending === `assign-${host.id}`
                                ? '处理中…'
                                : membership
                                  ? '改归'
                                  : '归入'}
                            </button>
                          </div>
                        </td>
                        <td>
                          {membership ? (
                            <button
                              type="button"
                              className="button button--ghost button--sm"
                              onClick={() => onUnassign(membership.id)}
                              disabled={pending === `unassign-${membership.id}`}
                            >
                              {pending === `unassign-${membership.id}` ? '移出中…' : '移出'}
                            </button>
                          ) : (
                            <span>—</span>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}

          {(hosts?.length ?? 0) >= 500 || (memberships?.length ?? 0) >= 500 ? (
            <p className="field__hint">
              当前页面一次最多加载 500 台主机 / 500 条归属；超过后请先用搜索缩小范围，后续再做服务端过滤。
            </p>
          ) : null}
        </Card>
      </Block>
    </PageShell>
  )
}
