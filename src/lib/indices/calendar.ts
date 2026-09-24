/**
 * 交易日历辅助（纯函数，无 I/O、无 fetch，可进客户端）。
 *
 * 存在的唯一理由：**兜底数据不能存「还在走的那根 K 线」**。
 *
 * 实时源在盘中就会把当天那根日线放进返回里，那时它的「收盘价」只是当时的现价。
 * KV 兜底层若把它当收盘价存下来，实时源一挂，站点就会拿一个盘中价冒充收盘价：
 * 2026-09-24 实测 KV 里存的是 9/23 10:00 的盘中价 —— 沪深300 4532.28（真实收盘
 * 4517.28）、中证A500 5616.10（真实 5596.18）；更糟的是它会翻转水位判定：
 * 创业板指 / 科创50 的 60 日水位都是 −4%，用盘中价算是 −3.97 / −3.74（不触发），
 * 用真实收盘算是 −4.15 / −4.13（触发）。
 *
 * 所以写入 KV 前先按「市场当地日历日 + 当地收盘时刻」把没收盘的那根砍掉 ——
 * 兜底数据只回答「上一个已收盘的交易日是什么状态」，不回答「此刻是什么状态」
 * （那是实时源的活）。
 *
 * 为什么不直接按「当地日期 < 今天」判断（那样不用收盘时刻表）：美股的 ET 午夜
 * 是北京中午 12:00，而通知 cron 在北京 10:00 跑 —— 那个口径下，10:00 那次运行
 * 看到的兜底数据永远是美国**前一天**的收盘，正是最需要它新鲜的时刻。
 */
import type { MarketId } from './registry'

/**
 * 各市场的当地时区。
 *
 * 刻意用 IANA 时区名 + Intl，而不是「UTC 加一个固定偏移」：美股有夏令时，
 * 固定偏移会在换季那几周把判断错一小时 —— 那一小时里就会把盘中价当收盘价存下去，
 * 正是这个模块要防的事。workerd 支持 IANA 时区名（2026-09-24 在 wrangler dev 里验过）。
 */
const MARKET_TIMEZONE: Record<MarketId, string> = {
  cn: 'Asia/Shanghai',
  hk: 'Asia/Hong_Kong',
  jp: 'Asia/Tokyo',
  us: 'America/New_York',
}

/**
 * 各市场当地时间的「这根 K 线算收盘了」时刻（整点），已含 1 小时缓冲。
 *
 * 缓冲的用处：数据源在收盘瞬间常常还没把最后一笔成交并进去（实测 Yahoo 有几十秒的
 * 延迟）。多等一小时不影响任何事 —— 收盘后收盘价不再变，晚写与早写存的是同一根；
 * 而早写的风险是把「差一笔的收盘价」当收盘存进兜底层。
 *
 * 半日市 / 提前收盘（美股感恩节次日等）会让这里晚一点触发，同样无害。
 */
const MARKET_CLOSE_HOUR: Record<MarketId, number> = {
  cn: 16, // 15:00 收盘
  hk: 17, // 16:00 收盘
  jp: 16, // 15:00 收盘
  us: 17, // 16:00 收盘（夏令时由 Intl 的当地小时自动吸收）
}

interface MarketLocal {
  /** 市场当地日历日的 YYYYMMDD（与序列里的日期同格式，可直接比较） */
  ymd: number
  /** 市场当地的整点小时（0-23） */
  hour: number
}

/** 某个时刻在指定市场的当地日历日与小时 */
export function marketLocal(market: MarketId, at: Date): MarketLocal {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: MARKET_TIMEZONE[market],
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(at)
  const pick = (type: string) => parts.find((p) => p.type === type)?.value ?? ''
  return {
    ymd: Number(`${pick('year')}${pick('month')}${pick('day')}`),
    hour: Number(pick('hour')),
  }
}

/**
 * 日期为 `barDate`（YYYYMMDD）的这根 K 线，在 `at` 时刻是否已经收盘。
 *
 * 判据：当地日期已经翻过去（`barDate < 当地今天`）→ 已收盘；
 * 就是当地今天 → 还得看当地小时是否过了该市场的收盘时刻（含缓冲）。
 *
 * 跨市场差异因此自动成立，不用各写一套：北京时间 10:00（= 02:00Z）时，
 * A 股/港股/日股当天那根已经存在且**没收盘** → 要砍；而纽约此刻是 9/23 晚 22:00，
 * 9/23 那根**已经收盘**（16:00 就收了）→ 要留。
 */
export function isBarClosed(market: MarketId, barDate: number, at: Date): boolean {
  const local = marketLocal(market, at)
  if (barDate < local.ymd) return true
  // barDate > 当地今天：数据比当地日历还新（异常口径），按「没收盘」保守处理
  if (barDate > local.ymd) return false
  return local.hour >= MARKET_CLOSE_HOUR[market]
}

export interface ClosedBars {
  dates: number[]
  closes: number[]
  /** 是否砍掉了最后一根（= 它还在走）。用于日志与自检断言 */
  droppedLast: boolean
}

/**
 * 砍掉「还没收盘」的最后一根 K 线，返回可直接当兜底用的序列。
 *
 * 序列只有一根且还没收盘时会返回空序列 —— 调用方应视为「没有可用兜底」，不要写 KV。
 */
export function dropIncompleteLastBar(
  market: MarketId,
  dates: number[],
  closes: number[],
  at: Date,
): ClosedBars {
  if (dates.length === 0) return { dates, closes, droppedLast: false }
  const last = dates[dates.length - 1]
  if (isBarClosed(market, last, at)) return { dates, closes, droppedLast: false }
  return {
    dates: dates.slice(0, -1),
    closes: closes.slice(0, -1),
    droppedLast: true,
  }
}
