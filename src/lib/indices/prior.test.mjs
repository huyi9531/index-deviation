/**
 * 先验与预筛信号的单测（方案 §5.2 / §5.4）。
 *
 * 直接用 Node 的类型剥离跑 `.ts`，所以 import 必须带 `.ts` 扩展名 ——
 * Node 不做扩展名补全（这也是 `prior.ts` 零运行时依赖的原因）。
 *
 * 期望值全部手算或由数学性质推出，不拿另一份实现当镜子：
 *   · 中位秩：(小于 + 相等的半数) / n
 *   · 单个离群点的 z：|z| = √(n−1)，n = 250 时 ≈ 15.78
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { computeHints, derivePrior, lastReturnZ, pctRank } from './prior.ts'

/** 造一份 AlertStats；只关心四个统计量，其余字段给固定值 */
const stats = ({ w20, m20, b20, w60, m60, b60 }) => ({
  ma: 'dev60',
  threshold: -7,
  episodes: 12,
  sampleDays: 300,
  windowRule: 'full',
  windowFrom: 19500103,
  windowTo: 20261114,
  post20: { winRate: w20, median: m20, baseline: b20 },
  post60: { winRate: w60, median: m60, baseline: b60 },
})

/** 造一份 ComputedSeries；computeHints 只读 dates / close / dev60|200 */
const series = (dev, close) => ({
  dates: Array.from({ length: dev.length }, (_, i) => 20200101 + i),
  close,
  ma60: close,
  ma200: close,
  dev60: dev,
  dev200: dev,
})

const flat = (n, v) => Array.from({ length: n }, () => v)

test('pctRank 用中位秩，常量样本落在 0.5 而不是 1.0', () => {
  // [1,2,3,4] 里小于 2 的 1 个、等于 2 的 1 个 → (1 + 0.5) / 4
  assert.equal(pctRank([1, 2, 3, 4], 2), 0.375)
  // 全部相等：0 个小于 + 3/2 个等于 → 0.5（上秩会给 1.0，那正是要避开的误报）
  assert.equal(pctRank([4, 4, 4], 4), 0.5)
  // 最小值在 200 个样本里 → 0.5 / 200
  assert.equal(pctRank(Array.from({ length: 200 }, (_, i) => i + 1), 1), 0.5 / 200)
  assert.equal(pctRank([], 9), 0.5)
})

test('lastReturnZ：样本不足或零波动返回 null', () => {
  assert.equal(lastReturnZ(flat(300, 100)), null) // 零方差
  assert.equal(lastReturnZ(flat(200, 100)), null) // 不够 250+1 根
})

test('lastReturnZ：单个离群点的 |z| ≈ √(n−1)', () => {
  const closes = [...flat(250, 100), 110] // 250 根 100，最后一根 +10%
  const z = lastReturnZ(closes)
  assert.notEqual(z, null)
  // 一个离群点在 n=250 的样本里，理论值 √249 ≈ 15.78
  assert.ok(z > 15 && z < 17, `期望 15~17，实际 ${z}`)
})

test('computeHints：只在样本尾部极端时给 pct_extreme', () => {
  const dev = Array.from({ length: 200 }, (_, i) => 10 - i * 0.1) // 末日最小
  const hints = computeHints(series(dev, flat(200, 100)), { from: 0, to: 200 }, 'dev60')
  assert.deepEqual(hints, ['pct_extreme'])

  const mid = Array.from({ length: 200 }, (_, i) => Math.sin(i) * 5) // 末日不是极值
  assert.deepEqual(computeHints(series(mid, flat(200, 100)), { from: 0, to: 200 }, 'dev60'), [])
})

test('computeHints：sigma_break_3 与 pct_extreme 可以同时出现，顺序固定', () => {
  const dev = Array.from({ length: 251 }, (_, i) => 10 - i * 0.05) // 末日最小
  const close = [...flat(250, 100), 110] // 末日 +10%
  const hints = computeHints(series(dev, close), { from: 0, to: 251 }, 'dev60')
  assert.deepEqual(hints, ['sigma_break_3', 'pct_extreme'])
})

test('computeHints：平坦序列什么也不报（零方差 + 中位秩 0.5）', () => {
  assert.deepEqual(computeHints(series(flat(300, 0), flat(300, 100)), { from: 0, to: 300 }, 'dev60'), [])
})

test('derivePrior：中位数为正且胜率超基线 → long，置信度取胜率', () => {
  const p = derivePrior(
    stats({ w20: 0.65, m20: 1.2, b20: 0.61, w60: 0.7, m60: 2.0, b60: 0.62 }),
    'robust',
    false,
  )
  assert.equal(p.direction20, 'long')
  assert.equal(p.direction60, 'long')
  assert.equal(p.confidence20, 0.65)
  assert.equal(p.confidence60, 0.7)
  assert.equal(p.evidence, 'robust')
  assert.match(p.rule, /20日.*long/)
})

test('derivePrior：中位数为负且胜率低于基线 → avoid，置信度 = 1 − 胜率', () => {
  const p = derivePrior(
    stats({ w20: 0.4, m20: -1, b20: 0.61, w60: 0.35, m60: -2, b60: 0.62 }),
    'eraOnly',
    false,
  )
  assert.equal(p.direction20, 'avoid')
  assert.equal(p.confidence20, 0.6) // 1 − 0.4
  assert.equal(p.confidence60, 0.65) // 1 − 0.35
})

test('derivePrior：中位数与胜率互相矛盾 → neutral / 0.5', () => {
  const p = derivePrior(
    stats({ w20: 0.5, m20: 1.0, b20: 0.61, w60: 0.5, m60: 0.5, b60: 0.62 }),
    'robust',
    false,
  )
  assert.equal(p.direction20, 'neutral')
  assert.equal(p.confidence20, 0.5)
})

test('derivePrior：fragile 一律中性且置信度 0（频率不是优势）', () => {
  const p = derivePrior(
    stats({ w20: 0.9, m20: 5, b20: 0.61, w60: 0.9, m60: 9, b60: 0.62 }),
    'fragile',
    false,
  )
  assert.equal(p.direction20, 'neutral')
  assert.equal(p.direction60, 'neutral')
  assert.equal(p.confidence20, 0)
  assert.equal(p.confidence60, 0)
  assert.match(p.rule, /证据薄弱/)
})

test('derivePrior：none / 无水位 → 中性 0，且 rule 能区分两种原因', () => {
  const none = derivePrior(stats({ w20: 0.9, m20: 5, b20: 0.61, w60: 0.9, m60: 9, b60: 0.62 }), 'none', false)
  assert.equal(none.confidence60, 0)
  assert.match(none.rule, /无标定水位/)

  const noAction = derivePrior(null, 'fragile', true)
  assert.equal(noAction.actionIsNull, true)
  assert.equal(noAction.confidence20, 0)
  assert.match(noAction.rule, /无标定水位/)
})
