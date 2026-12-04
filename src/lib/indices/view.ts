/**
 * 总览页（收件箱）的纯展示口径。
 *
 * 这里只做「按已有判定排序 / 取最近一条水位」这类翻译，**不重新判定触发**：
 * 是否触发一律读 `OverviewRow.waterTriggered`（stats.ts 的 waterTriggered），
 * 证据级别读 `triggerGrade`（registry 的标定结果）。页面与左栏、浮窗、通知
 * 共用同一套判定，避免出现第二套「值得关注」。
 */
import { actionOf, type ActionKey } from './registry'
import type { EvidenceGrade } from './registry'
import type { OverviewRow } from './types'

/**
 * 左栏状态点：**只编码「是否触到水位」**两种状态。
 *
 * 曾经是三色（钢蓝 = 站得住、琥珀 = 薄弱、灰 = 未触发）。三色编码要一行图例才能懂，
 * 而图例本身就是又一个要读的元素；证据级别在收件箱与详情页已经写了两次，
 * 左栏只负责导航。
 */
export type RailStatus = 'hit' | 'quiet'

/** 触发证据的排序：站得住的在前，薄弱的随后。 */
function gradeRank(grade: EvidenceGrade | null): number {
  if (grade === 'robust' || grade === 'eraOnly') return 0
  if (grade === 'fragile') return 1
  return 2
}

/** 左栏 / 收件箱共用的状态点：只看阈值口径，不看分位。 */
export function railStatus(row: OverviewRow): RailStatus {
  return row.waterTriggered ? 'hit' : 'quiet'
}

/** 触发的是哪一侧水位（用于文案「已跌破 / 已涨破」）。 */
export function triggerSideOfKey(key: ActionKey): 'down' | 'up' {
  return key === 'up60' || key === 'up200' ? 'up' : 'down'
}

/** 这条水位的实际阈值（来自 registry，客户端可安全读取）。 */
export function levelOf(row: OverviewRow, key: ActionKey): number | null {
  return actionOf(row.id)[key]
}

/**
 * 收件箱：已触发的在前（按证据级别、再按偏离深度），
 * 未触发的按「离最近一条下跌侧水位」的距离升序；没有水位的排最后。
 */
export function inboxRows(rows: readonly OverviewRow[]): {
  hit: OverviewRow[]
  near: OverviewRow[]
} {
  const hit = rows
    .filter((r) => r.waterTriggered)
    .sort(
      (a, b) =>
        gradeRank(a.triggerGrade) - gradeRank(b.triggerGrade) || hitDepth(a) - hitDepth(b),
    )
  const near = rows
    .filter((r) => !r.waterTriggered)
    .sort((a, b) => gapOrInfinity(a) - gapOrInfinity(b))
  return { hit, near }
}

/**
 * 触发行的「偏离深度」排序键：越深越靠前（升序排）。
 *
 * 下跌侧越负越深；上涨侧越正越深，所以要翻号。旧实现直接用 `dev200` 升序，
 * 于是上涨触发永远排在同级下跌触发之后——一个 robust 的 +15% 会排在一个
 * -6% 后面，理由是「dev200 更负」，与「更深」的正负号恰相反。
 */
function hitDepth(row: OverviewRow): number {
  const key = row.triggerLevel
  if (!key) return 0
  const dev = key === 'dev60' || key === 'up60' ? row.dev60 : row.dev200
  return key === 'up60' || key === 'up200' ? -dev : dev
}

/** 左栏顺序 = 收件箱顺序，让「今天」与列表讲同一个故事。 */
export function railRows(rows: readonly OverviewRow[]): OverviewRow[] {
  const { hit, near } = inboxRows(rows)
  return [...hit, ...near]
}

/**
 * 左栏该显示哪一条偏离度：与「触发 / 距离」说的是同一条，避免
 * 数字是 200 日、旁边却写「距 60 日水位」的错位。
 */
export function displayedDev(row: OverviewRow): { value: number; key: 'dev60' | 'dev200' } {
  const trigger = row.triggerLevel
  if (trigger) {
    const key = trigger === 'dev60' || trigger === 'up60' ? 'dev60' : 'dev200'
    return { value: key === 'dev60' ? row.dev60 : row.dev200, key }
  }
  const near = nearestWater(row)
  if (near) return { value: near.key === 'dev60' ? row.dev60 : row.dev200, key: near.key }
  return { value: row.dev200, key: 'dev200' }
}

export interface NearestWater {
  key: 'dev60' | 'dev200'
  /** 该水位的偏离度阈值（%） */
  level: number
  /**
   * 到该水位还需下跌多少（**价格 %**，恒为正）。
   *
   * 2026-12 从「偏离度差（pp）」换成价格口径：同一个距离在详情页写「还需跌 4.5%」、
   * 在收件箱写「4.64pp」，两个数字都对但读者会以为有一个是错的；而且 `pp` 在本站
   * 还用于「超额 / 胜率差」，一词两义。价格口径与详情页逐字一致，比 pp 更适合直接比较。
   */
  gapPct: number
}

/**
 * 未触发时离得最近的那条**下跌侧**水位。
 *
 * 只有 `to60` / `to200` 是可用的：它们是「还需跌多少」的价格口径；
 * 上涨侧水位不在 OverviewRow 里，所以这里不假装知道。
 */
export function nearestWater(row: OverviewRow): NearestWater | null {
  const candidates: { key: 'dev60' | 'dev200'; to: number; dev: number }[] = []
  if (row.to60 !== null) candidates.push({ key: 'dev60', to: row.to60, dev: row.dev60 })
  if (row.to200 !== null) candidates.push({ key: 'dev200', to: row.to200, dev: row.dev200 })
  if (candidates.length === 0) return null

  const best = candidates.reduce((a, b) => (Math.abs(a.to) <= Math.abs(b.to) ? a : b))
  // 水位取 registry 的标定值，不从 round2 后的价格距离反推 ——
  // 反推会让 -10 变成 -9.95，页面上就成了「-10.0%」。
  const actionLevel = actionOf(row.id)[best.key]
  // 价格变动 → 偏离度变动：Δdev = 100 × ln(1 + Δprice/100)
  const dDev = 100 * Math.log(1 + best.to / 100)
  return {
    key: best.key,
    level: actionLevel ?? round2(best.dev + dDev),
    gapPct: round2(Math.abs(best.to)),
  }
}

function gapOrInfinity(row: OverviewRow): number {
  const near = nearestWater(row)
  return near === null ? Number.POSITIVE_INFINITY : near.gapPct
}

/** 水位阈值按整数显示（-8 而不是 -8.0），极端小数值保留一位。 */
export function fmtLevel(v: number): string {
  const r = Math.round(v * 100) / 100
  return Number.isInteger(r) ? String(r) : r.toFixed(1)
}

function round2(v: number): number {
  return Math.round(v * 100) / 100
}
