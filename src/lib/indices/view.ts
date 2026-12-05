/**
 * 总览页（收件箱）的纯展示口径。
 *
 * 这里只做「按已有判定排序 / 取最近一条水位」这类翻译，**不重新判定触发**：
 * 是否触发一律读 `OverviewRow.waterTriggered`（stats.ts 的 waterTriggered），
 * 证据级别读 `triggerGrade`（registry 的标定结果）。页面与左栏、浮窗、通知
 * 共用同一套判定，避免出现第二套「值得关注」。
 */
import { actionOf, type ActionKey } from './registry'
import { actionBinding } from './stats'
import type { OverviewRow } from './types'

/**
 * 左栏状态点：**只编码「是否触到水位」**两种状态。
 *
 * 曾经是三色（钢蓝 = 站得住、琥珀 = 薄弱、灰 = 未触发）。三色编码要一行图例才能懂，
 * 而图例本身就是又一个要读的元素；证据级别在收件箱与详情页已经写了两次，
 * 左栏只负责导航。
 */
export type RailStatus = 'hit' | 'quiet'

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
 * 收件箱：已触发的在上，按**越过水位多少 pp** 降序；未触发的在下，按**还差多少**
 *（价格口径）升序；没有水位的垫底。
 *
 * ⚠️ 排序键必须是 `waterDepth()`，不是 dev —— 三条实测理由：
 * ① **不能翻面**。用 |偏离度| 排会翻：2026-12-04 纳斯达克100 越过 0.48pp（已涨破
 *    60 日水位），|dev| 只有 4.48，会被排到**根本没触发的**恒生指数（6.60）后面，
 *    而这一页的全部结论就是「谁越线了」。
 * ② **dev 与深度不保序**。depth = 水位 − dev，两个指数的水位不同：同日恒生科技
 *    dev −27.63 / 水位 −20 → 深度 7.63；中证500 dev −19.49 / 水位 −10 → 深度 9.49。
 *    按 dev 升序会把恒生科技排在前面，按深度则相反。
 * ③ **跨指数不可比**。|dev| 10% 对恒生科技与对中证500 是完全不同的罕见程度
 *    （dev200 的 p1–p99 跨度：恒生科技 72pp、中证500 113pp、标普500 39pp）。
 *
 * 证据级别（robust / eraOnly / fragile）**不再参与排序**，只作为行上的标记 ——
 * fragile 的行照样按深度排，不会整段被压到后面。这是 2026-12 的口径变更，
 * 与 `.smoke/check.mjs` 的排序断言、AGENTS 架构第 6 条同步。
 */
export function inboxRows(rows: readonly OverviewRow[]): {
  hit: OverviewRow[]
  near: OverviewRow[]
} {
  const hit = rows
    .filter((r) => r.waterTriggered)
    .sort((a, b) => waterDepth(b) - waterDepth(a))
  const near = rows
    .filter((r) => !r.waterTriggered)
    .sort((a, b) => gapOrInfinity(a) - gapOrInfinity(b))
  return { hit, near }
}

/**
 * 越过标定水位多少 pp（**正 = 已越过，越大越深**）。
 *
 * 下跌侧越负越深；上涨侧越正越深，所以要翻号 —— 旧实现直接用 `dev200` 升序，
 * 于是上涨触发永远排在同级下跌触发之后（一个 robust 的 +15% 排在一个 −6% 后面），
 * 理由是「dev200 更负」，与「更深」的正负号恰相反。
 *
 * 没有触发水位时返回 0（只用于排序兜底，页面不展示这个值）。
 */
export function waterDepth(row: OverviewRow): number {
  const r = readingOf(row)
  if (r === null || r.level === null) return 0
  return r.depth
}

/** 一行的「读数」：哪条水位、当前偏离度、越过多少。页面与排序共用这一处。 */
export interface RowReading {
  /** 60 / 200 日 */
  ma: 60 | 200
  side: 'down' | 'up'
  /** 当前偏离度（%），与页面上的大数字逐字同源 */
  dev: number
  /** 该水位的阈值（%）；不该为 null —— 有读数就一定有一条水位 */
  level: number | null
  /** 越过多少 pp：正 = 已越过，负 = 还差多少 */
  depth: number
  /** 到该水位还需变动多少（**价格 %**，恒为正）；已越过时是「越过多少 %」 */
  gapPct: number
  triggered: boolean
}

/**
 * 取一行的读数。
 *
 * 触发时读 `triggerLevel`（实际触发的那条），未触发时读 `nearestWater()`
 *（四条水位里最近的一条）—— 两者都是既有口径，这里只做归纳，不重新判定。
 */
export function readingOf(row: OverviewRow): RowReading | null {
  const devOf = (ma: 60 | 200) => (ma === 60 ? row.dev60 : row.dev200)

  const key = row.triggerLevel
  if (key) {
    const level = levelOf(row, key)
    if (level !== null) {
      const side = triggerSideOfKey(key)
      const ma: 60 | 200 = key === 'dev60' || key === 'up60' ? 60 : 200
      const dev = devOf(ma)
      const depth = side === 'down' ? level - dev : dev - level
      return {
        ma,
        side,
        dev,
        level,
        depth,
        gapPct: Math.abs((Math.exp((level - dev) / 100) - 1) * 100),
        triggered: true,
      }
    }
  }

  const near = nearestWater(row)
  if (near === null) return null
  const ma: 60 | 200 = near.key === 'dev60' ? 60 : 200
  const dev = devOf(ma)
  const depth = near.dir === 'down' ? near.level - dev : dev - near.level
  return {
    ma,
    side: near.dir,
    dev,
    level: near.level,
    depth,
    gapPct: Math.abs((Math.exp((near.level - dev) / 100) - 1) * 100),
    triggered: false,
  }
}

/** 左栏顺序 = 收件箱顺序，让「今天」与列表讲同一个故事。 */
export function railRows(rows: readonly OverviewRow[]): OverviewRow[] {
  const { hit, near } = inboxRows(rows)
  return [...hit, ...near]
}

export interface NearestWater {
  key: 'dev60' | 'dev200'
  /** down = 跌到低位，up = 涨到高位（文案要据此写「还需跌 / 还需涨」） */
  dir: 'down' | 'up'
  /** 该水位的偏离度阈值（%） */
  level: number
  /**
   * 到该水位还需变动多少（**价格 %**，恒为正）。
   *
   * 2026-12 从「偏离度差（pp）」换成价格口径：同一个距离在详情页写「还需跌 4.5%」、
   * 在收件箱写「4.64pp」，两个数字都对但读者会以为有一个是错的；而且 `pp` 在本站
   * 还用于「超额 / 胜率差」，一词两义。
   */
  gapPct: number
}

/**
 * 未触发时离得最近的那条水位 —— **四条都算**（下跌侧两条 + 上涨侧两条）。
 *
 * 直接复用 `stats.ts` 的 `actionBinding()`：详情页、收件箱、浮窗、/api 对
 * 「哪条水位最近」只能有一个答案。旧实现只看 `to60` / `to200`（下跌侧），
 * 于是标普500 在收件箱是「距 60 日 -7%」、在浮窗是「200 日均价（上涨侧 +16%）」。
 */
export function nearestWater(row: OverviewRow): NearestWater | null {
  const bind = actionBinding(row.dev60, row.dev200, actionOf(row.id))
  if (!bind || bind.triggered) return null
  return {
    key: bind.side,
    dir: bind.dir,
    level: bind.level,
    gapPct: round2(Math.abs(bind.move)),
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
