/**
 * 「同租户内生效实体名称唯一」的前端预检。
 *
 * 后端有表达式部分唯一索引兜底（0027 业务单元 / 0028 安全访问系统）；这里只是
 * 在点提交前给出即时提示，省一次必然失败的请求，所以判定规则必须与后端一致：
 * - 只比**生效中**的实体：退役单元保留原名作为历史记录，不占名字；
 * - 归一方式是 trim + 小写，空白 / 大小写差异不算新名字；
 * - 编辑时传 `excludeId`，否则会把自己当成占位者。
 */
export function activeNameTaken<T extends { id: string; name: string; state: string }>(
  units: T[],
  name: string,
  excludeId?: string,
): boolean {
  const key = name.trim().toLowerCase()
  return units.some(
    (unit) =>
      unit.id !== excludeId &&
      unit.state === 'active' &&
      unit.name.trim().toLowerCase() === key,
  )
}
