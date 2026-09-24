/**
 * 数据源自检（**联网**，只读公开端点，不碰线上站点、不写任何东西）。
 *
 * 把 2026-09-24 那次人工核对「五方收盘价逐位一致」变成常驻断言 —— 因为
 * 「多源轮换不会影响水位标定」这个结论**全靠它成立**：一旦某个源的口径变了，
 * 合并时的连续性校验会拒绝它（运行时安全），但只有这个脚本能在部署前发现。
 *
 * 用法：node .smoke/check-sources.mjs        （约 1.5 分钟，节奏刻意放慢以免触发 WAF）
 *      SKIP_SLOW=1 node .smoke/check-sources.mjs   （只跑纯函数断言，秒级）
 *
 * 覆盖：
 *   ① 覆盖矩阵：每个源对它该覆盖的标的都能拿到 ≥10 根、且末根够新
 *   ② 跨源一致性：同一标的多源重叠日期的收盘价相对误差 < 1e-5（关键断言）
 *   ③ 占位行被过滤：中证/国证会给「请求起始日」塞一条 OHLC 全 null、close=1000 的占位行
 *   ④ mergeRecentBars 的四个分支（正常 / 篡改 / 重叠不足 / 末根未定格豁免）
 *   ⑤ 不该覆盖的组合必须返回 null（防止源被误用到别的市场）
 *
 * 不覆盖：编排层的节流与冷却（在 `source.server.ts`，依赖 `?raw` 与 `cloudflare:workers`，
 * 纯 Node 跑不起来）—— 那部分靠 dev server 的时序观察 + 代码审查。
 */
import { INDICES, indexById } from '../src/lib/indices/registry.ts'
import { PROVIDERS } from '../src/lib/indices/providers.server.ts'
import { mergeRecentBars } from '../src/lib/indices/series.ts'

const SKIP_SLOW = process.env.SKIP_SLOW === '1'
const results = []
const check = (name, ok, detail = '') => results.push({ name, ok: Boolean(ok), detail })
/**
 * 备源 / 本机网络到不了的源：它们挂了不算失败（只降级为提醒）。
 *
 * · eastmoney：会被按路径封 IP（2026-09-24 实测三个 host 全 520），本来就只是第二道；
 * · yahoo：**本机网络到 Yahoo 是 403**（实测），而 CF 边缘实测 200 —— 本地跑时它
 *   拿不到数据是环境问题不是代码问题（线上判定以边缘探针为准）。
 * 不这么处理的话，这个自检会在常态下一直红着，而「常态红」会让真问题被忽略。
 */
const BACKUP_PROVIDERS = new Set(['eastmoney', 'yahoo'])

/** 各源**应该**覆盖的标的（与 registry 的 providers 接线一致） */
const COVERAGE = {
  tencent: ['hs300', 'a500', 'csi500', 'chinext', 'star50', 'hsi', 'hstech'],
  eastmoney: ['hs300', 'a500', 'csi500', 'chinext', 'star50', 'hsi', 'hstech'],
  csindex: ['hs300', 'a500', 'csi500', 'star50'],
  cnindex: ['chinext'],
  sina: ['hs300', 'a500', 'csi500', 'chinext', 'star50'],
  yahoo: ['sp500', 'nasdaq', 'n225', 'hsi'],
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const ymd = (d) => d.getUTCFullYear() * 10000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate()
const todayUtc = new Date()
/** 末根「够新」的宽松判据：10 个自然日内（长假时港股/日股会连休，不能卡太紧） */
const FRESH_BOUND = ymd(new Date(todayUtc.getTime() - 10 * 86400_000))

// ── ④ 纯函数断言（不联网，先跑）─────────────────────────────────────────────
{
  // 现实形状：底座是全历史（这里截一小段），源给「最近一段」并自然与底座重叠若干根
  const base = {
    dates: [20260910, 20260911, 20260914, 20260915, 20260916, 20260917, 20260918, 20260921, 20260922, 20260923],
    closes: [100, 101, 102, 103, 104, 105, 106, 107, 108, 109],
  }
  const good = { dates: [20260917, 20260918, 20260921, 20260922, 20260923, 20260924], closes: [105, 106, 107, 108, 109, 110.5] }
  const okRes = mergeRecentBars(base, good)
  check('merge：正常数据通过', okRes.ok === true, okRes.ok ? '' : okRes.reason)
  check(
    'merge：正常数据把新 bar 追加进去',
    okRes.ok && okRes.dates.at(-1) === 20260924 && okRes.closes.at(-1) === 110.5,
    okRes.ok ? `末根 ${okRes.dates.at(-1)}/${okRes.closes.at(-1)}` : '',
  )
  check(
    'merge：合并后升序且不重复',
    okRes.ok && new Set(okRes.dates).size === okRes.dates.length && okRes.dates.every((d, i) => i === 0 || d > okRes.dates[i - 1]),
    '',
  )

  // 篡改 1% —— 正是「某个源悄悄换了复权口径」的形状，必须被拒
  const bad = { dates: good.dates, closes: good.closes.map((c, i) => (i < 5 ? c * 1.01 : c)) }
  const badRes = mergeRecentBars(base, bad)
  check('merge：篡改 1% 被拒（连续性校验生效）', badRes.ok === false && /不一致/.test(badRes.reason ?? ''), badRes.ok ? '竟然通过了' : badRes.reason)

  // 小数位差异（国证给 4 位、东财给 2 位）必须容忍
  const rounded = { dates: good.dates, closes: good.closes.map((c, i) => (i < 5 ? c + 0.0002 : c)) }
  check('merge：容忍小数位差异（1e-5 容差）', mergeRecentBars(base, rounded).ok === true, '')

  // 重叠不足（源只给了 2 根，其中一根还是末根豁免）→ 拒绝
  const thin = { dates: [20260922, 20260923, 20260924], closes: [108, 109, 110.5] }
  const thinRes = mergeRecentBars(base, thin)
  check('merge：重叠不足 3 根被拒', thinRes.ok === false && /重叠/.test(thinRes.reason ?? ''), thinRes.ok ? '竟然通过了' : thinRes.reason)

  // 底座末根可能是「还在走」的那根（旧代码写下的盘中价）→ 不参与校验，只参与合并
  const baseWithPartial = { dates: base.dates, closes: [...base.closes.slice(0, -1), 999] }
  check('merge：底座末根未定格不参与校验', mergeRecentBars(baseWithPartial, good).ok === true, '')

  // 源末根是盘中价（与底座同日但值不同）→ 同样豁免
  const recentWithPartial = { dates: good.dates, closes: [...good.closes.slice(0, -1), 888] }
  check('merge：源末根未定格不参与校验', mergeRecentBars(base, recentWithPartial).ok === true, '')

  // 空源 → 拒绝
  check('merge：源返回空被拒', mergeRecentBars(base, { dates: [], closes: [] }).ok === false, '')
}

if (SKIP_SLOW) {
  report()
} else {
  // ── ① 覆盖矩阵 + ③ 占位行 ────────────────────────────────────────────────
  const fetched = new Map() // `${provider}:${id}` → result
  for (const [provider, ids] of Object.entries(COVERAGE)) {
    for (const id of ids) {
      const def = indexById(id)
      const r = await PROVIDERS[provider](def, { wantRecent: 60 })
      fetched.set(`${provider}:${id}`, r)
      const asc = r ? r.dates.every((d, i) => i === 0 || d > r.dates[i - 1]) : false
      const ok = Boolean(r && r.dates.length >= 10 && asc && r.dates.at(-1) >= FRESH_BOUND)
      const detail = r ? `${r.dates.length} 根，末根 ${r.dates.at(-1)}（${r.label}）` : '返回 null'
      if (BACKUP_PROVIDERS.has(provider)) {
        results.push({ name: `① ${provider} → ${id}（备源，挂了只提醒）`, ok: true, detail: ok ? detail : `不可用：${detail}`, warn: !ok })
      } else {
        check(`① ${provider} → ${id}`, ok, detail)
      }
      if (provider === 'csindex' && r) {
        // 占位行的判据得用「全历史模式」才能稳定复现：请求 20040101 这种
        // **指数还不存在的日期**时，官网会塞一条 OHLC 全 null、close=1000 的占位行。
        // （请求窗口正好落在交易日上时没有占位行，所以不能拿窗口起始日当判据）
        continue
      }
      await sleep(1500)
    }
  }

  // ── ③ 占位行过滤（中证官网会给「指数还不存在的日期」塞 close=1000 的占位行）────
  // 用全历史模式跑一次 hs300：请求自 20040101（沪深300 基日 20041231 之前），
  // 若占位行没被滤掉，首根就会是 20040101 且收盘 1000。
  {
    const r = await PROVIDERS.csindex(indexById('hs300'), { full: true })
    check(
      '③ csindex 占位行已过滤（全历史模式）',
      Boolean(r && r.dates[0] > 20040101 && r.dates[0] <= 20050110 && !r.closes.some((c) => c === 1000)),
      r ? `首根 ${r.dates[0]}/${r.closes[0]}，共 ${r.dates.length} 根` : '返回 null',
    )
  }

  // ── ② 跨源一致性（关键断言）─────────────────────────────────────────────
  for (const def of INDICES) {
    const got = Object.keys(COVERAGE)
      .map((p) => ({ p, r: fetched.get(`${p}:${def.id}`) }))
      .filter((x) => x.r && x.r.dates.length > 0)
    if (got.length < 2) continue
    const ref = got[0]
    for (const other of got.slice(1)) {
      const refMap = new Map(ref.r.dates.map((d, i) => [d, ref.r.closes[i]]))
      // 排除两边各自的末根：盘中那根还在走，两个源采样时刻不同，值本来就不一样
      // （实测恒指 20260924：腾讯 24730.82 vs 东财 24732.82，差 8e-5）
      const skip = new Set([ref.r.dates.at(-1), other.r.dates.at(-1)])
      let worst = 0
      let worstAt = null
      for (let i = 0; i < other.r.dates.length; i++) {
        const d = other.r.dates[i]
        if (skip.has(d)) continue
        const b = refMap.get(d)
        if (b === undefined) continue
        const rel = Math.abs(b - other.r.closes[i]) / Math.abs(b)
        if (rel > worst) {
          worst = rel
          worstAt = `${d}：${ref.p} ${b} vs ${other.p} ${other.r.closes[i]}`
        }
      }
      check(
        `② ${def.id}：${ref.p} = ${other.p}`,
        worst < 1e-5,
        `最大相对误差 ${worst.toExponential(2)}${worstAt ? `（${worstAt}）` : ''}`,
      )
    }
  }

  // ── ⑤ 不该覆盖的组合必须返回 null ───────────────────────────────────────
  const NOT_COVERED = [
    ['yahoo', 'hs300'],
    ['sina', 'n225'],
    ['tencent', 'sp500'],
    ['csindex', 'hstech'],
    ['cnindex', 'hs300'],
  ]
  for (const [provider, id] of NOT_COVERED) {
    const r = await PROVIDERS[provider](indexById(id), { wantRecent: 10 })
    check(`⑤ ${provider} 不该覆盖 ${id}`, r === null, r ? `却拿到了 ${r.dates.length} 根` : '')
    await sleep(1200)
  }

  report()
}

function report() {
  console.log('\n════════════ 数据源自检 ════════════')
  let failed = 0
  let warned = 0
  for (const r of results) {
    if (r.warn) {
      warned += 1
      console.log(`  ! ${r.name}`)
      if (r.detail) console.log(`      ${r.detail}`)
    } else if (r.ok) {
      console.log(`  ✓ ${r.name}${r.detail ? `  ${r.detail}` : ''}`)
    } else {
      failed += 1
      console.log(`  ✗ ${r.name}`)
      if (r.detail) console.log(`      ${r.detail}`)
    }
  }
  console.log(`\n共 ${results.length} 条断言，失败 ${failed} 条${warned ? `，提醒 ${warned} 条（备源不可用，不影响链条）` : ''}`)
  if (SKIP_SLOW) console.log('（SKIP_SLOW=1：只跑了纯函数断言，联网部分被跳过）')
  process.exit(failed === 0 ? 0 : 1)
}
