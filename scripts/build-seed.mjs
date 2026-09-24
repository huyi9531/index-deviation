/**
 * 重建离线快照：
 *       src/data/<id>-daily.csv  —— 每行 "YYYYMMDD,close"
 *       src/data/<id>-meta.json  —— 快照元信息（仅备查，运行时不读）
 *
 * **取数走 `src/lib/indices/providers.server.ts` 的共享 fetcher**（单一事实源）：
 * 每个指数按 registry 的 `providers` 优先级轮换，取第一个能给全历史的源，
 * 并在 meta.json 的 `source` 字段如实记录本次实际用了哪个源。
 * （2026-09-24 之前这里是自己手写的一套东财/新浪/Yahoo 取数 + 一张手抄 TARGETS 清单，
 *  与 providers 重复、且新增指数时容易漏改 —— 现在清单直接从 registry 推导。）
 *
 * ⚠️ 在**本地住宅 IP** 跑：官方源（中证/国证）对机房 IP 有 WAF，连打约 10 次就 403。
 * 因此刻意慢速：每请求间隔 ≥1.2s（provider 内部）+ 指数之间 1.5s。
 * 换了数据源后**必须**把新旧 CSV 对拍一遍（重叠日期相对误差 <1e-5），
 * 并跑 `node .smoke/calibrate.mjs --check` 确认水位没被带偏。
 *
 * 用法: node scripts/build-seed.mjs            # 全部指数
 *       node scripts/build-seed.mjs hs300      # 只拉指定指数
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { dropIncompleteLastBar } from '../src/lib/indices/calendar.ts'
import { PROVIDERS } from '../src/lib/indices/providers.server.ts'
import { INDICES } from '../src/lib/indices/registry.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const OUT_DIR = resolve(HERE, '../src/data')

/**
 * 历史锚点（**收盘价**）：写入前的人工可核对抽查。
 * 数值取自公开历史记录，对不上说明取数或解析出了问题。
 *
 * A 股指数不放锚点：公开资料里广为流传的「历史最高/最低点」多为**盘中极值**，
 * 而这里存的是收盘价，两者口径不同容易误判。A 股改由下面的
 * 「单日涨跌幅 sanity check」来把关。
 *
 * 港股同样注意：恒生指数 2007-10-30 的盘中最高是 31958.41，但**收盘**是 31638.22 ——
 * 把盘中极值当锚点会误判成取数错误。
 * 恒生科技的前 1370 根是官方 factsheet 标注的 back-tested 假设历史（回溯段），
 * 不适合当取数正确性的独立参照，所以不放锚点。
 */
const PROBES = {
  sp500: {
    19500103: 16.66,
    19871019: 224.84,
    20090309: 676.53,
    20200323: 2237.4,
  },
  nasdaq: { 20000324: 4704.73 },
  hs300: {},
  a500: {},
  csi500: {},
  chinext: {},
  star50: {},
  hsi: {
    19971023: 10426.3,
    20081027: 11015.84,
    20180126: 33154.12,
  },
  hstech: {},
  n225: {
    19891229: 38915.87,
    20081027: 7162.9,
    20240222: 39098.68,
  },
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** 读旧快照 CSV（不存在就返回 null）—— 供内置的 A3 对拍用 */
async function readPrevCsv(id) {
  try {
    const text = await readFile(resolve(OUT_DIR, `${id}-daily.csv`), 'utf8')
    const out = new Map()
    for (const line of text.split('\n')) {
      const [d, c] = line.trim().split(',')
      if (!d || !c) continue
      out.set(Number(d), Number(c))
    }
    return out.size ? out : null
  } catch {
    return null
  }
}

const only = process.argv.slice(2)
const targets = only.length ? INDICES.filter((d) => only.includes(d.id)) : INDICES
if (targets.length === 0) {
  console.error(`[seed] 没有匹配的指数：${only.join(' ')}`)
  process.exit(1)
}

await mkdir(OUT_DIR, { recursive: true })

let failed = 0
for (const def of targets) {
  try {
    // 按 registry 的优先级轮换；每个 fetcher 的 `full` 模式自己负责分页（腾讯按年、中证按 5 年）
    let result = null
    let via = null
    for (const id of def.providers) {
      const r = await PROVIDERS[id](def, { full: true })
      if (r && r.dates.length > 0) {
        result = r
        via = id
        break
      }
    }
    if (!result) {
      throw new Error(`所有源都拿不到全历史（${def.providers.join(' / ')}）`)
    }

    // 排序 + 去重：各源返回顺序不统一（国证倒序），分页窗口也可能重叠（腾讯）。
    // 同一天出现多次时取最后一次的值。
    const byDate = new Map()
    for (let i = 0; i < result.dates.length; i++) byDate.set(result.dates[i], result.closes[i])

    // 快照只存**已收盘**的 K 线（与 KV 兜底同一规矩，理由见 calendar.ts）：
    // 盘中那根的「收盘价」只是现价。腾讯全历史恰好带未来 endDate 时会自动只回已收盘的，
    // 但别的源不一定 —— 统一在这里兼掉。
    const allDates = [...byDate.keys()].sort((a, b) => a - b)
    const closed = dropIncompleteLastBar(
      def.market,
      allDates,
      allDates.map((d) => byDate.get(d)),
      new Date(),
    )
    if (closed.droppedLast) {
      console.log(`         末根 ${allDates[allDates.length - 1]} 未收盘，已兼掉`)
    }

    // 与旧快照做**并集**：源有的日期以源为准（采纳修正），**源没有的旧日期必须保留**。
    // 后者不是可选项：恒生科技的腾讯数据只有 2020-07-27（发布日）起，而官方 factsheet
    // 标注的 back-tested 回溯段（2014-12-31 起，占旧快照 48%）只有东财有 ——
    // 直接覆盖会让回溯段消失，统计样本与水位标定全变。
    const prev = await readPrevCsv(def.id)
    const merged = new Map(prev ?? [])
    for (let i = 0; i < closed.dates.length; i++) merged.set(closed.dates[i], closed.closes[i])
    const dates = [...merged.keys()].sort((a, b) => a - b)
    const rows = dates.map((d) => `${d},${merged.get(d).toFixed(2)}`)

    if (rows.length < 300) throw new Error(`只拿到 ${rows.length} 行，样本太少，放弃写入`)
    if (prev) {
      const prevFirst = [...prev.keys()].sort((a, b) => a - b)[0]
      if (dates[0] > prevFirst) {
        throw new Error(`合并后起点 ${dates[0]} 晚于旧快照 ${prevFirst}，回溯段会丢，拒绝写盘`)
      }
    }

    const firstDate = rows[0].split(',')[0]
    const lastDate = rows[rows.length - 1].split(',')[0]

    // sanity check：只用来拦「解析串行」这类灾难性错误，阈值必须放宽 ——
    // 真实历史里存在极端单日波动：标普 1987-10-19 跌 20.5%（黑色星期一）、
    // 创业板指 2024-10-08 涨 17.2%（924 行情）、中证500 2024-09-30 涨 10.4%。
    // 解析错误通常表现为量级错位（几十个百分点到几倍），35% 足以区分。
    const closes = rows.map((r) => Number(r.split(',')[1]))
    let maxMove = 0
    let maxMoveDate = ''
    for (let i = 1; i < closes.length; i++) {
      const mv = Math.abs(closes[i] / closes[i - 1] - 1)
      if (mv > maxMove) {
        maxMove = mv
        maxMoveDate = rows[i].split(',')[0]
      }
    }
    if (maxMove > 0.35) {
      throw new Error(`单日最大涨跌 ${(maxMove * 100).toFixed(1)}%（${maxMoveDate}）超出合理范围，疑似解析错误`)
    }

    // A3（内置对拍）：与旧快照的重叠日期逐位比对，差异如实打印。
    //
    // 判「不同」用**绝对容差 0.011**（与 `scripts/verify.mjs` 同口径）：快照存的是 2 位小数，
    // 而 Yahoo 给的是 float32（如 110.82499… → 落盘 110.82），拿未舍入的值去比会把
    // **表示差异**当成数据差异（2026-09-24 实测：nasdaq 1052/10322 根被误判为系统性不一致）。
    //
    // 目的**不是**「不许变」：2026-09-24 用编制方官方源 + 公开历史记录仲裁过 ——
    // 旧快照（东财口径）确实有历史错误，而腾讯与官方一致：
    //   hs300  20050718 旧 832.99 / 新 833.00（中证官网：833）
    //   csi500 20130806 旧 3631.49 / 新 3631.12（中证官网：3631.12）
    //   chinext 20130806 旧 1211.69 / 新 1211.78（国证官网：1211.7828）
    //   恒指 20111201 旧 18002.25 / 新 19002.26（stockq 历史记录：19002.30，当日 +5.63%）
    // 所以这里要拦的是**系统性口径不一致**（换复权 / 换标的 / 解析错位），
    // 判据：差异日期占比 > 5% 或最大相对误差 > 0.1 就拒绝写盘（--force 可覆盖）。
    // 单点大差异会打印出来供人工判断，不阻塞 —— 上面恒指那 1000 点就是单点修正。
    let overlap = 0
    let diffCount = 0
    let worstAbs = 0
    let worstRel = 0
    const examples = []
    if (prev) {
      for (const [d, c] of byDate) {
        const old = prev.get(d)
        if (old === undefined) continue
        overlap++
        const absDiff = Math.abs(old - c)
        const rel = old === 0 ? 0 : absDiff / Math.abs(old)
        if (rel > worstRel) worstRel = rel
        if (absDiff > 0.011) {
          diffCount++
          if (absDiff > worstAbs) worstAbs = absDiff
          if (examples.length < 3) examples.push(`${d}：旧 ${old} vs 新 ${c}`)
        }
      }
      console.log(`         与旧快照重叠 ${overlap} 根，数值不同 ${diffCount} 根（>0.011），最大绝对差 ${worstAbs.toFixed(2)}`)
      for (const e of examples) console.log(`          例：${e}`)
      const systematic = (overlap > 0 && diffCount / overlap > 0.05) || worstRel > 0.1
      if (systematic && !process.argv.includes('--force')) {
        throw new Error(`与旧快照差异呈系统性（不同 ${diffCount}/${overlap}、最大相对误差 ${worstRel.toExponential(2)}），拒绝写盘；确认无误可加 --force`)
      }
    }

    await writeFile(resolve(OUT_DIR, `${def.id}-daily.csv`), `${rows.join('\n')}\n`, 'utf8')
    await writeFile(
      resolve(OUT_DIR, `${def.id}-meta.json`),
      `${JSON.stringify(
        {
          id: def.id,
          symbol: def.symbol,
          name: def.name,
          // 本次实际用的源 + 完整轮换链（换源后对拍/溯源靠它）
          source: result.label,
          via,
          providers: def.providers,
          fetchedAt: new Date().toISOString(),
          firstDate,
          lastDate,
          tradingDays: rows.length,
        },
        null,
        2,
      )}\n`,
      'utf8',
    )

    console.log(`[seed] ${def.id.padEnd(8)} ${String(rows.length).padStart(6)} 个交易日  ${firstDate} → ${lastDate}  （${result.label}）`)

    // 锚点抽查：打印实测值，方便人工核对
    const map = new Map(rows.map((r) => r.split(',')))
    for (const [date, expect] of Object.entries(PROBES[def.id] ?? {})) {
      const got = map.get(date)
      const gotNum = got ? Number(got) : NaN
      const ok = Number.isFinite(gotNum) && Math.abs(gotNum - expect) / expect < 0.01
      console.log(`         ${date}: ${got ?? '—'}  期望≈${expect}  ${ok ? '✓' : '⚠ 偏差较大'}`)
    }
    console.log(`         单日最大波动 ${(maxMove * 100).toFixed(2)}%（${maxMoveDate}）  最新值 ${closes[closes.length - 1]}`)
  } catch (err) {
    failed++
    console.error(`[seed] ${def.id} 失败: ${err instanceof Error ? err.message : String(err)}`)
  }
  // 指数之间留出间隔：官方源有 WAF，连打会 403
  await sleep(1500)
}

if (failed > 0) {
  console.error(`[seed] 有 ${failed} 个指数未写入。已有快照不会被破坏。`)
  process.exit(1)
}
console.log('[seed] 完成')
