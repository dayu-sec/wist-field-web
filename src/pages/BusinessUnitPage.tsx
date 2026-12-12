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
  const [hostQuery, setHostQuery] = useState('')
  const [onlyUnassigned, setOnlyUnassigned] = useState(true)
  const [editingName, setEditingName] = useState('')
  const [newName, setNewName] = useState('')
  const [newExternalId, setNewExternalId] = useState('')
  const [showCreate, setShowCreate] = useState(false)
  const [assigning, setAssigning] = useState<{
    hostIds: string[]
    title: string
  } | null>(null)
  const [assignChoice, setAssignChoice] = useState('')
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
    const rows = (hosts ?? []).filter((host) => {
      const membership = hostMembership.get(host.id)
      if (onlyUnassigned && membership) return false
      if (!needle) return true
      const unitName =
        membership ? unitById.get(membership.businessUnitId)?.name ?? '' : '未归属'
      return `${host.hostName} ${host.machineId ?? ''} ${unitName}`
        .toLowerCase()
        .includes(needle)
    })
    // 未归属的排前面：这一页的主任务是先把机器归进去。
    return rows.sort((left, right) => {
      const leftAssigned = hostMembership.has(left.id)
      const rightAssigned = hostMembership.has(right.id)
      if (leftAssigned !== rightAssigned) return leftAssigned ? 1 : -1
      return left.hostName.localeCompare(right.hostName, 'zh-Hans-CN')
    })
  }, [hosts, hostMembership, unitById, hostQuery, onlyUnassigned])

  const unassignedCount = useMemo(
    () => (hosts ?? []).filter((host) => !hostMembership.has(host.id)).length,
    [hosts, hostMembership],
  )

  const activeUnits = useMemo(
    () => (units ?? []).filter((unit) => unit.state === 'active'),
    [units],
  )

  const selectedMemberships = useMemo(
    () =>
      Array.from(selectedHosts)
        .map((hostId) => hostMembership.get(hostId))
        .filter((membership): membership is BusinessMembershipItem => Boolean(membership)),
    [selectedHosts, hostMembership],
  )

  const allFilteredSelected =
    filteredHosts.length > 0 && filteredHosts.every((host) => selectedHosts.has(host.id))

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
      setAssigning(null)
      setNotice(`已把 ${hostIds.length} 台主机归入「${unit.name}」`)
    })
  }

  const openAssign = (hostIds: string[], title: string, presetUnitId = '') => {
    if (hostIds.length === 0) return
    setAssignChoice(presetUnitId)
    setAssigning({ hostIds, title })
  }

  const confirmAssign = () => {
    if (!assigning || !assignChoice) return
    assignHosts(assigning.hostIds, assignChoice, 'assign')
  }

  const onAssignSelected = () => {
    openAssign(
      Array.from(selectedHosts),
      `把 ${selectedHosts.size} 台主机归入业务单元`,
    )
  }

  const onUnassignSelected = () => {
    if (selectedMemberships.length === 0) return
    void run('unassign-selected', async () => {
      for (const membership of selectedMemberships) {
        await closeBusinessMembership(membership.id)
      }
      setSelectedHosts(new Set())
      setNotice(`已把 ${selectedMemberships.length} 台主机移出业务单元`)
    })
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
        <Card
          title={`业务单元（${units?.length ?? 0}）`}
          subtitle="点一行选中；选中后可在表格下方改名或退役。"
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

          {selectedUnit ? (
            <div className="unit-editor">
              <label className="filter-field unit-editor__name">
                <span className="field__label">
                  名称
                  {selectedUnit.state === 'retired' ? (
                    <span className="muted">（已退役）</span>
                  ) : null}
                </span>
                <input
                  value={editingName}
                  onChange={(event) => setEditingName(event.target.value)}
                  disabled={selectedUnit.state !== 'active'}
                />
              </label>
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
              {selectedUnit.state === 'active' ? (
                <button
                  type="button"
                  className="button button--danger"
                  onClick={onRetire}
                  disabled={pending === 'retire'}
                >
                  {pending === 'retire' ? '退役中…' : '退役'}
                </button>
              ) : null}
            </div>
          ) : null}
        </Card>
      </Block>

      <Block wide>
        <Card
          title="主机归属"
          subtitle={
            <>
              共 {hosts?.length ?? 0} 台 · 未归属 {unassignedCount} 台 · 勾选后在表格上方归入；
              已归属的行点单元名可以改归。
            </>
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
                <option value="unassigned">只看未归属（{unassignedCount}）</option>
                <option value="all">全部主机（{hosts?.length ?? 0}）</option>
              </select>
            </label>
            <div className="filter-field">
              <span className="field__label">批量选择</span>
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

          {selectedHosts.size > 0 ? (
            <div className="bulk-bar">
              <span className="bulk-bar__count">已选 {selectedHosts.size} 台</span>
              <button
                type="button"
                className="button button--primary button--sm"
                onClick={onAssignSelected}
                disabled={pending === 'assign'}
              >
                归入业务单元…
              </button>
              {selectedMemberships.length > 0 ? (
                <button
                  type="button"
                  className="button button--ghost button--sm"
                  onClick={onUnassignSelected}
                  disabled={pending === 'unassign-selected'}
                >
                  移出业务单元
                </button>
              ) : null}
              <button
                type="button"
                className="link-button bulk-bar__clear"
                onClick={() => setSelectedHosts(new Set())}
              >
                取消选择
              </button>
            </div>
          ) : null}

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
                    <th>业务单元</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredHosts.map((host) => {
                    const membership = hostMembership.get(host.id)
                    const currentUnit = membership
                      ? unitById.get(membership.businessUnitId)
                      : undefined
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
                        <td className={host.machineId ? 'mono' : 'muted'}>
                          {host.machineId ?? '—'}
                        </td>
                        <td>
                          {currentUnit ? (
                            <button
                              type="button"
                              className="unit-chip"
                              title="点击改归到其他业务单元"
                              onClick={() =>
                                openAssign(
                                  [host.id],
                                  `把「${host.hostName}」改归到业务单元`,
                                  membership?.businessUnitId ?? '',
                                )
                              }
                            >
                              {currentUnit.name}
                              {membership && membership.source !== 'manual'
                                ? ` · ${sourceLabel(membership.source)}`
                                : ''}
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="link-button"
                              onClick={() =>
                                openAssign([host.id], `把「${host.hostName}」归入业务单元`)
                              }
                            >
                              归入…
                            </button>
                          )}
                        </td>
                        <td>
                          {membership ? (
                            <button
                              type="button"
                              className="link-button"
                              onClick={() => onUnassign(membership.id)}
                              disabled={pending === `unassign-${membership.id}`}
                            >
                              {pending === `unassign-${membership.id}` ? '移出中…' : '移出'}
                            </button>
                          ) : (
                            <span className="muted">—</span>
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

      {assigning ? (
        <div
          className="modal-backdrop"
          role="presentation"
          onClick={() => setAssigning(null)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') setAssigning(null)
          }}
        >
          <div
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-label={assigning.title}
            onClick={(event) => event.stopPropagation()}
          >
            <header className="modal__header">
              <h2 className="modal__title">{assigning.title}</h2>
              <p className="modal__hint">只会列出生效的业务单元。</p>
            </header>
            {activeUnits.length === 0 ? (
              <Empty title="还没有生效的业务单元" hint="先在页面上新建一个。" />
            ) : (
              <div className="modal__list">
                {activeUnits.map((unit) => (
                  <button
                    key={unit.id}
                    type="button"
                    aria-pressed={unit.id === assignChoice}
                    className={
                      unit.id === assignChoice ? 'modal__option modal__option--active' : 'modal__option'
                    }
                    onClick={() => setAssignChoice(unit.id)}
                  >
                    <span className="modal__option-label">{unit.name}</span>
                    <span className="muted">{unit.hostCount} 台</span>
                  </button>
                ))}
              </div>
            )}
            <footer className="modal__footer">
              <button
                type="button"
                className="button button--ghost"
                onClick={() => setAssigning(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="button button--primary"
                onClick={confirmAssign}
                disabled={!assignChoice || pending === 'assign'}
              >
                {pending === 'assign' ? '归入中…' : '确定归入'}
              </button>
            </footer>
          </div>
        </div>
      ) : null}
    </PageShell>
  )
}
