/**
 * L1 / L2 分析流程（方案 §5.1 / §9.4）。
 *
 * 责任边界：本文件只负责「把事件变成一份通过闸门的输出」，
 * **不碰数据库、不推送** —— 落库与推送在 index.ts。这样闸门逻辑可以在没有 DO 的
 * 环境里被讨论/复现，而存储侧只有一处写入点。
 */
import type { PiHarness } from 'agents/harness/pi'
import { agentOutputSchema, type AgentEvent, type AgentOutput } from './schema'
import { applyGates, type GateResult } from './rules'
import { buildL1Prompt, buildL2Prompt } from './prompt'

export type AnalysisResult =
  | { ok: true; level: 'L1' | 'L2'; output: AgentOutput; gate: GateResult }
  | { ok: false; status: 'failed' | 'rejected' | 'insufficient_data'; reason: string }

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

function validate(raw: string, event: AgentEvent): { ok: true; output: AgentOutput } | { ok: false; reason: string } {
  const json = extractJson(raw)
  if (json === null) return { ok: false, reason: '模型输出不是合法 JSON' }
  const parsed = agentOutputSchema.safeParse(json)
  if (!parsed.success) {
    const issues = parsed.error.issues
      .slice(0, 3)
      .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('; ')
    return { ok: false, reason: `结构不符：${issues}` }
  }
  if (parsed.data.eventId !== event.eventId) {
    // 事件 ID 错了说明模型在对着别的上下文回答，宁可丢弃也不能错记到别的事件上
    return { ok: false, reason: `eventId 不一致：${parsed.data.eventId}` }
  }
  return { ok: true, output: parsed.data }
}

async function ask(harness: PiHarness, text: string): Promise<{ ok: true; text: string } | { ok: false; reason: string }> {
  const res = await harness.prompt(text)
  if (res.status !== 'done') return { ok: false, reason: `未作答：${res.reason ?? 'unanswered'}` }
  const answer = (res.text ?? '').trim()
  if (!answer) return { ok: false, reason: '未作答：空文本' }
  return { ok: true, text: answer }
}

/**
 * 一次分诊。
 *
 * - 没有 MODEL_ID → `failed`（不猜模型）。
 * - 载荷缺 prior（旧版本站点）→ `insufficient_data`（方案 §5.1），不是 500。
 * - L1 判 abnormal 才进 L2；L2 必须给至少一条 falsifier，否则整条 rejected ——
 *   「不可检验的深度分析」比不给结论更糟。
 */
export async function analyse(
  harness: PiHarness,
  modelId: string | undefined,
  event: AgentEvent,
): Promise<AnalysisResult> {
  if (!modelId || !modelId.trim()) {
    return { ok: false, status: 'failed', reason: 'MODEL_ID 未配置（方案 §9.0.7 未完成）' }
  }
  if (!event.prior) {
    return { ok: false, status: 'insufficient_data', reason: '载荷缺 prior（站点版本过旧）' }
  }

  const first = await ask(harness, buildL1Prompt(event))
  if (!first.ok) return { ok: false, status: 'failed', reason: `L1 ${first.reason}` }
  const l1 = validate(first.text, event)
  if (!l1.ok) return { ok: false, status: 'rejected', reason: `L1 ${l1.reason}` }

  const gate1 = applyGates(l1.output, event.prior)
  if (gate1.output.verdict !== 'abnormal') {
    return { ok: true, level: 'L1', output: gate1.output, gate: gate1 }
  }

  const second = await ask(harness, buildL2Prompt(event, l1.output))
  if (!second.ok) return { ok: false, status: 'failed', reason: `L2 ${second.reason}` }
  const l2 = validate(second.text, event)
  if (!l2.ok) return { ok: false, status: 'rejected', reason: `L2 ${l2.reason}` }

  // 模型可能把 level 写成 L1：这是 L2 的产物，强制改回来
  const out2: AgentOutput = { ...l2.output, level: 'L2' }
  if (out2.falsifiers.length === 0) {
    return { ok: false, status: 'rejected', reason: 'L2 没有给 falsifier（不可检验的分析）' }
  }

  const gate2 = applyGates(out2, event.prior)
  return { ok: true, level: 'L2', output: gate2.output, gate: gate2 }
}
