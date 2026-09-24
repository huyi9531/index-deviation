/**
 * `src/lib/indices/calendar.ts` 的离线自检：**只验「哪根 K 线算收盘了」这一条判断**。
 *
 * 为什么值得单独写：这条判断错了不会报错，只会静默地把盘中价当收盘价存进 KV 兜底层
 * （2026-09-24 实测：沪深300 存了 4532.28，真实收盘 4517.28；创业板指 / 科创50 的
 * −4% 水位判定因此翻面，通知会推假信号）。而它又是「看当地几点」的时区逻辑，
 * 光靠肉眼看代码验不出来 —— 尤其美股的 ET 午夜对应北京中午 12:00 这种反直觉的对应。
 *
 * 全程离线、无网络、无服务器，毫秒级跑完：`node .smoke/check-calendar.mjs`
 *
 * 用的是 node 自带的 TS 类型擦除（Node 22.6+ 的 --experimental-strip-types，
 * 23+ 默认开启），所以能直接 import 那个 .ts 文件。
 */
import { dropIncompleteLastBar, isBarClosed, marketLocal } from '../src/lib/indices/calendar.ts'

const results = []
const eq = (name, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  results.push({ name, ok, actual, expected })
}

/** 某市场、某时刻、末日为 barDate 的序列 → 砍完之后的末日（null = 被砍光了） */
const keptLast = (market, barDate, at) => {
  const dates = [20260101, 20260102, barDate]
  const closes = [1, 2, 3]
  const out = dropIncompleteLastBar(market, dates, closes, new Date(at))
  return out.dates.at(-1) ?? null
}

// ── 当地日历日 / 小时：先钉住 Intl 的换算本身 ──────────────────────────────
// 2026-09-24 02:00Z = 北京 10:00、香港 10:00、东京 11:00、纽约 9/23 22:00
eq('02:00Z 当地日期', {
  cn: marketLocal('cn', new Date('2026-09-24T02:00:00Z')),
  us: marketLocal('us', new Date('2026-09-24T02:00:00Z')),
}, {
  cn: { ymd: 20260924, hour: 10 },
  us: { ymd: 20260923, hour: 22 },
})

// ── 收盘判定：四个市场 × 盘中 / 收盘后 ────────────────────────────────────
const cases = [
  // [市场, 数据末日, 时刻, 期望是否已收盘, 说明]
  ['cn', 20260924, '2026-09-24T02:00:00Z', false, '北京 10:00，A 股盘中'],
  ['cn', 20260924, '2026-09-24T07:30:00Z', false, '北京 15:30，刚收盘但还在 1h 缓冲内'],
  ['cn', 20260924, '2026-09-24T08:00:00Z', true, '北京 16:00，缓冲已过'],
  ['cn', 20260923, '2026-09-24T02:00:00Z', true, '北京 10:00，但末根是昨天（源还没加今天这根）'],
  ['hk', 20260924, '2026-09-24T08:00:00Z', false, '香港 16:00，港股刚收盘'],
  ['hk', 20260924, '2026-09-24T09:00:00Z', true, '香港 17:00'],
  ['jp', 20260924, '2026-09-24T02:00:00Z', false, '东京 11:00，日股盘中'],
  ['jp', 20260924, '2026-09-24T07:00:00Z', true, '东京 16:00'],
  ['us', 20260923, '2026-09-24T02:00:00Z', true, '纽约 9/23 22:00 —— 9/23 那根早在 16:00 就收了'],
  ['us', 20260924, '2026-09-24T14:00:00Z', false, '纽约 9/24 10:00，美股盘中'],
  ['us', 20260924, '2026-09-24T20:30:00Z', false, '纽约 9/24 16:30，刚收盘但在缓冲内'],
  ['us', 20260924, '2026-09-24T21:00:00Z', true, '纽约 9/24 17:00'],
]
for (const [market, barDate, at, expected, why] of cases) {
  eq(`isBarClosed(${market}, ${barDate}, ${at}) —— ${why}`, isBarClosed(market, barDate, new Date(at)), expected)
}

// ── 砍完之后的序列：兜底层实际拿到的东西 ──────────────────────────────────
eq('北京 10:00 抓到的 A 股（末根在走）→ 末日退到前一根', keptLast('cn', 20260924, '2026-09-24T02:00:00Z'), 20260102)
eq('北京 16:00 抓到的 A 股 → 保留当天这根', keptLast('cn', 20260924, '2026-09-24T08:00:00Z'), 20260924)
eq('纽约 22:00 抓到的美股（9/23 已收盘）→ 保留 9/23', keptLast('us', 20260923, '2026-09-24T02:00:00Z'), 20260923)
eq('纽约 10:00 抓到的美股（9/24 在走）→ 末日退到前一根', keptLast('us', 20260924, '2026-09-24T14:00:00Z'), 20260102)

// ── 边界：空序列 / 只剩一根且还没收盘 ─────────────────────────────────────
const empty = dropIncompleteLastBar('cn', [], [], new Date('2026-09-24T02:00:00Z'))
eq('空序列不炸，原样返回', { dates: empty.dates, closes: empty.closes, droppedLast: empty.droppedLast }, { dates: [], closes: [], droppedLast: false })

const single = dropIncompleteLastBar('cn', [20260924], [4532.28], new Date('2026-09-24T02:00:00Z'))
eq('只剩一根且还没收盘 → 砍成空（调用方据此不写 KV）', { dates: single.dates, closes: single.closes, droppedLast: single.droppedLast }, { dates: [], closes: [], droppedLast: true })

// ── 报告 ─────────────────────────────────────────────────────────────────
console.log('\n════════════ 交易日历判定自检（calendar.ts）════════════')
let failed = 0
for (const r of results) {
  if (r.ok) {
    console.log(`  ✓ ${r.name}`)
  } else {
    failed += 1
    console.log(`  ✗ ${r.name}`)
    console.log(`      期望 ${JSON.stringify(r.expected)}，实得 ${JSON.stringify(r.actual)}`)
  }
}
console.log(`\n共 ${results.length} 条断言，失败 ${failed} 条`)
process.exit(failed === 0 ? 0 : 1)
