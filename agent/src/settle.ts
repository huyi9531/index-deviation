/**
 * 结算与 falsifier 判定（方案 §5.6 / §5.7）。
 *
 * 数据只来自 `DAILY_DATA` 的 `daily/<id>`（`source.server.ts:220` 固化的键名，
 * 值是完整 `dates` + `closes`）。**这是 agent 唯一允许自己算数的地方** ——
 * 而且只算两件到期才需要的事：前瞻收益、falsifier 条件。
 * 偏离度仍只来自站点载荷（方案 §2.4 约束 1/5）；这里为了核对 falsifier 的
 * 「回到某个偏离度」才重算均线，不产出任何信号，也不进通知。
 *
 * 与方案字面不同、必须写下来的三处：
 * 1. `reduce` 按 `avoid` 结算。方案 §5.6 的公式只覆盖 long / avoid / neutral，
 *    照字面套会把「减仓」算成「中性命中（|收益|<2%）」，方向越空反而更容易算对。
 * 2. falsifier 一律要求 `params.from`（事件日）。没有起点就没法定义「checkAt 前
 *    任意一天」，只能退化成 checkAt 当天的快照 —— 那是另一个问题。
 * 3. `checkAt` 未用完之前不判（返回 null），由每天的 settle 重试；数据没到也是 null。
 */
import type { Direction, FalsifierKind } from './schema'

export interface Closes {
  dates: number[]
  closes: number[]
}

/** 读 `daily/<id>`。没有绑定、没有记录、JSON 损坏一律 null（交给上层跳过，不抛） */
export async function loadCloses(kv: KVNamespace, id: string): Promise<Closes | null> {
  try {
    const raw = await kv.get(`daily/${id}`)
    if (!raw) return null
    const data = JSON.parse(raw) as { dates?: number[]; closes?: number[] }
    if (!data?.dates?.length || !data?.closes?.length) return null
    if (data.dates.length !== data.closes.length) return null
    return { dates: data.dates, closes: data.closes }
  } catch {
    return null
  }
}

/** 升序日期里找 YYYYMMDD 的下标；找不到返回 -1 */
export function indexOfDate(dates: number[], ymd: number): number {
  let lo = 0
  let hi = dates.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (dates[mid] === ymd) return mid
    if (dates[mid] < ymd) lo = mid + 1
    else hi = mid - 1
  }
  return -1
}

/** 从第 `from` 根起持有 `horizon` 个交易日的收益；越界返回 null */
export function forwardReturn(closes: number[], from: number, horizon: number): number | null {
  const to = from + horizon
  if (from < 0 || horizon <= 0 || to >= closes.length) return null
  const c0 = closes[from]
  const c1 = closes[to]
  if (!(c0 > 0) || !(c1 > 0)) return null
  return c1 / c0 - 1
}

/**
 * 方向是否算「判对」（方案 §5.6）。
 * neutral 的判据是「没有显著方向」：|收益| < 2%（中性带，方案 §8）。
 */
export function isCorrect(direction: Direction, fwd: number): boolean {
  if (direction === 'long') return fwd > 0
  // reduce 按 avoid 处理，理由见文件头第 1 条
  if (direction === 'avoid' || direction === 'reduce') return fwd < 0
  return Math.abs(fwd) < 0.02
}

/** 第 i 根的对数偏离度（%）；均线窗口不足或均线非正返回 null */
export function deviationAt(closes: number[], i: number, window: number): number | null {
  if (i < window - 1 || i >= closes.length) return null
  let sum = 0
  for (let k = i - window + 1; k <= i; k++) sum += closes[k]
  const ma = sum / window
  if (!(ma > 0) || !(closes[i] > 0)) return null
  return 100 * Math.log(closes[i] / ma)
}

export interface FalsifierRow {
  kind: FalsifierKind
  params: Record<string, number | string>
  checkAt: number
}

/**
 * falsifier 三态判定（方案 §5.7）。
 *
 * 返回 `null` = **今天还不能判**（还没到 checkAt，或数据没走到），调用方保留 pending。
 * 「窗口内任意一天成立」而不是「checkAt 当天成立」：falsifier 的意义是
 * 「这段时间里有没有出现反证」，看一眼当天会把中间的反证漏掉。
 */
export function evaluateFalsifier(
  f: FalsifierRow,
  c: Closes,
  today: number,
): 'hit' | 'cleared' | null {
  if (today < f.checkAt) return null
  const from = Number(f.params.from)
  if (!Number.isFinite(from) || from <= 0) return null
  const start = indexOfDate(c.dates, from)
  const end = indexOfDate(c.dates, Math.min(f.checkAt, today))
  if (start < 0 || end < 0 || end < start) return null

  switch (f.kind) {
    case 'dev_above': {
      const level = Number(f.params.level)
      if (!Number.isFinite(level)) return null
      const window = String(f.params.ma ?? 'dev60') === 'dev200' ? 200 : 60
      for (let i = start; i <= end; i++) {
        const dev = deviationAt(c.closes, i, window)
        if (dev !== null && dev >= level) return 'hit'
      }
      return 'cleared'
    }
    case 'fwd_return': {
      const horizon = Number(f.params.horizonTd)
      const value = Number(f.params.value)
      if (!Number.isFinite(horizon) || !Number.isFinite(value)) return null
      const fwd = forwardReturn(c.closes, start, horizon)
      if (fwd === null) return end + horizon >= c.closes.length ? null : 'cleared'
      const op = String(f.params.op ?? '>')
      return (op === '>' ? fwd > value : fwd < value) ? 'hit' : 'cleared'
    }
    case 'new_high': {
      const look = Number(f.params.lookbackTd)
      if (!Number.isFinite(look) || look < 2) return null
      for (let i = Math.max(start, look); i <= end; i++) {
        let prevMax = Number.NEGATIVE_INFINITY
        for (let k = i - look; k < i; k++) prevMax = Math.max(prevMax, c.closes[k])
        if (c.closes[i] > prevMax) return 'hit'
      }
      return 'cleared'
    }
    default:
      return null
  }
}
