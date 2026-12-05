/**
 * 服务端数据源（server-only，禁止被客户端代码导入）。
 *
 * 策略：
 *   1. 内存缓存（同一 isolate 复用，TTL 内直接命中）
 *   2. Cloudflare Cache API（跨 isolate 共享，TTL 内直接命中）
 *   3. 实时拉取实时源：美股 / 日经225 走 Yahoo Finance chart API，
 *      A 股 / 港股走东方财富 push2his（按指数注册表里的 provider 派发）
 *   4. 全部失败 → 回落到打包进 bundle 的离线快照，看板永不空白
 *
 * 之所以要「打包快照」兜底：Cloudflare Worker 出口是机房 IP，
 * Yahoo 对机房 IP 有限流/风控的可能。只要快照在，页面就永远有数据，
 * 只是会标记为「离线快照」。
 *
 * 新增指数时，除了在 registry.ts 加一行，还要在这里补一条 ?raw 导入
 * 并跑一次 `npm run seed` 生成对应的 CSV 快照。
 */
import a500Seed from '~/data/a500-daily.csv?raw'
import chinextSeed from '~/data/chinext-daily.csv?raw'
import star50Seed from '~/data/star50-daily.csv?raw'
import csi500Seed from '~/data/csi500-daily.csv?raw'
import hs300Seed from '~/data/hs300-daily.csv?raw'
import hsiSeed from '~/data/hsi-daily.csv?raw'
import hstechSeed from '~/data/hstech-daily.csv?raw'
import n225Seed from '~/data/n225-daily.csv?raw'
import nasdaqSeed from '~/data/nasdaq-daily.csv?raw'
import sp500Seed from '~/data/sp500-daily.csv?raw'
import { dropIncompleteLastBar } from './calendar'
import { PROVIDERS, type FetchResult } from './providers.server'
import {
  PROVIDER_LABEL,
  indexByIdOrDefault,
  type IndexDef,
  type IndexId,
  type ProviderId,
} from './registry'
import { mergeRecentBars, parseCsv } from './series'

export interface DailyData {
  dates: number[]
  closes: number[]
  /**
   * live     —— 本次请求从实时源抓到
   * cached   —— 实时源不可达，取自 KV 里的「上次成功抓取」
   * snapshot —— KV 也没有，退到构建时内置的离线快照
   */
  source: 'live' | 'cached' | 'snapshot'
  provider: string
  fetchedAt: string
}

/** 每个指数一份离线快照。key 必须与 registry 里的 id 一致 */
const SEEDS: Record<string, string> = {
  sp500: sp500Seed,
  nasdaq: nasdaqSeed,
  hs300: hs300Seed,
  a500: a500Seed,
  csi500: csi500Seed,
  chinext: chinextSeed,
  star50: star50Seed,
  hsi: hsiSeed,
  hstech: hstechSeed,
  n225: n225Seed,
}

/** 实时数据缓存时长（基准值）：20 分钟。日线在收盘后更新一次，够用 */
const LIVE_TTL_SECONDS = 20 * 60
/** 非实时兜底源（KV 缓存 / 内置快照）的内存缓存时长：5 分钟，好让实时源恢复后尽快切回去 */
const FALLBACK_TTL_SECONDS = 5 * 60

/**
 * 每个指数的缓存时长加一点**确定性抖动**（±20%）。
 *
 * 为什么：10 个指数如果 TTL 完全同步，每 20 分钟会有一次「集体到期」，
 * 而一次页面加载会同时给它们取数 → 对同一个源形成 7 连发（正是被限流的形状，
 * 社区对腾讯的修法也是「节流 + 退避」）。抖动后到期时刻错开，一次加载最多刷新一两个。
 * 用按 id 哈希而不是随机：同一个指数每次算出的 TTL 一样，便于推理与复现。
 */
function ttlSecondsFor(id: string, base: number): number {
  let h = 0
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) % 997
  return Math.round(base * (0.8 + (h % 400) / 1000))
}

interface MemoryEntry {
  at: number
  data: DailyData
}
const memory = new Map<string, MemoryEntry>()
const seedMemo = new Map<string, { dates: number[]; closes: number[] }>()

function cfCache(): Cache | null {
  try {
    const c = (globalThis as unknown as { caches?: { default?: Cache } }).caches
    return c?.default ?? null
  } catch {
    return null
  }
}

function isFresh(entry: MemoryEntry, id: string): boolean {
  const ttl = entry.data.source === 'live' ? ttlSecondsFor(id, LIVE_TTL_SECONDS) : FALLBACK_TTL_SECONDS
  return Date.now() - entry.at < ttl * 1000
}

function cacheUrl(id: string): string {
  // v3: DailyData 增加成交额（amounts）字段；v2 是 nasdaq 从综合指数换为 NDX
  return `https://deviation-monitor.internal/daily-v3/${id}`
}

async function readPlatformCache(id: string): Promise<DailyData | null> {
  const cache = cfCache()
  if (!cache) return null
  try {
    const hit = await cache.match(cacheUrl(id))
    if (!hit) return null
    const payload = (await hit.json()) as DailyData
    if (!payload?.dates?.length) return null
    const ttl = payload.source === 'live' ? ttlSecondsFor(id, LIVE_TTL_SECONDS) : FALLBACK_TTL_SECONDS
    const age = Date.now() - Date.parse(payload.fetchedAt)
    if (!Number.isFinite(age) || age > ttl * 1000) return null
    return payload
  } catch {
    return null
  }
}

async function writePlatformCache(id: string, data: DailyData): Promise<void> {
  const cache = cfCache()
  if (!cache) return
  try {
    await cache.put(
      cacheUrl(id),
      new Response(JSON.stringify(data), {
        headers: {
          'content-type': 'application/json',
          'cache-control': 'max-age=3600',
        },
      }),
    )
  } catch {
    /* 缓存写失败不影响功能 */
  }
}

function snapshot(def: IndexDef): DailyData {
  const raw = SEEDS[def.id]
  if (!raw) throw new Error(`缺少 ${def.id} 的离线快照，请先运行 npm run seed`)

  let memo = seedMemo.get(def.id)
  if (!memo) {
    memo = parseCsv(raw)
    seedMemo.set(def.id, memo)
  }
  return {
    dates: memo.dates,
    closes: memo.closes,
    source: 'snapshot',
    provider: `内置离线快照（${PROVIDER_LABEL[def.providers[0]]} 历史数据 · ${def.symbol}）`,
    fetchedAt: new Date().toISOString(),
  }
}

/* ─────────────────── KV：把「上次成功抓取」持久化，当兜底 ─────────────────── */

/**
 * 兜底链里的第 3 层（内存缓存 → 平台缓存 → **KV** → 内置离线快照）。
 *
 * 为什么不能用平台缓存（Cache API）顶替：它是缓存、会被驱逐，而且写进去时带的
 * `cache-control: max-age=3600` 把保留期封到 1 小时。KV 是持久存储，
 * 能把兜底数据的基准从「上次部署」（内置快照是构建产物，只在重新部署时更新）
 * 变成「上次成功抓取」。
 *
 * 类型用最小自声明，刻意不依赖 `wrangler types` 生成的 worker-configuration.d.ts
 * —— 那个文件在 .gitignore 里，新克隆的仓库没有它，直接引用会让 tsc 挂掉。
 * 同理用动态 import：本地无绑定（如纯 Node 环境）时能优雅退回下一层。
 */
interface DailyKv {
  get(key: string): Promise<string | null>
  put(key: string, value: string): Promise<void>
}

/**
 * `cloudflare:workers` 里我们用到的最小面。
 *
 * `waitUntil` 是关键：不把写 promise 挂上去，它会在请求上下文结束时被取消。
 * 实测教训：初版用 `void writeKv(...)`，本地看着一切正常（读路径能拿到注入数据），
 * 但生产 KV 里什么都没写进去（`wrangler kv key get --remote` 返回 404）。
 */
interface CfWorkersBinding {
  env?: { DAILY_DATA?: DailyKv }
  waitUntil?: (promise: Promise<unknown>) => void
}

let cfModule: CfWorkersBinding | null | undefined

/**
 * 取 `cloudflare:workers` 模块（带缓存，首次之后无 I/O）。
 *
 * ⚠️ 这里的 @ts-expect-error 是必要的，不是偷懒：'cloudflare:workers' 的模块声明来自
 * `wrangler types` 生成的 worker-configuration.d.ts，而那个文件在 .gitignore 里 ——
 * 新克隆的仓库没有它，字面量 import 会让 `npm run build`（vite build && tsc --noEmit）
 * 在 tsc 环节直接挂掉。
 * 用它而不是 @ts-expect-error：后者在生成文件**存在**时会报「未使用的指令」，
 * 反而把另一种环境弄坏。
 * 也不能自己写 shim：生成文件用的是 `export =`，会与具名导出声明冲突。
 */
async function cfWorkers(): Promise<CfWorkersBinding | null> {
  if (cfModule !== undefined) return cfModule
  try {
    // biome-ignore lint/suspicious/noTsIgnore: 这里必须是 @ts-ignore，理由见上（biome 的 unsafe fix 会把它改成 @ts-expect-error，反而把另一种环境弄坏）
    // @ts-ignore 模块声明可能不存在于干净仓库
    cfModule = (await import('cloudflare:workers')) as CfWorkersBinding
  } catch {
    cfModule = null
  }
  return cfModule
}

const kvKey = (id: string) => `daily/${id}`

/** 读「上次成功抓取」。读不到（无绑定 / 无记录 / 损坏）一律返回 null，交给下一层 */
async function readKv(id: string): Promise<DailyData | null> {
  const kv = (await cfWorkers())?.env?.DAILY_DATA
  if (!kv) return null
  try {
    const raw = await kv.get(kvKey(id))
    if (!raw) return null
    const data = JSON.parse(raw) as DailyData
    if (!data?.dates?.length || !data?.closes?.length) return null
    // 存进去时它是 live，读回来必须如实改成 cached —— 否则兜底数据会冒充实时
    return { ...data, source: 'cached' }
  } catch {
    return null
  }
}

/**
 * 写「上次成功抓取」。
 *
 * 两条规则都是踩过坑才定下来的，别改：
 *
 * ① **只存已收盘的那根 K 线**（见 `calendar.ts` 的文件头）。实时源在盘中就会带上
 *    当天那根，它的「收盘价」只是当时的现价；当成收盘存进兜底层，实时源一挂，
 *    站点就会拿盘中价冒充收盘价（2026-09-24 实测：存的是 9/23 10:00 的盘中价，
 *    沪深300 4532.28 vs 真实收盘 4517.28，还把创业板指/科创50 的水位判定翻了面）。
 *    所以序列先砍掉没收盘的那根再存 —— 兜底只回答「上一个已收盘交易日是什么状态」。
 *
 * ② **按（末日, 末根收盘价, 根数）去重**。免费额度是 1000 写/天，不去重的话
 *    10 个指数 × 每 20 分钟一次实时抓取 = 720 写/天，没有余量。
 *    只按「末日推进」去重是不够的：盘中每 20 分钟抓一次，末日一整天不变，
 *    于是存下来的是当天**第一次**抓到的盘中价（就是这个 bug 的来源）。
 *    根数进 key 是为了**自愈缺口**（见 ③）：并集把洞补上时根数会变，必须重写。
 *
 * ③ **与上一条记录做并集**（2026-09-24 补）。源给的序列可能有缺口（实测 sp500 的
 *    KV 里缺 20260922 —— 某次抓取的响应就少那一根），原样覆盖会让缺口永久化，
 *    进而让均线窗口错位（dev60 与完整历史算出来差 0.075pp，是 `verify.mjs` 的对拍
 *    抓到的）。规矩与 build-seed 的并集合并一致：重叠日期以新数据为准（采纳源的
 *    更新/修正），新数据没有的旧日期保留 —— **历史不许变小、不许有洞**。
 */
async function putKv(kv: DailyKv, def: IndexDef, data: DailyData): Promise<void> {
  const key = kvKey(def.id)
  const closed = dropIncompleteLastBar(def.market, data.dates, data.closes, new Date())

  const prev = await kv.get(key)
  // 读回来的是上次写的 JSON；内容坏了就当「没有上一条」—— 宁可多写一次，
  // 也不能因为一条坏记录把写入卡死（那样就永远停在旧快照上了）
  const prevMap = new Map<number, number>()
  let prevLast: number | undefined
  let prevClose: number | undefined
  if (prev) {
    try {
      const p = JSON.parse(prev) as DailyData
      for (let i = 0; i < (p.dates?.length ?? 0); i++) prevMap.set(p.dates[i], p.closes[i])
      prevLast = p?.dates?.at(-1)
      prevClose = p?.closes?.at(-1)
    } catch {
      prevMap.clear()
    }
  }

  const merged = new Map(prevMap)
  for (let i = 0; i < closed.dates.length; i++) merged.set(closed.dates[i], closed.closes[i])
  const dates = [...merged.keys()].sort((a, b) => a - b)
  const closes = dates.map((d) => merged.get(d) as number)
  const lastDate = dates.at(-1)
  const lastClose = closes.at(-1)
  // 全被砍光（数据只有一根且还没收盘）→ 没有可兜底的收盘数据，不写
  if (lastDate === undefined || lastClose === undefined) return

  // 旧记录可能是「按旧规则存下的盘中价」：末日相同但收盘价不同 → 会走到写入，自愈
  if (prevLast === lastDate && prevClose === lastClose && prevMap.size === merged.size) return
  await kv.put(key, JSON.stringify({ ...data, dates, closes }))
}

/**
 * 把写挂到请求生命周期上异步执行（`waitUntil`），不阻塞响应。
 * 无绑定（纯 Node 环境）直接跳过；`waitUntil` 不可用时退回 `await`（至少不丢写）。
 */
async function scheduleKvWrite(def: IndexDef, data: DailyData): Promise<void> {
  const cf = await cfWorkers()
  const kv = cf?.env?.DAILY_DATA
  if (!cf || !kv) return
  const task = putKv(kv, def, data).catch((err) => {
    // 写失败不影响主流程：下一次实时抓取成功还有机会写。
    // 但必须留痕 —— 2026-09-24 排查「KV 里怎么存着盘中价」时，这一层是静默的，
    // 只能靠猜（东财那次的教训一模一样：静默失败让定位多花了几个小时）。
    console.error(`[kv] 写 ${def.id} 失败：${err instanceof Error ? err.message : String(err)}`)
  })
  try {
    if (cf.waitUntil) {
      cf.waitUntil(task)
      return
    }
  } catch {
    /* waitUntil 在非请求上下文会抛，退回 await */
  }
  await task
}

/**
 * 源健康状态（每个 isolate 一份，进程内）。
 *
 * 为什么要有冷却：被限流的源你越捶它、封禁越会续期。失败一次就让它歇 5 分钟，
 * 这段时间用别的源，比「每次都从第一个源开始重试」健康得多。
 */
interface SourceHealth {
  lastCall: number
  failUntil: number
  lastError?: string
}
const sourceHealth = new Map<ProviderId, SourceHealth>()

/** 同一源相邻请求的最小间隔。并发突发正是触发限流的形状（社区对腾讯的修法也是节流 + 退避） */
const MIN_SOURCE_GAP_MS = 1200
/** 某源失败后的冷却时长 */
const SOURCE_COOLDOWN_MS = 5 * 60_000
/** 每次实时抓取向源索要的最近根数：够合并 + 连续性校验（≥3 根重叠）用即可 */
const RECENT_BARS = 60

function inCooldown(id: ProviderId): boolean {
  return (sourceHealth.get(id)?.failUntil ?? 0) > Date.now()
}

/**
 * 每个源一条串行队列：**同一源永远最多 1 笔在途请求**，且相邻请求间隔 ≥ MIN_SOURCE_GAP_MS。
 *
 * ⚠️ 两个坑都踩过（2026-09-24）：
 *   ① 旧写法「读 lastCall → await sleep → 写 lastCall」有并发竞态：多个指数的 loadDaily
 *      是并发的，同一 tick 里它们读到同一个 lastCall、算出同一个 wait，于是几笔请求几乎
 *      同时出发，节流形同虚设 —— 现在槽位**同步预留**；
 *   ② 只预留槽位还不够：槽位之间只隔了间隔，而一笔慢请求（如 1s）还没回来时，
 *      下一笔已经出发 → 仍有 2 笔在途。所以再用队列把「整段请求」也串起来。
 * 冷启动代价：7 个标的全部要刷新时约 8 秒（6×1.2s + 抓取耗时）；平时被
 * TTL 抖动打散后一次只刷一两个，约 1~2 秒。
 */
const sourceQueue = new Map<ProviderId, Promise<unknown>>()

async function withSourceSlot<T>(id: ProviderId, fn: () => Promise<T>): Promise<T> {
  const run = async (): Promise<T> => {
    // 同步预留槽位：下一个排队者会基于我更新后的 lastCall 再排一段
    const h = sourceHealth.get(id) ?? { lastCall: 0, failUntil: 0 }
    const start = Math.max(Date.now(), h.lastCall + MIN_SOURCE_GAP_MS)
    h.lastCall = start
    sourceHealth.set(id, h)
    const wait = start - Date.now()
    if (wait > 0) await new Promise((r) => setTimeout(r, wait))
    return fn()
  }
  const prev = sourceQueue.get(id) ?? Promise.resolve()
  // 前一笔失败也要轮到下一笔，所以两种结局都接着排
  const next = prev.then(run, run)
  sourceQueue.set(
    id,
    next.then(
      () => undefined,
      () => undefined,
    ),
  )
  return next
}

function noteSourceResult(id: ProviderId, ok: boolean, reason?: string): void {
  const h = sourceHealth.get(id) ?? { lastCall: Date.now(), failUntil: 0 }
  if (ok) {
    h.failUntil = 0
    h.lastError = undefined
  } else {
    h.failUntil = Date.now() + SOURCE_COOLDOWN_MS
    h.lastError = reason
  }
  sourceHealth.set(id, h)
}

/**
 * 实时抓取：按 registry 的 `providers` 顺序轮换，返回**第一个通过连续性校验**的源。
 *
 * 三道闸门，缺一不可：
 *   ① 冷却中的源直接跳过（不捶被限流的源）；
 *   ② 串行 + 最小间隔（消灭并发突发）；
 *   ③ 取回来的「最近一段」与本地历史做合并 + 连续性校验（`mergeRecentBars`），
 *      数值对不上就拒绝该源换下一个 —— 防止某个源悄悄改口径把序列污染。
 * 全部源都不可用时返回 null，由调用方回落 KV / 内置快照。
 */
async function fetchLive(
  def: IndexDef,
  base: { dates: number[]; closes: number[] },
): Promise<DailyData | null> {
  for (const id of def.providers) {
    if (inCooldown(id)) {
      console.log(`[source] ${id} 冷却中，跳过（${def.id}）`)
      continue
    }
    let r: FetchResult | null = null
    try {
      // 槽位内才发请求：同一源 1 笔在途 + ≥1.2s 间隔（见 withSourceSlot）
      r = await withSourceSlot(id, () => PROVIDERS[id](def, { wantRecent: RECENT_BARS }))
    } catch (e) {
      // fetcher 内部已经各自 catch 过；这里兜底，保证一个源的意外不会带崩整条链
      console.error(`[source] ${id} 抛错（${def.id}）：${e instanceof Error ? e.message : String(e)}`)
    }
    if (!r) {
      noteSourceResult(id, false, '取数失败')
      continue
    }
    const merged = mergeRecentBars(base, r)
    if (!merged.ok) {
      noteSourceResult(id, false, merged.reason)
      console.error(`[source] ${id} 的 ${def.id} 数据被连续性校验拒绝：${merged.reason}`)
      continue
    }
    noteSourceResult(id, true)
    return {
      dates: merged.dates,
      closes: merged.closes,
      source: 'live',
      provider: r.label,
      fetchedAt: new Date().toISOString(),
    }
  }
  return null
}

/**
 * 本地历史底座（合并 + 校验的参照物）：取 KV 与内置快照里更完整/更新的那一份。
 * KV 是「上次成功抓取」，通常比构建时的快照新；快照则是最后一道兜底。
 */
/**
 * 本地历史底座（合并 + 校验的参照物）：**快照与 KV 的并集**，重叠日期以 KV 为准（更新）。
 *
 * 为什么不取「更新的那一份」就完事：KV 是「上次成功抓取」的原始序列，源给的数据有缺口时
 * 缺口会被存进去（2026-09-24 实测：sp500 的 KV 里缺 20260922，于是 MA60 窗口错位、
 * dev60 与完整历史算出来差 0.075pp —— `verify.mjs` 的对拍抓到的）。快照是经过对拍的
 * 完整历史，缺口必须从它补回来 —— **底座宁可完整，不要「最新但有洞」**。
 */
function pickBase(kv: DailyData | null, snap: DailyData): { dates: number[]; closes: number[] } {
  const merged = new Map<number, number>()
  for (let i = 0; i < snap.dates.length; i++) merged.set(snap.dates[i], snap.closes[i])
  if (kv) {
    for (let i = 0; i < kv.dates.length; i++) merged.set(kv.dates[i], kv.closes[i])
  }
  const dates = [...merged.keys()].sort((a, b) => a - b)
  return { dates, closes: dates.map((d) => merged.get(d) as number) }
}


/**
 * 取某个指数的日线数据，按四级兜底：
 *   ① 内存缓存（实时，≤20min）
 *   ② 平台缓存（实时，≤20min）
 *   ③ KV（上次成功抓取；比构建时内置的快照新）
 *   ④ 内置离线快照（构建产物，只在重新部署时更新）
 * 非法 id 回落到默认指数（页面路由会先做 404 校验）。
 */
export async function loadDaily(indexId: string): Promise<DailyData> {
  const def = indexByIdOrDefault(indexId)

  const memo = memory.get(def.id)
  if (memo && isFresh(memo, def.id)) return memo.data

  const cached = await readPlatformCache(def.id)
  if (cached) {
    memory.set(def.id, { at: Date.parse(cached.fetchedAt), data: cached })
    return cached
  }

  // 实时抓取：按 registry 的 providers 顺序轮换。
  // 底座（KV / 快照里更新那份）既当「只给最近一段」的源的合并对象，也当连续性校验的参照。
  // KV 只读这一次，失败时直接复用它当兜底，不重复读。
  const kvData = await readKv(def.id)
  const live = await fetchLive(def, pickBase(kvData, snapshot(def)))
  if (live) {
    memory.set(def.id, { at: Date.now(), data: live })
    await writePlatformCache(def.id, live)
    // 异步写 KV，不阻塞响应；只在（末日, 收盘价）变化时真写（见 putKv）
    await scheduleKvWrite(def, live)
    return live
  }

  // 所有源都不可用：先试 KV（上次成功抓取），再落内置离线快照
  const data = kvData ?? snapshot(def)
  memory.set(def.id, { at: Date.now(), data })
  return data
}

/** 强制忽略缓存（调试用） */
export async function loadDailyFresh(indexId: string): Promise<DailyData> {
  memory.delete(indexByIdOrDefault(indexId).id)
  return loadDaily(indexId)
}

export type { IndexId }

/* ─────────────────────── 通用 JSON 缓存（内存 + Cache API） ─────────────────── */

const payloadMemo = new Map<string, { at: number; value: unknown }>()

/**
 * 把「算一次很贵」的结果缓存起来。
 * Worker 免费版每个请求 CPU 有上限，命中缓存时几乎不消耗 CPU。
 */
export async function cachedJson<T>(
  key: string,
  ttlSeconds: number,
  produce: () => Promise<T>,
): Promise<T> {
  const memo = payloadMemo.get(key)
  if (memo && Date.now() - memo.at < ttlSeconds * 1000) return memo.value as T

  const cache = cfCache()
  // v18: `actionBinding()` 没触发时改按价格口径选最近水位（与 service.ts 的
  //      CACHE_VERSION v21 同步）—— 结构没变但 binding / bindingDev 的值变了。
  // v16: OverviewRow 瘦身（总览改收件箱后不再需要 analog / spark / close 等），
  //      载荷结构变更，与 service.ts 的 CACHE_VERSION v20 同步递增。
  // v13: `pickBase`/`putKv` 改并集（补上 KV 缺失的 K 线）—— 结构没变但值变了，
  //      与 service.ts 的 CACHE_VERSION 同步递增（详见那边的 v15 注释）
  // v12: OverviewRow 加 `fetchedAt`（载荷结构变更，与 service.ts 的 CACHE_VERSION 同步）
  // v11: 缓存 key 里加上「末根收盘价」（见 service.ts 的 CACHE_VERSION 注释）——
  //      payload 结构没变，但同一交易日内盘中价一变 key 就得变，
  //      否则会把当天第一次算出来的值钉住一整天
  // v10: 行动水位重标（两半段都要 ≥+3pp），四只 A 股指数的 action 值变了
  // v9: 同类位置改 episode 级口径 + 95% 置信区间（着色改看区间，不看点估计）；
  //     OverviewRow 的 analogSamples 拆成 analogDays/analogEpisodes，HorizonStat 加 wins/n
  // v8: 行动水位补了三格（nasdaq dev60 / hs300 dev60 / a500 dev60），
  //     status 与 eraSummary 里的水位相关字段值变了
  // v7: 指数集合从 7 个变 10 个（新增恒生指数 / 恒生科技 / 日经225），
  //     /api/all 的 count 与总览行数都变了
  // v6: 兜底链加 KV 层，DataMeta.source 多出 'cached' 状态
  // v5: payload 结构变更（SignalLevel 去 actionable、改拎 waterTriggered）
  // v4: 同行位置改展示超额（excess20）而非裸胜率
  // v18: 极简改版，DashboardPayload 删掉 hist / 四张阈值表 / analogs / eraSummary /
  //      baseline / chartMarks（证据页下线）。与 CACHE_VERSION 23 同步递增。
  const url = `https://deviation-monitor.internal/payload/v19/${key}`
  if (cache) {
    try {
      const hit = await cache.match(url)
      if (hit) {
        const value = (await hit.json()) as T
        payloadMemo.set(key, { at: Date.now(), value })
        return value
      }
    } catch {
      /* 忽略缓存读失败 */
    }
  }

  const value = await produce()
  payloadMemo.set(key, { at: Date.now(), value })
  if (cache) {
    try {
      await cache.put(
        url,
        new Response(JSON.stringify(value), {
          headers: {
            'content-type': 'application/json',
            'cache-control': `max-age=${ttlSeconds}`,
          },
        }),
      )
    } catch {
      /* 忽略缓存写失败 */
    }
  }
  return value
}
