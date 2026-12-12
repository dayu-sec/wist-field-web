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
  const [editingName, setEditingName] = useState('')
  const [newName, setNewName] = useState('')
  const [newExternalId, setNewExternalId] = useState('')
  const [showCreate, setShowCreate] = useState(false)
  const [loading, setLoading] = useState(false)
  const [pending, setPending] = useState<string | null>(null)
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
        return nextUnits[0]?.id ?? null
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

  const unitMemberships = useMemo(
    () => (memberships ?? []).filter((membership) => membership.businessUnitId === selectedId),
    [memberships, selectedId],
  )

  const assignedHostIds = useMemo(
    () =>
      new Set(
        (memberships ?? [])
          .filter((membership) => membership.targetKind === 'host')
          .map((membership) => membership.targetId),
      ),
    [memberships],
  )

  const unassignedHosts = useMemo(
    () => (hosts ?? []).filter((host) => !assignedHostIds.has(host.id)),
    [hosts, assignedHostIds],
  )

  const hostNames = useMemo(
    () => new Map((hosts ?? []).map((host) => [host.id, host.hostName])),
    [hosts],
  )

  const run = async (key: string, action: () => Promise<void>) => {
    setPending(key)
    setError(null)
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
    })
  }

  const onRetire = () => {
    if (!selectedUnit) return
    const ok = window.confirm(
      `退役「${selectedUnit.name}」？仍有主机归属时会失败，需要先迁移。`,
    )
    if (!ok) return
    void run('retire', async () => {
      await retireBusinessUnit(selectedUnit.id)
      setSelectedId(null)
    })
  }

  const onAssignSelected = () => {
    if (!selectedUnit || selectedHosts.size === 0) return
    const hostIds = [...selectedHosts]
    void run('assign', async () => {
      for (const hostId of hostIds) {
        await upsertBusinessMembership({
          businessUnitId: selectedUnit.id,
          targetKind: 'host',
          targetId: hostId,
          primary: true,
        })
      }
      setSelectedHosts(new Set())
    })
  }

  const onUnassign = (membershipId: string) => {
    void run(`unassign-${membershipId}`, async () => {
      await closeBusinessMembership(membershipId)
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

  const toggleAll = () => {
    setSelectedHosts((current) => {
      if (current.size === unassignedHosts.length) return new Set()
      return new Set(unassignedHosts.map((host) => host.id))
    })
  }

  return (
    <PageShell
      title="业务单元"
      summary="按归属维度把主机算到业务单元；业务单元与业务域（架构树）正交，不改变系统 / 服务的架构归属。"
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

      {showCreate ? (
        <Block>
          <Card title="新建业务单元" subtitle="external_id 可选；创建后不可修改。">
            <div className="filter-bar">
              <label className="filter-field">
                <span className="field__label">名称</span>
                <input
                  value={newName}
                  onChange={(event) => setNewName(event.target.value)}
                  placeholder="例如：电商事业部"
                />
              </label>
              <label className="filter-field">
                <span className="field__label">external_id（可选）</span>
                <input
                  value={newExternalId}
                  onChange={(event) => setNewExternalId(event.target.value)}
                  placeholder="例如：bu-commerce"
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>
              <div className="filter-field">
                <span className="field__label">操作</span>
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
          </Card>
        </Block>
      ) : null}

      <Block wide>
        <Card
          title={`业务单元（${units?.length ?? 0}）`}
          subtitle="点击一行切换当前业务单元。"
        >
          {units === null ? (
            <Empty title="正在加载…" />
          ) : units.length === 0 ? (
            <Empty
              title="还没有业务单元"
              hint="先新建一个业务单元，再把主机归进去。"
            />
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>名称</th>
                    <th>external_id</th>
                    <th>来源</th>
                    <th>主机</th>
                    <th>服务</th>
                    <th>状态</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {units.map((unit) => (
                    <tr key={unit.id}>
                      <td>{unit.name}</td>
                      <td>{unit.externalId ?? '—'}</td>
                      <td>
                        <Badge tone={originTone(unit.origin)}>{originLabel(unit.origin)}</Badge>
                      </td>
                      <td>{unit.hostCount}</td>
                      <td>{unit.serviceCount}</td>
                      <td>
                        <Badge tone={stateTone(unit.state)}>{stateLabel(unit.state)}</Badge>
                      </td>
                      <td>
                        <button
                          type="button"
                          className={
                            unit.id === selectedId
                              ? 'button button--primary button--sm'
                              : 'button button--ghost button--sm'
                          }
                          onClick={() => setSelectedId(unit.id)}
                        >
                          {unit.id === selectedId ? '当前' : '选中'}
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

      {selectedUnit ? (
        <Block>
          <Card
            title={`当前：${selectedUnit.name}`}
            subtitle={`来源 ${originLabel(selectedUnit.origin)} · 更新于 ${formatRelativeTime(selectedUnit.updatedAt)}`}
            aside={
              <button
                type="button"
                className="button button--danger button--sm"
                onClick={onRetire}
                disabled={pending === 'retire'}
              >
                {pending === 'retire' ? '退役中…' : '退役'}
              </button>
            }
          >
            <div className="filter-bar">
              <label className="filter-field">
                <span className="field__label">名称</span>
                <input
                  value={editingName}
                  onChange={(event) => setEditingName(event.target.value)}
                />
              </label>
              <label className="filter-field">
                <span className="field__label">external_id</span>
                <input value={selectedUnit.externalId ?? '—'} readOnly />
              </label>
              <div className="filter-field">
                <span className="field__label">操作</span>
                <button
                  type="button"
                  className="button button--primary"
                  onClick={onRename}
                  disabled={pending === 'rename' || editingName.trim() === selectedUnit.name}
                >
                  {pending === 'rename' ? '保存中…' : '保存名称'}
                </button>
              </div>
            </div>
          </Card>
        </Block>
      ) : (
        <Block>
          <Card title="当前业务单元">
            <Empty title="先选一个业务单元" hint="上面的列表里点「选中」。" />
          </Card>
        </Block>
      )}

      <Block wide>
        <Card
          title={`已归入主机（${unitMemberships.length}）`}
          subtitle="P0 只做单主归属；一台主机只归一个业务单元。"
        >
          {unitMemberships.length === 0 ? (
            <Empty
              title={selectedUnit ? '这个业务单元还没有主机' : '先选一个业务单元'}
              hint={selectedUnit ? '在下面的未归属主机里勾选并归入。' : undefined}
            />
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>主机</th>
                    <th>来源</th>
                    <th>主归属</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {unitMemberships.map((membership) => (
                    <tr key={membership.id}>
                      <td>
                        {membership.targetName ??
                          hostNames.get(membership.targetId) ??
                          membership.targetId}
                      </td>
                      <td>
                        <Badge tone={sourceTone(membership.source)}>
                          {sourceLabel(membership.source)}
                        </Badge>
                      </td>
                      <td>{membership.primary ? '是' : '—'}</td>
                      <td>
                        <button
                          type="button"
                          className="button button--ghost button--sm"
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
      </Block>

      <Block wide>
        <Card
          title={`未归属主机（${unassignedHosts.length}）`}
          subtitle="勾选后归入当前业务单元；已有归属的主机不在这个列表里。"
          aside={
            <button
              type="button"
              className="button button--primary button--sm"
              onClick={onAssignSelected}
              disabled={!selectedUnit || selectedHosts.size === 0 || pending === 'assign'}
            >
              {pending === 'assign'
                ? '归入中…'
                : `归入当前业务单元（${selectedHosts.size}）`}
            </button>
          }
        >
          {unassignedHosts.length === 0 ? (
            <Empty title="没有未归属主机" hint="所有主机都已经有业务单元。" />
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>
                      <input
                        type="checkbox"
                        checked={
                          selectedHosts.size > 0 &&
                          selectedHosts.size === unassignedHosts.length
                        }
                        onChange={toggleAll}
                        aria-label="全选未归属主机"
                      />
                    </th>
                    <th>主机</th>
                    <th>machine_id</th>
                    <th>云账号</th>
                    <th>最近观测</th>
                  </tr>
                </thead>
                <tbody>
                  {unassignedHosts.map((host) => (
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
                      <td>{host.cloudAccount ?? '端侧'}</td>
                      <td>{formatRelativeTime(host.lastInventoryAt)}</td>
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
