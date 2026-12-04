/**
 * 通知排查工具（**只读**，不部署、不改任何线上状态）：把「通知到底跑没跑、为什么没推」
 * 一次问清楚，不用再去猜。
 *
 * 为什么需要它：2026-10-09 / 10-12 两次「通知不响」的排查都是手工拼 Cloudflare 的
 * API 调用，而 `wrangler tail` 在**「worker 根本没被调用」与「tail 没连上」两种情况下
 * 同样静默**（实测：盯 100 秒零输出），照着官方那套「先 tail 看日志」的流程走只会白花时间。
 * 现在三条线索一次打印：
 *
 *   1. **cron 记录**（`GET …/schedules`）—— 注意它**可能与实际触发不一致**：
 *      2026-10-10 记录里两条、实际每分钟一次；2026-10-12 记录里两条、实际多出每天一次的
 *      05:24。所以下面的「实际调用点」才是判据，记录只是对照。
 *   2. **实际调用点**（GraphQL `workersInvocationsAdaptive`，按天列出）—— 会标出
 *      约定时点之外的触发（⚠）与工作日里缺失的时点（⚠）。
 *   3. **KV**：`alert-state-v1`（上次触发集合 + 推送计数 + 冷却）+ `last-run-v1`
 *      （上一次触发干了什么：判定还是跳过、跳过原因、推了什么）。
 *
 * 约定时点（见 notify/wrangler.jsonc 与 notify/index.ts 文件头第 8 条）：
 *   UTC 02:00 / 07:20（= 北京 10:00 / 15:20），±45 分钟窗口内，且北京时间非周末。
 *   这里**独立复算**一遍（不 import worker 的代码，避免「工具和被测对象一起错」）。
 *
 * 用法：
 *   node .smoke/notify-audit.mjs [--days=4] [--account=<id>] [--script=index-deviation-notify]
 *
 * 凭证：复用本机 wrangler 的 OAuth token（`wrangler whoami` 会打印它在哪）；
 *       想指定别的文件就设 WRANGLER_CONFIG=<path>。
 * 局限：Cloudflare 的分析数据有几分钟延迟；窗口最早那天可能不完整（工具会标注）。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const args = process.argv.slice(2)
const flag = (name, dflt) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : dflt
}
const DAYS = Number(flag('days', 4))
const SCRIPT = flag('script', 'index-deviation-notify')
const SITE_SCRIPT = 'index-deviation'

/** 约定时点（UTC 分钟数）与容差、周末判定 —— 与 worker 同口径，但独立实现 */
const SLOTS = [2 * 60, 7 * 60 + 20]
const TOL = 45
const BJ_OFFSET = 8 * 3600 * 1000
const WD_CN = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

// ── 凭证 ───────────────────────────────────────────────────────────────
// 优先环境里的 API token（`CLOUDFLARE_API_TOKEN` / `CF_API_TOKEN`）—— 本机就是用
// 这种登的（`wrangler whoami` 会写「read from the CLOUDFLARE_API_TOKEN environment variable」）。
// 旧版只去翻 wrangler 的 OAuth toml，而那份 oauth_token 早已过期：症状是
// `列账号失败：[{"code":9109,"message":"Invalid access token"}]`，
// 而同一个终端里 `wrangler deploy` 却能成功—— 看起来像 token 坏了，实际是拿错了那份。
const candidates = [
  process.env.WRANGLER_CONFIG,
  path.join(os.homedir(), 'AppData/Roaming/xdg.config/.wrangler/config/default.toml'),
  path.join(os.homedir(), '.config/.wrangler/config/default.toml'),
  path.join(os.homedir(), '.wrangler/config/default.toml'),
].filter(Boolean)

let token = process.env.CLOUDFLARE_API_TOKEN || process.env.CF_API_TOKEN || null
let tokenFrom = token ? '环境变量 CLOUDFLARE_API_TOKEN' : null
for (const c of token ? [] : candidates) {
  if (!fs.existsSync(c)) continue
  const m = fs.readFileSync(c, 'utf8').match(/oauth_token\s*=\s*"([^"]+)"/)
  if (m) {
    token = m[1]
    tokenFrom = c
    break
  }
}
if (!token) {
  console.error('读不到 wrangler 的 OAuth token。先 `wrangler whoami` 确认登录，或设 WRANGLER_CONFIG=<path>')
  process.exit(2)
}

const H = { authorization: `Bearer ${token}`, 'content-type': 'application/json' }
const api = async (url, init) => {
  const r = await fetch(url.startsWith('http') ? url : `https://api.cloudflare.com/client/v4${url}`, {
    headers: H,
    ...init,
  })
  const body = await r.json().catch(() => null)
  if (!body) {
    throw new Error(`${url} → HTTP ${r.status}（非 JSON；token 过期时跑一次 wrangler whoami 刷新）`)
  }
  return body
}

const accounts = await api('/accounts')
if (!accounts.success) {
  console.error(
    `列账号失败：${JSON.stringify(accounts.errors)}\n（token 大概过期了：跑一次 wrangler whoami 会自动刷新）`,
  )
  process.exit(2)
}
const ACCOUNT = flag('account', accounts.result?.[0]?.id ?? '')
const accountName = accounts.result?.find((a) => a.id === ACCOUNT)?.name ?? '(未知)'
if (!ACCOUNT) {
  console.error('拿不到 account id，用 --account=<id> 指定')
  process.exit(2)
}

const fmtBj = (iso) => {
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return '—'
  return new Date(t + BJ_OFFSET).toISOString().slice(5, 16).replace('T', ' ')
}
const utcMin = (iso) => {
  const d = new Date(iso)
  return d.getUTCHours() * 60 + d.getUTCMinutes()
}
const bjWeekday = (iso) => new Date(Date.parse(iso) + BJ_OFFSET).getUTCDay()
const nearSlot = (iso) => SLOTS.some((s) => Math.abs(utcMin(iso) - s) <= TOL)

console.log(`通知排查 · 账号 ${accountName}（${ACCOUNT}）· 脚本 ${SCRIPT}`)
console.log(`token 来自 ${tokenFrom}`)
console.log(`本机现在：${new Date().toISOString()}（北京 ${fmtBj(new Date().toISOString())}）\n`)

// ── 1. cron 记录 ───────────────────────────────────────────────────────
console.log('=== ① cron 记录（GET …/schedules；⚠ 可能与实际触发不一致）===')
for (const s of [SCRIPT, SITE_SCRIPT]) {
  const r = await api(`/accounts/${ACCOUNT}/workers/scripts/${s}/schedules`)
  const list = r.result?.schedules ?? []
  console.log(
    `  ${s}: ${list.length === 0 ? '（无）' : list.map((x) => x.cron).join(' | ')}` +
      (s === SCRIPT ? '' : '  ← 站点 worker 本来就该没有 cron'),
  )
}

// ── 2. 实际调用点 ──────────────────────────────────────────────────────
const since = new Date(Date.now() - DAYS * 86400_000).toISOString()
const until = new Date(Date.now() + 3600_000).toISOString()
const q = `query($a:string!,$s:string!,$from:Time!,$to:Time!){viewer{accounts(filter:{accountTag:$a}){workersInvocationsAdaptive(limit:10000,filter:{scriptName:$s,datetime_geq:$from,datetime_leq:$to},orderBy:[datetime_ASC]){dimensions{datetime status}sum{requests errors}}}}}`
const gql = await api('/graphql', {
  method: 'POST',
  body: JSON.stringify({ query: q, variables: { a: ACCOUNT, s: SCRIPT, from: since, to: until } }),
})
if (gql.errors) {
  console.error(`GraphQL 出错：${JSON.stringify(gql.errors)}`)
  process.exit(2)
}
const rows = gql.data?.viewer?.accounts?.[0]?.workersInvocationsAdaptive ?? []

/** 按北京日分组：通知的「当天」用北京时间读最自然 */
const byDay = new Map()
for (const r of rows) {
  const day = new Date(Date.parse(r.dimensions.datetime) + BJ_OFFSET).toISOString().slice(0, 10)
  if (!byDay.has(day)) byDay.set(day, [])
  byDay.get(day).push({
    iso: r.dimensions.datetime,
    at: fmtBj(r.dimensions.datetime),
    status: r.dimensions.status,
    requests: r.sum.requests,
  })
}

console.log(`\n=== ② 实际调用点（近 ${DAYS} 天，按北京日分组；时刻为 UTC）===`)
console.log('   约定：每天 UTC 02:00 / 07:20 各响一次（±45 分钟窗口）；窗口外的触发 = 平台残留触发 ⚠')
const anomalies = []
const days = [...byDay.keys()].sort()
for (const day of days) {
  const list = byDay.get(day).sort((a, b) => a.iso.localeCompare(b.iso))
  // 中午前后取星期，避开「北京日 ≠ UTC 日」的边界
  const wd = bjWeekday(`${day}T04:00:00Z`)
  const isWeekend = wd === 0 || wd === 6
  const offSlot = list.filter((x) => !nearSlot(x.iso))
  const failed = list.filter((x) => x.status !== 'success')
  const missing = []
  if (!isWeekend) {
    for (const s of SLOTS) {
      if (!list.some((x) => Math.abs(utcMin(x.iso) - s) <= TOL)) {
        missing.push(`${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`)
      }
    }
    if (missing.length) anomalies.push(`${day}（${WD_CN[wd]}）缺少约定时点的触发：${missing.join(' / ')} UTC`)
  }
  if (offSlot.length) {
    anomalies.push(`${day} 有 ${offSlot.length} 次窗口外触发（首次 ${offSlot[0].iso.slice(11, 16)} UTC）`)
  }
  if (list.length > 6) {
    anomalies.push(`${day} 触发次数异常多：n=${list.length} —— 像是残留 cron 在反复叫醒`)
  }
  // 正常日子逐个列出；异常多的时候印墙没有意义，改成概述
  const detail =
    list.length === 0
      ? '（无）'
      : list.length > 6
        ? `${list[0].iso.slice(11, 16)}–${list.at(-1).iso.slice(11, 16)} UTC 共 ${list.length} 次` +
          `（窗口外 ${offSlot.length}、非成功 ${failed.length}）`
        : list
            .map(
              (x) =>
                `${x.iso.slice(11, 16)}Z${x.status === 'success' ? '' : `!${x.status}`}${nearSlot(x.iso) ? '' : '⚠'}`,
            )
            .join('  ')
  console.log(
    `  ${day} ${WD_CN[wd]}${isWeekend ? '（周末：应只触发、不应判定）' : ''} n=${list.length}` +
      `${missing.length && !isWeekend ? `  ⚠ 缺 ${missing.join('/')}` : ''}\n      ${detail}`,
  )
}
console.log(`  窗口下限 ${since.slice(0, 16)}Z 起算，最早那天可能不完整`)

// ── 3. KV ─────────────────────────────────────────────────────────────
console.log('\n=== ③ KV（alert-state-v1 / last-run-v1）===')
const kv = await api(`/accounts/${ACCOUNT}/storage/kv/namespaces`)
const ns = (kv.result ?? []).find((n) => n.title?.includes('ALERT') || n.title?.includes('alert'))
if (!ns) {
  console.log('  （找不到 ALERT_STATE 命名空间，跳过）')
} else {
  const stateRaw = await api(`/accounts/${ACCOUNT}/storage/kv/namespaces/${ns.id}/values/alert-state-v1`)
  const runRaw = await api(`/accounts/${ACCOUNT}/storage/kv/namespaces/${ns.id}/values/last-run-v1`)
  // 键不存在时接口回的是 { result: null, errors: [{code:10009, message:'key not found'}] }，不是值本身
  const kvValue = (x) => (x && typeof x === 'object' && 'errors' in x ? null : x)
  const s = kvValue(stateRaw)
  const u = kvValue(runRaw)
  console.log(`  alert-state-v1: ${s ? JSON.stringify(s) : '（不存在）'}`)
  console.log(`  last-run-v1:    ${u ? JSON.stringify(u) : '（不存在 —— 旧版本部署还没有这个键）'}`)
  console.log('\n=== 判读 ===')
  if (s) {
    console.log(
      `  上次状态：触发 ${s.triggered?.length ?? 0} 个 [${(s.triggered ?? []).join(', ') || '无'}]，` +
        `已推 ${s.pushes}/2 次，状态更新于 ${fmtBj(s.updatedAt)}（北京）`,
    )
  }
  if (u) {
    console.log(
      `  上次触发：${fmtBj(u.at)}（北京）· ${u.cron} · ${u.verdict}` +
        `${u.reason ? `（${u.reason}）` : ''} · ${u.pushed ? `推了（${u.kind}）` : '没推'}` +
        `${u.error ? ` · 失败：${u.error}` : ''}` +
        `${u.triggered ? ` · 触发 ${u.triggered.length} 个` : ''}`,
    )
    if (!u.pushed && u.kind === 'none' && s && s.pushes >= 2) {
      console.log('  → 静默是设计内行为：状态没变，且同一件事已推满 2 次（等状态变化）')
    }
    const ageH = (Date.now() - Date.parse(u.at)) / 3600_000
    if (Number.isFinite(ageH) && ageH > 26) {
      console.log(`  ⚠ 上一次触发已是 ${ageH.toFixed(1)} 小时前 —— 超过一天，cron 可能又没响`)
    }
  } else {
    console.log('  ⚠ 没有 last-run-v1（本版本之前部署的？）—— 触发是否真的发生只能看上面的调用点')
  }
  if (anomalies.length) {
    console.log('\n⚠ 异常：')
    for (const a of anomalies) console.log(`  · ${a}`)
  } else {
    console.log('\n没有发现窗口外的触发，也没有缺失的工作日时点。')
  }
}

process.exit(anomalies.length ? 1 : 0)
