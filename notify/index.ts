/**
 * 偏离度看板 · 触发通知 worker
 *
 * 职责只有一个：定时读站点的公开接口 `/api/all`，在触发状态变化时推送到微信。
 *
 * 运行时间：**每工作日北京 10:00 与 15:20**（= UTC 02:00 / 07:20）——
 * 只在用户指定的这两个时间点跑，所以盘中触发又当天收复的情况不会被通知。
 * 15:20 而非 15:00：收盘后 20 分钟拿到的才是已定格的收盘价，临界日不摇摆。
 *
 * ⚠️ **cron 只是闹钟，哪天、哪个时点真正算数由本文件的闸门决定**（见第 8 条）：
 * 配置里写的是**每天**两次（`0 2 * * *` / `20 7 * * *`，星期字段刻意留 `*`），
 * 周末与不在窗口内的触发都在代码里跳过。这个分工是 2026-10-12 改的，为了修掉
 * 「周五一次都没跑过、周日却在跑」那个线上事实。
 *
 * 为什么必须是独立 worker：站点 worker 的 main 是
 * `@tanstack/react-start/server-entry`（框架托管入口，见根 wrangler.jsonc），
 * 没有地方挂 scheduled handler。所以这里与站点解耦，只依赖一个公开 HTTP 接口。
 *
 * 九条设计约束（都是踩过的坑，别改）：
 *
 * 1. **判定「是否触发」的口径不在本文件里。** 直接用接口返回的 `actionable` ——
 *    它的唯一真相来源是站点 `src/lib/indices/stats.ts` 的 `waterTriggered()`。
 *    在这里重算一遍就会造出第二套判定（站点 2026-09 刚为同类问题返工过一次：
 *    「触发关注」标记曾同时存在分位口径与阈值口径，两者公开打架）。
 *
 * 2. **同一件事最多推 2 次。** 状态变化时推第 1 条；下一个时间点若状态仍未变，再推 1 条
 *    「再次提醒」（防止第一条被漏看）；之后静默，直到状态再次变化。
 *    每次 cron 都推 = 每天一条重复消息 = 用户屏蔽；但只推一次又容易被漏看。
 *    计数存在 KV 的 `pushes`，**状态一变就归零重算** —— 它是「同一件事」的计数，
 *    不是「今天」的计数。
 *
 *    提醒只在「当前确实有指数在水位下」时发（`current.length > 0`）：如果最后一条是
 *    「已解除」、现在一个都不在水位下，再提醒一次「当前触发 0 个」是纯噪声。
 *
 * 3. ⚠️ **「推送成功」不等于「送达」。** 实测（2026-09-22）：虾推啥对**错误 token**
 *    与**完全不存在**的 token 同样返回 `HTTP 200` + `{"code":200,"message":"Message Queue
 *    Success"}`。所以本 worker 只能确认「消息已进队列」，**无法**从响应判断微信端是否
 *    真的收到。能暴露的失败只有「网络层异常 / 非 200 / 响应 code ≠ 200」这几种 ——
 *    它们都意味着请求根本没被受理。真正的送达验证只有一次机会：首次运行那条
 *    「监控已启用」消息。若没收到，第一件事是检查 XTUIS_TOKEN。
 *
 * 4. **发送成功才写 KV。** 顺序反了的话，一次网络抖动就会让「新触发」被记成已通知，
 *    通知永久丢失 —— KV 里存的是「上次状态」，不是「待办队列」。
 *
 * 5. **不 import 站点任何代码。** `notify/` 要能独立部署，也不能依赖 `~/*` 别名
 *    （wrangler 不解析它）。三个格式化小函数因此在这里手抄了一份，
 *    真相来源是 `src/lib/format.ts`，改那边记得同步这里。
 *
 * 6. **数据不可信时宁可不报。** `/api/all` 每个指数都带 `meta.source`
 *    （`live` / `cached` / `snapshot`）与 `meta.fetchedAt`：`cached` = 站点刚才是从
 *    KV 兜底拿的（实时源挂了），`snapshot` = 构建时的内置快照。这类数据**不参与判定**
 *    —— 它的值可能是盘中价甚至前一天的，拿它推「新触发 / 已解除」就是假信号。
 *    2026-09-24 实测踩到：东财源被按路径封，A 股 5 个指数全退到兜底，而兜底里存的
 *    是前一日 10:00 的盘中价 —— 创业板指 / 科创50 的 −4% 水位判定因此翻面，
 *    10:00 那次 cron 会推一条假的「已解除 2 个」。
 *    处理办法：不可信的指数**沿用上次已知状态**（既不推进也不判定），状态消息照常只报
 *    可信指数的变化；另外单独推一条「数据源异常」提醒（20 小时冷却一次），
 *    免得静默被误读成「一切正常」。
 *
 * 7. **取数要重试，但只重试「瞬时」那类**（2026-10-10 加，见 `fetchAll`）。
 *    站点 worker 在 CPU 预算被抽干时返回 `503 error code: 1102`（免费版 Workers 的
 *    CPU 限额 + isolate 级突发预算，重负载下约 1/4 的请求会中招）。本 worker 一天只有
 *    两次 cron、没有补跑机制，一次 503 就等于那半天的通知彻底丢失。故 429 / 5xx /
 *    网络异常重试至多 3 次（间隔 5s）；4xx 与「200 但结构不对」不重试 —— 那不是瞬时
 *    状态，重试只会把 cron 拖死，并把真故障掩盖成静默成功。
 *    自检场景 ⑯ / ⑰ 钉住这两个方向：重试后要照常推送；一直失败要抛错且不写 KV。
 *
 * 8. **「工作日 + 两个时点」在代码里判定，不赌 cron 的星期字段**（2026-10-12 加）。
 *    事实：配置里写的一直是 `1-5`（周一到周五），但线上三周的实际触发是**周日~周四** ——
 *    周五 09-25 / 10-02 / 10-09 三天零触发，周日 09-27 / 10-04 / 10-11 各跑两次。
 *    这是 cron 星期字段的「差一位」静默 bug：Cloudflare 自己的博客记过同一件事
 *    （前端 / API / 运行时几套解析器各解释各的 DOW，用户填的周一到周五在后端成了周日到周四）。
 *    所以本 worker 不再赌那个字段：cron 每天响两次，`timeGateReason()` 按**北京时间**跳过
 *    周末，并且只放行 UTC 02:00 / 07:20 前后 45 分钟的触发。
 *    窗口闸门还顺手挡住了线上那个来历不明的**残留触发**（2026-10-11、10-12 每天
 *    05:24 UTC 各一次，而 `GET /workers/scripts/…/schedules` 里根本没有它 ——
 *    与 2026-10-10 那次「记录里两条、实际每分钟一次」是同一类平台侧不一致）。
 *    闸门只拦「判定与推送」，不拦「留下运行记录」（第 9 条）。
 *
 * 9. **每次触发都留一条运行记录**（KV `last-run-v1`：cron 串、scheduledTime、
 *    判定还是跳过、跳过原因、本轮推了什么、当前触发集合）。理由：`wrangler tail`
 *    在「worker 根本没被调用」和「tail 没连上」两种情况下都是静默，2026-10-10
 *    那次排查为此白花了一整天；有了它，「今天到底跑没跑、为什么没推」只是一个
 *    可读的 KV 值。跳过的记录按 (cron, 原因) 去重 —— 残留触发万一变成每分钟一次，
 *    不能把 KV 写爆（免费额度 1000 写/天）。
 *
 * ⚠️ 2026-10-10 事故复盘（一整天没通知，根因不在本文件）：上一轮排查时用
 *    `* * * * *` 的 cron 做实时调试，改回正常 cron 后**每分钟的触发没有消失** ——
 *    Cloudflare 的 schedule 与实际触发不一致（`GET /schedules` 只返回两条，本 worker
 *    却仍每分钟被叫醒）。它每分钟打一次 `/api/all`，把站点 worker 的 CPU 预算抽干 →
 *    `/api/all` 持续 503 → 本 worker 每次都抛错、KV 一直不更新。
 *    修法：重新 `wrangler deploy -c notify/wrangler.jsonc`（约 6 分钟后触发才收敛），
 *    并用 `wrangler tail index-deviation-notify` 确认不再有每分钟的调用。
 *    **排查「通知不响」先看两件事**：tail 里有没有非 cron 时点的调用，以及站点
 *    `/api/all` 是不是在返 503 / 1102。
 *
 * 与站点的唯一契约是 `/api/all` 的响应结构，见 `src/routes/api.$indexId.ts`
 * 与 `src/lib/indices/service.ts` 的 `alertStateAll()`。
 */

const STATE_KEY = 'alert-state-v1'
/** 运行记录（上次触发干了什么）。与 STATE_KEY 分键，见 recordRun */
const RUN_KEY = 'last-run-v1'
const XTUIS_DEFAULT_ENDPOINT = 'https://wx.xtuis.cn'

/**
 * 同一件事最多推几次。
 *
 * 2 = 变化时一条 + 下一次运行时（若仍未变）再提醒一条。
 * 调大就是「多提醒几次」，调 1 就回到「只说一次」。
 */
const MAX_PUSHES = 2
/** 派发到 agent 的超时（方案 §8）—— 超时只影响分诊，不影响主通知 */
const AGENT_TIMEOUT_MS = 5000
/** agent 推送的每周配额（方案 §8）。存 ALERT_STATE，与通知计数互不干扰 */
const AGENT_PUSH_WEEK_KEY = 'agent-push-week-v1'
const AGENT_PUSH_WEEKLY_MAX = 2

/**
 * 单次出网请求的超时。
 *
 * 不是预防性设置 —— 2026-09-22 本地实测踩到过：网络挂起时 `fetch` 会一直挂着
 * （等了 180s 毫无返回），整个 cron 调用就此卡死，既没有日志也没有 KV 写入。
 * 加了超时后失败变成「10s 后抛错 → 日志留痕 → 不写 KV → 下个 cron 重试」。
 */
const FETCH_TIMEOUT_MS = 10_000

/**
 * 取数尝试次数（含第一次）。
 *
 * 为什么必须重试：站点 worker 在 CPU 预算被抽干时会返回
 * `503 error code: 1102`（2026-10-10 实测，免费版 Workers 的 CPU 限额 + isolate 级
 * 突发预算，重负载下约四分之一的请求会中招）。而本 worker 一天只有两次 cron、
 * 没有补跑机制 —— 一次 503 就等于那半天的通知彻底丢失，且要等到下一个时间点
 * 才会把状态变化补上。2026-10-09 线上就是这么连着失败了一整天。
 *
 * 3 次是把「单次失败率压到 1% 以下」与「别把 cron 拖太久」折中后的值。
 */
const FETCH_ATTEMPTS = 3

/**
 * 重试间隔。
 *
 * CPU 超限是 isolate 级状态（换个 colo / 等预算回充），几秒量级就够；
 * 指数退避在这里没有额外收益，反而会拖长 cron。
 */
const FETCH_RETRY_DELAY_MS = 5_000

/**
 * 数据可信的年龄上限。
 *
 * `source === 'live'` 已经隐含「≤ 20 分钟」（实时源那层的 TTL），这里再加一道年龄闸门，
 * 防的是「标着 live 但值是旧的」那类 bug：2026-09-24 实测过 —— `bundles` 缓存把当天
 * 第一次算出的值钉住一整天，同一秒内 `/api/n225` 会返回 66169.28 与 66185.89 两个值，
 * 两个都标 live，用户看不出差别。3 小时足够宽松，只在真出问题时才拦。
 */
const MAX_DATA_AGE_MS = 3 * 60 * 60 * 1000

/**
 * 「数据源异常」提醒的冷却：20 小时。
 *
 * 一天最多一条：源挂掉时每个 cron 都推一条就是刷屏，而完全不说又会让用户
 * 把「没消息」误读成「一切正常」。
 */
const STALE_NOTICE_COOLDOWN_MS = 20 * 60 * 60 * 1000

/**
 * 约定时点的 UTC 分钟数：02:00 与 07:20（= 北京 10:00 / 15:20）。见文件头第 8 条。
 */
const SLOT_UTC_MINUTES = [2 * 60, 7 * 60 + 20]

/**
 * 时点窗口的容差（分钟）。
 *
 * 平台实测的投递延迟 ≤1 分钟（2026-10-08 02:00:48、10-11 07:20:51、10-12 02:01:04），
 * 45 分钟足够容错，又把那个 05:24 的残留触发挡在外面（离最近窗口还有 3 小时 24 分）。
 */
const SLOT_TOLERANCE_MINUTES = 45

/** 北京时间的固定偏移（没有夏令时）。用 UTC 加固定毫秒算，不依赖运行环境时区 */
const BEIJING_OFFSET_MS = 8 * 3600 * 1000

const WEEKDAY_CN = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

/**
 * 这次触发**算不算**约定的判定时点？不算就返回原因（中文，直入日志与运行记录）。
 *
 * 两道闸门都只看触发时刻：
 *   ① 北京时间周末 —— 各市场都不开，判定没有新信息；
 *   ② 不在 UTC 02:00 / 07:20 窗口内 —— 挡平台残留/幽灵触发（文件头第 8 条）。
 * 闸门只决定「要不要判定与推送」，不影响留下运行记录（第 9 条）。
 */
function timeGateReason(at: number): string | null {
  const bj = new Date(at + BEIJING_OFFSET_MS)
  const wd = bj.getUTCDay()
  if (wd === 0 || wd === 6) return `北京时间${WEEKDAY_CN[wd]}，非交易日`
  const utc = new Date(at)
  const utcMin = utc.getUTCHours() * 60 + utc.getUTCMinutes()
  if (!SLOT_UTC_MINUTES.some((s) => Math.abs(utcMin - s) <= SLOT_TOLERANCE_MINUTES)) {
    return `不在约定时点（UTC ${utc.toISOString().slice(11, 16)}，约定 02:00 / 07:20）`
  }
  return null
}

/**
 * 本次触发的时刻。
 *
 * 生产上就是平台给的 `scheduledTime`；`.smoke/notify-check.mjs` 用
 * `TEST_FORCE_SCHEDULED_TIME`（epoch ms）把它钉死，于是「周末跳过 / 窗口外跳过 /
 * 窗口内放行」三条分支都能离线确定性地测到 —— 否则只能等真实的星期与钟点凑巧。
 * 生产配置里没有这个变量（不在 wrangler.jsonc 的 vars 里），闸门不可能被外部关掉。
 */
function scheduledAt(event: ScheduledEventLike, env: Env): number {
  const forced = Number(env.TEST_FORCE_SCHEDULED_TIME)
  if (Number.isFinite(forced) && forced > 0) return forced
  const t = Number(event.scheduledTime)
  return Number.isFinite(t) && t > 0 ? t : Date.now()
}

/**
 * KV 的结构类型。
 *
 * 刻意手写而不用 `KVNamespace` 全局类型：那来自 `wrangler types` 生成的
 * `worker-configuration.d.ts`，而它在 `.gitignore` 里 —— 干净仓库没有它，
 * 用了会让 `tsc --noEmit` 直接挂掉（站点侧 `source.server.ts` 的 `cloudflare:workers`
 * import 也踩过同一个坑）。本 worker 的 KV 绑定（ALERT_STATE）与站点（DAILY_DATA）
 * 也不同，那个生成的 Env 本来就不适用。
 */
interface KVLike {
  get(key: string): Promise<string | null>
  put(key: string, value: string): Promise<void>
}

interface Env {
  ALERT_STATE: KVLike
  /** 虾推啥 token，走 secret：`wrangler secret put XTUIS_TOKEN -c notify/wrangler.jsonc` */
  XTUIS_TOKEN: string
  /**
   * 推送端点，**只给测试用**：`.smoke/notify-check.mjs` 把它指向本地桩，
   * 这样自检不会真的往微信发消息。生产不设这个变量，走下面的默认值。
   */
  XTUIS_ENDPOINT?: string
  /** 站点地址。默认线上；本地对拍时可指向 preview（见 wrangler.jsonc 的 vars） */
  SITE_BASE: string
  /**
   * **只给自检用**：把本次触发的时刻钉死成给定的 epoch ms，用来离线测闸门的三条分支。
   * 生产不设这个变量（它不在 wrangler.jsonc 的 vars 里），所以线上闸门永远看真实的 scheduledTime。
   */
  TEST_FORCE_SCHEDULED_TIME?: string
  /**
   * service binding 到 `index-deviation-agent`（生产走它，不经公网）。
   * 本地自检用下面两个覆盖。
   */
  AGENT?: { fetch: (input: string, init?: RequestInit) => Promise<Response> }
  /** **只给自检用**：把 agent 指向本地桩。生产不设 */
  AGENT_URL?: string
  /** 与 agent worker 共享的调用凭证（两端各 `wrangler secret put AGENT_SECRET`） */
  AGENT_SECRET?: string
}

interface ScheduledEventLike {
  scheduledTime: number
  cron: string
}

/** 只用到 waitUntil。不 import workers-types：这个 worker 是独立构建的小文件 */
interface WaitUntilLike {
  waitUntil(promise: Promise<unknown>): void
}

/** `/api/all` 里本 worker 用到的字段（只声明用到的，多余字段忽略） */
interface Flag {
  key: string
  label: string
  value: number
  threshold: number | null
  triggered: boolean
}

interface ApiIndexState {
  indexId: string
  name: string
  date: number
  close: number
  dev60: number
  dev200: number
  actionable: boolean
  flags: Flag[]
  market: string
  currency: string
  /** 数据来源与抓取时刻。判定前必须先看它，见文件头第 6 条 */
  meta?: { source?: string; fetchedAt?: string }
  /**
   * 下面四项是站点 2026-11 新增的载荷（方案 §4.1）。本 worker **只搬运不解释** ——
   * 形状由 agent 侧的 zod 校验，这里跟着站点走，避免两处各维护一份类型。
   */
  stats?: unknown
  prior?: unknown
  window?: unknown
  hints?: string[]
}

interface ApiAllPayload {
  ok: boolean
  count: number
  indices: ApiIndexState[]
}

interface AlertState {
  /** 上次运行后处于触发状态的指数 id（排序后存，便于人工比对 KV） */
  triggered: string[]
  /** 上次成功推送后写回的 UTC 时刻 */
  updatedAt: string
  /**
   * 当前这条「状态变化」已经推送了几次（≤ MAX_PUSHES）。
   * 状态一变就归零重算，所以它是「同一件事」的计数，不是「今天」的计数。
   */
  pushes: number
  /** 上次推「数据源异常」提醒的时刻（UTC ISO），用于冷却。老记录里没有这个字段 */
  staleNotifiedAt?: string
}

// ── 格式化：手抄自 src/lib/format.ts（那边是真相来源，改动同步两处）──────────────

function fmtPoint(v: number, digits = 2): string {
  if (!Number.isFinite(v)) return '—'
  return v.toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })
}

function fmtPct(v: number, digits = 2): string {
  if (!Number.isFinite(v)) return '—'
  return `${v > 0 ? '+' : ''}${v.toFixed(digits)}%`
}

/** YYYYMMDD → 2026-09-22。这是「交易日」不是时间戳，直接按数字拆位，不做时区换算 */
function fmtDate(ymd: number): string {
  if (!Number.isFinite(ymd)) return '—'
  const s = String(ymd)
  return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`
}

/**
 * ISO 时刻 → 北京时间的 `MM-DD HH:mm`。
 *
 * 站点的 `fetchedAt` 是 UTC ISO 串，**不能直接切字符串当本地时间用**（差 8 小时，
 * 凌晨那几个小时会跨日）。北京时间没有夏令时，固定 +8 即可。
 */
function fmtBeijing(iso: string | undefined): string {
  const t = Date.parse(iso ?? '')
  if (!Number.isFinite(t)) return '未知'
  const s = new Date(t + 8 * 3600 * 1000).toISOString()
  return `${s.slice(5, 10)} ${s.slice(11, 16)}`
}

/**
 * 该指数的数据是否可信到能拿来做判定。
 *
 * 缺 `meta` 的响应按不可信处理 —— 宁可不说，也不拿不确定的数据报警。
 */
function trusted(i: ApiIndexState): boolean {
  const m = i.meta
  if (!m || m.source !== 'live') return false
  const at = Date.parse(m.fetchedAt ?? '')
  return Number.isFinite(at) && Date.now() - at <= MAX_DATA_AGE_MS
}

/** `meta.source` → 人话。与站点 `Blocks.tsx` / `index.tsx` 的文案同义 */
const SOURCE_LABEL: Record<string, string> = {
  cached: '缓存（实时源不可达，用的是上次成功抓取）',
  snapshot: '内置离线快照（实时源不可达且没有缓存）',
}

// ── 取数与推送 ──────────────────────────────────────────────────────────

/**
 * 「值得再试一次」的取数失败。
 *
 * 判据：网络异常 / 超时（调用方抛的就是这个）/ HTTP 429 / HTTP 5xx。
 * 这三类都只说明「这一刻拿不到」，换一次请求、落到别的 isolate 上就好。
 *
 * 4xx（429 除外）与「200 但结构不对」刻意**不**重试：那不是瞬时状态，
 * 再试一次还是一样的结果，只会把 cron 拖死。
 */
class TransientFetchError extends Error {}

/**
 * 取一次 `/api/all`。失败时抛错；可重试的那类抛 `TransientFetchError`。
 */
async function fetchAllOnce(env: Env): Promise<ApiAllPayload> {
  const url = new URL('/api/all', env.SITE_BASE).toString()
  let res: Response
  try {
    res = await fetch(url, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    })
  } catch (err) {
    throw new TransientFetchError(
      `GET ${url} 失败（${FETCH_TIMEOUT_MS / 1000}s 超时或网络异常）：${err instanceof Error ? err.message : String(err)}`,
    )
  }
  const body = await res.text()
  if (!res.ok) {
    const msg = `GET ${url} → HTTP ${res.status}：${body.slice(0, 200)}`
    if (res.status === 429 || res.status >= 500) throw new TransientFetchError(msg)
    throw new Error(msg)
  }
  let json: ApiAllPayload
  try {
    json = JSON.parse(body) as ApiAllPayload
  } catch {
    throw new Error(`GET ${url} → 响应不是 JSON：${body.slice(0, 200)}`)
  }
  if (json.ok !== true || !Array.isArray(json.indices)) {
    throw new Error(`GET ${url} → 响应结构异常：${body.slice(0, 200)}`)
  }
  return json
}

/**
 * 取数（带有限重试）。
 *
 * 只对 `TransientFetchError` 重试，其它错误（4xx / 结构异常）立刻抛给上层 ——
 * 上层的行为是「不写 KV、把 invocation 标记成失败」，这正是我们想要的：
 * 一次真故障不该被重试掩盖成静默成功（见文件头第 6 条与自检场景 ⑥/⑰）。
 */
async function fetchAll(env: Env): Promise<ApiAllPayload> {
  let lastErr: unknown
  for (let attempt = 1; attempt <= FETCH_ATTEMPTS; attempt++) {
    try {
      return await fetchAllOnce(env)
    } catch (err) {
      lastErr = err
      if (!(err instanceof TransientFetchError) || attempt === FETCH_ATTEMPTS) throw err
      console.log(
        `[notify] 第 ${attempt}/${FETCH_ATTEMPTS} 次取数失败，${FETCH_RETRY_DELAY_MS / 1000}s 后重试：${err instanceof Error ? err.message : String(err)}`,
      )
      await new Promise((r) => setTimeout(r, FETCH_RETRY_DELAY_MS))
    }
  }
  // 不可达（循环内一定 return 或 throw），留给类型收尾
  throw lastErr
}

async function readState(env: Env): Promise<AlertState | null> {
  const raw = await env.ALERT_STATE.get(STATE_KEY)
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as AlertState
    if (!Array.isArray(parsed?.triggered)) return null
    // 旧格式（没有 pushes）当作 0：升级后的第一次运行应当照常推一条，而不是静默
    return { ...parsed, pushes: typeof parsed.pushes === 'number' ? parsed.pushes : 0 }
  } catch {
    // KV 里是坏值（手工改过 / 旧格式）：按「无状态」处理，本轮走首次运行分支。
    // 刻意不抛错 —— 抛了就会永远卡在同一个坏值上，连自愈的机会都没有。
    console.error(`[notify] KV ${STATE_KEY} 不是合法 JSON，本轮按无状态处理`)
    return null
  }
}

async function writeState(env: Env, state: AlertState): Promise<void> {
  await env.ALERT_STATE.put(STATE_KEY, JSON.stringify(state))
}

/**
 * 运行记录：一次触发干了什么。写在自己的 key 里，**不进 alert-state**。
 *
 * 为什么不能塞进 `alert-state-v1`：那个键的语义是「上次触发状态」，「状态没变就不写」，
 * 而这里要回答的恰恰是「今天到底跑没跑」—— 混在一起会让两个语义互相污染。
 */
interface RunRecord {
  /** 落库时刻（UTC） */
  at: string
  /** 平台传入的 cron 串。记录与实际不一致时，它就是证据（见文件头第 8 条） */
  cron: string
  /** 平台传入的触发时刻（UTC），闸门就是按它判的 */
  scheduledTime: string
  verdict: 'judged' | 'skipped'
  /** verdict=skipped 时才有：为什么不算约定的判定时点 */
  reason?: string
  /** 本轮是否真的发出去了消息（含「数据源异常」提醒） */
  pushed: boolean
  /** 推的是什么，用来看「这条为什么是提醒而不是新触发」；'none' = 判定了但本轮静默 */
  kind?: 'first-run' | 'change' | 'reminder' | 'stale-notice' | 'none'
  /** 判定后的触发集合 / 状态计数器，用来看「为什么静默」 */
  triggered?: string[]
  pushes?: number
  /** 取数/推送失败时的错误信息（本轮没写成 alert-state） */
  error?: string
}

/**
 * 写运行记录。**任何情况下都不允许它把主流程搞挂** —— 它只是诊断。
 *
 * 跳过类记录按 (cron, reason) 去重：残留触发若变成每分钟一次（2026-10-10 事故的形状），
 * 不去重会把 KV 免费额度（1000 写/天）打穿。判定类的记录量极小（每天 ≤3 条），不去重。
 */
async function recordRun(env: Env, rec: RunRecord): Promise<void> {
  try {
    if (rec.verdict === 'skipped') {
      const prevRaw = await env.ALERT_STATE.get(RUN_KEY)
      if (prevRaw) {
        try {
          const prev = JSON.parse(prevRaw) as RunRecord
          if (prev.verdict === 'skipped' && prev.cron === rec.cron && prev.reason === rec.reason) return
        } catch {
          // 坏值：直接覆盖
        }
      }
    }
    await env.ALERT_STATE.put(RUN_KEY, JSON.stringify(rec))
    console.log(`[notify] 运行记录：${JSON.stringify(rec)}`)
  } catch (err) {
    console.error(`[notify] 写运行记录失败：${err instanceof Error ? err.message : String(err)}`)
  }
}

/** 推送。注意 URL 里带 token，任何日志都不要打印 url 本身 */
async function push(env: Env, text: string, desp: string): Promise<void> {
  if (!env.XTUIS_TOKEN) throw new Error('缺少 XTUIS_TOKEN secret，未发送')
  const endpoint = env.XTUIS_ENDPOINT || XTUIS_DEFAULT_ENDPOINT
  const qs = new URLSearchParams({ text, desp }).toString()
  let res: Response
  try {
    res = await fetch(`${endpoint}/${env.XTUIS_TOKEN}.send?${qs}`, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    })
  } catch (err) {
    // 注意：这里的错误信息**不能**带上 url —— 它含 token
    throw new Error(
      `虾推啥请求失败（${FETCH_TIMEOUT_MS / 1000}s 超时或网络异常）：${err instanceof Error ? err.message : String(err)}`,
    )
  }
  const body = await res.text()
  if (!res.ok) throw new Error(`虾推啥 HTTP ${res.status}：${body.slice(0, 200)}`)
  let code: unknown
  try {
    code = (JSON.parse(body) as { code?: unknown }).code
  } catch {
    code = undefined
  }
  // 见文件头第 3 条：code=200 只代表进了队列。这里仍要校验，
  // 因为 code ≠ 200 说明请求压根没被受理，那种情况必须让本轮失败、下轮重试。
  if (code !== 200) throw new Error(`虾推啥 code=${String(code)}：${body.slice(0, 200)}`)
}

// ── 文案 ───────────────────────────────────────────────────────────────

/** 一行描述：名称 + 点位 + 已跌破的水位口径 */
function describe(i: ApiIndexState): string {
  const hit = i.flags.filter((f) => f.triggered)
  const parts = hit.map((f) => {
    const side = f.key === 'dev60' ? '60 日' : '200 日'
    const cur = f.key === 'dev60' ? i.dev60 : i.dev200
    const lvl = f.threshold === null ? '无水位' : fmtPct(f.threshold, 0)
    return `${side} ${fmtPct(cur)}（水位 ${lvl}）`
  })
  const tail = parts.length > 0 ? parts.join(' / ') : '触发'
  return `${i.name} ${fmtPoint(i.close)} · ${tail}`
}

/** 一条推送的正文与消息体（三个 builder 的统一返回） */
interface Msg {
  text: string
  desp: string
}

function buildMessage(a: {
  siteBase: string
  firstRun: boolean
  /** 需要在正文里逐条列出的指数（首次运行 = 当前全部触发，之后 = 本次新触发） */
  highlight: ApiIndexState[]
  releasedIds: string[]
  byId: Map<string, ApiIndexState>
  triggeredCount: number
  total: number
  date: number
  /** 本轮因数据源异常未参与判定的指数个数，>0 时加一行尾注 */
  staleCount: number
}): Msg {
  const lines: string[] = []
  let text: string

  if (a.firstRun) {
    text = '偏离度看板 · 监控已启用'
    lines.push(`当前触发 ${a.triggeredCount} / ${a.total} 个指数`, '')
  } else if (a.highlight.length > 0 && a.releasedIds.length > 0) {
    text = `偏离度看板 · 新触发 ${a.highlight.length} 个 / 解除 ${a.releasedIds.length} 个`
  } else if (a.highlight.length > 0) {
    text = `偏离度看板 · 新触发 ${a.highlight.length} 个`
  } else {
    text = `偏离度看板 · 已解除 ${a.releasedIds.length} 个`
  }

  for (const i of a.highlight) {
    lines.push(describe(i), `${a.siteBase}/i/${i.indexId}`, '')
  }
  for (const id of a.releasedIds) {
    const i = a.byId.get(id)
    lines.push(`已回到水位之上：${i ? describe(i) : id}`, `${a.siteBase}/i/${id}`, '')
  }
  lines.push(...staleFooter(a.staleCount), `数据 ${fmtDate(a.date)}`)
  return { text, desp: lines.join('\n').trimEnd() }
}

/**
 * 「再次提醒」：状态没变，但上一次推送可能被漏看。
 *
 * 刻意不复述「新触发 / 已解除」这种事件措辞 —— 那会让人以为又发生了一次。
 * 提醒说的是**当前状态**：这些指数现在还在水位下。
 */
function buildReminder(a: {
  siteBase: string
  current: ApiIndexState[]
  total: number
  date: number
  staleCount: number
}): Msg {
  const text = `偏离度看板 · 再次提醒 · 当前触发 ${a.current.length} 个`
  const lines: string[] = [`当前触发 ${a.current.length} / ${a.total} 个指数`, '']
  for (const i of a.current) {
    lines.push(describe(i), `${a.siteBase}/i/${i.indexId}`, '')
  }
  lines.push(...staleFooter(a.staleCount), `数据 ${fmtDate(a.date)}`)
  return { text, desp: lines.join('\n').trimEnd() }
}

/**
 * 状态消息的尾注：本轮有指数因数据源异常未参与判定。
 *
 * 不写这行的话，用户会把「本次只报了 1 个变化」误读成「全部 10 个都判过了」。
 */
function staleFooter(staleCount: number): string[] {
  return staleCount > 0 ? [`另有 ${staleCount} 个指数本轮数据源异常、未参与判定`] : []
}

/**
 * 「数据源异常」提醒：本轮有指数取不到实时数据，判定沿用上次状态。
 *
 * 这条消息存在的意义：**静默不等于正常**。没有它的话，实时源挂掉的那些天里
 * 用户收不到任何消息，会误以为「一直没触发」。20 小时冷却一次，不刷屏。
 */
function buildStaleNotice(a: {
  siteBase: string
  stale: ApiIndexState[]
  total: number
  date: number
}): Msg {
  const text = `偏离度看板 · 数据源异常 ${a.stale.length} 个指数本轮未判定`
  const lines: string[] = [
    `这 ${a.stale.length} / ${a.total} 个指数本轮取不到实时数据，判定沿用上次状态（**不代表它们现在一定在水位下**）：`,
    '',
  ]
  for (const i of a.stale) {
    const src = SOURCE_LABEL[i.meta?.source ?? ''] ?? `未知来源（${i.meta?.source ?? '无 meta'}）`
    lines.push(
      `${i.name} · ${src} · 上次抓取 ${fmtBeijing(i.meta?.fetchedAt)}（北京）`,
      `${a.siteBase}/i/${i.indexId}`,
      '',
    )
  }
  lines.push(`数据 ${fmtDate(a.date)}`)
  return { text, desp: lines.join('\n').trimEnd() }
}

// ── 告警外接 agent（方案 §2.5 / §4.2 / §9.3）─────────────────────────────

/**
 * 派发给 agent 的事件。字段与方案 §4.2 一一对应；`stats` / `prior` / `window`
 * 从载荷原样搬（`unknown`），形状由 agent 的 zod 把关 —— notify 不解释它们。
 *
 * `tdSinceLastEvent` 恒为 null：那是 agent 侧的台账知识（它才知道上一次同类事件）。
 * `context` 恒为 null：基本面由 L2 会话自己现取，站点不提供。
 */
interface AgentEvent {
  eventId: string
  kind: 'enter' | 'exit'
  asOf: number
  index: { id: string; name: string; market: string; currency: string }
  trigger: {
    ma: 'dev60' | 'dev200' | null
    level: number | null
    dev: number
    tdSinceLastEvent: number | null
  }
  window: unknown
  stats: unknown
  prior: unknown
  context: null
  peers: Array<{ id: string; dev60: number; actionable: boolean }>
  hints: string[]
  dataTrust: { source: string; fetchedAt: string }
  lastAnalysis: null
}

/**
 * 把「本轮变化」翻译成事件。纯函数，只搬字段，不重算任何指标。
 *
 * ⚠️ `newly` 只可能来自 `trusted()` 通过的指数（见 `runOnce` 里 `current` 的构造）——
 * 数据不可信的指数沿用上次状态，永远不会变成「新触发」。所以 `data_untrusted`
 * 这个 hint 到不了这里；下面是断言而不是分支：真要有人改了上游，让它在日志里响，
 * 而不是静默发一个「数据其实不可信」的分析事件。
 */
function buildAgentEvents(
  payload: ApiAllPayload,
  newly: ApiIndexState[],
  releasedIds: string[],
  byId: Map<string, ApiIndexState>,
): AgentEvent[] {
  const peers = payload.indices.map((i) => ({
    id: i.indexId,
    dev60: i.dev60,
    actionable: i.actionable,
  }))
  const multi =
    payload.indices.filter((i) => i.actionable).length >= 3 ? ['multi_index_trigger'] : []

  const make = (kind: 'enter' | 'exit', i: ApiIndexState): AgentEvent => {
    if (!trusted(i)) {
      console.error(`[notify] ${i.indexId} 数据不可信却要派发事件，这是上游逻辑错误`)
    }
    // 绑定侧与页面一致：被触发的那条优先，两条都触发取 dev200
    const hit = i.flags.filter((f) => f.triggered)
    const side = kind === 'enter' ? (hit.find((f) => f.key === 'dev200') ?? hit[0]) : undefined
    return {
      eventId: `${kind}-${i.indexId}-${i.date}`,
      kind,
      asOf: i.date,
      index: { id: i.indexId, name: i.name, market: i.market, currency: i.currency },
      trigger: {
        ma: side ? (side.key as 'dev60' | 'dev200') : null,
        level: side ? side.threshold : null,
        dev: side ? side.value : i.dev60,
        tdSinceLastEvent: null,
      },
      window: i.window ?? null,
      stats: i.stats ?? null,
      prior: i.prior ?? null,
      context: null,
      peers,
      hints: [...(i.hints ?? []), ...multi],
      dataTrust: {
        source: i.meta?.source ?? 'unknown',
        fetchedAt: i.meta?.fetchedAt ?? '',
      },
      lastAnalysis: null,
    }
  }

  const events: AgentEvent[] = []
  for (const i of newly) events.push(make('enter', i))
  for (const id of releasedIds) {
    const i = byId.get(id)
    if (i) events.push(make('exit', i))
  }
  return events
}

/** 派发。**任何失败都只留痕，不抛出** —— 它跑在 waitUntil 里，抛了会变成未处理拒绝 */
async function dispatchAgent(env: Env, events: AgentEvent[]): Promise<void> {
  if (events.length === 0) return
  const secret = env.AGENT_SECRET
  if (!secret) {
    console.log('[notify] 未配置 AGENT_SECRET，跳过 agent 派发')
    return
  }
  const base = env.AGENT_URL?.replace(/\/+$/, '')
  const binding = env.AGENT
  if (!base && !binding) {
    console.log('[notify] 未配置 AGENT，跳过 agent 派发')
    return
  }
  for (const event of events) {
    const init: RequestInit = {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-agent-secret': secret },
      body: JSON.stringify(event),
      signal: AbortSignal.timeout(AGENT_TIMEOUT_MS),
    }
    try {
      const res = base
        ? await fetch(`${base}/event`, init)
        : await binding!.fetch('https://agent.internal/event', init)
      if (!res.ok) {
        console.error(`[notify] agent 拒收 ${event.eventId}：HTTP ${res.status}`)
      } else {
        console.log(`[notify] agent 已接收 ${event.eventId}`)
      }
    } catch (err) {
      console.error(
        `[notify] agent 派发失败 ${event.eventId}：${err instanceof Error ? err.message : String(err)}`,
      )
    }
  }
}

/** ISO 周（`2026-W46`），用于 agent 推送的周配额 */
function isoWeek(d: Date): string {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()))
  const day = t.getUTCDay() || 7
  t.setUTCDate(t.getUTCDate() + 4 - day)
  const yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1))
  const week = Math.ceil(((t.getTime() - yearStart.getTime()) / 86400000 + 1) / 7)
  return `${t.getUTCFullYear()}-W${String(week).padStart(2, '0')}`
}

/**
 * 原子性说明：KV 没有 CAS，这里是读—判—写。实际调用是「每个指数的 DO 串行 +
 * 一天最多几次」的量级，接受这个精度；为此引入 DO 只为计数不划算（方案 §8）。
 */
async function takeAgentPushSlot(env: Env): Promise<boolean> {
  const week = isoWeek(new Date())
  const raw = await env.ALERT_STATE.get(AGENT_PUSH_WEEK_KEY)
  let n = 0
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as { week?: string; n?: number }
      if (parsed.week === week && Number.isFinite(parsed.n)) n = Number(parsed.n)
    } catch {
      // 坏值当作新的一周重新计数
    }
  }
  if (n >= AGENT_PUSH_WEEKLY_MAX) return false
  await env.ALERT_STATE.put(AGENT_PUSH_WEEK_KEY, JSON.stringify({ week, n: n + 1 }))
  return true
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

// ── 主流程 ─────────────────────────────────────────────────────────────

async function runOnce(
  env: Env,
  run: { event: ScheduledEventLike; at: number },
  ctx?: WaitUntilLike,
): Promise<void> {
  const payload = await fetchAll(env)
  const prev = await readState(env)
  const firstRun = prev === null
  const prevIds = new Set(prev?.triggered ?? [])

  // 不可信的指数（缓存 / 快照 / 值太旧）本轮不参与判定，沿用上次已知状态：
  // 既不把它们当「新触发」，也不把它们当「已解除」。理由见文件头第 6 条。
  const stale = payload.indices.filter((i) => !trusted(i))
  const current = payload.indices.filter((i) =>
    trusted(i) ? i.actionable : prevIds.has(i.indexId),
  )
  const currentIds = new Set(current.map((i) => i.indexId))
  const newly = current.filter((i) => !prevIds.has(i.indexId))
  const releasedIds = [...prevIds].filter((id) => !currentIds.has(id))

  // 状态变了就重新计数；没变就沿用上次的次数
  const changed = firstRun || newly.length > 0 || releasedIds.length > 0
  const pushes = changed ? 0 : (prev?.pushes ?? 0)
  const remaining = MAX_PUSHES - pushes

  const lastNoticeAt = prev?.staleNotifiedAt
  const noticeDue =
    stale.length > 0 &&
    (!lastNoticeAt || Date.now() - Date.parse(lastNoticeAt) > STALE_NOTICE_COOLDOWN_MS)

  const byId = new Map(payload.indices.map((i) => [i.indexId, i]))
  const date = payload.indices[0]?.date ?? 0

  // 告警外接 agent：只在**状态变化**时派发（方案 §2.5）。
  // 位置必须在任何 push 之前、且用 waitUntil —— agent 失败绝不能让主通知失败。
  // `firstRun` 也会走这里：那是部署后第一次运行，预期最多 10 条事件，属正常。
  if (ctx && changed) {
    const events = buildAgentEvents(payload, newly, releasedIds, byId)
    if (events.length > 0) ctx.waitUntil(dispatchAgent(env, events))
  }

  // 本轮要不要推状态消息（变了 → 报变化；没变但在水位下 → 提醒一次；否则静默）
  let msg: Msg | null = null
  if (changed) {
    msg = buildMessage({
      siteBase: env.SITE_BASE,
      firstRun,
      highlight: firstRun ? current : newly,
      releasedIds,
      byId,
      triggeredCount: currentIds.size,
      total: payload.indices.length,
      date,
      staleCount: stale.length,
    })
  } else if (remaining <= 0) {
    console.log(
      `[notify] 状态未变且已推 ${pushes} 次（上限 ${MAX_PUSHES}），静默（当前触发 ${currentIds.size}/${payload.indices.length}）`,
    )
  } else if (current.length === 0) {
    // 最后一条是「已解除」、现在一个都不在水位下时，再提醒一次「当前触发 0 个」是纯噪声
    console.log('[notify] 状态未变且当前无触发，不提醒')
  } else if (stale.length > 0) {
    // 提醒说的是「这些指数现在还在水位下」，得基于实时数据才敢说
    console.log(`[notify] 状态未变，但有 ${stale.length} 个指数数据源异常，跳过提醒`)
  } else {
    msg = buildReminder({
      siteBase: env.SITE_BASE,
      current,
      total: payload.indices.length,
      date,
      staleCount: 0,
    })
  }

  if (stale.length > 0) {
    console.log(
      `[notify] 数据源异常 ${stale.length} 个：${stale.map((i) => `${i.indexId}(${i.meta?.source ?? '无 meta'})`).join(', ')}`,
    )
  }
  // 状态消息里会带一行尾注（见 staleFooter）。把尾注内容也打进日志：
  // 否则「消息里到底写没写这行」只能靠读 KV 或看微信，自检断言不到
  if (msg && stale.length > 0) {
    console.log(`[notify] 消息尾注：${staleFooter(stale.length).join('；')}`)
  }
  if (!msg && !noticeDue) {
    // 静默也要留痕：用户问「今天为什么没推」时，答案就在这里
    await recordRun(env, runRecordOf({ run, kind: 'none', pushed: false, currentIds, pushes }))
    return
  }

  // 顺序不能反：先推、后写 KV。push 抛错时 KV 保持旧值，下次 cron 重试同一批变化。
  let staleNotifiedAt = prev?.staleNotifiedAt
  if (noticeDue) {
    const notice = buildStaleNotice({
      siteBase: env.SITE_BASE,
      stale,
      total: payload.indices.length,
      date,
    })
    await push(env, notice.text, notice.desp)
    staleNotifiedAt = new Date().toISOString()
    console.log(`[notify] 已投递数据源异常提醒：${notice.text}`)
  }
  if (msg) {
    await push(env, msg.text, msg.desp)
    console.log(
      `[notify] 已投递（第 ${pushes + 1}/${MAX_PUSHES} 次）：${msg.text}｜触发 ${currentIds.size} 个：${[...currentIds].sort().join(',') || '无'}`,
    )
  }
  await writeState(env, {
    triggered: [...currentIds].sort(),
    updatedAt: new Date().toISOString(),
    pushes: msg ? pushes + 1 : pushes,
    staleNotifiedAt,
  })
  await recordRun(
    env,
    runRecordOf({
      run,
      kind: msg ? (changed ? (firstRun ? 'first-run' : 'change') : 'reminder') : 'stale-notice',
      pushed: true,
      currentIds,
      pushes: msg ? pushes + 1 : pushes,
    }),
  )
}

/** 判定类运行记录的统一组装（跳过类直接写在 scheduled 里，字段更少） */
function runRecordOf(a: {
  run: { event: ScheduledEventLike; at: number }
  kind: RunRecord['kind']
  pushed: boolean
  currentIds: Set<string>
  pushes: number
}): RunRecord {
  return {
    at: new Date().toISOString(),
    cron: a.run.event.cron,
    scheduledTime: new Date(a.run.at).toISOString(),
    verdict: 'judged',
    pushed: a.pushed,
    kind: a.kind,
    triggered: [...a.currentIds].sort(),
    pushes: a.pushes,
  }
}

export default {
  /**
   * `POST /push`：agent 分析完把消息交回来，**复用主通知的 push()**。
   * 这个 worker 以前只有 scheduled（workers_dev: false，公开地址无用途）；
   * 现在多一个 fetch，仍然只经 service binding 可达。
   *
   * 鉴权 fail closed：没配 AGENT_SECRET 就 503，别用「应该没人知道地址」兜底。
   */
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)
    if (url.pathname !== '/push') return jsonResponse({ ok: false, error: 'not found' }, 404)
    if (request.method !== 'POST') {
      return jsonResponse({ ok: false, error: 'method not allowed' }, 405)
    }
    const secret = env.AGENT_SECRET
    if (!secret) return jsonResponse({ ok: false, error: 'not configured' }, 503)
    if (request.headers.get('x-agent-secret') !== secret) {
      return jsonResponse({ ok: false, error: 'unauthorized' }, 401)
    }

    let body: { indexId?: unknown; level?: unknown; text?: unknown; desp?: unknown }
    try {
      body = (await request.json()) as typeof body
    } catch {
      return jsonResponse({ ok: false, error: 'invalid json' }, 400)
    }
    const text = typeof body.text === 'string' ? body.text.trim() : ''
    if (!text) return jsonResponse({ ok: false, error: 'missing text' }, 400)
    if (text.length > 400) return jsonResponse({ ok: false, error: 'text too long' }, 400)
    if (!(await takeAgentPushSlot(env))) {
      return jsonResponse({ ok: false, skipped: 'quota' }, 429)
    }

    await push(env, text, typeof body.desp === 'string' ? body.desp : '')
    console.log(`[notify] agent 推送已投递：${text}`)
    return jsonResponse({ ok: true })
  },

  async scheduled(event: ScheduledEventLike, env: Env, ctx?: WaitUntilLike): Promise<void> {
    const at = scheduledAt(event, env)
    try {
      // 闸门：周末 / 非约定时点一律不判定（文件头第 8 条）。只留运行记录，不写 alert-state
      const reason = timeGateReason(at)
      if (reason !== null) {
        console.log(
          `[notify] 跳过本次触发（${reason}）：cron=${event.cron} scheduledTime=${new Date(at).toISOString()}`,
        )
        await recordRun(env, {
          at: new Date().toISOString(),
          cron: event.cron,
          scheduledTime: new Date(at).toISOString(),
          verdict: 'skipped',
          reason,
          pushed: false,
        })
        return
      }
      await runOnce(env, { event, at }, ctx)
    } catch (err) {
      // 抛出去让 invocation 标记为失败 —— Cloudflare observability 靠它，
      // 静默吞掉就只能在「没收到通知」时两眼一抹黑。
      const message = err instanceof Error ? err.message : String(err)
      console.error(`[notify] 运行失败：${message}`)
      await recordRun(env, {
        at: new Date().toISOString(),
        cron: event.cron,
        scheduledTime: new Date(at).toISOString(),
        verdict: 'judged',
        pushed: false,
        error: message,
      })
      throw err
    }
  },
}
