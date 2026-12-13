import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ApiError,
  closeSecureAccessMember,
  createSecureAccessSystem,
  createSecureAccessUnit,
  excludeSecureAccessMember,
  getAtlasHosts,
  getBusinessUnits,
  getSecureAccessEffectiveIps,
  getSecureAccessSystems,
  getSecureAccessUnit,
  getSecureAccessUnits,
  importSecureAccessFromBusinessUnit,
  pinSecureAccessUnit,
  retireSecureAccessSystem,
  retireSecureAccessUnit,
  updateSecureAccessSystem,
  updateSecureAccessUnit,
  upsertSecureAccessMember,
  type AtlasHostItem,
  type BusinessUnitItem,
  type SecureAccessEffectiveIps,
  type SecureAccessMemberItem,
  type SecureAccessSystemItem,
  type SecureAccessUnitItem,
} from '../api'
import { filterHosts } from '../businessUnitView'
import {
  addressClassLabel,
  addressClassesLabel,
  candidateHosts,
  effectiveAddrsByHost,
  effectiveIpSummary,
  evalModeLabel,
  filterSecureAccessUnits,
  ipOriginLabel,
  memberSourceLabel,
  memberSourceTone,
  memberStateLabel,
  memberStateTone,
  originLabel,
  secureAccessSystemName,
  targetKindLabel,
  unitStateLabel,
  unitStateTone,
} from '../secureAccessView'
import { activeNameTaken } from '../uniqueName'
import { formatDateTime, formatRelativeTime } from '../format'
import { Badge, Block, Card, Empty, ErrorBanner, PageShell } from '../components/ui'

function errorText(err: unknown): string {
  return err instanceof ApiError ? `${err.message}（${err.code}）` : String(err)
}

type Scope = 'members' | 'unassigned' | 'effective' | 'import'
type ManualKind = 'ip' | 'cidr'

/**
 * 环境单元（地址集合视角）：系统单元 → 环境单元 → 主机 三层里的中间层。
 *
 * 交互与业务单元一致：左边选单元，右边两个主视图 ——
 * - 成员：当前单元里的主机 / 手工地址（可移出）；
 * - 未纳入：还没进这个单元的主机，勾选后直接加入。
 *
 * 另有「生效 IP」（把授权意图解析成实际地址，空集合 = 拒绝全部）与
 * 「从业务单元导入」（快照复制主机成员）。单元只表达地址集合，
 * 端口 / 协议 / 方向交给下游策略。
 */
export function SecureAccessPage() {
  const [units, setUnits] = useState<SecureAccessUnitItem[] | null>(null)
  const [systems, setSystems] = useState<SecureAccessSystemItem[] | null>(null)
  const [hosts, setHosts] = useState<AtlasHostItem[] | null>(null)
  const [businessUnits, setBusinessUnits] = useState<BusinessUnitItem[] | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [detail, setDetail] = useState<{
    unit: SecureAccessUnitItem
    members: SecureAccessMemberItem[]
  } | null>(null)
  const [scope, setScope] = useState<Scope>('members')
  const [unitQuery, setUnitQuery] = useState('')
  /** 中间栏模式：列表 / 新建环境单元。 */
  const [leftMode, setLeftMode] = useState<'list' | 'create'>('list')
  /** 左栏选中的系统单元：`all` / `none`（未分组）/ systemId。 */
  const [systemFilter, setSystemFilter] = useState<string>('all')
  const [hostQuery, setHostQuery] = useState('')
  const [pickSelected, setPickSelected] = useState<Set<string>>(() => new Set())
  const [loading, setLoading] = useState(false)
  const [pending, setPending] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  // 新建
  const [newName, setNewName] = useState('')
  const [newCode, setNewCode] = useState('')
  const [newPurpose, setNewPurpose] = useState('')
  const [newSystemId, setNewSystemId] = useState('')
  // 默认只露「名称」；code / 用途 / 所属系统单元 收进「更多选项」。
  const [showAdvanced, setShowAdvanced] = useState(false)

  // 编辑
  const [editing, setEditing] = useState(false)
  const [editName, setEditName] = useState('')
  const [editPurpose, setEditPurpose] = useState('')
  const [editSystemId, setEditSystemId] = useState('')

  // 系统单元管理（列表模式下内联新建）
  const [showSystemCreate, setShowSystemCreate] = useState(false)
  const [newSystemName, setNewSystemName] = useState('')
  const [renamingSystemId, setRenamingSystemId] = useState<string | null>(null)
  const [systemNameDraft, setSystemNameDraft] = useState('')

  // 从「未纳入」加入主机
  const [addPublic, setAddPublic] = useState(false)

  // 手工地址（IP / CIDR）
  const [manualKind, setManualKind] = useState<ManualKind>('ip')
  const [manualAddr, setManualAddr] = useState('')

  // 从业务单元导入
  const [importBuId, setImportBuId] = useState('')
  const [importPublic, setImportPublic] = useState(false)

  // 生效 IP
  const [effective, setEffective] = useState<SecureAccessEffectiveIps | null>(null)
  const [effectiveLoading, setEffectiveLoading] = useState(false)
  const [pinning, setPinning] = useState(false)

  // 每个单元只自动选一次落地视图：空单元落「未纳入」，有成员落「成员」。
  const landedRef = useRef<string | null>(null)

  const loadDetail = useCallback(async (id: string) => {
    const next = await getSecureAccessUnit(id)
    setDetail(next)
  }, [])

  const loadEffective = useCallback(async (id: string, mode?: 'pinned' | 'live') => {
    setEffectiveLoading(true)
    setError(null)
    try {
      setEffective(await getSecureAccessEffectiveIps(id, mode))
    } catch (err) {
      setError(errorText(err))
    } finally {
      setEffectiveLoading(false)
    }
  }, [])

  const reload = useCallback(
    async (preferred?: string | null) => {
      setLoading(true)
      setError(null)
      try {
        const [nextUnits, nextSystems, nextHosts, nextBusinessUnits] = await Promise.all([
          getSecureAccessUnits(),
          getSecureAccessSystems(),
          getAtlasHosts(),
          getBusinessUnits(),
        ])
        setUnits(nextUnits)
        setSystems(nextSystems)
        setHosts(nextHosts)
        setBusinessUnits(nextBusinessUnits)
        const id =
          preferred && nextUnits.some((unit) => unit.id === preferred)
            ? preferred
            : (nextUnits.find((unit) => unit.state === 'active')?.id ?? nextUnits[0]?.id ?? null)
        setSelectedId(id)
        if (id) {
          await loadDetail(id)
          // 预取生效集合：页签计数与成员「生效地址」列都靠它，
          // 不用先点开「生效 IP」页也不会再误显示 0。
          void loadEffective(id)
        } else {
          setDetail(null)
          setEffective(null)
        }
      } catch (err) {
        setError(errorText(err))
      } finally {
        setLoading(false)
      }
    },
    [loadDetail, loadEffective],
  )

  useEffect(() => {
    void reload()
  }, [reload])

  // 换单元时重置右栏的临时视图与表单（刷新后同 id 不重置）。
  useEffect(() => {
    setEditing(false)
    setScope('members')
    setHostQuery('')
    setPickSelected(new Set())
    setAddPublic(false)
    setManualKind('ip')
    setManualAddr('')
    setImportBuId('')
    setImportPublic(false)
    setEffective(null)
  }, [selectedId])

  // 点选另一个单元时把详情与生效集合拉过来（`reload` 只覆盖它自己选中的那个）。
  useEffect(() => {
    if (!selectedId) {
      setDetail(null)
      setEffective(null)
      return
    }
    if (detail?.unit.id === selectedId) return
    let cancelled = false
    void (async () => {
      try {
        const next = await getSecureAccessUnit(selectedId)
        if (!cancelled) setDetail(next)
      } catch (err) {
        if (!cancelled) setError(errorText(err))
      }
    })()
    void loadEffective(selectedId)
    return () => {
      cancelled = true
    }
  }, [selectedId, detail?.unit.id, loadEffective])

  // 落地视图与业务单元同构：一个单元只决定一次。空单元直接落在「未纳入」，
  // 免得用户先看到一个空表再去点标签；有成员时落「成员」。之后用户自己切不干预。
  useEffect(() => {
    if (!detail || detail.unit.id !== selectedId) return
    if (landedRef.current === selectedId) return
    landedRef.current = selectedId
    const hasMembers = detail.members.some((member) => member.state === 'active' && !member.validTo)
    setScope(hasMembers ? 'members' : 'unassigned')
  }, [detail, selectedId])

  const selectedUnit = useMemo(
    () => units?.find((unit) => unit.id === selectedId) ?? null,
    [units, selectedId],
  )

  const activeSystems = useMemo(
    () => (systems ?? []).filter((system) => system.state === 'active'),
    [systems],
  )

  // 指向已退役系统的单元归到「未分组」，避免出现一个点不开的分组。
  const activeSystemIds = useMemo(
    () => new Set(activeSystems.map((system) => system.id)),
    [activeSystems],
  )
  const ungroupedUnits = useMemo(
    () => (units ?? []).filter((unit) => !unit.systemId || !activeSystemIds.has(unit.systemId)),
    [units, activeSystemIds],
  )
  // 当前系统分组下的全部环境单元（不受搜索影响）：决定是否值得显示搜索框。
  const unitsInFilter = useMemo(() => {
    const all = units ?? []
    if (systemFilter === 'all') return all
    if (systemFilter === 'none') {
      return all.filter((unit) => !unit.systemId || !activeSystemIds.has(unit.systemId))
    }
    return all.filter((unit) => unit.systemId === systemFilter)
  }, [units, systemFilter, activeSystemIds])
  const filteredUnits = useMemo(() => {
    const searched = filterSecureAccessUnits(unitsInFilter, unitQuery)
    return searched
  }, [unitsInFilter, unitQuery])

  // 切换系统单元 / 搜索时，当前选中的单元不在可见列表里就自动选第一个。
  useEffect(() => {
    if (!units) return
    if (selectedId && filteredUnits.some((unit) => unit.id === selectedId)) return
    const next = filteredUnits.find((unit) => unit.state === 'active') ?? filteredUnits[0] ?? null
    setSelectedId(next?.id ?? null)
  }, [filteredUnits, units, selectedId])

  const hostById = useMemo(() => new Map((hosts ?? []).map((host) => [host.id, host])), [hosts])

  const canManage = selectedUnit?.state === 'active'
  const activeScope: Scope = canManage ? scope : 'members'
  const members = detail?.unit.id === selectedId ? detail.members : []
  const visibleMembers = members.filter((member) => member.state === 'active' && !member.validTo)
  // 生效集合里的地址按 hostId 归并，给成员表「生效地址」列用。
  // pinned 单元这里是已确认快照；「预览实时」后变成当前解析结果。
  const effectiveAddrs = useMemo(
    () => effectiveAddrsByHost(effective?.entries ?? []),
    [effective],
  )
  const unassigned = useMemo(
    () => candidateHosts(hosts ?? [], members, selectedId ?? ''),
    [hosts, members, selectedId],
  )
  const filteredUnassigned = useMemo(
    () => filterHosts(unassigned, hostQuery),
    [unassigned, hostQuery],
  )
  const allFilteredPicked =
    filteredUnassigned.length > 0 &&
    filteredUnassigned.every((host) => pickSelected.has(host.id))

  const run = async (key: string, action: () => Promise<string | null | void>) => {
    setPending(key)
    setError(null)
    setNotice(null)
    try {
      const preferred = await action()
      await reload(typeof preferred === 'string' ? preferred : undefined)
    } catch (err) {
      setError(errorText(err))
    } finally {
      setPending(null)
    }
  }

  const nameTaken = (name: string, excludeId?: string) =>
    activeNameTaken(units ?? [], name, excludeId)

  const onCreate = () => {
    const name = newName.trim()
    if (!name) {
      setError('环境单元名称不能为空')
      return
    }
    // 同租户内名称唯一（trim + 大小写归一）；后端也会拦，这里先给个即时提示。
    if (nameTaken(name)) {
      setError('已存在同名单元，请换一个名称')
      return
    }
    void run('create', async () => {
      const created = await createSecureAccessUnit({
        name,
        code: newCode.trim() || null,
        purpose: newPurpose.trim() || null,
        systemId: newSystemId || null,
      })
      setNewName('')
      setNewCode('')
      setNewPurpose('')
      setNewSystemId('')
      setShowAdvanced(false)
      setSystemFilter(created.systemId ?? 'none')
      setLeftMode('list')
      setNotice(`已创建环境单元「${created.name}」`)
      return created.id
    })
  }

  const onSaveEdit = () => {
    if (!selectedUnit) return
    const name = editName.trim()
    if (!name) {
      setError('环境单元名称不能为空')
      return
    }
    if (nameTaken(name, selectedUnit.id)) {
      setError('已存在同名单元，请换一个名称')
      return
    }
    void run('edit', async () => {
      await updateSecureAccessUnit(selectedUnit.id, {
        name,
        purpose: editPurpose.trim(),
        systemId: editSystemId || null,
      })
      setEditing(false)
      setNotice(`已更新「${name}」`)
      return selectedUnit.id
    })
  }

  const onCreateSystem = () => {
    const name = newSystemName.trim()
    if (!name) {
      setError('系统单元名称不能为空')
      return
    }
    if (activeNameTaken(activeSystems, name)) {
      setError('已存在同名系统单元，请换一个名称')
      return
    }
    void run('system-create', async () => {
      const created = await createSecureAccessSystem({ name })
      setNewSystemName('')
      setNotice(`已创建系统单元「${created.name}」`)
    })
  }

  const onRenameSystem = (system: SecureAccessSystemItem) => {
    const name = systemNameDraft.trim()
    if (!name) {
      setError('系统单元名称不能为空')
      return
    }
    if (activeNameTaken(activeSystems, name, system.id)) {
      setError('已存在同名系统单元，请换一个名称')
      return
    }
    void run('system-rename', async () => {
      await updateSecureAccessSystem(system.id, { name })
      setRenamingSystemId(null)
      setNotice(`已重命名系统单元「${name}」`)
    })
  }

  const onRetireSystem = (system: SecureAccessSystemItem) => {
    const ok = window.confirm(
      `退役系统单元「${system.name}」？它下面还有生效的环境单元时会被拒绝，先把它们移到别的系统单元或改为「未分组」。`,
    )
    if (!ok) return
    void run('system-retire', async () => {
      await retireSecureAccessSystem(system.id)
      setNotice(`已退役系统单元「${system.name}」`)
    })
  }

  const onRetire = () => {
    if (!selectedUnit) return
    const ok = window.confirm(
      `退役「${selectedUnit.name}」？退役后该单元导出的生效 IP 集合为空（拒绝全部）。`,
    )
    if (!ok) return
    void run('retire', async () => {
      await retireSecureAccessUnit(selectedUnit.id)
      setNotice(`已退役「${selectedUnit.name}」`)
      return null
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
        await upsertSecureAccessMember({
          unitId: selectedUnit.id,
          targetKind: 'host',
          hostId,
          addressClasses: addPublic ? ['private', 'public'] : ['private'],
        })
      }
      setPickSelected(new Set())
      setScope('members')
      setNotice(`已把 ${hostIds.length} 台主机加入「${selectedUnit.name}」`)
      return selectedUnit.id
    })
  }

  const onAddManual = () => {
    if (!selectedUnit || !canManage) return
    const addr = manualAddr.trim()
    if (!addr) {
      setError('请填写 IP 或 CIDR')
      return
    }
    void run('add-manual', async () => {
      await upsertSecureAccessMember({
        unitId: selectedUnit.id,
        targetKind: manualKind,
        addr,
      })
      setManualAddr('')
      setNotice('已添加手工地址')
      return selectedUnit.id
    })
  }

  const onRemoveMember = (member: SecureAccessMemberItem) => {
    void run(`remove-${member.id}`, async () => {
      await closeSecureAccessMember(member.id)
      setNotice('已把该成员移出单元')
      return selectedUnit?.id ?? null
    })
  }

  const onExcludeMember = (member: SecureAccessMemberItem) => {
    void run(`exclude-${member.id}`, async () => {
      await excludeSecureAccessMember(member.id)
      setNotice('已标记为「不再导入」；以后重新导入会跳过')
      return selectedUnit?.id ?? null
    })
  }

  const onPin = async () => {
    if (!selectedId) return
    setPinning(true)
    setError(null)
    setNotice(null)
    try {
      const next = await pinSecureAccessUnit(selectedId)
      // reload 会清掉实时缓存；把固化后的集合再放回去。
      await reload(selectedId)
      setEffective(next)
      setNotice(`已确认快照：${next.entries.length} 个地址`)
    } catch (err) {
      setError(errorText(err))
    } finally {
      setPinning(false)
    }
  }

  const onImport = () => {
    if (!selectedUnit || !canManage) return
    if (!importBuId) {
      setError('请选择一个业务单元')
      return
    }
    void run('import', async () => {
      const result = await importSecureAccessFromBusinessUnit({
        unitId: selectedUnit.id,
        businessUnitId: importBuId,
        addressClasses: importPublic ? ['private', 'public'] : ['private'],
      })
      setNotice(`已导入 ${result.imported} 台主机（跳过 ${result.skipped} 条已存在）`)
      return selectedUnit.id
    })
  }

  const refreshEffective = () => {
    if (selectedId) void loadEffective(selectedId)
  }

  const previewLive = () => {
    if (selectedId) void loadEffective(selectedId, 'live')
  }

  return (
    <PageShell
      title="安全访问"
      summary="按「系统单元 → 环境单元 → 主机」组织：主机按当前地址解析，手工 IP / CIDR 原样纳入；空集合 = 拒绝全部。"
      actions={
        <button
          type="button"
          className="button button--ghost button--sm"
          onClick={() => void reload(selectedId ?? undefined)}
          disabled={loading}
        >
          {loading ? '刷新中…' : '刷新'}
        </button>
      }
    >
      {error ? <ErrorBanner>{error}</ErrorBanner> : null}
      {notice ? <div className="banner banner--info">{notice}</div> : null}

      <Block wide>
        <div className="grid grid--levels">
          <Card
            className="card--pane"
            title={`系统单元（${activeSystems.length}）`}
            aside={
              <button
                type="button"
                className="button button--ghost button--sm"
                onClick={() => setShowSystemCreate((current) => !current)}
              >
                {showSystemCreate ? '取消' : '新建'}
              </button>
            }
          >
            {showSystemCreate ? (
              <div className="row-actions">
                <input
                  value={newSystemName}
                  onChange={(event) => setNewSystemName(event.target.value)}
                  placeholder="系统单元名称"
                  autoFocus
                />
                <button
                  type="button"
                  className="button button--primary button--sm"
                  onClick={onCreateSystem}
                  disabled={pending === 'system-create'}
                >
                  新建
                </button>
              </div>
            ) : null}

            <div className="level-list">
              <button
                type="button"
                className={
                  systemFilter === 'all'
                    ? 'level-row__main level-row__main--active'
                    : 'level-row__main'
                }
                onClick={() => setSystemFilter('all')}
              >
                <span className="level-row__name">全部</span>
                <span className="level-row__count">{units?.length ?? 0}</span>
                <span className="level-row__chevron" aria-hidden="true">
                  ›
                </span>
              </button>
              {activeSystems.map((system) =>
                renamingSystemId === system.id ? (
                  <div key={system.id} className="level-row level-row--editing">
                    <input
                      value={systemNameDraft}
                      onChange={(event) => setSystemNameDraft(event.target.value)}
                      autoFocus
                    />
                    <div className="row-actions">
                      <button
                        type="button"
                        className="button button--primary button--sm"
                        onClick={() => onRenameSystem(system)}
                        disabled={pending === 'system-rename'}
                      >
                        保存
                      </button>
                      <button
                        type="button"
                        className="button button--ghost button--sm"
                        onClick={() => setRenamingSystemId(null)}
                      >
                        取消
                      </button>
                    </div>
                  </div>
                ) : (
                  <div key={system.id} className="level-row">
                    <button
                      type="button"
                      className={
                        systemFilter === system.id
                          ? 'level-row__main level-row__main--active'
                          : 'level-row__main'
                      }
                      onClick={() => setSystemFilter(system.id)}
                    >
                      <span className="level-row__name">{system.name}</span>
                      <span className="level-row__count">{system.unitCount}</span>
                      <span className="level-row__chevron" aria-hidden="true">
                        ›
                      </span>
                    </button>
                    <div className="level-row__actions">
                      <button
                        type="button"
                        className="link-button"
                        onClick={() => {
                          setRenamingSystemId(system.id)
                          setSystemNameDraft(system.name)
                        }}
                      >
                        改名
                      </button>
                      <button
                        type="button"
                        className="link-button"
                        disabled={system.unitCount > 0}
                        title={
                          system.unitCount > 0
                            ? '先把环境单元移到别的系统单元或改为未分组'
                            : undefined
                        }
                        onClick={() => onRetireSystem(system)}
                      >
                        退役
                      </button>
                    </div>
                  </div>
                ),
              )}
              {ungroupedUnits.length > 0 ? (
                <button
                  type="button"
                  className={
                    systemFilter === 'none'
                      ? 'level-row__main level-row__main--active'
                      : 'level-row__main'
                  }
                  onClick={() => setSystemFilter('none')}
                >
                  <span className="level-row__name">未分组</span>
                  <span className="level-row__count">{ungroupedUnits.length}</span>
                  <span className="level-row__chevron" aria-hidden="true">
                    ›
                  </span>
                </button>
              ) : null}
            </div>
          </Card>

          <Card
            className="card--pane"
            title={`环境单元（${filteredUnits.length}）`}
            aside={
              <button
                type="button"
                className="button button--primary button--sm"
                onClick={() => {
                  if (leftMode === 'create') {
                    setLeftMode('list')
                    return
                  }
                  setNewSystemId(
                    systemFilter !== 'all' && systemFilter !== 'none' ? systemFilter : '',
                  )
                  setLeftMode('create')
                }}
              >
                {leftMode === 'create' ? '取消' : '新建'}
              </button>
            }
          >
            {leftMode === 'create' ? (
              <div className="unit-create">
                <label className="filter-field">
                  <span className="field__label">名称</span>
                  <input
                    value={newName}
                    onChange={(event) => setNewName(event.target.value)}
                    placeholder="例如：生产运维办公网"
                    autoFocus
                  />
                </label>
                {showAdvanced ? (
                  <>
                    <label className="filter-field">
                      <span className="field__label">单元编码 code（创建后不可改，导出 ZTNA 时作为稳定节点 id）</span>
                      <input
                        value={newCode}
                        onChange={(event) => setNewCode(event.target.value)}
                        placeholder="例如：sau-prod-ops"
                        autoComplete="off"
                        spellCheck={false}
                      />
                    </label>
                    <label className="filter-field">
                      <span className="field__label">用途（可选）</span>
                      <input
                        value={newPurpose}
                        onChange={(event) => setNewPurpose(event.target.value)}
                        placeholder="例如：允许访问生产数据库的源"
                      />
                    </label>
                    <label className="filter-field">
                      <span className="field__label">所属系统单元</span>
                      <select
                        value={newSystemId}
                        onChange={(event) => setNewSystemId(event.target.value)}
                      >
                        <option value="">（未分组）</option>
                        {activeSystems.map((system) => (
                          <option key={system.id} value={system.id}>
                            {system.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  </>
                ) : null}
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
                    onClick={() => setLeftMode('list')}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => setShowAdvanced((current) => !current)}
                  >
                    {showAdvanced ? '收起选项' : '更多选项'}
                  </button>
                </div>
              </div>
            ) : (
              <>
                {unitsInFilter.length > 6 ? (
                  <label className="filter-field">
                    <span className="field__label">搜索</span>
                    <input
                      value={unitQuery}
                      onChange={(event) => setUnitQuery(event.target.value)}
                      placeholder="名称 / 用途 / code"
                      autoComplete="off"
                      spellCheck={false}
                    />
                  </label>
                ) : null}

                {units === null ? (
                  <Empty title="正在加载…" />
                ) : filteredUnits.length === 0 ? (
                  <Empty
                    title={unitQuery ? '没有符合条件的环境单元' : '这个分组下还没有环境单元'}
                    hint={unitQuery ? undefined : '点右上角「新建」建一个。'}
                  />
                ) : (
                  <div className="env-chips">
                    {filteredUnits.map((unit) => (
                      <button
                        key={unit.id}
                        type="button"
                        className={
                          unit.id === selectedId ? 'env-chip env-chip--active' : 'env-chip'
                        }
                        aria-current={unit.id === selectedId}
                        onClick={() => setSelectedId(unit.id)}
                      >
                        <span className="env-chip__name">{unit.name}</span>
                        {unit.state !== 'active' ? (
                          <Badge tone={unitStateTone(unit.state)}>
                            {unitStateLabel(unit.state)}
                          </Badge>
                        ) : null}
                        <span className="env-chip__count">{unit.memberCount}</span>
                      </button>
                    ))}
                  </div>
                )}
              </>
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
                      <Badge tone={unitStateTone(selectedUnit.state)}>
                        {unitStateLabel(selectedUnit.state)}
                      </Badge>
                    </>
                  ) : null}
                </>
              ) : (
                '成员与生效地址'
              )
            }
            subtitle={
              selectedUnit
                ? [
                    secureAccessSystemName(systems, selectedUnit.systemId)
                      ? `系统单元：${secureAccessSystemName(systems, selectedUnit.systemId)}`
                      : '系统单元：未分组',
                    originLabel(selectedUnit.origin),
                    evalModeLabel(selectedUnit.evalMode),
                    `更新于 ${formatRelativeTime(selectedUnit.updatedAt)}`,
                  ].join(' · ')
                : '先在左侧选一个环境单元。'
            }
            aside={
              selectedUnit ? (
                <div className="row-actions">
                  {canManage ? (
                    <>
                      <button
                        type="button"
                        className="button button--ghost button--sm"
                        onClick={() => {
                          if (editing) {
                            setEditing(false)
                            return
                          }
                          setEditName(selectedUnit.name)
                          setEditPurpose(selectedUnit.purpose ?? '')
                          setEditSystemId(selectedUnit.systemId ?? '')
                          setEditing(true)
                        }}
                      >
                        {editing ? '取消' : '编辑'}
                      </button>
                      <button
                        type="button"
                        className="button button--danger button--sm"
                        onClick={onRetire}
                        disabled={pending === 'retire'}
                      >
                        {pending === 'retire' ? '退役中…' : '退役'}
                      </button>
                    </>
                  ) : null}
                </div>
              ) : undefined
            }
          >
            {editing && selectedUnit ? (
              <div className="unit-editor">
                <label className="filter-field unit-editor__name">
                  <span className="field__label">名称</span>
                  <input
                    value={editName}
                    onChange={(event) => setEditName(event.target.value)}
                    autoFocus
                  />
                </label>
                <label className="filter-field unit-editor__name">
                  <span className="field__label">用途</span>
                  <input
                    value={editPurpose}
                    onChange={(event) => setEditPurpose(event.target.value)}
                  />
                </label>
                <label className="filter-field unit-editor__name">
                  <span className="field__label">所属系统单元</span>
                  <select
                    value={editSystemId}
                    onChange={(event) => setEditSystemId(event.target.value)}
                  >
                    <option value="">（不归系统）</option>
                    {activeSystems.map((system) => (
                      <option key={system.id} value={system.id}>
                        {system.name}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  type="button"
                  className="button button--primary button--sm"
                  onClick={onSaveEdit}
                  disabled={pending === 'edit'}
                >
                  {pending === 'edit' ? '保存中…' : '保存'}
                </button>
              </div>
            ) : null}

            {!selectedUnit ? (
              <Empty title="还没有选中环境单元" hint="在左侧点一个；没有的话先新建。" />
            ) : (
              <>
                <div className="tabs tabs--inline" role="tablist" aria-label="环境单元视图">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeScope === 'members'}
                    className={`tabs__item${activeScope === 'members' ? ' tabs__item--active' : ''}`}
                    onClick={() => setScope('members')}
                  >
                    <span className="tabs__label">成员</span>
                    <span className="tabs__hint">{visibleMembers.length} 项</span>
                  </button>
                  {canManage ? (
                    <button
                      type="button"
                      role="tab"
                      aria-selected={activeScope === 'unassigned'}
                      className={`tabs__item${activeScope === 'unassigned' ? ' tabs__item--active' : ''}`}
                      onClick={() => setScope('unassigned')}
                    >
                      <span className="tabs__label">未纳入</span>
                      <span className="tabs__hint">{unassigned.length} 台</span>
                    </button>
                  ) : null}
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeScope === 'effective'}
                    className={`tabs__item${activeScope === 'effective' ? ' tabs__item--active' : ''}`}
                    onClick={() => setScope('effective')}
                  >
                    <span className="tabs__label">生效 IP</span>
                    <span className="tabs__hint">{effective ? `${effective.entries.length} 个` : '—'}</span>
                  </button>
                  {canManage ? (
                    <button
                      type="button"
                      role="tab"
                      aria-selected={activeScope === 'import'}
                      className={`tabs__item${activeScope === 'import' ? ' tabs__item--active' : ''}`}
                      onClick={() => setScope('import')}
                    >
                      <span className="tabs__label">从业务单元导入</span>
                    </button>
                  ) : null}
                </div>

                {activeScope === 'members' ? (
                  <>
                    {canManage ? (
                      <div className="filter-bar filter-bar--unit-hosts">
                        <label className="filter-field">
                          <span className="field__label">手工添加 IP / CIDR</span>
                          <span className="row-actions">
                            <select
                              value={manualKind}
                              onChange={(event) => setManualKind(event.target.value as ManualKind)}
                            >
                              <option value="ip">IP</option>
                              <option value="cidr">CIDR</option>
                            </select>
                            <input
                              value={manualAddr}
                              onChange={(event) => setManualAddr(event.target.value)}
                              placeholder={manualKind === 'cidr' ? '10.0.0.0/24' : '10.0.0.12'}
                              autoComplete="off"
                              spellCheck={false}
                            />
                            <button
                              type="button"
                              className="button button--primary button--sm"
                              onClick={onAddManual}
                              disabled={pending === 'add-manual'}
                            >
                              {pending === 'add-manual' ? '添加中…' : '添加'}
                            </button>
                          </span>
                        </label>
                      </div>
                    ) : (
                      <p className="field__hint">已退役的单元不能再改成员。</p>
                    )}

                    {visibleMembers.length === 0 ? (
                      <Empty
                        title="这个单元还没有成员"
                        hint={
                          canManage ? (
                            <>
                              切到「未纳入」把主机加进来，或直接填一个 IP / CIDR。{' '}
                              <button
                                type="button"
                                className="link-button"
                                onClick={() => setScope('unassigned')}
                              >
                                去添加主机
                              </button>
                            </>
                          ) : (
                            '退役单元导出的生效集合为空。'
                          )
                        }
                      />
                    ) : (
                      <div className="table-wrap">
                        <table className="table">
                          <thead>
                            <tr>
                              <th>目标</th>
                              <th>类型</th>
                              <th>生效地址</th>
                              <th>地址类别</th>
                              <th>来源</th>
                              <th>操作</th>
                            </tr>
                          </thead>
                          <tbody>
                            {visibleMembers.map((member) => {
                              const addrs =
                                member.targetKind === 'host'
                                  ? (effectiveAddrs.get(member.hostId ?? '') ?? [])
                                  : []
                              const shown = addrs.slice(0, 2)
                              const hidden = addrs.length - shown.length
                              return (
                                <tr key={member.id}>
                                  <td className="cell-target">
                                    {member.targetKind === 'host'
                                      ? (hostById.get(member.hostId ?? '')?.hostName ??
                                        member.hostId ??
                                        '—')
                                      : (member.addr ?? '—')}
                                  </td>
                                  <td className="nowrap">{targetKindLabel(member.targetKind)}</td>
                                  <td
                                    className="cell-addrs mono"
                                    title={addrs.length > 0 ? addrs.join('\n') : undefined}
                                  >
                                    {member.targetKind !== 'host' || addrs.length === 0 ? (
                                      <span className="muted">—</span>
                                    ) : (
                                      <>
                                        {shown.join(', ')}
                                        {hidden > 0 ? (
                                          <span className="addr-more">+{hidden}</span>
                                        ) : null}
                                      </>
                                    )}
                                  </td>
                                  <td className="nowrap">
                                    {member.targetKind === 'host'
                                      ? addressClassesLabel(member.addressClasses)
                                      : '—'}
                                  </td>
                                  <td className="nowrap">
                                    <Badge tone={memberSourceTone(member.source)}>
                                      {memberSourceLabel(member.source)}
                                    </Badge>
                                  </td>
                                  <td className="nowrap">
                                    <span className="row-actions">
                                      {canManage ? (
                                        <>
                                          <button
                                            type="button"
                                            className="link-button"
                                            onClick={() => onRemoveMember(member)}
                                            disabled={pending === `remove-${member.id}`}
                                            title="收口本次授权；重新导入会再进来"
                                          >
                                            {pending === `remove-${member.id}` ? '移出中…' : '移出'}
                                          </button>
                                          {member.source === 'imported' ? (
                                            <button
                                              type="button"
                                              className="link-button"
                                              onClick={() => onExcludeMember(member)}
                                              disabled={pending === `exclude-${member.id}`}
                                              title="保留记录；以后重新导入也跳过"
                                            >
                                              {pending === `exclude-${member.id}`
                                                ? '标记中…'
                                                : '不再导入'}
                                            </button>
                                          ) : null}
                                        </>
                                      ) : (
                                        <span className="muted">—</span>
                                      )}
                                    </span>
                                  </td>
                                </tr>
                              )
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}

                    {members.length > visibleMembers.length ? (
                      <p className="field__hint">
                        另有 {members.length - visibleMembers.length} 条已标记「不再导入」的记录（重新导入会跳过）。
                      </p>
                    ) : null}
                    {canManage && visibleMembers.some((member) => member.source === 'imported') ? (
                      <p className="field__hint">
                        导入成员：「移出」只收口本次授权，重新导入会再进来；「不再导入」会抑制重新导入。
                      </p>
                    ) : null}
                    {detail && detail.members.length < detail.unit.memberCount ? (
                      <p className="field__hint">
                        只加载到 {detail.members.length} / {detail.unit.memberCount} 项（分页上限）。
                      </p>
                    ) : null}
                  </>
                ) : null}

                {activeScope === 'unassigned' ? (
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
                        title={hostQuery ? '没有符合条件的主机' : '所有主机都已在当前单元'}
                        hint={hostQuery ? undefined : '已退役的主机不会出现在候选里。'}
                      />
                    ) : (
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
                    )}

                    <div className="add-bar">
                      <span className="add-bar__count">已选 {pickSelected.size} 台</span>
                      <label>
                        <input
                          type="checkbox"
                          checked={addPublic}
                          onChange={(event) => setAddPublic(event.target.checked)}
                        />{' '}
                        同时纳入公网地址
                      </label>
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
                ) : null}

                {activeScope === 'effective' ? (
                  <>
                    <div className="add-bar">
                      <span className="add-bar__count">
                        {effective
                          ? `${effective.entries.length} 个地址 · 解析于 ${formatDateTime(effective.resolvedAt)}`
                          : effectiveLoading
                            ? '解析中…'
                            : '尚未解析'}
                        {effective &&
                        selectedUnit.evalMode === 'pinned' &&
                        effective.mode === 'live'
                          ? ' · 实时预览（未替换快照）'
                          : ''}
                      </span>
                      <button
                        type="button"
                        className="button button--ghost button--sm"
                        onClick={refreshEffective}
                        disabled={effectiveLoading}
                      >
                        {effectiveLoading
                          ? '加载中…'
                          : selectedUnit.evalMode === 'pinned'
                            ? '刷新显示'
                            : '重新解析'}
                      </button>
                      {canManage && selectedUnit.evalMode === 'pinned' ? (
                        <>
                          <button
                            type="button"
                            className="button button--ghost button--sm"
                            onClick={previewLive}
                            disabled={effectiveLoading}
                            title="不替换快照，只看当前解析结果"
                          >
                            预览实时
                          </button>
                          <button
                            type="button"
                            className="button button--primary button--sm"
                            onClick={() => void onPin()}
                            disabled={pinning}
                            title="把当前解析结果固化为下游消费的快照"
                          >
                            {pinning ? '确认中…' : '确认快照'}
                          </button>
                        </>
                      ) : null}
                    </div>

                    <p className="field__hint">
                      {selectedUnit.evalMode === 'pinned'
                        ? 'pinned：下游消费已确认快照；成员变化需要再次「确认快照」才会替换。空集合 = 拒绝全部。'
                        : 'tracking：每次按当前成员实时解析。空集合 = 拒绝全部。'}
                      退役单元导出空集合。
                    </p>

                    {effective && effective.entries.length > 0 ? (
                      <>
                        <p className="field__hint">
                          共 {effective.entries.length} 个：私网{' '}
                          {effectiveIpSummary(effective.entries).private} · 公网 / 弹性{' '}
                          {effectiveIpSummary(effective.entries).public} · 手工{' '}
                          {effectiveIpSummary(effective.entries).manual}
                        </p>
                        <div className="table-wrap">
                          <table className="table">
                            <thead>
                              <tr>
                                <th>地址</th>
                                <th>家族</th>
                                <th>类别</th>
                                <th>来源</th>
                                <th>主机</th>
                              </tr>
                            </thead>
                            <tbody>
                              {effective.entries.map((entry) => (
                                <tr key={`${entry.addr}-${entry.origin}`}>
                                  <td className="mono">{entry.addr}</td>
                                  <td>{entry.family}</td>
                                  <td>{addressClassLabel(entry.addressClass)}</td>
                                  <td>{ipOriginLabel(entry.origin)}</td>
                                  <td>
                                    {entry.hostId
                                      ? (hostById.get(entry.hostId)?.hostName ?? entry.hostId)
                                      : '—'}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </>
                    ) : effective && effective.entries.length === 0 ? (
                      <Empty
                        title="生效集合为空"
                        hint="该单元当前不授权任何地址（拒绝全部）。检查是否有生效成员，或主机是否已退役。"
                      />
                    ) : (
                      <Empty title={effectiveLoading ? '正在解析…' : '还没解析'} />
                    )}
                  </>
                ) : null}

                {activeScope === 'import' ? (
                  <div className="unit-create">
                    <p className="field__hint">
                      导入是快照：只复制该业务单元当前的主机成员，之后不随业务单元自动变化。
                      已存在（含已剔除）的成员会被跳过；已移出的成员会重新导入生成新的开放成员。
                    </p>
                    <label className="filter-field">
                      <span className="field__label">业务单元</span>
                      <select
                        value={importBuId}
                        onChange={(event) => setImportBuId(event.target.value)}
                      >
                        <option value="">选择业务单元</option>
                        {(businessUnits ?? []).map((unit) => (
                          <option key={unit.id} value={unit.id}>
                            {unit.name}
                            {unit.externalId ? ` · ${unit.externalId}` : ''}
                            {` · ${unit.hostCount} 台`}
                          </option>
                        ))}
                      </select>
                    </label>
                    <div className="filter-field">
                      <span className="field__label">地址范围</span>
                      <span className="row-actions">
                        <input
                          type="checkbox"
                          checked={importPublic}
                          aria-label="同时纳入公网地址"
                          onChange={(event) => setImportPublic(event.target.checked)}
                        />
                        <span>同时纳入公网地址</span>
                      </span>
                    </div>
                    <div className="row-actions">
                      <button
                        type="button"
                        className="button button--primary button--sm"
                        onClick={onImport}
                        disabled={pending === 'import' || !importBuId}
                      >
                        {pending === 'import' ? '导入中…' : '导入主机成员'}
                      </button>
                      {(businessUnits?.length ?? 0) === 0 ? (
                        <span className="field__hint">没有可导入的业务单元。</span>
                      ) : null}
                    </div>
                  </div>
                ) : null}

                {(hosts?.length ?? 0) >= 500 || members.length >= 500 ? (
                  <p className="field__hint">
                    页面一次最多加载 500 台主机 / 500 条成员；超出后「未纳入」候选会偏少，
                    先用搜索缩小范围（服务端分页待补）。
                  </p>
                ) : null}
              </>
            )}
          </Card>
        </div>
      </Block>
    </PageShell>
  )
}
