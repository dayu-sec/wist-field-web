// 令牌一个客户都看不到：这是**授权**问题，不是“这个站点只有单客户”。
//
// BFF 对 `/api/session` 回 403 `credential_tenant_scope_empty`：凭据里声明了
// `resources.tenants`，但与本站点服务的客户集合一个都不相交。
//
// 为什么必须单独拦一层：这种情况 `tenants` 是空数组，而空数组平时的含义是
// “单客户站点、不用选客户”。按那个含义跑，页面会正常打开、然后每个请求都 403 ——
// 看起来像页面坏了，实际是这张令牌在本部署上什么都没授权。

interface Props {
  /** BFF 给的原文（说明怎么修），排障时直接照着看。 */
  detail?: string | null
  /** 换令牌：回到令牌入口。 */
  onSignOut: () => void
}

export function ScopeEmptyGate({ detail, onSignOut }: Props) {
  return (
    <div className="gate">
      <div className="gate__card card">
        <div>
          <h1 className="card__title">这张令牌没有可看的客户</h1>
          <p className="card__subtitle">
            令牌声明的客户范围（<code>resources.tenants</code>）与这块数据场服务的客户一个都不相交，
            所有数据都会返回 403。请联系签发人重发一张包含本站点客户的令牌，或检查本站点的客户配置。
          </p>
        </div>
        {detail ? (
          <p className="gate__error" role="alert">
            {detail}
          </p>
        ) : null}
        <button type="button" className="gate__link" onClick={onSignOut}>
          换一张令牌
        </button>
      </div>
    </div>
  )
}
