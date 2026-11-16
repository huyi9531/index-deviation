/**
 * 方向先验 + 站点侧预筛信号（方案 §5.2 / §5.4）。
 *
 * **同构纯函数，运行时零 import**。这不是洁癖，是具体约束：`node --test`
 * 用 Node 的类型剥离直接跑 `.ts`，而它不做扩展名补全 ——
 * `import { x } from './series'` 会 ERR_MODULE_NOT_FOUND；只为一份单测就给
 * tsconfig 打开 `allowImportingTsExtensions` 不划算。所以两个小工具
 * （分位、z 值）就地实现、单独导出、单独测。`series.ts` 的 `percentileRank`
 * 是分位规则的参照口径，改这里时两处一起看。
 *
 * ⚠️ 本模块的产出是**先验**，不是结论：`fragile` / `none` 一律中性，
 * 因为那两类格子的历史胜率已被标定为「样本外翻负」（registry.ts 的 EVIDENCE）。
 */
import type { AlertPrior, AlertStats, ComputedSeries, Direction, MaKey } from './types'
import type { EvidenceGrade } from './registry'

/** z 值的统计窗口（交易日）与阈值，方案 §5.4 */
export const SIGMA_WINDOW = 250
export const SIGMA_LIMIT = 3
/** 分位的两端，方案 §5.4 */
export const PCT_LOW = 0.01
export const PCT_HIGH = 0.99

/**
 * 当前值在样本里的分位（0~1），**中位秩**：(小于它的个数 + 相等的个数 / 2) / n。
 *
 * 为什么不用 `series.ts` 的 `percentileRank`（上秩，≤ 的比例）：偏离度序列里
 * 常出现整段常数（数据源补值、极端平坦期），上秩会给「所有值都相等」的样本
 * 打 1.0，于是「历史最高分位」这条 hint 天天误报。中位秩在那种样本上给 0.5。
 * 空样本返回 0.5 —— 不知道就别说极端。
 */
export function pctRank(values: number[], v: number): number {
  if (values.length === 0) return 0.5
  let below = 0
  let equal = 0
  for (const x of values) {
    if (x < v) below += 1
    else if (x === v) equal += 1
  }
  return (below + equal / 2) / values.length
}

/**
 * 末日收益相对「最近 `window` 个交易日收益」的 z 值；样本不足或标准差为 0 返回 null。
 *
 * 正态性在这个尺度上本来就勉强，这个值只用来当**注意力提示**（hint），
 * 不参与任何判定 —— 见方案 §5.4 的表头。
 */
export function lastReturnZ(closes: number[], window = SIGMA_WINDOW): number | null {
  if (closes.length < window + 1) return null
  const rets: number[] = []
  for (let i = closes.length - window; i < closes.length; i++) {
    const prev = closes[i - 1]
    if (!(prev > 0)) continue
    rets.push(closes[i] / prev - 1)
  }
  if (rets.length < 30) return null
  let sum = 0
  for (const r of rets) sum += r
  const mean = sum / rets.length
  let sq = 0
  for (const r of rets) sq += (r - mean) ** 2
  const sd = Math.sqrt(sq / rets.length)
  if (!(sd > 0)) return null
  return (rets[rets.length - 1] - mean) / sd
}

/**
 * 站点侧能算的两条预筛信号（方案 §5.4 的「谁算哪一条」）。
 *
 * 另外四条不在这里：`multi_index_trigger` / `data_untrusted` 要跨指数与
 * `trusted()`（notify 侧），`flip_within_48h` / `recent_event_20td` 要事件历史
 * （agent 侧）。三处各算各的，不许互相重算。
 */
export function computeHints(
  s: ComputedSeries,
  w: { from: number; to: number },
  ma: MaKey,
): string[] {
  const hints: string[] = []
  const last = s.dates.length - 1
  if (last < 1) return hints
  const from = Math.max(0, Math.min(w.from, last))
  const to = Math.max(from + 1, Math.min(w.to, last + 1))

  const z = lastReturnZ(s.close.slice(from, to))
  if (z !== null && Math.abs(z) > SIGMA_LIMIT) hints.push('sigma_break_3')

  const dev = s[ma]
  if (dev.length > 0) {
    const p = pctRank(dev.slice(from, to), dev[last])
    if (p < PCT_LOW || p > PCT_HIGH) hints.push('pct_extreme')
  }
  return hints
}

/** 一个地平线上（20 / 60 日）的判定结果 */
interface HorizonVerdict {
  direction: Direction
  confidence: number
  note: string
}

const fmtRate = (v: number) => `${(v * 100).toFixed(1)}%`
const fmtPoint = (v: number) => `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`

/**
 * 单条地平的推导（方案 §5.2 的规则，原样落地）。
 *
 * 三条分支互斥：中位数为正且胜率超过基线 → long；中位数为负且胜率低于基线 →
 * avoid；其余（含「中位数为正但胜率不如基线」这种自相矛盾的历史）→ neutral。
 */
function judgeHorizon(
  days: 20 | 60,
  p: { winRate: number; median: number; baseline: number },
): HorizonVerdict {
  if (p.median > 0 && p.winRate > p.baseline) {
    return {
      direction: 'long',
      confidence: p.winRate,
      note: `${days}日: 中位 ${fmtPoint(p.median)} > 0 且胜率 ${fmtRate(p.winRate)} > 基线 ${fmtRate(p.baseline)} → long`,
    }
  }
  if (p.median < 0 && p.winRate < p.baseline) {
    return {
      direction: 'avoid',
      confidence: 1 - p.winRate,
      note: `${days}日: 中位 ${fmtPoint(p.median)} < 0 且胜率 ${fmtRate(p.winRate)} < 基线 ${fmtRate(p.baseline)} → avoid`,
    }
  }
  return {
    direction: 'neutral',
    confidence: 0.5,
    note: `${days}日: 与基线无差异（中位 ${fmtPoint(p.median)}，胜率 ${fmtRate(p.winRate)}，基线 ${fmtRate(p.baseline)}）→ neutral`,
  }
}

/**
 * 方向先验。纯函数：同样的 `stats` + `evidence` 永远得到同样的输出。
 *
 * 证据级别的分支顺序不能改：`none` 必须先于 `fragile` 吞掉（两者都不给方向，
 * 但 rule 文案不同，落库后要能分辨「没水位」与「有水位但证据薄弱」）。
 */
export function derivePrior(
  stats: AlertStats | null,
  evidence: EvidenceGrade,
  actionIsNull: boolean,
): AlertPrior {
  const neutral: AlertPrior = {
    direction20: 'neutral',
    direction60: 'neutral',
    confidence20: 0,
    confidence60: 0,
    rule: '',
    evidence,
    actionIsNull,
  }

  if (actionIsNull || stats === null || evidence === 'none') {
    return { ...neutral, rule: '无标定水位，不给方向先验' }
  }
  if (evidence === 'fragile') {
    return {
      ...neutral,
      rule: '证据薄弱（样本外已翻负），先验保持中性；方向只能由 L2 的硬证据提出（方案 §5.3）',
    }
  }

  const v20 = judgeHorizon(20, stats.post20)
  const v60 = judgeHorizon(60, stats.post60)
  return {
    ...neutral,
    direction20: v20.direction,
    direction60: v60.direction,
    confidence20: v20.confidence,
    confidence60: v60.confidence,
    rule: `${v20.note}；${v60.note}`,
  }
}

/**
 * 编译期断言：`AlertPrior.evidence` 必须与 registry 的 `EvidenceGrade` 是同一个
 * 联合类型 —— 多一个或少一个成员都会让下一行报错，防止两处漂移。
 */
type SameUnion<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false
const _evidenceSame: SameUnion<AlertPrior['evidence'], EvidenceGrade> = true
void _evidenceSame
