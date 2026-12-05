/**
 * 载荷构建（同构纯函数，不碰任何服务端 API）。
 * 只在 server function 的 handler 里被调用。
 *
 * 2026-12 极简改版：dashboard 只保留页面真正渲染的字段
 * （meta / status / chart / actionLevel）。阈值表、同类位置超额、时代汇总、
 * 直方图与基准率都不再随载荷下发 —— 证据页已删，那些字段没人读，
 * 却每次详情页 loader 都要算一遍（免费版 Worker 的 CPU 预算很紧）。
 *
 * 统计原语仍留在 stats.ts（tree-shaking 会让未引用部分不进产物）；
 * 要恢复「历史证据」能力时，重建的是这里的载荷与对应页面，不用重写统计。
 */
import { rangeStartIndex, sampleIndices, ymdToIso } from './series'
import { currentStatus, gradeOfTriggered, triggeredLevel } from './stats'
import {
  erasForMarket,
  RANGES,
  type ChartPayload,
  type ComputedSeries,
  type DashboardPayload,
  type DataMeta,
  type Era,
  type EraId,
  type OverviewRow,
  type RangeId,
  type ThresholdRow,
} from './types'
import type { ActionLevels, IndexDef, MarketId } from './registry'

/**
 * 取某个市场下的某个历史分段。
 * 必须带 market —— 美股的「1970 年后」在 A 股不存在，反之亦然；
 * 如果只按 id 查，`?era=since1970` 落在沪深300 上会静默取到错误的一段。
 */
export function eraById(market: MarketId, id: EraId): Era {
  const list = erasForMarket(market)
  return list.find((e) => e.id === id) ?? list[0]
}

/**
 * 该指数真正有效的历史分段。
 *
 * 分段的意义来自该市场自身的制度变迁，所以先按市场取全集，
 * 再剔除「起点早于数据起点」的段 —— 对 2005 年才有数据的沪深300 来说，
 * 「1970 年后」和「全部历史」会是同一段数据，这种分段没有信息量，
 * 直接隐藏，避免表格里出现两行一模一样的数字。
 */
export function activeErasFor(market: MarketId, firstDate: number): Era[] {
  return erasForMarket(market).filter((e) => e.start === 0 || e.start > firstDate)
}

/** 复归统计使用的越界水位（正负各一次） */
export const REVERT_LEVEL = 6

export function rangeYearsLabel(s: ComputedSeries, w: { from: number; to: number }): string {
  if (w.to - w.from < 2) return '—'
  const a = String(s.dates[w.from])
  const b = String(s.dates[w.to - 1])
  return `${a.slice(0, 4)}–${b.slice(0, 4)}`
}

/**
 * 抽样出图表用的序列。
 * 抽样下标对所有序列共用，保证同一天在图上是同一个 x 坐标。
 */
function chartFor(s: ComputedSeries, from: number, extra: number[]): ChartPayload {
  const idx = Array.from(new Set([...sampleIndices(from, s.dates.length, 1300), ...extra]))
    .filter((i) => i >= from && i < s.dates.length)
    .sort((a, b) => a - b)

  const dates: number[] = []
  const close: number[] = []
  const ma60: number[] = []
  const ma200: number[] = []
  const dev60: number[] = []
  const dev200: number[] = []
  for (const i of idx) {
    dates.push(s.dates[i])
    close.push(round2(s.close[i]))
    ma60.push(round2(s.ma60[i]))
    ma200.push(round2(s.ma200[i]))
    dev60.push(round2(s.dev60[i]))
    dev200.push(round2(s.dev200[i]))
  }
  return { dates, close, ma60, ma200, dev60, dev200 }
}

function round2(v: number): number {
  return Math.round(v * 100) / 100
}

export function buildDashboard(
  s: ComputedSeries,
  meta: DataMeta,
  range: RangeId,
  eraId: EraId,
  action: ActionLevels,
): DashboardPayload {
  const era = eraById(meta.market, eraId)
  const from = rangeStartIndex(s, range)

  return {
    meta,
    status: currentStatus(s, era, action),
    range,
    era: eraId,
    chart: chartFor(s, from, []),
    actionLevel: {
      dev60: action.dev60,
      dev200: action.dev200,
      up60: action.up60,
      up200: action.up200,
    },
  }
}

/**
 * 总览 / 左栏用的单指数摘要。
 * 只算「一行需要的东西」：当前值、是否触发、触发的是哪条、证据级别、数据来源。
 * 刻意不做任何邻域统计 —— 它由 _shell 的 loader 在每个页面都调用一次。
 */
export function buildOverviewRow(
  s: ComputedSeries,
  meta: DataMeta,
  def: IndexDef,
  action: ActionLevels,
): OverviewRow {
  const era = eraById(meta.market, 'all')
  const status = currentStatus(s, era, action)

  return {
    id: def.id,
    name: def.name,
    date: status.date,
    dev60: round2(status.dev60),
    dev200: round2(status.dev200),
    waterTriggered: status.waterTriggered,
    triggeredSide: status.triggeredSide,
    // 证据级别按**实际触发的那条**水位取（可能在上半侧），不按 binding
    triggerLevel: triggeredLevel(status.dev60, status.dev200, action),
    triggerGrade: gradeOfTriggered(def.id, status.dev60, status.dev200, action),
    source: meta.source,
    fetchedAt: meta.fetchedAt,
  }
}

export function rangeLabelOf(range: RangeId): string {
  return RANGES.find((r) => r.id === range)?.label ?? range
}

export { ymdToIso }
export type { ThresholdRow }
