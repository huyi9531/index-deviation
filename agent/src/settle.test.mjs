/**
 * settle 的纯函数单测（方案 §5.6 / §5.7）。
 *
 * 期望值全部手算：收益 = c1/c0−1；偏离度 = 100·ln(close/MA)；
 * new_high 的判据是「当根收盘 > 前 lookback 根的最高收盘」。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { deviationAt, evaluateFalsifier, forwardReturn, indexOfDate, isCorrect } from './settle.ts'

const ymd = (i) => 20200101 + i
const closes = (values) => ({ dates: values.map((_, i) => ymd(i)), closes: values })

test('indexOfDate：命中与未命中', () => {
  const dates = [20200101, 20200102, 20200103]
  assert.equal(indexOfDate(dates, 20200102), 1)
  assert.equal(indexOfDate(dates, 20200104), -1)
})

test('forwardReturn：手算 121/100−1', () => {
  const fwd = forwardReturn([100, 110, 121], 0, 2)
  assert.ok(fwd !== null && Math.abs(fwd - 0.21) < 1e-12, `实际 ${fwd}`)
  assert.equal(forwardReturn([100, 110, 121], 1, 2), null) // 越界
  assert.equal(forwardReturn([100, 110, 0], 0, 2), null) // 端点非正价格
})

test('isCorrect：reduce 按 avoid 结算（不是中性命中）', () => {
  assert.equal(isCorrect('long', 0.01), true)
  assert.equal(isCorrect('long', -0.01), false)
  assert.equal(isCorrect('avoid', -0.01), true)
  assert.equal(isCorrect('reduce', -0.01), true) // 方案 §5.6 的字面公式会把它当 neutral
  assert.equal(isCorrect('neutral', 0.01), true)
  assert.equal(isCorrect('neutral', 0.03), false)
})

test('deviationAt：100·ln(110/105) ≈ 4.652%', () => {
  const dev = deviationAt([100, 100, 110], 2, 2)
  assert.ok(dev !== null)
  assert.ok(Math.abs(dev - 4.652) < 1e-3, `实际 ${dev}`)
  assert.equal(deviationAt([100, 100, 110], 0, 2), null) // 窗口不足
})

test('evaluateFalsifier：未到 checkAt 一律 pending（null）', () => {
  const c = closes([100, 100, 100])
  assert.equal(
    evaluateFalsifier({ kind: 'dev_above', params: { from: ymd(0), level: 1 }, checkAt: ymd(3) }, c, ymd(2)),
    null,
  )
})

test('evaluateFalsifier：dev_above 在窗口内任意一天成立即 hit', () => {
  const values = [...Array.from({ length: 129 }, () => 100), 130]
  const c = closes(values)
  const f = { kind: 'dev_above', params: { from: ymd(0), ma: 'dev60', level: 3 }, checkAt: ymd(129) }
  assert.equal(evaluateFalsifier(f, c, ymd(129)), 'hit')

  const flat = closes(Array.from({ length: 130 }, () => 100))
  assert.equal(evaluateFalsifier(f, flat, ymd(129)), 'cleared')
})

test('evaluateFalsifier：fwd_return 与阈值比较', () => {
  const c = closes([100, 110, 121])
  const base = { from: ymd(0), horizonTd: 2, op: '>' }
  assert.equal(evaluateFalsifier({ kind: 'fwd_return', params: { ...base, value: 0.15 }, checkAt: ymd(2) }, c, ymd(2)), 'hit')
  assert.equal(evaluateFalsifier({ kind: 'fwd_return', params: { ...base, value: 0.3 }, checkAt: ymd(2) }, c, ymd(2)), 'cleared')
})

test('evaluateFalsifier：new_high 看「前 lookback 根的最高收盘」', () => {
  const up = closes([100, 101, 102, 103, 104, 105])
  assert.equal(
    evaluateFalsifier({ kind: 'new_high', params: { from: ymd(0), lookbackTd: 3 }, checkAt: ymd(5) }, up, ymd(5)),
    'hit',
  )
  const down = closes([105, 104, 103, 102, 101, 100])
  assert.equal(
    evaluateFalsifier({ kind: 'new_high', params: { from: ymd(0), lookbackTd: 3 }, checkAt: ymd(5) }, down, ymd(5)),
    'cleared',
  )
})

test('evaluateFalsifier：缺 from 不猜（null，保持 pending）', () => {
  const c = closes([100, 100, 100])
  assert.equal(evaluateFalsifier({ kind: 'new_high', params: { lookbackTd: 3 }, checkAt: ymd(2) }, c, ymd(2)), null)
})
