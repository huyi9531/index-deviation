/**
 * 各免费行情源的适配层（server-only，禁止被客户端代码导入）。
 *
 * 为什么要有这一层：2026-09-24 实测，东财 `kline` 路径会被**按路径封 IP**
 * （CF 边缘三个 host 全 520，本机也被掐），而它当时是 A 股/港股 7 个标的的唯一源。
 * 于是把「取数」从「一个源」变成「一串源」：每个源一个 fetcher，
 * 失败返回 `null`（不抛错），由 `source.server.ts` 的编排层决定换下一个。
 *
 * 所有端点都是**实测**过的，脾气都写在各自的注释里 —— 这些坑不看代码看不出来：
 *   · 腾讯 `endDate` 必须填「今天」才给盘中那根；填未来日期只返回已收盘的
 *   · 腾讯单次上限 641 根，全历史要按年分页
 *   · 新浪的 JSON key **不带引号**（`[{day:"…"}]`），直接 JSON.parse 会炸
 *   · 中证官网/国证官网会给「请求起始日」塞一条占位行（OHLC 全 null、close=1000 基点）
 *   · 国证的日期格式是 `YYYY-MM-DD`（中证是 `YYYYMMDD`），且返回**倒序**
 *   · 官方源只有收盘后才有当天数据（盘中拿不到实时那根）→ 所以它们只能当兜底，不能当主源
 *
 * 各源返回的都只是「最近一段」（新浪 1023 根、腾讯单次 641 根），
 * 与本地全历史的合并 + 连续性校验在 `series.ts` 的 `mergeRecentBars()` 里做。
 */
import type { IndexDef, ProviderId } from './registry'

export interface FetchResult {
  /** YYYYMMDD，升序 */
  dates: number[]
  closes: number[]
  /** 人话标签，进 DataMeta.provider，UI 与 /api 都会展示 */
  label: string
}

export interface FetchOptions {
  /** 需要的最近根数（只支持「最近 N 根」的源用它）；缺省 60 */
  wantRecent?: number
  /** 拉全历史（`scripts/build-seed.mjs` 用） */
  full?: boolean
}

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36'

/** 所有出网请求的硬超时。挂起的 fetch 会把整个 cron/请求拖死且没有日志（2026-09-22 踩过） */
const REQUEST_TIMEOUT_MS = 15_000

/** 分页请求之间的间隔：官方源有 WAF，连打会被 403（2026-09-24 实测 ~10 次即封，冷却 ≥4min） */
const PAGE_GAP_MS = 1200

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** 取回文本；网络异常/非 2xx 直接抛（由各 fetcher 的 try/catch 兜住） */
async function getText(url: string, referer: string): Promise<string> {
  const res = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT, Accept: '*/*', Referer: referer },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.text()
}

// ── 符号换算：全部从 registry 的 `symbol` 推出来，不额外维护一张映射表 ──────────

/** 东财 secid → 裸代码：`1.000300` → `000300`、`0.399006` → `399006`、`100.HSI` → `HSI` */
function bareCode(def: IndexDef): string | null {
  const parts = def.symbol.split('.')
  return parts.length === 2 && parts[1] ? parts[1] : null
}

/**
 * 东财 secid → 腾讯/新浪的代码：
 *   `1.000300` → `sh000300`（1 = 上交所）
 *   `0.399006` → `sz399006`（0 = 深交所）
 *   `100.HSI`  → `hkHSI`
 * 非 A 股/港股（美股、日经）返回 null —— 这两个源都不覆盖。
 */
function eastAsiaSymbol(def: IndexDef): string | null {
  const [prefix, code] = def.symbol.split('.')
  if (!code) return null
  if (def.market === 'cn') return (prefix === '1' ? 'sh' : 'sz') + code
  if (def.market === 'hk') return 'hk' + code
  return null
}

const ymd = (d: Date) => d.getUTCFullYear() * 10000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate()
const dash = (ymdNum: number) => `${String(ymdNum).slice(0, 4)}-${String(ymdNum).slice(4, 6)}-${String(ymdNum).slice(6, 8)}`

/** 北京时间（无夏令时，固定 +8）。所有「今天」的判断都用它，避免 UTC 跨日错位 */
function beijingToday(): Date {
  return new Date(Date.now() + 8 * 3600 * 1000)
}

// ── 腾讯（A 股 + 港股；唯一「边缘可达且带盘中实时那根」的免费源）────────────────

/**
 * 两个 host 都实测可用，互为备份：
 *   · proxy.finance.qq.com —— 对机房 IP 友好，**边缘实测 200**（主）
 *   · web.ifzq.gtimg.cn    —— A 股路径对机房 IP 有 JS 反爬（边缘实测 501），港股正常
 * 注意 `endDate` 必须填今天：填未来日期时它只返回已收盘的 bar（实测踩过）。
 */
const TENCENT_HOSTS = [
  'https://proxy.finance.qq.com/ifzqgtimg/appstock/app/newfqkline/get',
  'https://web.ifzq.gtimg.cn/appstock/app/fqkline/get',
]

/** 全历史分页的起始年份（A 股指数基点最早 2004-12-31；港股恒指系列自 1990 前后） */
function fullStartYear(def: IndexDef): number {
  return def.market === 'hk' ? 1985 : 2004
}

export async function fetchTencent(def: IndexDef, o: FetchOptions): Promise<FetchResult | null> {
  const sym = eastAsiaSymbol(def)
  if (!sym) return null
  const want = o.wantRecent ?? 60
  const today = beijingToday()

  for (const host of TENCENT_HOSTS) {
    try {
      const rows: [string, number][] = []
      if (o.full) {
        const endYear = today.getUTCFullYear()
        for (let y = fullStartYear(def); y <= endYear; y++) {
          const param = `${sym},day,${y}-01-01,${y + 1}-12-31,640,qfq`
          rows.push(...(await tencentPage(host, sym, param)))
          await sleep(PAGE_GAP_MS)
        }
      } else {
        // 计数形式（`,,,N,`）实测同样给盘中那根，且比日期区间省参数
        rows.push(...(await tencentPage(host, sym, `${sym},day,,,${Math.min(want, 640)},qfq`)))
      }
      const minBars = o.full ? 1000 : 10
      // 按日期去重：按年分页时窗口会重叠（腾讯对区间外的数据也回吐），
      // 不去重会把同一根 K 线写多遍 —— 2026-09-24 实测 hs300 被撑到 14165 根（真实 5279）。
      // 同一天出现多次时取最后一次的值。
      const byDate = new Map<string, number>()
      for (const [d, c] of rows) byDate.set(d, c)
      const dates = [...byDate.keys()].sort()
      if (dates.length < minBars) {
        console.error(`[tencent] ${host} 只拿到 ${dates.length} 根（${def.id}，需要 ≥${minBars}）`)
        continue
      }
      return {
        dates: dates.map((d) => Number(d.replace(/-/g, ''))),
        closes: dates.map((d) => byDate.get(d) as number),
        label: `腾讯行情（${sym}）`,
      }
    } catch (e) {
      console.error(`[tencent] ${host} 取数异常（${def.id}）：${e instanceof Error ? e.message : String(e)}`)
    }
  }
  return null
}

/** 取一页腾讯 kline。响应是 `_var=…{json}` 或纯 JSON，两种都兼容 */
async function tencentPage(host: string, sym: string, param: string): Promise<[string, number][]> {
  const url = `${host}?_var=kline_dayqfq&param=${encodeURIComponent(param)}`
  const text = await getText(url, 'https://gu.qq.com/')
  const start = text.indexOf('{')
  if (start < 0) throw new Error(`响应不含 JSON：${text.slice(0, 60)}`)
  let json: { data?: Record<string, { qfqday?: string[][]; day?: string[][] }> }
  try {
    json = JSON.parse(text.slice(start))
  } catch {
    // 不静默：补上下文抛出，调用方（fetchTencent 的 host 循环）会换下一个 host
    throw new Error(`响应不是合法 JSON：${text.slice(start, start + 80).replace(/\s+/g, ' ')}`)
  }
  const node = json?.data?.[sym]
  const klines = node?.qfqday ?? node?.day ?? []
  const out: [string, number][] = []
  for (const row of klines) {
    // 每行：[日期, 开, 收, 高, 低, 成交量, ...]
    const c = Number(row[2])
    if (!row[0] || !Number.isFinite(c) || c <= 0) continue
    out.push([row[0], c])
  }
  return out
}

// ── 新浪（A 股；第四家独立公司，作为链条末端兜底）────────────────────────────

/**
 * 两个坑：
 *   ① 响应是 `[{day:"2026-09-21",open:"…"}]` —— key **不带引号**，直接 JSON.parse 会炸；
 *   ② 只有 1023 根上限（约 4 年），且**不含盘中那根**（EOD 口径）。
 * 所以它只适合「拿最近一段」，全历史交给官方源/快照。
 */
export async function fetchSina(def: IndexDef, o: FetchOptions): Promise<FetchResult | null> {
  if (def.market !== 'cn') return null
  const sym = eastAsiaSymbol(def)
  if (!sym) return null
  const want = Math.min(o.wantRecent ?? 60, 1023)
  const url =
    'https://money.finance.sina.com.cn/quotes_service/api/json_v2.php/CN_MarketData.getKLineData' +
    `?symbol=${sym}&scale=240&ma=no&datalen=${want}`
  try {
    const text = await getText(url, 'https://finance.sina.com.cn/')
    // 裸 key → 合法 JSON
    const json = JSON.parse(text.replace(/([a-zA-Z_][a-zA-Z0-9_]*)\s*:/g, '"$1":')) as {
      day?: string
      close?: string
    }[]
    const rows = json
      .filter((r) => r?.day && Number.isFinite(Number(r.close)))
      .map((r) => [r.day as string, Number(r.close)] as [string, number])
    if (rows.length < 10) {
      console.error(`[sina] 只拿到 ${rows.length} 根（${def.id}）`)
      return null
    }
    rows.sort((a, b) => a[0].localeCompare(b[0]))
    return {
      dates: rows.map(([d]) => Number(d.replace(/-/g, ''))),
      closes: rows.map(([, c]) => c),
      label: `新浪财经（${sym}）`,
    }
  } catch (e) {
    console.error(`[sina] 取数异常（${def.id}）：${e instanceof Error ? e.message : String(e)}`)
    return null
  }
}

// ── 中证指数官网（沪深300 / 中证A500 / 中证500 / 科创50 的编制方自己）────────────

/**
 * 官方源，权威且免费，但：
 *   · **只有收盘后**才有当天数据（盘中拿不到实时那根）→ 只能当兜底；
 *   · 有 WAF：本机连打约 10 次即 403、冷却 ≥4 分钟（边缘低频单发是通的）；
 *   · 会给「请求起始日」塞一条占位行（OHLC 全 null、close=1000 基点）→ 必须过滤，
 *     不过滤会把 1000 当成指数点位存进序列。
 * 单次响应上限 6000 行，全历史要按 5 年窗口分页。
 */
export async function fetchCsindex(def: IndexDef, o: FetchOptions): Promise<FetchResult | null> {
  const code = bareCode(def)
  if (def.market !== 'cn' || !code) return null
  const today = ymd(beijingToday())

  const windows: [number, number][] = []
  if (o.full) {
    for (let y = 2004; y <= Math.floor(today / 10000); y += 5) {
      windows.push([y * 10000 + 101, Math.min((y + 4) * 10000 + 1231, today)])
    }
  } else {
    windows.push([ymd(new Date(beijingToday().getTime() - 120 * 86400_000)), today])
  }

  const dates: number[] = []
  const closes: number[] = []
  try {
    for (const [s, e] of windows) {
      const url = `https://www.csindex.com.cn/csindex-home/perf/index-perf?indexCode=${code}&startDate=${s}&endDate=${e}`
      const text = await getText(url, 'https://www.csindex.com.cn/')
      const json = JSON.parse(text) as { data?: { tradeDate: string; open: number | null; close: number | null }[] }
      for (const row of json?.data ?? []) {
        // 占位行：OHLC 全 null（只有 close=基点 1000）—— 见上面的注释
        if (row.open === null || row.close === null) continue
        dates.push(Number(row.tradeDate))
        closes.push(row.close)
      }
      if (windows.length > 1) await sleep(PAGE_GAP_MS * 2)
    }
  } catch (e) {
    console.error(`[csindex] 取数异常（${def.id}）：${e instanceof Error ? e.message : String(e)}`)
    return null
  }

  const minBars = o.full ? 1000 : 10
  if (dates.length < minBars) {
    console.error(`[csindex] 只拿到 ${dates.length} 根（${def.id}，需要 ≥${minBars}）`)
    return null
  }
  return { dates, closes, label: `中证指数官网（${code}）` }
}

// ── 国证指数官网（创业板指的编制方）──────────────────────────────────────────

/**
 * 与中证官网同类，两个差异：
 *   · 日期要 `YYYY-MM-DD`（中证是 `YYYYMMDD`）；
 *   · 返回**倒序**（首行是最新），且同样带一条基点占位行。
 * 字段名在 `data.item` 里（数组形式），要按下标映射。
 */
export async function fetchCnindex(def: IndexDef, o: FetchOptions): Promise<FetchResult | null> {
  const code = bareCode(def)
  if (def.market !== 'cn' || !code) return null
  const today = ymd(beijingToday())
  const start = o.full ? 20100101 : ymd(new Date(beijingToday().getTime() - 120 * 86400_000))
  const url =
    'https://hq.cnindex.com.cn/market/market/getIndexDailyDataWithDataFormat' +
    `?indexCode=${code}&startDate=${dash(start)}&endDate=${dash(today)}&frequency=day`
  try {
    const text = await getText(url, 'https://www.cnindex.com.cn/')
    const json = JSON.parse(text) as { data?: { item?: string[]; data?: (number | string | null)[][] } }
    const item = json?.data?.item ?? []
    const rows = json?.data?.data ?? []
    const iOpen = item.indexOf('open')
    const iClose = item.indexOf('close')
    const iTs = item.indexOf('timestamp')
    if (iOpen < 0 || iClose < 0 || iTs < 0) {
      console.error(`[cnindex] 字段结构不认识（${def.id}）：${item.join(',')}`)
      return null
    }
    const dates: number[] = []
    const closes: number[] = []
    for (const row of rows) {
      // 占位行：open/close 为 null（只剩基点 1000）
      if (row[iOpen] === null || row[iClose] === null) continue
      dates.push(Number(String(row[iTs]).replace(/-/g, '')))
      closes.push(Number(row[iClose]))
    }
    const minBars = o.full ? 1000 : 10
    if (dates.length < minBars) {
      console.error(`[cnindex] 只拿到 ${dates.length} 根（${def.id}，需要 ≥${minBars}）`)
      return null
    }
    // 倒序 → 升序
    const order = dates.map((_, i) => i).sort((a, b) => dates[a] - dates[b])
    return {
      dates: order.map((i) => dates[i]),
      closes: order.map((i) => closes[i]),
      label: `国证指数官网（${code}）`,
    }
  } catch (e) {
    console.error(`[cnindex] 取数异常（${def.id}）：${e instanceof Error ? e.message : String(e)}`)
    return null
  }
}

// ── 东方财富（带盘中实时值，但会被按路径封 IP → 降级为备源）────────────────────

/**
 * 官网那个 `push2his.eastmoney.com` 从 CF 边缘 100% 返回 520（2026-09-16 实测），
 * 编号集群节点（1./2.）当时能用 —— 2026-09-24 复测**三个 host 全 520**，
 * 连本机住宅 IP 连打之后也被掐。所以它现在是备源，不是主源。
 */
const EASTMONEY_KLINE_HOSTS = [
  'https://1.push2his.eastmoney.com',
  'https://2.push2his.eastmoney.com',
  'https://push2his.eastmoney.com',
]

export async function fetchEastmoney(def: IndexDef, o: FetchOptions): Promise<FetchResult | null> {
  const path =
    '/api/qt/stock/kline/get' +
    `?secid=${encodeURIComponent(def.symbol)}` +
    '&fields1=f1,f2,f3,f4,f5,f6' +
    '&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61' +
    '&klt=101&fqt=1&beg=0&end=20500101&lmt=1000000'

  for (const host of EASTMONEY_KLINE_HOSTS) {
    try {
      const text = await getText(host + path, 'https://quote.eastmoney.com/')
      const json = JSON.parse(text) as { data?: { klines?: string[] } }
      const klines = json?.data?.klines
      if (!klines?.length) {
        console.error(`[eastmoney] ${host} 返回成功但无 klines（${def.id}）`)
        continue
      }
      const dates: number[] = []
      const closes: number[] = []
      for (const row of klines) {
        // 每行：日期,开,收,高,低,成交量,成交额,振幅,涨跌幅,涨跌额,换手率
        const parts = row.split(',')
        if (parts.length < 3) continue
        const d = Number(parts[0].replace(/-/g, ''))
        const c = Number(parts[2])
        if (!Number.isFinite(d) || !Number.isFinite(c) || c <= 0) continue
        dates.push(d)
        closes.push(c)
      }
      const minBars = o.full ? 1000 : 10
      if (dates.length < minBars) {
        console.error(`[eastmoney] ${host} 历史太短（${def.id}：${dates.length} 根）`)
        continue
      }
      return { dates, closes, label: `东方财富（${def.symbol}）` }
    } catch (e) {
      // 不 rethrow：本循环的语义是「这个 host 不行就换下一个」，
      // 三个都不行时用 null 告诉上层去走兜底链。
      console.error(`[eastmoney] ${host} 取数异常（${def.id}）：${e instanceof Error ? e.message : String(e)}`)
    }
  }
  return null
}

// ── Yahoo（美股 / 日经；一直是稳的，保持主源）────────────────────────────────

/** 统一从 1948 年拉起，保证 200 日均线有足够预热期 */
const YAHOO_START_UNIX = Math.floor(Date.UTC(1948, 0, 1) / 1000)

export async function fetchYahoo(def: IndexDef, o: FetchOptions): Promise<FetchResult | null> {
  const end = Math.floor(Date.now() / 1000) + 86400
  const hosts = ['https://query1.finance.yahoo.com', 'https://query2.finance.yahoo.com']
  for (const host of hosts) {
    try {
      const url =
        `${host}/v8/finance/chart/${encodeURIComponent(def.symbol)}` +
        `?period1=${YAHOO_START_UNIX}&period2=${end}&interval=1d&events=div%2Csplit`
      const text = await getText(url, 'https://finance.yahoo.com/')
      const json = JSON.parse(text) as {
        chart?: {
          result?: {
            timestamp?: number[]
            indicators?: { quote?: { close?: (number | null)[] }[] }
          }[]
        }
      }
      const result = json?.chart?.result?.[0]
      const stamps = result?.timestamp
      const closes = result?.indicators?.quote?.[0]?.close
      if (!stamps?.length || !closes?.length) continue
      const dates: number[] = []
      const values: number[] = []
      for (let i = 0; i < stamps.length; i++) {
        const c = closes[i] ?? Number.NaN
        if (!Number.isFinite(c) || c <= 0) continue
        const d = new Date(stamps[i] * 1000)
        dates.push(d.getUTCFullYear() * 10000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate())
        values.push(c)
      }
      const minBars = o.full ? 1000 : 10
      if (dates.length < minBars) continue
      return { dates, closes: values, label: `Yahoo Finance chart API（${def.symbol}）` }
    } catch (e) {
      console.error(`[yahoo] ${host} 取数异常（${def.id}）：${e instanceof Error ? e.message : String(e)}`)
    }
  }
  return null
}

/** 源 id → fetcher。编排层按 `IndexDef.providers` 的顺序依次调用 */
export const PROVIDERS: Record<ProviderId, (def: IndexDef, o: FetchOptions) => Promise<FetchResult | null>> = {
  yahoo: fetchYahoo,
  eastmoney: fetchEastmoney,
  tencent: fetchTencent,
  sina: fetchSina,
  csindex: fetchCsindex,
  cnindex: fetchCnindex,
}
