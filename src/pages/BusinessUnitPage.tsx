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

/**
 * 业务单元（组视角）：左边是单元列表，右边是这个单元的成员。
 *
 * 归属关系以「单元 = 组、主机 = 成员」呈现：往单元里加主机走右上角的「添加主机」，
 * 弹窗里只列未归属主机；成员表里的「移出」把主机退回未归属池。
 */
export function BusinessUnitPage() {
  const [units, setUnits] = useState<BusinessUnitItem[] | null>(null)
  const [memberships, setMemberships] = useState<BusinessMembershipItem[] | null>(null)
  const [hosts, setHosts] = useState<AtlasHostItem[] | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [editingName, setEditingName] = useState('')
  const [newName, setNewName] = useState('')
  const [newExternalId, setNewExternalId] = useState('')
  const [showCreate, setShowCreate] = useState(false)
  const [addOpen, setAddOpen] = useState(false)
  const [addQuery, setAddQuery] = useState('')
  const [addSelected, setAddSelected] = useState<Set<string>>(() => new Set())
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

  const hostById = useMemo(
    () => new Map((hosts ?? []).map((host) => [host.id, host])),
    [hosts],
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

  // 当前单元的成员（主机）。
  const unitMembers = useMemo(() => {
    if (!selectedId) return []
    return (memberships ?? [])
      .filter((membership) => membership.targetKind === 'host' && membership.businessUnitId === selectedId)
      .map((membership) => ({ membership, host: hostById.get(membership.targetId) }))
      .sort((left, right) =>
        (left.host?.hostName ?? '').localeCompare(right.host?.hostName ?? '', 'zh-Hans-CN'),
      )
  }, [memberships, selectedId, hostById])

  // 添加主机弹窗的候选：没有任何归属的主机。
  const candidates = useMemo(() => {
    const needle = addQuery.trim().toLowerCase()
    return (hosts ?? [])
      .filter((host) => !hostMembership.has(host.id))
      .filter(
        (host) =>
          !needle ||
          `${host.hostName} ${host.machineId ?? ''}`.toLowerCase().includes(needle),
      )
      .sort((left, right) => left.hostName.localeCompare(right.hostName, 'zh-Hans-CN'))
  }, [hosts, hostMembership, addQuery])

  const allCandidatesSelected =
    candidates.length > 0 && candidates.every((host) => addSelected.has(host.id))

  const unassignedCount = useMemo(
    () => (hosts ?? []).filter((host) => !hostMembership.has(host.id)).length,
    [hosts, hostMembership],
  )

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
      `退役「${selectedUnit.name}」？仍有主机归属时会失败，需要先把主机移出。`,
    )
    if (!ok) return
    void run('retire', async () => {
      await retireBusinessUnit(selectedUnit.id)
      setSelectedId(null)
      setNotice(`已退役「${selectedUnit.name}」`)
    })
  }

  const openAdd = () => {
    if (!selectedUnit || selectedUnit.state !== 'active') return
    setAddSelected(new Set())
    setAddQuery('')
    setAddOpen(true)
  }

  const closeAdd = () => {
    setAddOpen(false)
    setAddSelected(new Set())
    setAddQuery('')
  }

  const toggleAddHost = (hostId: string) => {
    setAddSelected((current) => {
      const next = new Set(current)
      if (next.has(hostId)) next.delete(hostId)
      else next.add(hostId)
      return next
    })
  }

  const toggleAllCandidates = () => {
    setAddSelected((current) => {
      const next = new Set(current)
      for (const host of candidates) {
        if (allCandidatesSelected) next.delete(host.id)
        else next.add(host.id)
      }
      return next
    })
  }

  const onAddMembers = () => {
    if (!selectedUnit || selectedUnit.state !== 'active' || addSelected.size === 0) return
    const hostIds = Array.from(addSelected)
    void run('add-members', async () => {
      for (const hostId of hostIds) {
        await upsertBusinessMembership({
          businessUnitId: selectedUnit.id,
          targetKind: 'host',
          targetId: hostId,
          primary: true,
        })
      }
      closeAdd()
      setNotice(`已把 ${hostIds.length} 台主机加入「${selectedUnit.name}」`)
    })
  }

  const onUnassign = (membershipId: string) => {
    void run(`unassign-${membershipId}`, async () => {
      await closeBusinessMembership(membershipId)
      setNotice('已把该主机移出业务单元，它回到未归属池')
    })
  }

  return (
    <PageShell
      title="业务单元"
      summary="业务单元是归属维度：左边选一个单元，右边管理它有哪些主机。与业务域（架构树）正交。"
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

            {selectedUnit ? (
              <div className="unit-editor unit-editor--stack">
                <label className="filter-field">
                  <span className="field__label">
                    名称
                    {selectedUnit.state !== 'active' ? (
                      <span className="muted">（已退役）</span>
                    ) : null}
                  </span>
                  <input
                    value={editingName}
                    onChange={(event) => setEditingName(event.target.value)}
                    disabled={selectedUnit.state !== 'active'}
                  />
                </label>
                <div className="row-actions">
                  <button
                    type="button"
                    className="button button--primary button--sm"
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
                      className="button button--danger button--sm"
                      onClick={onRetire}
                      disabled={pending === 'retire'}
                    >
                      {pending === 'retire' ? '退役中…' : '退役'}
                    </button>
                  ) : null}
                </div>
              </div>
            ) : null}
          </Card>

          <Card
            title={
              selectedUnit ? (
                <>
                  {selectedUnit.name} · 成员（{unitMembers.length}）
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
              selectedUnit && selectedUnit.state === 'active' ? (
                <button
                  type="button"
                  className="button button--primary button--sm"
                  onClick={openAdd}
                  disabled={pending === 'add-members'}
                >
                  添加主机
                </button>
              ) : undefined
            }
          >
            {!selectedUnit ? (
              <Empty title="还没有选中业务单元" hint="在左侧点一个；没有的话先新建。" />
            ) : unitMembers.length === 0 ? (
              <Empty
                title="这个单元还没有主机"
                hint="点右上角「添加主机」，从还没有归属的主机里挑。"
              />
            ) : (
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
                        <td>{host?.hostName ?? membership.targetName ?? membership.targetId}</td>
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
            )}
          </Card>
        </div>
      </Block>

      {addOpen && selectedUnit ? (
        <div
          className="modal-backdrop"
          role="presentation"
          onClick={closeAdd}
          onKeyDown={(event) => {
            if (event.key === 'Escape') closeAdd()
          }}
        >
          <div
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-label={`添加主机到「${selectedUnit.name}」`}
            onClick={(event) => event.stopPropagation()}
          >
            <header className="modal__header">
              <h2 className="modal__title">添加主机到「{selectedUnit.name}」</h2>
              <p className="modal__hint">
                只列出还没有归属的主机（未归属 {unassignedCount} 台）。
              </p>
            </header>
            <input
              value={addQuery}
              onChange={(event) => setAddQuery(event.target.value)}
              placeholder="搜索主机名 / machine_id"
              autoComplete="off"
              spellCheck={false}
              autoFocus
            />
            {candidates.length === 0 ? (
              <Empty title="没有可添加的主机" hint="所有主机都已经有业务单元。" />
            ) : (
              <div className="modal__list">
                <label className="modal__check">
                  <input
                    type="checkbox"
                    checked={allCandidatesSelected}
                    onChange={toggleAllCandidates}
                    aria-label="全选当前结果"
                  />
                  <span>全选当前结果（{candidates.length}）</span>
                </label>
                {candidates.map((host) => (
                  <label key={host.id} className="modal__check">
                    <input
                      type="checkbox"
                      checked={addSelected.has(host.id)}
                      onChange={() => toggleAddHost(host.id)}
                    />
                    <span className="modal__option-label">{host.hostName}</span>
                    <span className="modal__check-meta mono">{host.machineId ?? '—'}</span>
                  </label>
                ))}
              </div>
            )}
            <footer className="modal__footer">
              <span className="modal__count">已选 {addSelected.size} 台</span>
              <button type="button" className="button button--ghost" onClick={closeAdd}>
                取消
              </button>
              <button
                type="button"
                className="button button--primary"
                onClick={onAddMembers}
                disabled={addSelected.size === 0 || pending === 'add-members'}
              >
                {pending === 'add-members' ? '添加中…' : '添加'}
              </button>
            </footer>
          </div>
        </div>
      ) : null}
    </PageShell>
  )
}
