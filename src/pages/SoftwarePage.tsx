import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ApiError,
  getAtlasHosts,
  getHostSoftware,
  getLibraries,
  getLibraryHosts,
  getSoftwareGroups,
  getSoftwareHosts,
  type AtlasHostItem,
  type HostSoftwareItem,
  type LibraryGroupPage,
  type LibraryHostPage,
  type SoftwareGroupPage,
  type SoftwareHostPage,
} from '../api'
import { formatRelativeTime } from '../format'
import {
  libraryCategoryLabels,
  libraryLoadedLabel,
  libraryVersionText,
} from '../libraryView'
import {
  PLATFORM_FILTERS,
  matchesPlatform,
  platformLabel,
  platformLabels,
} from '../platformView'
import { buildLibraryCloud, buildSoftwareCloud } from '../softwareCloud'
import {
  Badge,
  Block,
  Card,
  CopyToast,
  Empty,
  ErrorBanner,
  InfoBanner,
  Mono,
  PageShell,
  type BadgeTone,
} from '../components/ui'
import { useCopyFeedback } from '../copy'
import { buildSoftwareExportData, pageDataExportJson } from '../pageExport'

const REFRESH_MS = 60_000

type Mode = 'by-host' | 'by-software' | 'by-library'

const MODES: { id: Mode; label: string; hint: string }[] = [
  { id: 'by-host', label: '按主机', hint: '这台机器上值得管的软件' },
  { id: 'by-software', label: '按软件', hint: '这个软件在哪些机器上运行' },
  { id: 'by-library', label: '动态库', hint: '这些共享库在哪些机器上运行' },
]

const ROLE_LABELS: Record<string, string> = {
  exposed_service: '对外服务',
  business_runtime: '业务运行时',
  middleware: '中间件',
  runtime: '运行时',
  agent: '采集器',
}

const REASON_LABELS: Record<string, string> = {
  listener: '持有监听端口',
  service_binding: '挂在业务上',
  governance_class: '属于治理类别',
  fingerprint_candidate: '指纹候选',
}

const ANCHOR_LABELS: Record<string, string> = {
  systemd_unit: 'systemd unit',
  container: '容器',
  socket: 'socket',
  argv0: '启动命令',
  install_root: '安装目录',
  process: '进程',
  app_bundle: '.app',
}

const STATUS_LABELS: Record<string, { label: string; tone: BadgeTone }> = {
  official: { label: '已验真', tone: 'green' },
  claimed_mismatch: { label: '文件被替换', tone: 'red' },
  ours: { label: '我们自己的构建', tone: 'blue' },
  human_confirmed: { label: '人工确认', tone: 'green' },
  ai_suspected: { label: 'AI 推断', tone: 'amber' },
  observed: { label: '已观测', tone: 'gray' },
  identity_missing: { label: '无权威身份', tone: 'amber' },
}

function LibraryLoadedBadge({ loaded }: { loaded: string }) {
  const label = libraryLoadedLabel(loaded)
  const tone: BadgeTone = label === '已加载' ? 'green' : label === '未知' ? 'amber' : 'gray'
  return <Badge tone={tone}>{label}</Badge>
}

function PlatformBadge({ platform }: { platform: string | null | undefined }) {
  const label = platformLabel(platform)
  const tone: BadgeTone = label === '未知平台' ? 'gray' : 'blue'
  return <Badge tone={tone}>{label}</Badge>
}

/** 一组平台值 → 徽标（空 = —，不把“没有平台”当成某个平台）。 */
function PlatformBadges({ platforms }: { platforms: string[] | null | undefined }) {
  const labels = platformLabels(platforms)
  if (labels.length === 0) return <span className="muted">—</span>
  return (
    <span className="chips">
      {labels.map((label) => (
        <Badge key={label} tone="blue">
          {label}
        </Badge>
      ))}
    </span>
  )
}

function errorText(err: unknown): string {
  return err instanceof ApiError ? `${err.message}（${err.code}）` : String(err)
}

function labelList(values: string[], table: Record<string, string>): string {
  if (values.length === 0) return '—'
  return values.map((value) => table[value] ?? value).join(' · ')
}

function versionText(value: string | null): string {
  const trimmed = (value ?? '').trim()
  return trimmed === '' || trimmed === 'unknown' ? '未知' : trimmed
}

function StatusBadge({ status }: { status: string }) {
  const meta = STATUS_LABELS[status] ?? { label: status, tone: 'gray' as BadgeTone }
  return <Badge tone={meta.tone}>{meta.label}</Badge>
}

function Anchor({ kind, value }: { kind: string; value: string }) {
  return (
    <span>
      <Mono>{value}</Mono>
      <span className="muted"> {ANCHOR_LABELS[kind] ?? kind}</span>
    </span>
  )
}

/**
 * 软件资产：按主机 / 按软件两个视图。
 *
 * 口径只有一条：**只算此刻在跑的软件**。列表里没有某一项，不等于机器上没装 ——
 * 只有「对外监听 / 属于治理类别」才进清单。空态必须把这句话写出来，否则会被读成
 * 「没有软件」。
 */
export function SoftwarePage() {
  const [mode, setMode] = useState<Mode>('by-host')
  const [hosts, setHosts] = useState<AtlasHostItem[] | null>(null)
  const [hostId, setHostId] = useState('')
  const [hostSoftware, setHostSoftware] = useState<HostSoftwareItem[] | null>(null)
  const [groups, setGroups] = useState<SoftwareGroupPage | null>(null)
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [selectedHosts, setSelectedHosts] = useState<SoftwareHostPage | null>(null)
  const [libraries, setLibraries] = useState<LibraryGroupPage | null>(null)
  const [selectedLibraryKey, setSelectedLibraryKey] = useState<string | null>(null)
  const [selectedLibraryHosts, setSelectedLibraryHosts] = useState<LibraryHostPage | null>(null)
  const [query, setQuery] = useState('')
  const [exposedOnly, setExposedOnly] = useState(false)
  const [loadedOnly, setLoadedOnly] = useState(false)
  // 平台筛选（空串 = 全部）：软件与动态库都是「分平台呈现」，三个视图共用这一个筛选。
  const [platform, setPlatform] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  // 详情请求的“最新一次”标记：连续点两行时，旧响应不能盖掉新选择。
  const groupRequest = useRef(0)
  const libraryRequest = useRef(0)
  // 主机视图同理：快速切换主机时，上一台机器的慢响应不能盖掉当前这台。
  const hostRequest = useRef(0)
  const selectedGroupRef = useRef<HTMLDivElement | null>(null)
  const selectedLibraryRef = useRef<HTMLDivElement | null>(null)

  const liveHosts = useMemo(() => (hosts ?? []).filter((host) => !host.stale), [hosts])
  // 按主机视图里的平台筛选：主机列表是唯一带 `platform` 的来源，不额外请求。
  const platformHosts = useMemo(
    () => liveHosts.filter((host) => matchesPlatform(host.platform, platform)),
    [liveHosts, platform],
  )
  // 空态要说清「从没上报」还是「上报了但没有值得管的」：判据是这台主机有没有库存观测。
  const selectedHost = useMemo(
    () => (hosts ?? []).find((host) => host.id === hostId) ?? null,
    [hosts, hostId],
  )
  // 软件云图：当前筛选结果里按机器数取 Top N，用来快速导航到某个软件。
  const cloud = useMemo(() => buildSoftwareCloud(groups?.software ?? []), [groups])
  // 动态库名字云：与软件云图同一套口径，已加载的动态库高亮。
  const libraryCloud = useMemo(
    () => buildLibraryCloud(libraries?.libraries ?? []),
    [libraries],
  )

  // 「复制数据 JSON」：把当前视图已加载的软件资产数据（含筛选条件与选中详情）
  // 复制给 AI 分析，不重新拉接口、不裁剪字段。
  const { state: copyState, label: copyLabel, copy: copyPage } = useCopyFeedback()
  const hasPageData =
    hosts !== null || hostSoftware !== null || groups !== null || libraries !== null
  const copyPageData = () => {
    const data = buildSoftwareExportData({
      mode,
      hostId,
      selectedKey,
      selectedLibraryKey,
      query,
      exposedOnly,
      loadedOnly,
      platform,
      hosts,
      hostSoftware,
      groups,
      selectedHosts,
      libraries,
      selectedLibraryHosts,
    })
    copyPage(pageDataExportJson('software', data, new Date().toISOString()), '软件资产')
  }

  const loadHosts = useCallback(async () => {
    const value = await getAtlasHosts()
    setHosts(value)
    const firstLive = value.find((host) => !host.stale)
    setHostId((current) => {
      // 只认**未退役**的主机：选中的机器退役后，select 里已经没有这一项，
      // 继续留着 id 会拿一个看不见的机器去查数据。
      if (current && value.some((host) => !host.stale && host.id === current)) return current
      return firstLive?.id ?? ''
    })
  }, [])

  const loadHostView = useCallback(async (id: string) => {
    const requestId = hostRequest.current + 1
    hostRequest.current = requestId
    if (!id) {
      setHostSoftware([])
      return
    }
    const rows = await getHostSoftware(id)
    if (requestId === hostRequest.current) setHostSoftware(rows)
  }, [])

  const loadGroupView = useCallback(
    async (text: string, exposed: boolean, platformFilter: string) => {
      setGroups(
        await getSoftwareGroups({
          q: text || undefined,
          exposed,
          platform: platformFilter || undefined,
        }),
      )
    },
    [],
  )

  const loadLibraryView = useCallback(
    async (text: string, loaded: boolean, platformFilter: string) => {
      setLibraries(
        await getLibraries({
          q: text || undefined,
          loaded: loaded ? 'true' : undefined,
          platform: platformFilter || undefined,
        }),
      )
    },
    [],
  )

  const refreshActive = useCallback(async () => {
    if (mode === 'by-host') {
      if (hostId) await loadHostView(hostId)
      return
    }
    if (mode === 'by-software') {
      await loadGroupView(query.trim(), exposedOnly, platform)
      return
    }
    await loadLibraryView(query.trim(), loadedOnly, platform)
  }, [
    hostId,
    loadGroupView,
    loadHostView,
    loadLibraryView,
    mode,
    platform,
    query,
    exposedOnly,
    loadedOnly,
  ])

  const refresh = useCallback(async () => {
    setLoading(true)
    const failures: string[] = []
    try {
      await loadHosts()
    } catch (err) {
      failures.push(`主机：${errorText(err)}`)
    }
    try {
      await refreshActive()
    } catch (err) {
      failures.push(`${mode === 'by-library' ? '动态库' : '软件'}：${errorText(err)}`)
    }
    setError(failures.length > 0 ? failures.join('；') : null)
    setLoading(false)
  }, [loadHosts, refreshActive])

  // 首屏只拉主机；选中主机后再拉它的软件 —— 不要在每次输入/筛选变化时都重拉主机。
  useEffect(() => {
    setLoading(true)
    void loadHosts()
      .catch((err) => setError(errorText(err)))
      .finally(() => setLoading(false))
  }, [loadHosts])

  useEffect(() => {
    if (mode !== 'by-host' || !hostId) return
    void loadHostView(hostId).catch((err) => setError(errorText(err)))
  }, [hostId, loadHostView, mode])

  // 搜索框输入较快：250ms 内没有新输入才打接口。
  useEffect(() => {
    if (mode !== 'by-software') return
    const timer = window.setTimeout(() => {
      void loadGroupView(query.trim(), exposedOnly, platform).catch((err) =>
        setError(errorText(err)),
      )
    }, 250)
    return () => window.clearTimeout(timer)
  }, [exposedOnly, loadGroupView, mode, platform, query])

  useEffect(() => {
    if (mode !== 'by-library') return
    const timer = window.setTimeout(() => {
      void loadLibraryView(query.trim(), loadedOnly, platform).catch((err) =>
        setError(errorText(err)),
      )
    }, 250)
    return () => window.clearTimeout(timer)
  }, [loadedOnly, loadLibraryView, mode, platform, query])

  // 自动刷新只刷“当前视图”，不重拉主机。
  useEffect(() => {
    const timer = window.setInterval(() => {
      void refreshActive().catch((err) => setError(errorText(err)))
    }, REFRESH_MS)
    return () => window.clearInterval(timer)
  }, [refreshActive])

  // 换筛选条件后旧的“某个软件的机器列表”不再对应当前结果，直接收起（并作废在途请求）。
  useEffect(() => {
    groupRequest.current += 1
    setSelectedKey(null)
    setSelectedHosts(null)
  }, [mode, platform, query, exposedOnly])

  useEffect(() => {
    libraryRequest.current += 1
    setSelectedLibraryKey(null)
    setSelectedLibraryHosts(null)
  }, [mode, platform, query, loadedOnly])

  // 平台筛选把当前选中的主机筛掉了：换成该平台下的第一台（没有就清空）。
  useEffect(() => {
    if (mode !== 'by-host') return
    setHostId((current) => {
      if (current && platformHosts.some((host) => host.id === current)) return current
      return platformHosts[0]?.id ?? ''
    })
  }, [mode, platformHosts])

  const openGroup = useCallback(
    async (key: string) => {
      const requestId = groupRequest.current + 1
      groupRequest.current = requestId
      setSelectedKey(key)
      setSelectedHosts(null)
      try {
        const hosts = await getSoftwareHosts(key, platform || undefined)
        if (requestId === groupRequest.current) setSelectedHosts(hosts)
      } catch (err) {
        if (requestId === groupRequest.current) setError(errorText(err))
      }
    },
    [platform],
  )

  const openLibrary = useCallback(
    async (key: string) => {
      const requestId = libraryRequest.current + 1
      libraryRequest.current = requestId
      setSelectedLibraryKey(key)
      setSelectedLibraryHosts(null)
      try {
        const hosts = await getLibraryHosts(key, platform || undefined)
        if (requestId === libraryRequest.current) setSelectedLibraryHosts(hosts)
      } catch (err) {
        if (requestId === libraryRequest.current) setError(errorText(err))
      }
    },
    [platform],
  )

  // 从云图 / 列表点开一个软件后，把机器列表滚进视野（导航入口不必再手动找）。
  useEffect(() => {
    if (!selectedKey) return
    selectedGroupRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  }, [selectedKey])

  useEffect(() => {
    if (!selectedLibraryKey) return
    selectedLibraryRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  }, [selectedLibraryKey])

  const summary =
    mode === 'by-host'
      ? hostSoftware === null
        ? loading
          ? '正在读取…'
          : '尚未读取'
        : `${hostSoftware.length} 个软件实例`
      : mode === 'by-software'
        ? groups === null
          ? loading
            ? '正在读取…'
            : '尚未读取'
          : `${groups.software.length < groups.total ? `${groups.software.length} / ${groups.total}` : `${groups.total}`} 个软件 · ${
              query.trim() || exposedOnly ? '已筛选 · ' : ''
            }按机器数排序`
        : libraries === null
          ? loading
            ? '正在读取…'
            : '尚未读取'
          : `${libraries.libraries.length < libraries.total ? `${libraries.libraries.length} / ${libraries.total}` : `${libraries.total}`} 个动态库 · ${
              query.trim() || loadedOnly ? '已筛选 · ' : ''
            }按机器数排序`

  return (
    <PageShell
      title="软件资产"
      summary={
        <>
          这台机器上值得管的软件，以及每个软件在哪些机器上运行；安全相关的共享库见「动态库」页签。
          <span className="muted">
            {' '}
            软件只算此刻在跑的；列表里没有某一项，不等于机器上没装。
          </span>
        </>
      }
      actions={
        <>
          <button
            type="button"
            className="button button--ghost button--sm"
            onClick={copyPageData}
            disabled={!hasPageData}
            title={
              hasPageData
                ? '复制当前页面已加载的软件资产数据 JSON，便于 AI 分析'
                : '数据加载完成后可复制 JSON'
            }
          >
            {copyState === 'ok' ? '已复制 JSON' : '复制数据 JSON'}
          </button>
          <button
            type="button"
            className="button button--ghost button--sm"
            onClick={() => void refresh()}
            disabled={loading}
          >
            {loading ? '同步中…' : '刷新'}
          </button>
        </>
      }
    >
      {error ? <ErrorBanner>{error}</ErrorBanner> : null}

      <Block wide>
        <div className="stack">
          <div className="tabs" role="tablist" aria-label="软件资产视图">
            {MODES.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={mode === item.id}
                className={`tabs__item${mode === item.id ? ' tabs__item--active' : ''}`}
                onClick={() => setMode(item.id)}
              >
                <span className="tabs__label">{item.label}</span>
                <span className="tabs__hint">{item.hint}</span>
              </button>
            ))}
          </div>

          <div className="chips" role="group" aria-label="按平台筛选">
            <span className="field__label">平台</span>
            {PLATFORM_FILTERS.map((item) => (
              <button
                key={item.id || 'all'}
                type="button"
                className={`chip${platform === item.id ? ' chip--active' : ''}`}
                aria-pressed={platform === item.id}
                onClick={() => setPlatform(item.id)}
              >
                {item.label}
              </button>
            ))}
          </div>

          {mode === 'by-host' ? (
            <Card title="按主机看" subtitle={summary}>
              {hosts === null ? (
                <p className="muted">{loading ? '正在读取…' : '尚未读取'}</p>
              ) : platformHosts.length === 0 ? (
                <Empty
                  title={platform ? `「${platformLabel(platform)}」平台下还没有主机` : '还没有主机'}
                  hint={
                    platform
                      ? '这是平台筛选的结果：切到「全部平台」看所有主机。主机平台由 agentd 上报的 os.type 得出，未上报时不计入任何平台。'
                      : '主机由端侧发现（DSNAP）写入 atlas。机器连上并上报后，这里才会出现；读取失败会单独显示红色错误条，这条空态只表示查询成功、结果为空。'
                  }
                />
              ) : (
                <>
                  <div className="filter-bar filter-bar--host">
                    <label className="filter-field">
                      <span className="field__label">主机</span>
                      <select
                        value={hostId}
                        onChange={(event) => setHostId(event.target.value)}
                      >
                        {platformHosts.map((host) => (
                          <option key={host.id} value={host.id}>
                            {host.hostName} · {platformLabel(host.platform)}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>

                  {!hostId ? (
                    <Empty title="选择一台主机" hint="选中后显示这台机器上值得管的软件。" />
                  ) : hostSoftware === null ? (
                    <p className="muted">{loading ? '正在读取…' : '尚未读取'}</p>
                  ) : hostSoftware.length === 0 ? (
                    selectedHost?.lastInventoryAt ? (
                      <Empty
                        title="这台主机有观测，但没有值得管的软件"
                        hint="这不是读取失败：只有「对外监听」或「属于治理类别」的软件才进这份清单。只走云 API 采集、没装 agent 的机器本来就不会有软件清单。读取失败会单独显示红色错误条。"
                      />
                    ) : (
                      <Empty
                        title="这台主机还没有库存观测"
                        hint="云侧 / 端侧都还没上报过 inventory。agent 连上并上报后这里才有软件数据；读取失败会单独显示红色错误条。"
                      />
                    )
                  ) : (
                    <div className="table-wrap">
                      <table className="table">
                        <thead>
                          <tr>
                            <th>部署位</th>
                            <th>包</th>
                            <th>版本</th>
                            <th>角色</th>
                            <th>为什么在名单里</th>
                            <th>状态</th>
                            <th>最近观测</th>
                          </tr>
                        </thead>
                        <tbody>
                          {hostSoftware.map((item) => (
                            <tr key={item.instanceId}>
                              <td>
                                <Anchor kind={item.anchorKind} value={item.anchorValue} />
                              </td>
                              <td>{item.packageName ?? '未知'}</td>
                              <td>{versionText(item.version)}</td>
                              <td>{labelList(item.role, ROLE_LABELS)}</td>
                              <td>{labelList(item.reason, REASON_LABELS)}</td>
                              <td>
                                <StatusBadge status={item.status} />
                              </td>
                              <td>{formatRelativeTime(item.lastSeenAt)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </>
              )}
            </Card>
          ) : mode === 'by-software' ? (
            <Card
              title={selectedKey ? `运行 ${selectedKey} 的机器` : '按软件看'}
              subtitle={selectedKey ? summaryForKey(selectedHosts) : summary}
            >
              <div className="filter-bar filter-bar--software">
                <div className="filter-field">
                  <label className="field__label" htmlFor="software-search">
                    搜索
                  </label>
                  <span className="search-input">
                    <input
                      id="software-search"
                      value={query}
                      onChange={(event) => setQuery(event.target.value)}
                      placeholder="包名 / 产品 id"
                      autoComplete="off"
                      spellCheck={false}
                    />
                    {query ? (
                      <button
                        type="button"
                        className="search-input__clear"
                        onClick={() => setQuery('')}
                        aria-label="清空搜索"
                        title="清空搜索"
                      >
                        ×
                      </button>
                    ) : null}
                  </span>
                </div>
                <div className="filter-field">
                  <span className="field__label">范围</span>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={exposedOnly}
                      onChange={(event) => setExposedOnly(event.target.checked)}
                    />
                    <span>只看对外服务</span>
                  </label>
                </div>
                {query.trim() || exposedOnly ? (
                  <div className="filter-field">
                    <span className="field__label">操作</span>
                    <button
                      type="button"
                      className="button button--ghost"
                      onClick={() => {
                        setQuery('')
                        setExposedOnly(false)
                      }}
                    >
                      重置筛选
                    </button>
                  </div>
                ) : null}
              </div>

              {groups === null ? (
                <p className="muted">{loading ? '正在读取…' : '尚未读取'}</p>
              ) : selectedKey ? (
                <div ref={selectedGroupRef}>
                  <div style={{ marginBottom: 12 }}>
                    <button
                      type="button"
                      className="button button--ghost button--sm"
                      onClick={() => {
                        groupRequest.current += 1
                        setSelectedKey(null)
                        setSelectedHosts(null)
                      }}
                    >
                      ← 返回软件列表
                    </button>
                  </div>
                  {selectedHosts?.truncated ? (
                    <InfoBanner tone="warn">
                      数据量超过扫描上限，下面可能不是全部机器。
                    </InfoBanner>
                  ) : null}
                  {selectedHosts === null ? (
                    <p className="muted">正在读取…</p>
                  ) : selectedHosts.hosts.length === 0 ? (
                    <Empty
                      title="没有机器在运行它了"
                      hint="可能是刚升级/重启，下一轮上报后会自动刷新。"
                    />
                  ) : (
                    <div className="table-wrap">
                      <table className="table">
                        <thead>
                          <tr>
                            <th>主机</th>
                            <th>平台</th>
                            <th>部署位</th>
                            <th>版本</th>
                            <th>角色</th>
                            <th>为什么在名单里</th>
                            <th>状态</th>
                            <th>最近观测</th>
                          </tr>
                        </thead>
                        <tbody>
                          {selectedHosts.hosts.map((item) => (
                            <tr key={`${item.hostId}:${item.anchorKind}:${item.anchorValue}`}>
                              <td>{item.hostName}</td>
                              <td>
                                <PlatformBadge platform={item.platform} />
                              </td>
                              <td>
                                <Anchor kind={item.anchorKind} value={item.anchorValue} />
                              </td>
                              <td>{versionText(item.version)}</td>
                              <td>{labelList(item.role, ROLE_LABELS)}</td>
                              <td>{labelList(item.reason, REASON_LABELS)}</td>
                              <td>
                                <StatusBadge status={item.status} />
                              </td>
                              <td>{formatRelativeTime(item.lastSeenAt)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              ) : (
                <>
                  {groups.truncated ? (
                    <InfoBanner tone="warn">
                      数据量超过扫描上限，本次结果可能不完整（只统计了前一批现役实例）。
                    </InfoBanner>
                  ) : null}
                  {!query.trim() && groups.unnamedHostCount > 0 ? (
                    <InfoBanner tone="warn">
                      还有 {groups.unnamedHostCount} 台机器有软件，但认不出包名（既不进下面的列表，也不猜）。
                    </InfoBanner>
                  ) : null}

                  {groups.software.length === 0 ? (
                    <Empty
                      title={
                        query.trim()
                          ? `没有匹配「${query.trim()}」的软件`
                          : exposedOnly
                            ? '没有「对外服务」的软件'
                            : '还没有软件进清单'
                      }
                      hint={
                        query.trim()
                          ? '这是搜索无命中，不是没数据；清空搜索即可看全部。'
                          : exposedOnly
                            ? '这是「只看对外服务」筛出来的结果，取消勾选即可看全部。'
                            : '两种可能：agent 还没上报软件清单，或上报了但没有「对外监听 / 属于治理类别」的软件。读取失败会单独显示红色错误条；这条空态只表示查询成功、结果为空。'
                      }
                    />
                  ) : (
                    <>
                      {cloud.items.length > 0 ? (
                        <div
                          className="software-cloud"
                          role="group"
                          aria-label="软件云图"
                        >
                          <div className="software-cloud__head">
                            <span className="software-cloud__title">软件云图</span>
                            <span className="software-cloud__hint">
                              字号随机器数放大 · 金色 = 有对外服务 · 点击查看运行机器
                              {cloud.hiddenCount > 0
                                ? ` · 显示前 ${cloud.items.length} 个（其余 ${cloud.hiddenCount} 个见下方列表）`
                                : ''}
                            </span>
                          </div>
                          <div className="software-cloud__stage">
                            {cloud.items.map((item) => (
                              <button
                                key={item.key}
                                type="button"
                                className={`software-cloud__item software-cloud__item--s${item.size}${
                                  item.exposed ? ' software-cloud__item--exposed' : ''
                                }${
                                  selectedKey === item.key
                                    ? ' software-cloud__item--selected'
                                    : ''
                                }`}
                                title={`${item.label} · ${item.hostCount} 台机器${
                                  item.exposedHostCount > 0
                                    ? ` · 对外 ${item.exposedHostCount} 台`
                                    : ''
                                } · ${item.versionCount} 个版本`}
                                aria-label={`${item.label}，${item.hostCount} 台机器${
                                  item.exposedHostCount > 0
                                    ? `，对外 ${item.exposedHostCount} 台`
                                    : ''
                                }，${item.versionCount} 个版本`}
                                aria-pressed={selectedKey === item.key}
                                onClick={() => void openGroup(item.key)}
                              >
                                <span className="software-cloud__label">{item.label}</span>
                                <span className="software-cloud__count">{item.hostCount}</span>
                              </button>
                            ))}
                          </div>
                        </div>
                      ) : null}
                      <div className="table-wrap">
                        <table className="table">
                          <thead>
                            <tr>
                              <th>软件</th>
                              <th>平台</th>
                              <th>版本分布</th>
                              <th className="table__num">机器数</th>
                              <th className="table__num">对外</th>
                              <th>最近观测</th>
                              <th />
                            </tr>
                          </thead>
                          <tbody>
                            {groups.software.map((item) => (
                              <tr
                                key={item.key}
                                className={
                                  selectedKey === item.key ? 'table__row--selected' : undefined
                                }
                              >
                                <td>
                                  <Mono>{item.packageName ?? item.key}</Mono>
                                  {item.productId && item.productId !== item.key ? (
                                    <span className="muted"> {item.productId}</span>
                                  ) : null}
                                </td>
                                <td>
                                  <PlatformBadges platforms={item.platforms} />
                                </td>
                                <td>
                                  {item.versions.length === 0 ? (
                                    <span className="muted">—</span>
                                  ) : (
                                    <span
                                      className="chips chips--bounded"
                                      title={item.versions
                                        .map(
                                          (entry) =>
                                            `${versionText(entry.version)} × ${entry.hostCount}`,
                                        )
                                        .join(' · ')}
                                    >
                                      {item.versions.slice(0, 3).map((entry, index) => (
                                        <span
                                          className="chip"
                                          key={`${entry.version ?? 'none'}-${index}`}
                                        >
                                          {versionText(entry.version)} ×{' '}
                                          <strong>{entry.hostCount}</strong>
                                        </span>
                                      ))}
                                      {item.versions.length > 3 ? (
                                        <span className="chip">+{item.versions.length - 3}</span>
                                      ) : null}
                                    </span>
                                  )}
                                </td>
                                <td className="table__num">{item.hostCount}</td>
                                <td className="table__num">
                                  {item.exposedHostCount > 0 ? (
                                    <Badge tone="amber">{item.exposedHostCount} 台</Badge>
                                  ) : (
                                    <span className="muted">—</span>
                                  )}
                                </td>
                                <td>{formatRelativeTime(item.lastSeenAt)}</td>
                                <td>
                                  <button
                                    type="button"
                                    className="button button--ghost button--sm"
                                    onClick={() => void openGroup(item.key)}
                                  >
                                    查看机器
                                  </button>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </>
                  )}
                </>
              )}

            </Card>
          ) : (
            <Card
              title={selectedLibraryKey ? `持有 ${selectedLibraryKey} 的机器` : '动态库'}
              subtitle={selectedLibraryKey ? summaryForLibraryHosts(selectedLibraryHosts) : summary}
            >
              <div className="filter-bar filter-bar--software">
                <div className="filter-field">
                  <label className="field__label" htmlFor="library-search">
                    搜索
                  </label>
                  <span className="search-input">
                    <input
                      id="library-search"
                      value={query}
                      onChange={(event) => setQuery(event.target.value)}
                      placeholder="库名 / 包名 / 路径 / 版本"
                      autoComplete="off"
                      spellCheck={false}
                    />
                    {query ? (
                      <button
                        type="button"
                        className="search-input__clear"
                        onClick={() => setQuery('')}
                        aria-label="清空搜索"
                        title="清空搜索"
                      >
                        ×
                      </button>
                    ) : null}
                  </span>
                </div>
                <div className="filter-field">
                  <span className="field__label">范围</span>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={loadedOnly}
                      onChange={(event) => setLoadedOnly(event.target.checked)}
                    />
                    <span>只看已加载</span>
                  </label>
                </div>
                {query.trim() || loadedOnly ? (
                  <div className="filter-field">
                    <span className="field__label">操作</span>
                    <button
                      type="button"
                      className="button button--ghost"
                      onClick={() => {
                        setQuery('')
                        setLoadedOnly(false)
                      }}
                    >
                      重置筛选
                    </button>
                  </div>
                ) : null}
              </div>

              {libraries === null ? (
                <p className="muted">{loading ? '正在读取…' : '尚未读取'}</p>
              ) : selectedLibraryKey ? (
                <div ref={selectedLibraryRef}>
                  <div style={{ marginBottom: 12 }}>
                    <button
                      type="button"
                      className="button button--ghost button--sm"
                      onClick={() => {
                        libraryRequest.current += 1
                        setSelectedLibraryKey(null)
                        setSelectedLibraryHosts(null)
                      }}
                    >
                      ← 返回动态库列表
                    </button>
                  </div>
                  {selectedLibraryHosts?.truncated ? (
                    <InfoBanner tone="warn">
                      数据量超过扫描上限，下面可能不是全部机器。
                    </InfoBanner>
                  ) : null}
                  {selectedLibraryHosts === null ? (
                    <p className="muted">正在读取…</p>
                  ) : selectedLibraryHosts.hosts.length === 0 ? (
                    <Empty
                      title="没有机器持有它了"
                      hint="可能是刚升级/重启，下一轮上报后会自动刷新。"
                    />
                  ) : (
                    <div className="table-wrap">
                      <table className="table">
                        <thead>
                          <tr>
                            <th>主机</th>
                            <th>平台</th>
                            <th>路径</th>
                            <th>版本</th>
                            <th>包</th>
                            <th>加载状态</th>
                            <th>加载进程</th>
                            <th>最近观测</th>
                          </tr>
                        </thead>
                        <tbody>
                          {selectedLibraryHosts.hosts.map((item) => (
                            <tr key={`${item.hostId}:${item.libraryId}`}>
                              <td>{item.hostName}</td>
                              <td>
                                <PlatformBadge platform={item.platform} />
                              </td>
                              <td>
                                <Mono>{item.realPath || item.path}</Mono>
                              </td>
                              <td>{libraryVersionText(item.version)}</td>
                              <td>{item.packageName ?? <span className="muted">—</span>}</td>
                              <td>
                                <LibraryLoadedBadge loaded={item.loaded} />
                              </td>
                              <td>
                                {item.loadedProcessCount != null ||
                                item.loadedBy.length > 0 ? (
                                  <span title={item.loadedBy.join(', ')}>
                                    {item.loadedProcessCount ?? item.loadedBy.length} 个进程
                                    {item.loadedBy.length > 0 ? (
                                      <span className="muted">
                                        {' '}
                                        · {item.loadedBy.slice(0, 3).join('、')}
                                        {item.loadedBy.length > 3 ? '…' : ''}
                                      </span>
                                    ) : null}
                                  </span>
                                ) : (
                                  <span className="muted">—</span>
                                )}
                              </td>
                              <td>{formatRelativeTime(item.lastSeenAt)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              ) : (
                <>
                  {libraries.truncated ? (
                    <InfoBanner tone="warn">
                      数据量超过扫描上限，本次结果可能不完整（只统计了前一批现役实例）。
                    </InfoBanner>
                  ) : null}

                  {libraries.libraries.length === 0 ? (
                    <Empty
                      title={
                        query.trim()
                          ? `没有匹配「${query.trim()}」的动态库`
                          : loadedOnly
                            ? '没有已加载的动态库'
                            : '还没有动态库进清单'
                      }
                      hint={
                        query.trim()
                          ? '这是搜索无命中，不是没数据；清空搜索即可看全部。'
                          : loadedOnly
                            ? '这是「只看已加载」筛出来的结果，取消勾选即可看全部。'
                            : 'Linux 主机需要升级到 agentd 0.77.0 及以上并完成一次 package 面采集；未上报共享库时这里为空。读取失败会单独显示红色错误条；这条空态只表示查询成功、结果为空。'
                      }
                    />
                  ) : (
                    <>
                      {libraryCloud.items.length > 0 ? (
                        <div
                          className="software-cloud"
                          role="group"
                          aria-label="动态库云图"
                        >
                          <div className="software-cloud__head">
                            <span className="software-cloud__title">动态库云图</span>
                            <span className="software-cloud__hint">
                              字号随机器数放大 · 绿色 = 有机器已加载 · 点击查看持有机器
                              {libraryCloud.hiddenCount > 0
                                ? ` · 显示前 ${libraryCloud.items.length} 个（其余 ${libraryCloud.hiddenCount} 个见下方列表）`
                                : ''}
                            </span>
                          </div>
                          <div className="software-cloud__stage">
                            {libraryCloud.items.map((item) => (
                              <button
                                key={item.key}
                                type="button"
                                className={`software-cloud__item software-cloud__item--s${item.size}${
                                  item.loaded ? ' software-cloud__item--loaded' : ''
                                }${
                                  selectedLibraryKey === item.key
                                    ? ' software-cloud__item--selected'
                                    : ''
                                }`}
                                title={`${item.label} · ${item.hostCount} 台机器${
                                  item.loadedHostCount > 0
                                    ? ` · 已加载 ${item.loadedHostCount} 台`
                                    : ''
                                }${
                                  item.packageName && item.packageName !== item.label
                                    ? ` · ${item.packageName}`
                                    : ''
                                } · ${item.versionCount} 个版本`}
                                aria-label={`${item.label}，${item.hostCount} 台机器${
                                  item.loadedHostCount > 0
                                    ? `，已加载 ${item.loadedHostCount} 台`
                                    : ''
                                }，${item.versionCount} 个版本`}
                                aria-pressed={selectedLibraryKey === item.key}
                                onClick={() => void openLibrary(item.key)}
                              >
                                <span className="software-cloud__label">{item.label}</span>
                                <span className="software-cloud__count">{item.hostCount}</span>
                              </button>
                            ))}
                          </div>
                        </div>
                      ) : null}
                      <div className="table-wrap">
                        <table className="table">
                          <thead>
                            <tr>
                              <th>动态库</th>
                              <th>平台</th>
                              <th>分类</th>
                              <th>版本分布</th>
                              <th className="table__num">机器数</th>
                              <th className="table__num">已加载</th>
                              <th>最近观测</th>
                              <th />
                            </tr>
                        </thead>
                        <tbody>
                          {libraries.libraries.map((item) => {
                            const categories = libraryCategoryLabels(item.categories)
                            return (
                              <tr
                                key={item.key}
                                className={
                                  selectedLibraryKey === item.key
                                    ? 'table__row--selected'
                                    : undefined
                                }
                              >
                                <td>
                                  <Mono>{item.name}</Mono>
                                  {item.packageName && item.packageName !== item.name ? (
                                    <span className="muted"> {item.packageName}</span>
                                  ) : null}
                                </td>
                                <td>
                                  <PlatformBadges platforms={item.platforms} />
                                </td>
                                <td>
                                  {categories.length === 0 ? (
                                    <span className="muted">—</span>
                                  ) : (
                                    <span
                                      className="chips chips--bounded"
                                      title={categories.join(' · ')}
                                    >
                                      {categories.slice(0, 3).map((label, index) => (
                                        <span className="chip" key={`${label}-${index}`}>
                                          {label}
                                        </span>
                                      ))}
                                      {categories.length > 3 ? (
                                        <span className="chip">+{categories.length - 3}</span>
                                      ) : null}
                                    </span>
                                  )}
                                </td>
                                <td>
                                  {item.versions.length === 0 ? (
                                    <span className="muted">—</span>
                                  ) : (
                                    <span
                                      className="chips chips--bounded"
                                      title={item.versions
                                        .map(
                                          (entry) =>
                                            `${libraryVersionText(entry.version)} × ${entry.hostCount}`,
                                        )
                                        .join(' · ')}
                                    >
                                      {item.versions.slice(0, 3).map((entry, index) => (
                                        <span
                                          className="chip"
                                          key={`${entry.version}-${index}`}
                                        >
                                          {libraryVersionText(entry.version)} ×{' '}
                                          <strong>{entry.hostCount}</strong>
                                        </span>
                                      ))}
                                      {item.versions.length > 3 ? (
                                        <span className="chip">+{item.versions.length - 3}</span>
                                      ) : null}
                                    </span>
                                  )}
                                </td>
                                <td className="table__num">{item.hostCount}</td>
                                <td className="table__num">
                                  {item.loadedHostCount > 0 ? (
                                    <Badge tone="green">{item.loadedHostCount} 台</Badge>
                                  ) : (
                                    <span className="muted">—</span>
                                  )}
                                </td>
                                <td>{formatRelativeTime(item.lastSeenAt)}</td>
                                <td>
                                  <button
                                    type="button"
                                    className="button button--ghost button--sm"
                                    onClick={() => void openLibrary(item.key)}
                                  >
                                    查看机器
                                  </button>
                                </td>
                              </tr>
                            )
                          })}
                        </tbody>
                        </table>
                      </div>
                      </>
                    )}
                </>
              )}
            </Card>
          )}
        </div>
      </Block>
      <CopyToast state={copyState} label={copyLabel} />
    </PageShell>
  )
}

function summaryForKey(page: SoftwareHostPage | null): string {
  if (page === null) return '正在读取…'
  if (page.hosts.length === 0) return '没有机器在运行它'
  if (page.total > page.hosts.length) {
    return `共 ${page.total} 个部署位（已显示 ${page.hosts.length}）`
  }
  const machineCount = new Set(page.hosts.map((host) => host.hostId)).size
  return `${machineCount} 台机器 · ${page.hosts.length} 个部署位`
}

function summaryForLibraryHosts(page: LibraryHostPage | null): string {
  if (page === null) return '正在读取…'
  if (page.hosts.length === 0) return '没有机器持有它'
  if (page.total > page.hosts.length) {
    return `共 ${page.total} 条记录（已显示 ${page.hosts.length}）`
  }
  const machineCount = new Set(page.hosts.map((host) => host.hostId)).size
  return `${machineCount} 台机器 · ${page.hosts.length} 条记录`
}
