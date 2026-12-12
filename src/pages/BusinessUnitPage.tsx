import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  ApiError,
  closeBusinessMembership,
  createBusinessUnit,
  getAtlasHosts,
  getBusinessMemberships,
  getBusinessUnitTopology,
  getBusinessUnits,
  retireBusinessUnit,
  updateBusinessUnit,
  upsertBusinessMembership,
  type AtlasHostItem,
  type BusinessMembershipItem,
  type BusinessUnitItem,
  type BusinessUnitTopology,
} from '../api'
import {
  filterHosts,
  indexMembershipsByTarget,
  membersOfUnit,
  sortHostsByName,
  unassignedHosts,
} from '../businessUnitView'
import { formatRelativeTime } from '../format'
import { BusinessUnitTopologyDiagram } from '../components/BusinessUnitTopology'
import { Badge, Block, Card, Empty, ErrorBanner, PageShell, type BadgeTone } from '../components/ui'

function errorText(err: unknown): string {
  return err instanceof ApiError ? `${err.message}（${err.code}）` : String(err)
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

type MemberScope = 'members' | 'unassigned' | 'structure'

/**
 * 业务单元（组视角）：左边是单元列表，右边是这个单元的成员。
 *
 * 右栏两个视图：
 * - 成员：当前单元里的主机（可移出）；
 * - 未归属：还没有归属的主机，勾选后直接加入当前单元。
 */
export function BusinessUnitPage() {
  const [units, setUnits] = useState<BusinessUnitItem[] | null>(null)
  const [memberships, setMemberships] = useState<BusinessMembershipItem[] | null>(null)
  const [hosts, setHosts] = useState<AtlasHostItem[] | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [scope, setScope] = useState<MemberScope>('members')
  const [hostQuery, setHostQuery] = useState('')
  const [pickSelected, setPickSelected] = useState<Set<string>>(() => new Set())
  const [topology, setTopology] = useState<BusinessUnitTopology | null>(null)
  const [topologyLoading, setTopologyLoading] = useState(false)
  const [topologyError, setTopologyError] = useState<string | null>(null)
  const [topologyVersion, setTopologyVersion] = useState(0)
  const [editingUnit, setEditingUnit] = useState(false)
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

  // 只在**换单元**时重置视图；刷新（units 数组换了新对象）不该把用户踢回「成员」。
  const resetKey = selectedId ?? ''
  useEffect(() => {
    setEditingUnit(false)
    setPickSelected(new Set())
    setHostQuery('')
    setScope('members')
    setTopology(null)
    setTopologyError(null)
  }, [resetKey])

  useEffect(() => {
    setEditingName(selectedUnit?.name ?? '')
  }, [selectedUnit?.id, selectedUnit?.name])

  // 结构图按需加载：只在切到「结构」时请求，切单元/点刷新会重新拉。
  useEffect(() => {
    if (scope !== 'structure' || !selectedUnit) return
    let cancelled = false
    setTopologyLoading(true)
    setTopologyError(null)
    getBusinessUnitTopology(selectedUnit.id)
      .then((data) => {
        if (!cancelled) setTopology(data)
      })
      .catch((err) => {
        if (!cancelled) setTopologyError(errorText(err))
      })
      .finally(() => {
        if (!cancelled) setTopologyLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [scope, selectedUnit, topologyVersion])

  const hostById = useMemo(
    () => new Map((hosts ?? []).map((host) => [host.id, host])),
    [hosts],
  )

  const hostMembership = useMemo(
    () => indexMembershipsByTarget(memberships ?? []),
    [memberships],
  )

  // 当前单元的成员（主机）。
  const unitMembers = useMemo(() => {
    const members = membersOfUnit<BusinessMembershipItem>(
      memberships ?? [],
      selectedId,
    ).map((membership) => ({
      membership,
      host: hostById.get(membership.targetId),
    }))
    return members.sort((left, right) =>
      (left.host?.hostName ?? '').localeCompare(right.host?.hostName ?? '', 'zh-Hans-CN'),
    )
  }, [memberships, selectedId, hostById])

  // 还没有任何归属的主机。
  const unassigned = useMemo(
    () => sortHostsByName(unassignedHosts(hosts ?? [], hostMembership)),
    [hosts, hostMembership],
  )

  const filteredUnassigned = useMemo(
    () => filterHosts(unassigned, hostQuery),
    [unassigned, hostQuery],
  )

  const allFilteredPicked =
    filteredUnassigned.length > 0 &&
    filteredUnassigned.every((host) => pickSelected.has(host.id))

  const canManage = selectedUnit?.state === 'active'
  const activeScope: MemberScope = canManage ? scope : 'members'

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
      setEditingUnit(false)
      setNotice(`已更新「${name}」`)
    })
  }

  const onRetire = () => {
    if (!selectedUnit) return
    const ok = window.confirm(
      `退役「${selectedUnit.name}」？仍有主机归属时会失败，需要先把主机移出。`,
    )
    if (!ok) return
    void run('retire', async () => {
      await retireBusinessUnit(selectedUnit.id)
      setSelectedId(null)
      setNotice(`已退役「${selectedUnit.name}」`)
    })
  }

  const togglePick = (hostId: string) => {
    setPickSelected((current) => {
      const next = new Set(current)
      if (next.has(hostId)) next.delete(hostId)
      else next.add(hostId)
      return next
    })
  }

  const toggleAllPicked = () => {
    setPickSelected((current) => {
      const next = new Set(current)
      for (const host of filteredUnassigned) {
        if (allFilteredPicked) next.delete(host.id)
        else next.add(host.id)
      }
      return next
    })
  }

  const onAddMembers = () => {
    if (!selectedUnit || !canManage || pickSelected.size === 0) return
    const hostIds = Array.from(pickSelected)
    void run('add-members', async () => {
      for (const hostId of hostIds) {
        await upsertBusinessMembership({
          businessUnitId: selectedUnit.id,
          targetKind: 'host',
          targetId: hostId,
          primary: true,
        })
      }
      setPickSelected(new Set())
      setScope('members')
      setNotice(`已把 ${hostIds.length} 台主机加入「${selectedUnit.name}」`)
    })
  }

  const onUnassign = (membershipId: string) => {
    void run(`unassign-${membershipId}`, async () => {
      await closeBusinessMembership(membershipId)
      setNotice('已把该主机移出业务单元，它回到未归属列表')
    })
  }

  return (
    <PageShell
      title="业务单元"
      summary="业务单元是归属维度：左边选一个单元，右边看它的成员和还没归属的主机。与业务域（架构树）正交。"
      actions={
        <>
          <button
            type="button"
            className="button button--ghost button--sm"
            onClick={() => {
              setTopologyVersion((current) => current + 1)
              void load()
            }}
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
        <div className="grid grid--unit">
          <Card
            title={`业务单元（${units?.length ?? 0}）`}
            subtitle="点一个单元，在右侧管理它的主机。"
          >
            {showCreate ? (
              <div className="unit-create">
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
                <div className="row-actions">
                  <button
                    type="button"
                    className="button button--primary button--sm"
                    onClick={onCreate}
                    disabled={pending === 'create'}
                  >
                    {pending === 'create' ? '创建中…' : '创建'}
                  </button>
                  <button
                    type="button"
                    className="button button--ghost button--sm"
                    onClick={() => setShowCreate(false)}
                  >
                    取消
                  </button>
                </div>
              </div>
            ) : null}

            {units === null ? (
              <Empty title="正在加载…" />
            ) : units.length === 0 ? (
              <Empty title="还没有业务单元" hint="点右上角「新建业务单元」建第一个。" />
            ) : (
              <div className="unit-list">
                {units.map((unit) => (
                  <button
                    key={unit.id}
                    type="button"
                    className={
                      unit.id === selectedId
                        ? 'unit-list__item unit-list__item--active'
                        : 'unit-list__item'
                    }
                    aria-current={unit.id === selectedId}
                    onClick={() => setSelectedId(unit.id)}
                  >
                    <span className="unit-list__name">{unit.name}</span>
                    <span className="unit-list__meta">
                      {unit.state !== 'active' ? (
                        <Badge tone={stateTone(unit.state)}>{stateLabel(unit.state)}</Badge>
                      ) : null}
                      <span>{unit.hostCount} 台</span>
                    </span>
                  </button>
                ))}
              </div>
            )}
          </Card>

          <Card
            title={
              selectedUnit ? (
                <>
                  {selectedUnit.name}
                  {selectedUnit.state !== 'active' ? (
                    <>
                      {' '}
                      <Badge tone={stateTone(selectedUnit.state)}>
                        {stateLabel(selectedUnit.state)}
                      </Badge>
                    </>
                  ) : null}
                </>
              ) : (
                '成员'
              )
            }
            subtitle={
              selectedUnit
                ? `来源 ${originLabel(selectedUnit.origin)} · 更新于 ${formatRelativeTime(selectedUnit.updatedAt)}`
                : '先在左侧选一个业务单元。'
            }
            aside={
              selectedUnit && canManage ? (
                <div className="row-actions">
                  <button
                    type="button"
                    className="button button--ghost button--sm"
                    onClick={() => {
                      if (editingUnit) {
                        setEditingUnit(false)
                        return
                      }
                      setEditingName(selectedUnit.name)
                      setEditingUnit(true)
                    }}
                  >
                    {editingUnit ? '取消' : '改名'}
                  </button>
                  <button
                    type="button"
                    className="button button--danger button--sm"
                    onClick={onRetire}
                    disabled={pending === 'retire'}
                  >
                    {pending === 'retire' ? '退役中…' : '退役'}
                  </button>
                </div>
              ) : undefined
            }
          >
            {editingUnit && selectedUnit ? (
              <div className="unit-editor">
                <label className="filter-field unit-editor__name">
                  <span className="field__label">新名称</span>
                  <input
                    value={editingName}
                    onChange={(event) => setEditingName(event.target.value)}
                    autoFocus
                  />
                </label>
                <button
                  type="button"
                  className="button button--primary button--sm"
                  onClick={onRename}
                  disabled={pending === 'rename' || editingName.trim() === selectedUnit.name}
                >
                  {pending === 'rename' ? '保存中…' : '保存'}
                </button>
              </div>
            ) : null}

            {!selectedUnit ? (
              <Empty title="还没有选中业务单元" hint="在左侧点一个；没有的话先新建。" />
            ) : (
              <>
                <div className="tabs tabs--inline" role="tablist" aria-label="业务单元视图">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeScope === 'members'}
                    className={`tabs__item${activeScope === 'members' ? ' tabs__item--active' : ''}`}
                    onClick={() => setScope('members')}
                  >
                    <span className="tabs__label">成员</span>
                    <span className="tabs__hint">{selectedUnit.hostCount} 台</span>
                  </button>
                  {canManage ? (
                    <button
                      type="button"
                      role="tab"
                      aria-selected={activeScope === 'unassigned'}
                      className={`tabs__item${activeScope === 'unassigned' ? ' tabs__item--active' : ''}`}
                      onClick={() => setScope('unassigned')}
                    >
                      <span className="tabs__label">未归属</span>
                      <span className="tabs__hint">{unassigned.length} 台</span>
                    </button>
                  ) : null}
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeScope === 'structure'}
                    className={`tabs__item${activeScope === 'structure' ? ' tabs__item--active' : ''}`}
                    onClick={() => setScope('structure')}
                  >
                    <span className="tabs__label">结构</span>
                    <span className="tabs__hint">网络 / 主机 / 服务</span>
                  </button>
                </div>

                {activeScope === 'members' ? (
                  unitMembers.length === 0 ? (
                    <Empty
                      title="这个单元还没有主机"
                      hint={
                        canManage
                          ? '切到「未归属」把机器加进来。'
                          : '已退役的单元不能再加主机。'
                      }
                    />
                  ) : (
                    <>
                    <div className="table-wrap">
                      <table className="table">
                        <thead>
                          <tr>
                            <th>主机</th>
                            <th>machine_id</th>
                            <th>来源</th>
                            <th>操作</th>
                          </tr>
                        </thead>
                        <tbody>
                          {unitMembers.map(({ membership, host }) => (
                            <tr key={membership.id}>
                              <td>
                                {host?.hostName ?? membership.targetName ?? membership.targetId}
                              </td>
                              <td className={host?.machineId ? 'mono' : 'muted'}>
                                {host?.machineId ?? '—'}
                              </td>
                              <td>
                                <Badge tone={sourceTone(membership.source)}>
                                  {sourceLabel(membership.source)}
                                </Badge>
                              </td>
                              <td>
                                <button
                                  type="button"
                                  className="link-button"
                                  onClick={() => onUnassign(membership.id)}
                                  disabled={pending === `unassign-${membership.id}`}
                                >
                                  {pending === `unassign-${membership.id}` ? '移出中…' : '移出'}
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    {unitMembers.length < selectedUnit.hostCount ? (
                      <p className="field__hint">
                        只加载到 {unitMembers.length} / {selectedUnit.hostCount} 台（分页上限）。
                      </p>
                    ) : null}
                    </>
                  )
                ) : activeScope === 'structure' ? (
                  topologyLoading ? (
                    <Empty title="正在加载结构…" />
                  ) : topologyError ? (
                    <ErrorBanner>{topologyError}</ErrorBanner>
                  ) : topology ? (
                    <BusinessUnitTopologyDiagram topology={topology} />
                  ) : (
                    <Empty
                      title="还没有结构数据"
                      hint="这个单元还没有主机，或主机还没有网络 / 服务信息。"
                    />
                  )
                ) : (
                  <>
                    <div className="filter-bar filter-bar--unit-hosts">
                      <label className="filter-field">
                        <span className="field__label">搜索主机</span>
                        <input
                          value={hostQuery}
                          onChange={(event) => setHostQuery(event.target.value)}
                          placeholder="主机名 / machine_id"
                          autoComplete="off"
                          spellCheck={false}
                        />
                      </label>
                      <div className="filter-field">
                        <span className="field__label">批量选择</span>
                        <button
                          type="button"
                          className="button button--ghost button--sm"
                          onClick={toggleAllPicked}
                          disabled={filteredUnassigned.length === 0}
                        >
                          {allFilteredPicked ? '取消全选' : '全选当前结果'}
                        </button>
                      </div>
                    </div>

                    {filteredUnassigned.length === 0 ? (
                      <Empty
                        title={hostQuery ? '没有符合条件的主机' : '所有主机都已有业务单元'}
                        hint={hostQuery ? undefined : '没有可加入的未归属主机。'}
                      />
                    ) : (
                      <>
                        <div className="table-wrap">
                          <table className="table">
                            <thead>
                              <tr>
                                <th>
                                  <input
                                    type="checkbox"
                                    checked={allFilteredPicked}
                                    onChange={toggleAllPicked}
                                    aria-label="全选当前结果"
                                  />
                                </th>
                                <th>主机</th>
                                <th>machine_id</th>
                              </tr>
                            </thead>
                            <tbody>
                              {filteredUnassigned.map((host) => (
                                <tr key={host.id}>
                                  <td>
                                    <input
                                      type="checkbox"
                                      checked={pickSelected.has(host.id)}
                                      onChange={() => togglePick(host.id)}
                                      aria-label={`选择 ${host.hostName}`}
                                    />
                                  </td>
                                  <td>{host.hostName}</td>
                                  <td className={host.machineId ? 'mono' : 'muted'}>
                                    {host.machineId ?? '—'}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                        <div className="add-bar">
                          <span className="add-bar__count">已选 {pickSelected.size} 台</span>
                          <button
                            type="button"
                            className="button button--primary button--sm"
                            onClick={onAddMembers}
                            disabled={pickSelected.size === 0 || pending === 'add-members'}
                          >
                            {pending === 'add-members'
                              ? '加入中…'
                              : `加入「${selectedUnit.name}」`}
                          </button>
                          {pickSelected.size > 0 ? (
                            <button
                              type="button"
                              className="link-button"
                              onClick={() => setPickSelected(new Set())}
                            >
                              取消选择
                            </button>
                          ) : null}
                        </div>
                      </>
                    )}
                  </>
                )}
              </>
            )}

            {(hosts?.length ?? 0) >= 500 || (memberships?.length ?? 0) >= 500 ? (
              <p className="field__hint">
                页面一次最多加载 500 台主机 / 500 条归属；超出后「未归属」计数会偏小，
                先用搜索缩小范围（服务端过滤待补）。
              </p>
            ) : null}
          </Card>
        </div>
      </Block>
    </PageShell>
  )
}
