/**
 * 方向规则：置信度天花板、修正门槛、降级计数（方案 §5.2 / §5.3 / §5.5）。
 *
 * 纯函数，零依赖（只有 type import）—— `node --test` 直接跑 `.ts`，
 * 理由与 `src/lib/indices/prior.ts` 相同：Node 的类型剥离不做扩展名补全。
 *
 * ⚠️ 门槛是**证据门槛**，不是「提示词写得好不好」。模型想改方向就得出证据；
 * 拿不出来就退回先验，并记一条 `ag_revision(accepted=0)` —— 这不是惩罚模型，
 * 是让「方向来自哪里」在台账里可查。
 */
import type { AgentOutput, AlertPrior, Direction } from './schema'

/** fragile / none 的置信度上限（方案 §5.2） */
export const FRAGILE_CONFIDENCE_CAP = 0.5
/** 先验置信度之上允许的增量（方案 §5.2） */
export const CONFIDENCE_CEILING_BUMP = 0.1
/** 绝对上限（方案 §5.2） */
export const CONFIDENCE_MAX = 0.95
/** 连续跑输多少次后永久关掉方向能力（方案 §5.5） */
export const DEGRADE_AFTER = 8

/**
 * 置信度天花板。
 *
 * fragile / none 时先验是沉默的（confidence 0），所以上限压在 0.50 —— 那已经是
 * 「模型自己猜」的档位，再高就是在替一段样本外翻负的历史背书。
 */
export function confidenceCeiling(prior: AlertPrior): number {
  if (prior.evidence === 'fragile' || prior.evidence === 'none') return FRAGILE_CONFIDENCE_CAP
  // 必须四舍五入到两位：0.7 + 0.1 = 0.7999999999999999，不修的话
  // 模型给 0.8 会被判「超天花板」，而人看着明明是相等（实测踩过）
  const raw = Math.min(CONFIDENCE_MAX, Math.max(0, prior.confidence60 + CONFIDENCE_CEILING_BUMP))
  return Math.round(raw * 100) / 100
}

/**
 * 方向距离（用于选门槛）。方案 §5.3 的三档：
 *   0 = 没改；1 = long↔neutral、neutral↔avoid、long→reduce；2 = long↔avoid 等。
 *
 * `reduce` 只允许从 `long` 降下来（方案 §5.3 末句）。从 neutral / avoid 到 reduce
 * 方案没写，按 2 档处理（保守：要两条独立事实）。
 */
export function flipDistance(prior: Direction, next: Direction): number {
  if (prior === next) return 0
  if (prior === 'long' && next === 'reduce') return 1
  const one = new Set(['long|neutral', 'neutral|long', 'neutral|avoid', 'avoid|neutral'])
  return one.has(`${prior}|${next}`) ? 1 : 2
}

export interface GateResult {
  output: AgentOutput
  /** false = 至少有一项被判回先验（仍会落库，但用先验值） */
  accepted: boolean
  /** ceiling | gate_level | no_primary | confidence_delta | prior_mismatch | null */
  rejectedBy: string | null
}

/** 去重后的 verified 事实（没有 factId 的 claim 不算「独立事实」） */
function verifiedFacts(output: AgentOutput): string[] {
  const ids = new Set<string>()
  for (const e of output.evidence) {
    if (e.tag === 'verified' && e.factId) ids.add(e.factId)
  }
  return [...ids]
}

/**
 * 落库前的唯一一道闸：方向必须在先验允许的范围内，且带够证据。
 *
 * 顺序不能改：先对齐 `priorDirection`（模型自己报的「我先验是什么」必须与载荷一致），
 * 再判距离，再判证据，最后钳置信度 —— 否则「置信度被钳」会把「证据不足」掩盖掉。
 */
export function applyGates(output: AgentOutput, prior: AlertPrior): GateResult {
  const out: AgentOutput = {
    ...output,
    direction: { ...output.direction },
    evidence: [...output.evidence],
    falsifiers: [...output.falsifiers],
  }
  const priorDir: Direction = out.direction.horizonTd === 20 ? prior.direction20 : prior.direction60

  // 模型声称的 prior 必须等于载荷里的 prior —— 否则它在对着另一份上下文推理
  if (out.direction.priorDirection !== priorDir) {
    out.direction.value = priorDir
    out.direction.revision = 'none'
    out.direction.revisionReason = null
    return { output: out, accepted: false, rejectedBy: 'prior_mismatch' }
  }

  const distance = flipDistance(priorDir, out.direction.value)
  const verified = verifiedFacts(out)
  const delta = Math.abs(out.direction.confidence - (out.direction.horizonTd === 20 ? prior.confidence20 : prior.confidence60))

  let rejectedBy: string | null = null
  if (distance === 0) {
    // 同向：只允许调置信度，且要有一条证据或一个 hint
    if (out.direction.revision === 'flip') rejectedBy = 'gate_level'
    else if (
      (out.direction.revision === 'weaken' || out.direction.revision === 'strengthen') &&
      verified.length === 0 &&
      out.hintsUsed.length === 0
    ) {
      rejectedBy = 'gate_level'
    }
  } else if (distance === 1) {
    if (out.direction.revision !== 'flip') rejectedBy = 'gate_level'
    else if (verified.length < 1) rejectedBy = 'gate_level'
    else if (delta < 0.1) rejectedBy = 'confidence_delta'
  } else {
    // 两级：两条独立 verified 事实（primary 检查在 ag_fact 侧做，见文件头）
    if (out.direction.revision !== 'flip') rejectedBy = 'gate_level'
    else if (verified.length < 2) rejectedBy = 'gate_level'
    else if (!out.rebuttal.trim()) rejectedBy = 'gate_level'
  }

  if (rejectedBy !== null) {
    out.direction.value = priorDir
    out.direction.revision = 'none'
    out.direction.revisionReason = null
  }

  const ceiling = confidenceCeiling(prior)
  if (out.direction.confidence > ceiling) {
    out.direction.confidence = ceiling
    rejectedBy = rejectedBy ?? 'ceiling'
  }

  return { output: out, accepted: rejectedBy === null, rejectedBy }
}

/** 连续跑输计数：跑输就 +1，跑赢或打平清零（方案 §5.5 的「连续」） */
export function nextUnderperform(prev: number, excessVsPrior: number): number {
  return excessVsPrior < 0 ? prev + 1 : 0
}

/** 是否该永久关掉方向能力 */
export function shouldDisableDirection(consecutive: number): boolean {
  return consecutive >= DEGRADE_AFTER
}
