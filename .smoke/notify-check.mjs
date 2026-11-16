/**
 * notify worker 的状态机自检：起桩 → 起 worker → 依次换 payload 触发 cron → 断言。
 *
 * 全程离线：`SITE_BASE` 与 `XTUIS_ENDPOINT` 都指向本地桩，**不会真的往微信发消息**，
 * 也不会打线上接口。所以可以随便重复跑。
 *
 * 两轮：
 *   第一轮（①~⑰）状态机。触发时刻被 `TEST_FORCE_SCHEDULED_TIME` 钉在
 *     **周一 02:00 UTC**（约定的合法时点），所以闸门一律放行。
 *   第二轮（⑱~⑳）闸门本身。同样靠钉住触发时刻把三条分支都跑到：
 *     周日 → 跳过；周一 05:24（线上残留触发的时刻）→ 跳过；周一 02:00 → 照常判定。
 *     不钉时刻就只能等真实的星期与钟点凑巧 —— 一天里有 21 小时在窗口外，真到了
 *     窗口内又没法同时测「窗口外该跳过」（见 notify/index.ts 文件头第 8 条）。
 *
 * 覆盖二十个分支（这些分支靠等线上真实状态变化是等不到的）：
 *   ① 首次运行（KV 无状态）→ 必须发「监控已启用」，计数 = 1
 *   ② 状态未变            → 必须发「再次提醒」，计数 = 2
 *   ③ 状态仍未变          → 必须静默（同一件事最多 2 次）
 *   ④ 新增触发            → 必须发「新触发」，**计数归零重算**
 *   ⑤ 状态未变            → 「再次提醒」到第 2 次
 *   ⑥ 接口响应结构异常     → 必须抛错且**不写 KV**（否则这批变化被吞掉，永远不再通知）
 *   ⑦ 回到 ⑤ 的状态       → 必须静默 → 反证 ⑥ 没写 KV（否则计数会归零而重新提醒）
 *   ⑧ 全部解除            → 必须发「已解除」，计数归零
 *   ⑨ 状态未变且无触发     → 必须静默（不提醒「当前触发 0 个」这种纯噪声）
 *   ⑩ 触发中的指数退成缓存数据 → 只准推「数据源异常」，**不准推「新触发」**
 *   ⑪ 同一指数恢复实时且真触发 → 必须报「新触发」→ 反证 ⑩ 没把状态推进
 *   ⑫ 又退成缓存数据       → 异常提醒冷却中不重复推，且跳过「再次提醒」
 *   ⑬ 已触发指数退成「不触发的缓存数据」→ **不准推「已解除」**（2026-09-24 线上的假信号就是它）
 *   ⑭ 恢复实时且真的不触发 → 才报「已解除」→ 反证 ⑬ 没把状态推进
 *   ⑮ 可信指数变化 + 同时有指数数据源异常 → 消息要带尾注，不能装作「全都判过了」
 *
 * ⑩~⑭ 靠桩里的 `meta.source` / `meta.fetchedAt` 驱动（真实 `/api/all` 每个指数都带）。
 * 背景：2026-09-24 东财源被按路径封，A 股 5 个指数全退到 KV 兜底，而兜底里存的是
 * 前一日 10:00 的**盘中价** —— 创业板指 / 科创50 的 −4% 水位判定因此翻面，
 * 10:00 那次 cron 会推一条假的「已解除 2 个」。
 *
 * 跳过的场景额外断言「**没有**打站点接口」：闸门必须在取数之前生效，
 * 否则残留触发照样会去摇站点 worker（2026-10-10 那次每分钟触发把站点 CPU 预算抽干，
 * 就是这么来的）。
 *
 * 用法：node .smoke/notify-check.mjs
 *
 * 脚本会先清空 `notify/.wrangler/state/v3/kv`（本地模拟 KV），所以**可重复跑**：
 * 不清的话「首次运行」分支第二次跑就会被上一轮残留的状态跳过，测试静默失真。
 */
import { spawn, spawnSync } from 'node:child_process'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const REPO = process.cwd()
const STUB_DIR = resolve(REPO, '.smoke/_notify-stub')
const PAYLOAD = resolve(STUB_DIR, 'payload.json')
const LOCAL_KV = resolve(REPO, 'notify/.wrangler/state/v3/kv')
const STUB_PORT = 8799
const WORKER_PORT = 8787
const BASE = `http://127.0.0.1:${WORKER_PORT}`

const logs = { stub: [], worker: [] }
const capture = (buf, key) => {
  for (const line of String(buf).split('\n')) {
    if (line.trim()) {
      logs[key].push(line)
      if (process.env.NOTIFY_CHECK_VERBOSE) console.log(`[${key}] ${line}`)
    }
  }
}

// ── 构造 payload（字段与真实 /api/all 响应一致，见 src/routes/api.$indexId.ts）──
const entry = (indexId, name, close, dev60, dev200, a60, a200) => ({
  indexId,
  name,
  market: 'cn',
  currency: 'CNY',
  date: 20260922,
  close,
  dev60,
  dev200,
  // 真实响应里每个指数都带 meta；worker 靠它判断数据可不可信
  meta: { source: 'live', fetchedAt: new Date().toISOString() },
  actionable: (a60 !== null && dev60 <= a60) || (a200 !== null && dev200 <= a200),
  flags: [
    {
      key: 'dev60',
      label: `60 日偏离度 ≤ ${a60}%`,
      value: dev60,
      threshold: a60,
      triggered: a60 !== null && dev60 <= a60,
    },
    {
      key: 'dev200',
      label: a200 === null ? '200 日偏离度（该口径无标定水位）' : `200 日偏离度 ≤ ${a200}%`,
      value: dev200,
      threshold: a200,
      triggered: a200 !== null && dev200 <= a200,
    },
  ],
})
const wrap = (indices) => ({
  ok: true,
  generatedAt: new Date().toISOString(),
  count: indices.length,
  actionable: indices.some((i) => i.actionable),
  indices,
})

const STAR50_HIT = entry('star50', '科创50', 1665.04, -4.34, 5.25, -4, -16)
const HSTECH_HIT = entry('hstech', '恒生科技', 4438.21, -8.08, -12.1, -8, -20)
const SP500 = entry('sp500', '标普500', 7764.7, 2.15, 7.72, -7, -10)
/** 同一根条目、但处在水位之上（用来测「解除」侧） */
const STAR50_SAFE = entry('star50', '科创50', 1680.5, -3.6, 5.2, -4, -16)
/**
 * 把一条数据换成「站点刚才是从 KV 兜底拿的」：`source=cached` + 26 小时前的抓取时刻。
 * 这正是 2026-09-24 线上 A 股那 5 个指数的真实形态。
 */
const asCached = (e) => ({
  ...e,
  meta: { source: 'cached', fetchedAt: new Date(Date.now() - 26 * 3600 * 1000).toISOString() },
})

const scenarios = [
  {
    name: '① 首次运行（KV 无状态）',
    payload: wrap([STAR50_HIT, SP500]),
    http: 200,
    // 首次运行也要推送：这是唯一一次能验证「消息真的出去了」的机会
    worker: [/已投递（第 1\/2 次）.*监控已启用/],
    pushes: 1,
  },
  {
    name: '② 状态未变 → 第 2 次（再次提醒）',
    payload: wrap([STAR50_HIT, SP500]),
    http: 200,
    worker: [/已投递（第 2\/2 次）.*再次提醒/],
    pushes: 1,
  },
  {
    name: '③ 状态仍未变 → 静默（已达上限 2 次）',
    payload: wrap([STAR50_HIT, SP500]),
    http: 200,
    worker: [/已推 2 次（上限 2），静默/],
    pushes: 0,
  },
  {
    name: '④ 新增触发 hstech → 新消息，计数归零',
    payload: wrap([STAR50_HIT, HSTECH_HIT, SP500]),
    http: 200,
    worker: [/已投递（第 1\/2 次）.*新触发 1 个/],
    pushes: 1,
  },
  {
    name: '⑤ 状态未变 → 再次提醒到第 2 次',
    payload: wrap([STAR50_HIT, HSTECH_HIT, SP500]),
    http: 200,
    worker: [/已投递（第 2\/2 次）.*再次提醒/],
    pushes: 1,
  },
  {
    name: '⑥ 接口响应结构异常 → 抛错且不写 KV',
    payload: { ok: false, error: '模拟接口故障' },
    http: 500,
    worker: [/运行失败/],
    pushes: 0,
  },
  {
    name: '⑦ 回到 ⑤ 的状态 → 静默（反证 ⑥ 没写 KV）',
    payload: wrap([STAR50_HIT, HSTECH_HIT, SP500]),
    http: 200,
    // 若 ⑥ 误写了 KV，计数会被归零，这里就会变成「再次提醒」而不是静默
    worker: [/已推 2 次（上限 2），静默/],
    pushes: 0,
  },
  {
    name: '⑧ 全部解除 → 新消息，计数归零',
    payload: wrap([SP500]),
    http: 200,
    worker: [/已投递（第 1\/2 次）.*已解除 2 个/],
    pushes: 1,
  },
  {
    name: '⑨ 状态未变且无触发 → 静默（不提醒「0 个」）',
    payload: wrap([SP500]),
    http: 200,
    worker: [/当前无触发，不提醒/],
    pushes: 0,
  },
  {
    name: '⑩ 触发中的指数退成缓存数据 → 只推「数据源异常」，不推「新触发」',
    payload: wrap([asCached(STAR50_HIT), SP500]),
    http: 200,
    // ⑨ 结束时状态是「无触发」；若误信缓存数据，这里会推「新触发 1 个」
    worker: [/数据源异常 1 个/, /已投递数据源异常提醒/],
    workerNot: [/新触发/],
    pushes: 1,
  },
  {
    name: '⑪ 同一指数恢复实时且确实触发 → 报「新触发」（反证 ⑩ 没推进状态）',
    payload: wrap([STAR50_HIT, SP500]),
    http: 200,
    worker: [/已投递（第 1\/2 次）.*新触发 1 个/],
    pushes: 1,
  },
  {
    name: '⑫ 又退成缓存数据 → 冷却中不重复推异常提醒，且跳过「再次提醒」',
    payload: wrap([asCached(STAR50_HIT), SP500]),
    http: 200,
    worker: [/跳过提醒/],
    workerNot: [/已投递/],
    pushes: 0,
  },
  {
    name: '⑬ 已触发指数退成「不触发的缓存数据」→ 不得推「已解除」',
    payload: wrap([asCached(STAR50_SAFE), SP500]),
    http: 200,
    // 2026-09-24 线上假信号：兜底里存的是盘中价，把「触发」读成了「不触发」
    worker: [/跳过提醒/],
    workerNot: [/已解除/],
    pushes: 0,
  },
  {
    name: '⑭ 恢复实时且真的不触发 → 才报「已解除」（反证 ⑬ 没把状态推进）',
    payload: wrap([STAR50_SAFE, SP500]),
    http: 200,
    worker: [/已投递（第 1\/2 次）.*已解除 1 个/],
    pushes: 1,
  },
  {
    name: '⑮ 可信指数变化 + 同时有指数数据源异常 → 消息要带尾注',
    payload: wrap([asCached(STAR50_SAFE), HSTECH_HIT, SP500]),
    http: 200,
    worker: [/已投递（第 1\/2 次）.*新触发 1 个/, /消息尾注：另有 1 个指数本轮数据源异常/],
    pushes: 1,
  },
  {
    name: '⑯ 第一次取数 503、第二次成功 → 必须重试并照常推送',
    // 2026-10-09 线上真事：站点一次 CPU 超限（503 error code: 1102）就让整轮通知
    // 彻底丢失，而 cron 一天只有两次、没有补跑。重试一次就能救回来。
    failNext: 1,
    payload: wrap([STAR50_HIT, HSTECH_HIT, SP500]),
    http: 200,
    worker: [/已投递（第 1\/2 次）.*新触发 1 个/],
    // 桩这边必须真的抖过一次，否则「重试生效」是被空验的
    stub: [/\[stub\] 503 \/api\/all（注入的瞬时故障/],
    pushes: 1,
  },
  {
    name: '⑰ 连续 503（重试后仍失败）→ 抛错且不写 KV',
    failNext: 99,
    payload: wrap([STAR50_HIT, HSTECH_HIT, SP500]),
    http: 500,
    worker: [/运行失败/, /重试/],
    workerNot: [/已投递/],
    pushes: 0,
  },
]

// ── 进程管理 ───────────────────────────────────────────────────────────
function killTree(proc) {
  if (!proc || proc.killed || proc.pid === undefined) return
  if (process.platform === 'win32') {
    // wrangler 会派 workerd 子进程，只杀父进程会留下占用端口的孤儿
    spawnSync('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { stdio: 'ignore' })
  } else {
    proc.kill('SIGKILL')
  }
}

async function waitFor(url, label, timeoutMs = 90_000) {
  const t0 = Date.now()
  while (Date.now() - t0 < timeoutMs) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(3000) })
      if (res.status) return Date.now() - t0
    } catch {
      /* 还没起来 */
    }
    await sleep(600)
  }
  throw new Error(`${label} 在 ${timeoutMs}ms 内没起来`)
}

// ── 主流程 ────────────────────────────────────────────────────────────
// 先清本地 KV：否则「首次运行」分支会被上一轮残留状态吃掉（实测踩过）
await rm(LOCAL_KV, { recursive: true, force: true })
await mkdir(STUB_DIR, { recursive: true })
await writeFile(PAYLOAD, JSON.stringify(scenarios[0].payload, null, 2))

const stub = spawn('node', ['.smoke/notify-stub.mjs', String(STUB_PORT), PAYLOAD], { cwd: REPO })
stub.stdout.on('data', (b) => capture(b, 'stub'))
stub.stderr.on('data', (b) => capture(b, 'stub'))
// 桩绑不上端口（EADDRINUSE）会直接退出 —— 不拦住的话，worker 打 /api/all 全是 500，
// 自检报出十几条莫名其妙的失败，而真因只在桩的 stderr 里（2026-09-24 实测：上一次
// 手动测试剩下的桩占着 8799，15 个场景挂了 14 个，没有一条指向真因）。
let stubExitCode = null
stub.on('exit', (code) => {
  stubExitCode = code
})

/**
 * 等桩就绪 —— 与 waitFor 的差别是**盯着桩进程本身**：
 *   · 桩绑不上端口（被上一次跑剩下的桩占着）会直接退出 → 立刻报真因，不等 90 秒；
 *   · 端口被不答 HTTP 的东西占着也一样：桩退出了就不用再等它「起来」。
 * 这两种情况都会让 worker 打 /api/all 全是 500，从而报出十几条莫名其妙的失败 ——
 * 只有把真因顶到最前面才不会白查（2026-09-24 实测：15 个场景挂 14 个，
 * 没有一条指向真因，我的第一版防护也因为 waitFor 先超时而没拦住）。
 */
async function waitForStub(timeoutMs = 90_000) {
  const t0 = Date.now()
  while (Date.now() - t0 < timeoutMs) {
    if (stubExitCode !== null) {
      throw new Error(
        `桩进程已退出（code=${stubExitCode}）：端口 ${STUB_PORT} 大概率被上一次跑剩下的桩占用。桩日志：\n${logs.stub.join('\n')}`,
      )
    }
    try {
      const res = await fetch(`http://127.0.0.1:${STUB_PORT}/api/all`, {
        signal: AbortSignal.timeout(3000),
      })
      if (res.status) return
    } catch {
      /* 还没起来 */
    }
    await sleep(300)
  }
  throw new Error(`桩服务在 ${timeoutMs}ms 内没起来（端口 ${STUB_PORT}）`)
}

/**
 * 起一个 worker 进程。
 *
 * `forcedTime` 作为 `TEST_FORCE_SCHEDULED_TIME` 打进去，闸门就按它判定 ——
 * 这是「周末 / 窗口外 / 窗口内」三条分支能离线确定性测到的唯一办法
 * （`--test-scheduled` 没法指定 scheduledTime，它永远是 now）。
 */
function startWorker(forcedTime) {
  const proc = spawn(
    'node',
    [
      'node_modules/wrangler/bin/wrangler.js',
      'dev',
      '-c',
      'notify/wrangler.jsonc',
      '--test-scheduled',
      '--port',
      String(WORKER_PORT),
      '--var',
      `SITE_BASE:http://127.0.0.1:${STUB_PORT}`,
      '--var',
      `XTUIS_ENDPOINT:http://127.0.0.1:${STUB_PORT}`,
      // 给一个桩 token，让没有 notify/.dev.vars 的干净仓库也能跑这个自检
      '--var',
      'XTUIS_TOKEN:stub-token',
      // 分诊 agent 的注入口：service binding 不能用 --var 覆盖，所以 notify 特意
      // 留了 AGENT_URL（生产不设，走 binding）。桩的 /event 会记一行日志供断言。
      '--var',
      `AGENT_URL:http://127.0.0.1:${STUB_PORT}`,
      '--var',
      'AGENT_SECRET:stub-agent-secret',
      '--var',
      `TEST_FORCE_SCHEDULED_TIME:${forcedTime}`,
    ],
    { cwd: REPO },
  )
  proc.stdout.on('data', (b) => capture(b, 'worker'))
  proc.stderr.on('data', (b) => capture(b, 'worker'))
  return proc
}

/**
 * 触发一次 scheduled，并按场景的期望断言。返回问题列表（空 = 通过）。
 *
 * 断言全部只切「本轮新增」的日志：用累计计数会在注入故障后漂。
 */
async function fireAndCheck(sc) {
  await writeFile(PAYLOAD, JSON.stringify(sc.payload, null, 2))
  // 瞬时故障注入：默认 0（不注入），场景用 failNext 指定「前几次 /api/all 回 503」
  await writeFile(resolve(STUB_DIR, 'fail-next'), String(sc.failNext ?? 0), 'utf8')
  await writeFile(resolve(STUB_DIR, 'agent-fail'), String(sc.agentFail ?? 0), 'utf8')
  await sleep(300)
  const wBefore = logs.worker.length
  const sBefore = logs.stub.length

  let http
  try {
    // cron 串只进日志与运行记录，闸门看的是触发时刻（上面钉死的那个）。
    // 默认值照抄生产配置，免得自检日志里的 cron 与线上对不上。
    const res = await fetch(`${BASE}/__scheduled?cron=${encodeURIComponent(sc.cron ?? '0 2 * * *')}`, {
      signal: AbortSignal.timeout(60_000),
    })
    http = res.status
  } catch (err) {
    http = `请求失败：${err instanceof Error ? err.message : String(err)}`
  }
  await sleep(2500)

  const wLines = logs.worker.slice(wBefore).join('\n')
  const sLines = logs.stub.slice(sBefore).join('\n')
  const pushes = logs.stub.slice(sBefore).filter((l) => l.includes('.send')).length
  const apiCalls = logs.stub.slice(sBefore).filter((l) => l.includes('/api/all')).length
  const agentCalls = logs.stub.slice(sBefore).filter((l) => l.includes('/event')).length
  const problems = []
  if (http !== sc.http) problems.push(`HTTP 期望 ${sc.http}，实得 ${http}`)
  if (pushes !== sc.pushes) problems.push(`推送次数期望 ${sc.pushes}，实得 ${pushes}`)
  if (sc.stubApiCalls !== undefined && apiCalls !== sc.stubApiCalls) {
    problems.push(`桩收到的 /api/all 次数期望 ${sc.stubApiCalls}，实得 ${apiCalls}`)
  }
  if (sc.agentCalls !== undefined && agentCalls !== sc.agentCalls) {
    problems.push(`桩收到的 /event 次数期望 ${sc.agentCalls}，实得 ${agentCalls}`)
  }
  for (const re of sc.worker) {
    if (!re.test(wLines)) problems.push(`worker 日志未匹配 ${re}`)
  }
  for (const re of sc.workerNot ?? []) {
    if (re.test(wLines)) problems.push(`worker 日志不该匹配 ${re}`)
  }
  // 桩侧断言：证明「注入的故障真的发生了」，避免重试分支被空验
  for (const re of sc.stub ?? []) {
    if (!re.test(sLines)) problems.push(`桩日志未匹配 ${re}`)
  }
  for (const re of sc.stubNot ?? []) {
    if (re.test(sLines)) problems.push(`桩日志不该匹配 ${re}`)
  }
  return problems
}

// 钉死的三个触发时刻（都是 UTC）：周一 02:00 是约定时点，周日与周一 05:24 不是。
// 05:24 用的是线上那个残留触发的真实时刻 —— 它必须被判为「不该干活」。
const MON_SLOT = Date.parse('2026-10-12T02:00:00Z')
const SUN_SLOT = Date.parse('2026-10-11T02:00:00Z')
const OFF_SLOT = Date.parse('2026-10-12T05:24:00Z')
// 第一轮结束时（①~⑰ 跑完）的状态：触发集合 [star50, hstech]、计数 1
const GATE_PAYLOAD = wrap([STAR50_HIT, HSTECH_HIT, SP500])
// ⑳ 用一份「多出一个新触发」的 payload：这样它能不能推，不再取决于前面的计数
// （否则闸门真坏了、⑱⑲ 多推两次把计数吃掉之后，⑳ 会因为「已推满」而静默 ——
//  失败信息会把「闸门没拦」误报成「闸门拦正常触发」，2026-10-12 反向验证时踩到）
const GATE_NEW_PAYLOAD = wrap([
  STAR50_HIT,
  HSTECH_HIT,
  SP500,
  // 合成值：水位 -4 / -8，当前 -9.5 / -11.2 → 两个口径都破，肯定算「新触发」
  entry('hs300', '沪深300', 4300.0, -9.5, -11.2, -4, -8),
])
const gateScenarios = [
  {
    name: '⑱ 北京周日触发 → 跳过（非交易日），且不取数、不推送',
    forcedTime: SUN_SLOT,
    payload: GATE_PAYLOAD,
    http: 200,
    worker: [/跳过本次触发（北京时间周日，非交易日）/, /"verdict":"skipped"/],
    workerNot: [/已投递/],
    pushes: 0,
    stubApiCalls: 0,
  },
  {
    name: '⑲ 窗口外触发（UTC 05:24，线上残留触发的时刻）→ 跳过，且不取数',
    forcedTime: OFF_SLOT,
    payload: GATE_PAYLOAD,
    http: 200,
    worker: [/跳过本次触发（不在约定时点（UTC 05:24/, /"verdict":"skipped"/],
    workerNot: [/已投递/],
    pushes: 0,
    stubApiCalls: 0,
  },
  {
    name: '⑳ 窗口内（周一 UTC 02:00）→ 照常判定并推送（反证闸门没把正常触发一起拦掉）',
    forcedTime: MON_SLOT,
    payload: GATE_NEW_PAYLOAD,
    http: 200,
    worker: [/已投递（第 1\/2 次）.*新触发 1 个/, /"verdict":"judged"/],
    pushes: 1,
    stubApiCalls: 1,
  },
]

// ── 第三轮：agent 派发（方案 §9.3）。⑳ 之后的状态：[hs300, hstech, star50]，计数 1 ──
const HS300_HIT = entry('hs300', '沪深300', 4300.0, -9.5, -11.2, -4, -8)
const A500_HIT = entry('a500', '中证A500', 5600.0, -5.2, -11.0, -4, -10)
const CSI500_HIT = entry('csi500', '中证500', 6000.0, -9.0, -11.0, -7, -10)
const R3_BASE = wrap([STAR50_HIT, HSTECH_HIT, SP500, HS300_HIT])
const agentScenarios = [
  {
    name: '㉑ 状态未变 → 照常提醒，但不派发 agent（安静日 0 次调用）',
    forcedTime: MON_SLOT,
    payload: R3_BASE,
    http: 200,
    worker: [/已投递（第 2\/2 次）.*再次提醒/],
    pushes: 1,
    agentCalls: 0,
  },
  {
    name: '㉒ 新增触发 → 派发 1 条 agent 事件',
    forcedTime: MON_SLOT,
    payload: wrap([STAR50_HIT, HSTECH_HIT, SP500, HS300_HIT, A500_HIT]),
    http: 200,
    worker: [/agent 已接收 enter-a500-/, /已投递（第 1\/2 次）.*新触发 1 个/],
    pushes: 1,
    agentCalls: 1,
  },
  {
    name: '㉓ agent 挂掉（桩回 500）→ 主通知照常，不连坐',
    forcedTime: MON_SLOT,
    payload: wrap([STAR50_HIT, HSTECH_HIT, SP500, HS300_HIT, A500_HIT, CSI500_HIT]),
    http: 200,
    worker: [/agent 拒收 exit-csi500-|agent 拒收 enter-csi500-/, /已投递（第 1\/2 次）.*新触发 1 个/],
    pushes: 1,
    agentCalls: 1,
    agentFail: 1,
  },
]

const results = []
let worker = startWorker(MON_SLOT)
try {
  await waitForStub()
  // worker 没有 fetch handler，根路径必然 500 —— 能返回状态码就算起来了
  await waitFor(`${BASE}/`, 'worker')
  await sleep(1200)

  // 第一轮：状态机（闸门被钉在合法的周一 02:00，一律放行）
  for (const sc of scenarios) {
    results.push({ name: sc.name, problems: await fireAndCheck(sc) })
  }

  // 第二轮：闸门。每个场景都要重启 worker —— 强制时刻是启动参数
  for (const gs of gateScenarios) {
    killTree(worker)
    await sleep(800)
    worker = startWorker(gs.forcedTime)
    await waitFor(`${BASE}/`, 'worker')
    await sleep(1200)
    results.push({ name: gs.name, problems: await fireAndCheck(gs) })
  }

  // 第三轮：agent 派发。再重启一次，强制时刻回到合法时点；KV 状态沿用 ⑳ 之后
  killTree(worker)
  await sleep(800)
  worker = startWorker(MON_SLOT)
  await waitFor(`${BASE}/`, 'worker')
  await sleep(1200)
  for (const as of agentScenarios) {
    results.push({ name: as.name, problems: await fireAndCheck(as) })
  }
} finally {
  killTree(worker)
  killTree(stub)
  await sleep(600)
  await rm(STUB_DIR, { recursive: true, force: true })
}

console.log('\n════════════ notify worker 自检 ════════════')
let failed = 0
for (const r of results) {
  if (r.problems.length === 0) {
    console.log(`  ✓ ${r.name}`)
  } else {
    failed += 1
    console.log(`  ✗ ${r.name}`)
    for (const p of r.problems) console.log(`      - ${p}`)
  }
}
console.log(`\n共 ${results.length} 个场景，失败 ${failed} 个`)
console.log('提示：加 NOTIFY_CHECK_VERBOSE=1 打印 worker/桩的全部日志')
process.exit(failed === 0 ? 0 : 1)
