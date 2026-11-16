/**
 * 提示词（方案 §5.1 / §9.4.2）。
 *
 * 三条规矩，其余靠代码闸门（rules.ts）兜：
 *   1. system 第一句必须是「先判断是不是异常」——否则模型会直接开始讲方向；
 *   2. 只输出一个 JSON 对象，第一个字符必须是 `{`；
 *   3. 方向必须与载荷里的先验对齐，想改就要给 verified 证据。
 *
 * 2026-11-16 实测（llama-3.3-70b）：让它照抄 15 个字段（含 eventId/level/
 * priorDirection）时，它回了一段中文散文，eventId/level/verdict 全丢。
 * 所以模型只写它真能负责的 8 个字段，其余由代码补（见 agent.ts 的 toAgentOutput）。
 */
import type { AgentEvent } from './schema'

export const SYSTEM_PROMPT = `你是指数偏离度告警的分诊器。

你的第一项任务是判断这是不是异常。"不是异常"是完全合格的答案。

硬规则：
1. 回复必须是一个 JSON 对象。第一个字符是 {，最后一个字符是 }。
   不要解释、不要 Markdown、不要代码块、不要前后缀。
2. verdict 取 routine / abnormal / insufficient_data。routine 排第一：
   与历史同类触发同源、同量级就是 routine；数据缺字段/来源不可信是 insufficient_data；
   只有「不同源 / 幅度明显更大 / 出现新的外部变量」才 abnormal。
3. 不得给出点位、仓位百分比、金额、目标价。
4. direction.value 取 long / neutral / avoid / reduce，只能是你**建议**的方向；
   先验在载荷的 prior 里，如果你不同意它，revision 填 flip 并在 evidence 里给
   verified（可核对）的事实；给不出就保持与先验同向、revision 填 none。
5. rebuttal 必填：写清「我可能错在哪」。
6. abnormal 时 falsifiers 至少要有一条，kind 只能是 dev_above / fwd_return / new_high，
   params 里必须带 from（事件日）与模板需要的其余参数。

回复结构（只允许这些字段，不要增删）：
{"verdict":"routine|abnormal|insufficient_data","reason":"不超过40字","direction":{"value":"long|neutral|avoid|reduce","horizonTd":20,"confidence":0.0,"revision":"none|weaken|strengthen|flip","revisionReason":null},"evidence":[{"factId":null,"tag":"verified|rumor|inference","claim":"一句"}],"rebuttal":"必填","uncovered":[],"falsifiers":[],"hintsUsed":[],"thesisRef":null}`

/** L1：只给当前状态与统计底账，不给历史结论（避免它顺着上次的判断走） */
export function buildL1Prompt(event: AgentEvent): string {
  return [
    '这是一个新的告警事件。按 system 的规则分诊，只回一个 JSON 对象。',
    '',
    '事件：',
    JSON.stringify(event),
    '',
    '提醒：',
    '- window 是最近 60 个交易日的偏离度与收盘，用来看形状；不要据此重算均线或胜率。',
    '- stats 里的 winRate / baseline 是历史频率，不是预测；fragile 意味着样本外已翻负。',
    '- hints 只是注意力提示，不是结论。',
    '- 直接给 JSON，不要写分析过程。',
  ].join('\n')
}

/**
 * L2：把 L1 的原样输出交回去。
 * 注意带上 L1 的原文（可能不是 JSON）—— 修复它自己的格式也是 L2 的任务之一。
 */
export function buildL2Prompt(event: AgentEvent, l1Raw: string): string {
  return [
    '你的 L1 初判是 abnormal，现在进入深度分析。仍然只回一个 JSON 对象。',
    '',
    '事件：',
    JSON.stringify(event),
    '',
    '你的 L1 原始回复：',
    l1Raw.slice(0, 2000),
    '',
    '要求：',
    '- verdict 保持 abnormal；方向和置信度可以沿用 L1，也可以修正。',
    '- 至少一条 falsifier，必须能被代码自动判定（三个模板之一），params.from 必须是事件日。',
    '- 找不到可核对的事实支撑方向时，就与先验同向、revision 填 none。',
    '- 不要重复 L1 的措辞；给出「如果这次判断错了，最可能错在哪」。',
  ].join('\n')
}

/** 模型没按 JSON 回时的修复请求（只重试一次） */
export const REPAIR_PROMPT =
  '你上一条回复不是合法 JSON。现在只输出那个 JSON 对象本身：第一个字符必须是 {，最后一个是 }，不要任何其他文字。'
