/**
 * 方向规则的单测（方案 §5.2 / §5.3 / §5.5）。期望值全部按方案条文手推。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  applyGates,
  confidenceCeiling,
  flipDistance,
  nextUnderperform,
  shouldDisableDirection,
} from './rules.ts'

const prior = (over = {}) => ({
  direction20: 'long',
  direction60: 'long',
  confidence20: 0.62,
  confidence60: 0.7,
  rule: 'x',
  evidence: 'robust',
  actionIsNull: false,
  ...over,
})

const output = (over = {}) => ({
  eventId: 'e',
  level: 'L2',
  verdict: 'abnormal',
  reason: 'r',
  direction: {
    value: 'long',
    horizonTd: 60,
    confidence: 0.7,
    priorDirection: 'long',
    revision: 'none',
    revisionReason: null,
  },
  evidence: [],
  rebuttal: '可能错在把一次性事件当趋势',
  uncovered: [],
  falsifiers: [],
  thesisRef: null,
  hintsUsed: [],
  generatedAt: '2026-11-16T00:00:00.000Z',
  model: 'test',
  ...over,
})

const verified = (id) => ({ factId: id, tag: 'verified', claim: 'c' })

test('confidenceCeiling：fragile/none 压到 0.50，robust 用先验+0.10 且不超 0.95', () => {
  assert.equal(confidenceCeiling(prior({ evidence: 'fragile' })), 0.5)
  assert.equal(confidenceCeiling(prior({ evidence: 'none' })), 0.5)
  assert.equal(confidenceCeiling(prior({ evidence: 'robust', confidence60: 0.7 })), 0.8)
  assert.equal(confidenceCeiling(prior({ evidence: 'robust', confidence60: 0.9 })), 0.95)
})

test('flipDistance：三档与 long→reduce 的特例', () => {
  assert.equal(flipDistance('long', 'long'), 0)
  assert.equal(flipDistance('long', 'neutral'), 1)
  assert.equal(flipDistance('neutral', 'avoid'), 1)
  assert.equal(flipDistance('long', 'reduce'), 1)
  assert.equal(flipDistance('long', 'avoid'), 2)
  assert.equal(flipDistance('avoid', 'long'), 2)
  // 方案没写 neutral/avoid → reduce，按两级处理（要两条独立事实）
  assert.equal(flipDistance('neutral', 'reduce'), 2)
})

test('applyGates：置信度超天花板被钳住并留 rejectedBy', () => {
  const r = applyGates(
    output({ direction: { ...output().direction, confidence: 0.9 } }),
    prior(),
  )
  assert.equal(r.output.direction.confidence, 0.8)
  assert.equal(r.rejectedBy, 'ceiling')
  assert.equal(r.accepted, false)
  assert.equal(r.output.direction.value, 'long') // 方向本身没被动
})

test('applyGates：同向调置信度，没有证据 → 退回先验', () => {
  const r = applyGates(
    output({ direction: { ...output().direction, revision: 'weaken', confidence: 0.6 } }),
    prior(),
  )
  assert.equal(r.rejectedBy, 'gate_level')
  assert.equal(r.output.direction.revision, 'none')
})

test('applyGates：同向调置信度，有 hint → 放行', () => {
  const r = applyGates(
    output({
      direction: { ...output().direction, revision: 'weaken', confidence: 0.6 },
      hintsUsed: ['multi_index_trigger'],
    }),
    prior(),
  )
  assert.equal(r.accepted, true)
  assert.equal(r.output.direction.revision, 'weaken')
})

test('applyGates：一级 flip 没证据 → 退回先验方向', () => {
  const r = applyGates(
    output({ direction: { ...output().direction, value: 'neutral', revision: 'flip', confidence: 0.5 } }),
    prior(),
  )
  assert.equal(r.rejectedBy, 'gate_level')
  assert.equal(r.output.direction.value, 'long')
})

test('applyGates：一级 flip 有 1 条 verified 且 Δconf ≥ 0.10 → 放行', () => {
  const r = applyGates(
    output({
      direction: { ...output().direction, value: 'neutral', revision: 'flip', confidence: 0.8 },
      evidence: [verified('f1')],
    }),
    prior(),
  )
  assert.equal(r.accepted, true)
  assert.equal(r.output.direction.value, 'neutral')
})

test('applyGates：一级 flip 证据够但 Δconf 不足 → confidence_delta', () => {
  const r = applyGates(
    output({
      direction: { ...output().direction, value: 'neutral', revision: 'flip', confidence: 0.72 },
      evidence: [verified('f1')],
    }),
    prior(),
  )
  assert.equal(r.rejectedBy, 'confidence_delta')
})

test('applyGates：两级 flip 要两条独立 verified', () => {
  const one = applyGates(
    output({
      direction: { ...output().direction, value: 'avoid', revision: 'flip', confidence: 0.8 },
      evidence: [verified('f1'), verified('f1')], // 同一条事实重复不算独立
    }),
    prior(),
  )
  assert.equal(one.rejectedBy, 'gate_level')

  const two = applyGates(
    output({
      direction: { ...output().direction, value: 'avoid', revision: 'flip', confidence: 0.8 },
      evidence: [verified('f1'), verified('f2')],
    }),
    prior(),
  )
  assert.equal(two.accepted, true)
  assert.equal(two.output.direction.value, 'avoid')
})

test('applyGates：模型报的 priorDirection 与载荷不符 → 一切退先验', () => {
  const r = applyGates(
    output({
      direction: { ...output().direction, value: 'neutral', priorDirection: 'neutral', revision: 'flip' },
      evidence: [verified('f1')],
    }),
    prior(),
  )
  assert.equal(r.rejectedBy, 'prior_mismatch')
  assert.equal(r.output.direction.value, 'long')
})

test('降级计数：跑输累计，跑赢/打平清零，8 次触发永久降级', () => {
  assert.equal(nextUnderperform(0, -1), 1)
  assert.equal(nextUnderperform(3, -1), 4)
  assert.equal(nextUnderperform(3, 0), 0)
  assert.equal(nextUnderperform(3, 1), 0)
  assert.equal(shouldDisableDirection(7), false)
  assert.equal(shouldDisableDirection(8), true)
})
