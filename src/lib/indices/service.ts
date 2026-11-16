/**
 * 服务端接口层（TanStack Start server functions）。
 *
 * 客户端只能拿到 RPC 桩；真正的取数 + 计算全在这里。
 * `./source.server` 用动态 import 引入，确保客户端产物里绝不会出现它。
 *
 * 所有接口都接收 indexId，实现「一套逻辑服务 N 个指数」。
 */
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { INDICES, actionOf, evidenceOf, indexById } from './registry'
import { activeErasFor, buildDashboard, buildOverviewRow, buildStats, extremesFor } from './queries'
import { buildSeries } from './series'
import { baselineRates, eraWindow, thresholdRow, waterTriggered } from './stats'
import { computeHints, derivePrior } from './prior'
import type { EvidenceGrade, MarketId } from './registry'
import type {
  AlertStats,
  ComputedSeries,
  DataMeta,
  EraId,
  MaKey,
  OverviewPayload,
  RangeId,
} from './types'

const INDEX = z.string().min(1).max(32)
const RANGE = z.enum(['5y', '10y', '20y', 'max'])
/**
 * era 的取值必须覆盖全部市场（美股 1970/2000/2010 + A 股 2016/2019 +
 * 港股 1997/2014/2018 + 日股 1990/2013）。
 * 具体某个指数支持哪几段由 activeErasFor 在渲染层决定，这里只做「不是脏值」的校验。
 */
const ERA = z.enum([
  'all',
  'since1970',
  'since2000',
  'since2010',
  'since2016',
  'since2019',
  'since1997',
  'since2014',
  'since2018',
  'since1990',
  'since2013',
])
const MA = z.enum(['dev60', 'dev200'])

interface Bundle {
  series: ComputedSeries
  meta: DataMeta
  /** 数据版本号（指数 + 数据最后一天 + 数据来源），作为缓存 key 的一部分 */
  version: string
}

/**
 * 载荷缓存版本。
 * 只要改了统计口径、阈值集合或载荷结构，就把这个数字 +1，
 * 否则旧的缓存结果会在 TTL 内继续被返回，看起来像「改了没生效」。
 */
// v5: nasdaq 从纳斯达克综合（^IXIC）换为纳斯达克100（^NDX），历史序列整体更换
// v7: 新增 star50；SignalLevel 去掉 tone 口径的 actionable、
//     CurrentStatus/OverviewRow 改拎 waterTriggered（阈值口径唯一判定）
// v8: 兜底链加 KV 层，DataMeta.source 多出 'cached' 状态
// v9: 新增港股（恒生指数 / 恒生科技）与日经225，指数集合由 7 个变 10 个
// v10: 行动水位补了三格（nasdaq dev60 -10、hs300 / a500 dev60 -3）—— payload 结构没变，
//      但 status.toThreshold / waterTriggered / eraSummary 的**值**变了，不递增会在这 20 分钟
//      的 TTL 里继续返回旧的 null，看起来像「改了没生效」
// v11: 同类位置改 episode 级口径（每段独立信号取首次触达日）并新增 95% 置信区间；
//      OverviewRow 的 analogSamples 拆成 analogDays / analogEpisodes，HorizonStat 加 wins/n
// v12: 行动水位重标（两半段都要 ≥+3pp），hs300/a500/csi500/chinext 的 action 值变了 ——
//      payload 结构没变但 status.toThreshold / waterTriggered / eraSummary 的**值**变了，
//      不递增会在这 20 分钟 TTL 里继续返回旧水位下的判定
// v13: 缓存 key 里加上「末根收盘价」—— 同一交易日 + 同 source 的旧写法会把当天第一次
//      算出来的值钉住一整天：实测 2026-09-24 同一秒内 /api/n225 会返回两个值
//      （66169.28 fetchedAt 01:04 / 66185.89 fetchedAt 01:24），而两个都标 live，
//      用户看不出差别。收盘价不变时 key 也不变（收盘后不再重算，不白烧 CPU）
// v14: OverviewRow 加 `fetchedAt`（总览 Hero 展示「数据抓取于 …」窗口）——
//      **载荷结构变更**，与 payload/vN 同步递增，否则 20 分钟 TTL 内旧 payload 里
//      没有这个字段，新页面拿不到新鲜度行
// v15: `pickBase` 改成「快照 ∪ KV」的并集（补上 KV 里缺失的 K 线）+ `putKv` 与上条记录
//      做并集 —— 结构没变但**算出来的值变了**（实测 sp500 缺 20260922 时 MA60 错位、
//      dev60 差 0.075pp）。缓存 key 不含 base 的内容，不递增的话热 isolate 里
//      被钉住的旧序列会继续被返回（本地 dev 冷启动看不出来，线上复核才暴露）。
const CACHE_VERSION = 15
/** 载荷缓存时长（秒）。日线一天更新一次，20 分钟足够 */
const TTL = 60 * 20

const bundles = new Map<string, Bundle>()

async function loadBundle(indexId: string): Promise<Bundle> {
  const def = indexById(indexId)
  if (!def) throw new Error(`未知指数：${indexId}`)

  const { loadDaily } = await import('./source.server')
  const daily = await loadDaily(def.id)
  /**
   * 缓存身份 = 指数 + 数据末日 + 来源 + **末根收盘价**。
   *
   * 末根收盘价不能省：盘中每 20 分钟重抓一次，末日和来源都不变，只有收盘价在动。
   * 少了它，bundles / cachedJson 会把当天第一次算出来的值钉住一整天 —— 实测
   * 2026-09-24 的日经225（东京盘中）同一秒内返回两个值（66169.28 / 66185.89），
   * 两个都标 live。定时通知落在哪个 isolate 上就拿到哪个值。
   * 收盘后收盘价不再变 → key 稳定 → 不额外重算（重算成本与原来一致）。
   */
  const lastClose = daily.closes[daily.closes.length - 1]
  const version = `v${CACHE_VERSION}-${def.id}-${daily.dates[daily.dates.length - 1]}-${daily.source}-${lastClose?.toFixed(4) ?? 'na'}`

  const hit = bundles.get(def.id)
  if (hit && hit.version === version) return hit

  const series = buildSeries(daily.dates, daily.closes)
  if (series.dates.length < 300) {
    throw new Error(`${def.name} 的历史数据不足（${series.dates.length} 个交易日），无法统计`)
  }

  // 回溯段 = 数据源给出的、早于指数正式发布日的交易日。
  // liveSince 为 0 表示该指数不标注回溯段（美股），直接记 0。
  const rawFirstDate = daily.dates[0]
  const backfillDays = def.liveSince > 0 ? daily.dates.filter((d) => d < def.liveSince).length : 0

  const meta: DataMeta = {
    source: daily.source,
    indexId: def.id,
    name: def.name,
    symbol: def.symbol,
    provider: daily.provider,
    market: def.market,
    currency: def.currency,
    fetchedAt: daily.fetchedAt,
    firstDate: series.dates[0],
    rawFirstDate,
    lastDate: series.dates[series.dates.length - 1],
    tradingDays: series.dates.length,
    liveSince: def.liveSince,
    backfillDays,
  }
  const bundle = { series, meta, version }
  bundles.set(def.id, bundle)
  return bundle
}

/** 总览页：所有指数各一行摘要 */
export const getOverview = createServerFn({ method: 'GET' }).handler(async () => {
  const { cachedJson } = await import('./source.server')
  const rows = await Promise.all(
    INDICES.map(async (def) => {
      const { series, meta, version } = await loadBundle(def.id)
      return cachedJson(`ov:${version}`, TTL, async () =>
        buildOverviewRow(series, meta, def, def.action),
      )
    }),
  )
  const payload: OverviewPayload = {
    generatedAt: new Date().toISOString(),
    rows,
  }
  return payload
})

/** 单指数详情页数据 */
export const getDashboard = createServerFn({ method: 'GET' })
  .validator(
    z.object({
      indexId: INDEX,
      range: RANGE.default('10y'),
      era: ERA.default('all'),
    }),
  )
  .handler(async ({ data }) => {
    const { cachedJson } = await import('./source.server')
    const { series, meta, version } = await loadBundle(data.indexId)
    const range = data.range as RangeId
    const era = data.era as EraId
    return cachedJson(`${version}:${range}:${era}`, TTL, async () =>
      buildDashboard(series, meta, range, era, actionOf(data.indexId)),
    )
  })

/** 单指数完整概率统计 */
export const getStats = createServerFn({ method: 'GET' })
  .validator(
    z.object({
      indexId: INDEX,
      era: ERA.default('all'),
      ma: MA.default('dev200'),
      horizon: z.number().int().min(5).max(60).default(20),
    }),
  )
  .handler(async ({ data }) => {
    const { cachedJson } = await import('./source.server')
    const { series, meta, version } = await loadBundle(data.indexId)
    const era = data.era as EraId
    const ma = data.ma as MaKey
    return cachedJson(`s:${version}:${era}:${ma}:${data.horizon}`, TTL, async () =>
      buildStats(series, meta, era, ma, data.horizon, actionOf(data.indexId)),
    )
  })

/** 历史极值样本 */
export const getExtremes = createServerFn({ method: 'GET' })
  .validator(z.object({ indexId: INDEX, era: ERA.default('all') }))
  .handler(async ({ data }) => {
    const { cachedJson } = await import('./source.server')
    const { series, meta, version } = await loadBundle(data.indexId)
    const era = data.era as EraId
    return cachedJson(`e:${version}:${era}`, TTL, async () => extremesFor(series, meta, era))
  })

/**
 * 单点状态（供 JSON 接口 / 定时告警消费）。
 * 直接导出普通 async 函数，方便路由文件与外部调用复用，不必走 RPC。
 */
export async function alertState(indexId: string) {
  const def = indexById(indexId)
  if (!def) return null

  const { series, meta } = await loadBundle(def.id)
  const action = def.action
  const i = series.dates.length - 1
  const dev60 = series.dev60[i]
  const dev200 = series.dev200[i]

  const triggered60 = action.dev60 !== null && dev60 <= action.dev60
  const triggered200 = action.dev200 !== null && dev200 <= action.dev200

  const flags = [
    {
      key: 'dev60',
      label:
        action.dev60 === null
          ? '60 日偏离度（该口径无标定水位）'
          : `60 日偏离度 ≤ ${action.dev60}%`,
      value: round(dev60),
      threshold: action.dev60,
      triggered: triggered60,
    },
    {
      key: 'dev200',
      label:
        action.dev200 === null
          ? '200 日偏离度（该口径无标定水位）'
          : `200 日偏离度 ≤ ${action.dev200}%`,
      value: round(dev200),
      threshold: action.dev200,
      triggered: triggered200,
    },
  ]

  /**
   * 绑定侧：被触发的那条优先，两条都触发取 dev200（与 `stats.ts` 的
   * `bindingLevel` 规则①同源）。都没触发时默认展示 dev60（更浅、更早报警），
   * dev60 无水位才退到 dev200，两项都无则 null。
   */
  const side: MaKey | null = triggered200
    ? 'dev200'
    : triggered60
      ? 'dev60'
      : action.dev60 !== null
        ? 'dev60'
        : action.dev200 !== null
          ? 'dev200'
          : null
  const evidence: EvidenceGrade = side === null ? 'none' : evidenceOf(def.id, side)
  const statsWindow = windowFor(series, def.market, evidence)
  const level = side === null ? null : action[side]
  const stats = side === null || level === null ? null : buildAlertStats(series, side, level, evidence, statsWindow)
  const prior = derivePrior(stats, evidence, side === null)
  // 60 日窗口：给 agent 看形状，不让它重算（方案 §4.1）
  const recent = {
    dev: series[side ?? 'dev60'].slice(-60),
    close: series.close.slice(-60),
  }
  const hints = side === null ? [] : computeHints(series, statsWindow, side)

  return {
    indexId: def.id,
    name: def.name,
    market: def.market,
    currency: def.currency,
    symbol: def.symbol,
    meta,
    date: series.dates[i],
    close: round(series.close[i]),
    ma60: round(series.ma60[i]),
    ma200: round(series.ma200[i]),
    dev60: round(dev60),
    dev200: round(dev200),
    flags,
    // 与页面「触发关注」同源同义（stats.ts 的 waterTriggered），不再是另一套判定
    actionable: waterTriggered(dev60, dev200, action),
    stats,
    prior,
    window: recent,
    hints,
  }
}

/** 全部指数的当前状态，供「一次调用看全部」的告警场景 */
export async function alertStateAll() {
  const all = await Promise.all(INDICES.map((def) => alertState(def.id)))
  return all.filter((x) => x !== null)
}

/**
 * 统计窗口口径（方案 §5.2）：`eraOnly` 用当前时代（`activeErasFor` 的最后一段），
 * 其余（robust / fragile / none）用全样本。
 *
 * 两档不能混：`eraOnly` 的定义就是「全样本不成立、当前时代成立」，用全样本
 * 会得到与 registry 的 EVIDENCE 相反的结论。
 */
function windowFor(
  series: ComputedSeries,
  market: MarketId,
  evidence: EvidenceGrade,
): { from: number; to: number } {
  const full = { from: 0, to: series.dates.length }
  if (evidence !== 'eraOnly') return full
  const eras = activeErasFor(market, series.dates[0])
  const era = eras[eras.length - 1]
  return era ? eraWindow(series, era) : full
}

/**
 * 把绑定侧水位的统计底账拼出来。全部来自 `thresholdRow` / `baselineRates`，不重算。
 * 样本不足（NaN）时返回 null —— 宁可让 agent 拿到 null（→ insufficient_data），
 * 也不要把 NaN 序列化成 null 混进「有值」的字段里。
 */
function buildAlertStats(
  series: ComputedSeries,
  side: MaKey,
  level: number,
  evidence: EvidenceGrade,
  w: { from: number; to: number },
): AlertStats | null {
  const row = thresholdRow(series, side, w, level, 'below')
  const base = baselineRates(series, w)
  const h20 = row.horizons.find((h) => h.days === 20)
  const h60 = row.horizons.find((h) => h.days === 60)
  const b20 = base.find((b) => b.days === 20)
  const b60 = base.find((b) => b.days === 60)
  if (!h20 || !h60 || !b20 || !b60) return null
  if (!Number.isFinite(h20.winRate) || !Number.isFinite(h60.winRate)) return null
  if (!Number.isFinite(b20.winRate) || !Number.isFinite(b60.winRate)) return null

  return {
    ma: side,
    threshold: level,
    episodes: row.episodes,
    sampleDays: row.sampleDays,
    windowRule: evidence === 'eraOnly' ? 'era' : 'full',
    windowFrom: series.dates[w.from] ?? series.dates[0],
    windowTo: series.dates[Math.min(w.to, series.dates.length) - 1] ?? series.dates[series.dates.length - 1],
    post20: { winRate: r4(h20.winRate), median: r4(h20.median), baseline: r4(b20.winRate) },
    post60: { winRate: r4(h60.winRate), median: r4(h60.median), baseline: r4(b60.winRate) },
  }
}

function r4(v: number): number {
  return Math.round(v * 10000) / 10000
}

function round(v: number): number {
  return Math.round(v * 100) / 100
}
