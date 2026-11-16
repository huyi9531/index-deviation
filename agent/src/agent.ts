/**
 * L1 / L2 分析流程（方案 §5.1 / §9.4）。
 *
 * 本文件只负责「把事件变成一份通过闸门的输出」，不碰数据库、不推送 ——
 * 落库与推送在 index.ts。
 *
 * 2026-11-16 实测后的两处改动（都写在提交正文里）：
 * 1. 模型只写它真能负责的 8 个字段，eventId / level / priorDirection / generatedAt /
 *    model 由 `toAgentOutput` 补 —— 让模型照抄这些只会增加丢弃率。
 * 2. 后端从 PiHarness 换成外部 DeepSeek（见 llm.ts）。`Generate` 就是一层
 *    「messages → 文本」的薄接口，换模型不影响闸门与落库。
 */
import {
  modelOutputSchema,
  type AgentEvent,
  type AgentOutput,
  type ModelOutput,
  type Direction,
} from './schema'
import type { ChatMessage } from './llm'
import { applyGates, type GateResult } from './rules'
import { buildL1Prompt, buildL2Prompt, REPAIR_PROMPT, SYSTEM_PROMPT } from './prompt'

/** 「messages → 模型文本」。注入而非 import，测试时可以换掉 */
export type Generate = (messages: ChatMessage[]) => Promise<string>

export type AnalysisResult =
  | { ok: true; level: 'L1' | 'L2'; output: AgentOutput; gate: GateResult }
  | { ok: false; status: 'failed' | 'rejected' | 'insufficient_data'; reason: string }

/** 原文摘要：塞进 reject_reason 供排查，压成一行、截断 */
function snippet(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim().slice(0, 160)
}

/** 从模型输出里抠出 JSON：先剥 Markdown 代码块，再取最外层花括号 */
function extractJson(raw: string): unknown | null {
  let text = raw.trim()
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fence?.[1]) text = fence[1].trim()
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    return JSON.parse(text.slice(start, end + 1))
  } catch {
    return null
  }
}

function validate(raw: string): { ok: true; output: ModelOutput } | { ok: false; reason: string } {
  const json = extractJson(raw)
  if (json === null) return { ok: false, reason: '不是合法 JSON' }
  const parsed = modelOutputSchema.safeParse(json)
  if (!parsed.success) {
    const issues = parsed.error.issues
      .slice(0, 3)
      .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('; ')
    return { ok: false, reason: `结构不符：${issues}` }
  }
  return { ok: true, output: parsed.data }
}

/**
 * 把模型给的参数归一化到 §5.7 的三个模板；缺关键项返回 null（由调用方丢弃）。
 *
 * 实测 DeepSeek 会把 `fwd_return` 写成 `{horizonTd, threshold}` 而不是 `{horizonTd, op, value}` ——
 * 所以 `threshold` 当 `value` 认，`op` 默认 '>'。这不是猜，是同一含义的另一种写法。
 */
function normalizeParams(
  kind: string,
  raw: Record<string, number | string>,
): Record<string, number | string> | null {
  const from = Number(raw.from)
  if (!Number.isFinite(from) || from <= 0) return null
  if (kind === 'dev_above') {
    const level = Number(raw.level)
    if (!Number.isFinite(level)) return null
    return { from, level, ma: String(raw.ma ?? 'dev60') }
  }
  if (kind === 'fwd_return') {
    const horizon = Number(raw.horizonTd)
    const value = Number(raw.value ?? raw.threshold)
    if (!Number.isFinite(horizon) || !Number.isFinite(value)) return null
    return { from, horizonTd: horizon, value, op: String(raw.op ?? '>') }
  }
  if (kind === 'new_high') {
    const look = Number(raw.lookbackTd)
    if (!Number.isFinite(look) || look < 2) return null
    return { from, lookbackTd: look }
  }
  return null
}

/** falsifier 的可读描述：模型不给 desc 时由 kind + params 生成 */
function describeFalsifier(kind: string, params: Record<string, number | string>): string {
  const from = params.from ?? '?'
  if (kind === 'dev_above') {
    return `${params.ma ?? 'dev60'} 偏离度回到 ${params.level ?? '?'}% 以上（自 ${from} 起）`
  }
  if (kind === 'fwd_return') {
    return `自 ${from} 起 ${params.horizonTd ?? '?'} 个交易日收益 ${params.op ?? '>'} ${params.value ?? '?'}`
  }
  return `创 ${params.lookbackTd ?? '?'} 日新高（自 ${from} 起）`
}

/** YYYYMMDD 加减自然日。用自然日不用交易日：agent 不持有日历，90 天≈60 个交易日 */
function shiftDays(ymd: number, days: number): number {
  const s = String(ymd)
  const d = new Date(Date.UTC(Number(s.slice(0, 4)), Number(s.slice(4, 6)) - 1, Number(s.slice(6, 8))))
  d.setUTCDate(d.getUTCDate() + days)
  const y = d.getUTCFullYear()
  const m = String(d.getUTCMonth() + 1).padStart(2, '0')
  const day = String(d.getUTCDate()).padStart(2, '0')
  return Number(`${y}${m}${day}`)
}

/** 代码补全：模型只管它写的那 8 个字段，其余由这里填 */
function toAgentOutput(
  m: ModelOutput,
  event: AgentEvent,
  level: 'L1' | 'L2',
  modelId: string,
): AgentOutput {
  const prior = event.prior
  const priorDir: Direction =
    m.direction.horizonTd === 20
      ? (prior?.direction20 ?? 'neutral')
      : (prior?.direction60 ?? 'neutral')
  return {
    eventId: event.eventId,
    level,
    verdict: m.verdict,
    reason: m.reason,
    direction: {
      value: m.direction.value,
      horizonTd: m.direction.horizonTd,
      confidence: m.direction.confidence,
      // 先验由代码填 —— 模型连这一项都不该被要求照抄
      priorDirection: priorDir,
      revision: m.direction.revision,
      revisionReason: m.direction.revisionReason ?? null,
    },
    evidence: m.evidence.map((e) => ({
      factId: e.factId ?? null,
      tag: e.tag,
      claim: e.claim,
    })),
    rebuttal: m.rebuttal,
    uncovered: m.uncovered,
    // 参数缺关键项就**丢掉这条**，而不是塞个 0 让它永远 pending：
    // 一条永远判不动的 falsifier 比没有更糟（台账看起来有、实际是死的）
    falsifiers: m.falsifiers
      .map((f, i) => {
        const params = normalizeParams(f.kind, { from: event.asOf, ...f.params })
        if (!params) return null
        return {
          id: f.id ?? `f${i + 1}`,
          kind: f.kind,
          params,
          desc: f.desc ?? describeFalsifier(f.kind, params),
          checkAt: f.checkAt ?? shiftDays(event.asOf, 90),
          status: 'pending' as const,
        }
      })
      .filter((f): f is NonNullable<typeof f> => f !== null),
    thesisRef: m.thesisRef ?? null,
    hintsUsed: m.hintsUsed,
    generatedAt: new Date().toISOString(),
    model: modelId,
  }
}

/**
 * 取一次合法 JSON。失败时**只修一次**：模型没按格式回的常见原因是它先写了分析，
 * 追一句「只要 JSON」通常就够；再失败就是真不合格，交给 rejected。
 */
async function askJson(
  gen: Generate,
  messages: ChatMessage[],
): Promise<{ ok: true; model: ModelOutput; raw: string } | { ok: false; reason: string }> {
  const first = await gen(messages)
  if (!first.trim()) return { ok: false, reason: '空回答' }
  const v1 = validate(first)
  if (v1.ok) return { ok: true, model: v1.output, raw: first }

  const repair = await gen([
    ...messages,
    { role: 'assistant', content: first },
    { role: 'user', content: REPAIR_PROMPT },
  ])
  if (!repair.trim()) return { ok: false, reason: `${v1.reason}｜修复时空回答` }
  const v2 = validate(repair)
  if (v2.ok) return { ok: true, model: v2.output, raw: repair }
  return {
    ok: false,
    reason: `${v2.reason}｜两次原文:${snippet(first)} / ${snippet(repair)}`,
  }
}

/**
 * 一次分诊。
 *
 * - 载荷缺 prior（旧版本站点）→ `insufficient_data`（方案 §5.1），不是 500。
 * - L1 判 abnormal 才进 L2；L2 必须给至少一条 falsifier，否则整条 rejected ——
 *   「不可检验的深度分析」比不给结论更糟。
 * - 网络/供应商异常一律 `failed`，不假装分析过。
 */
export async function analyse(
  gen: Generate,
  modelId: string,
  event: AgentEvent,
): Promise<AnalysisResult> {
  if (!event.prior) {
    return { ok: false, status: 'insufficient_data', reason: '载荷缺 prior（站点版本过旧）' }
  }

  const l1Messages: ChatMessage[] = [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: buildL1Prompt(event) },
  ]

  try {
    const l1 = await askJson(gen, l1Messages)
    if (!l1.ok) return { ok: false, status: 'rejected', reason: `L1 ${l1.reason}` }

    const out1 = toAgentOutput(l1.model, event, 'L1', modelId)
    const gate1 = applyGates(out1, event.prior)
    if (gate1.output.verdict !== 'abnormal') {
      return { ok: true, level: 'L1', output: gate1.output, gate: gate1 }
    }

    const l2 = await askJson(gen, [
      ...l1Messages,
      { role: 'assistant', content: l1.raw },
      { role: 'user', content: buildL2Prompt(event, l1.raw) },
    ])
    if (!l2.ok) return { ok: false, status: 'rejected', reason: `L2 ${l2.reason}` }

    const out2 = toAgentOutput(l2.model, event, 'L2', modelId)
    if (out2.falsifiers.length === 0) {
      return { ok: false, status: 'rejected', reason: 'L2 没有给 falsifier（不可检验的分析）' }
    }
    const gate2 = applyGates(out2, event.prior)
    return { ok: true, level: 'L2', output: gate2.output, gate: gate2 }
  } catch (err) {
    return { ok: false, status: 'failed', reason: err instanceof Error ? err.message : String(err) }
  }
}
