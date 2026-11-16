/**
 * 提示词（方案 §5.1 / §9.4.2）。
 *
 * 规矩只有三条，其余都靠代码闸门（rules.ts）兜：
 *   1. system 的第一句必须是「先判断是不是异常」——否则模型会直接开始讲方向；
 *   2. 只许输出一个 JSON 对象；
 *   3. 方向必须与载荷里的 prior 对齐，想改就要给 verified 证据。
 *
 * 提示词是**请求**，闸门是**事实**。模型不听话时由 rules.ts 打回，不靠再加几句语气。
 */
import type { AgentEvent } from './schema'

export const SYSTEM_PROMPT = `你是指数偏离度告警的分诊器。

你的第一项任务是判断这是不是异常。"不是异常"是完全合格的答案。

规则（按顺序遵守）：
1. 只输出一个 JSON 对象，不要解释、不要 Markdown 代码块、不要前后缀。
2. verdict 的三个取值里 routine 排第一：与历史同类触发同源、同量级，就判 routine。
   数据缺字段或来源不可信 → insufficient_data。
   只有「不同源 / 幅度明显更大 / 出现新的外部变量」才判 abnormal。
3. 不得给出点位、仓位百分比、金额、目标价。方向只能是 long / neutral / avoid / reduce。
4. direction.priorDirection 必须等于载荷里 prior 的对应项（horizonTd=20 取 direction20，
   60 取 direction60）。想偏离先验，必须在 evidence 里给出 verified（可核对）的事实；
   给不出就保持先验方向、revision 填 none。
5. rebuttal 必填：写清「我可能错在哪」。uncovered 写这次没覆盖什么（可为空数组）。
6. 只判 routine 时 falsifiers 可以是空数组；判 abnormal 时**至少一条** falsifier，
   而且必须落在三个模板里（dev_above / fwd_return / new_high），params 里必须带 from（事件日）。

输出结构（字段名与类型照抄，不要增删）：
{
  "eventId": "<照抄输入>",
  "level": "L1",
  "verdict": "routine | abnormal | insufficient_data",
  "reason": "<一句话，不超过 40 字>",
  "direction": {
    "value": "long | neutral | avoid | reduce",
    "horizonTd": 20,
    "confidence": 0.0,
    "priorDirection": "<照抄 prior>",
    "revision": "none | weaken | strengthen | flip",
    "revisionReason": null
  },
  "evidence": [{ "factId": null, "tag": "verified | rumor | inference", "claim": "<一句>" }],
  "rebuttal": "<必填>",
  "uncovered": [],
  "falsifiers": [
    {
      "id": "f1",
      "kind": "dev_above",
      "params": { "from": 20261114, "ma": "dev60", "level": -3 },
      "desc": "<人类可读>",
      "checkAt": 20261214,
      "status": "pending"
    }
  ],
  "thesisRef": null,
  "hintsUsed": [],
  "generatedAt": "<ISO>",
  "model": "<模型 ID>"
}`

/** L1：只给当前状态与统计底账，不给历史结论（避免它顺着上次的判断走） */
export function buildL1Prompt(event: AgentEvent): string {
  return [
    '这是一个新的告警事件。请按 system 的规则分诊。',
    '',
    '事件：',
    JSON.stringify(event, null, 2),
    '',
    '注意：',
    '- window 是最近 60 个交易日的偏离度与收盘，用来看形状，不要据此重算均线或胜率。',
    '- stats 里的 winRate / baseline 是历史频率，不是预测；fragile 的证据级别意味着样本外已翻负。',
    '- hints 只是注意力提示，不是结论。',
  ].join('\n')
}

/** L2：把 L1 的初判原样交回去，要求它自己找反证、给定论 */
export function buildL2Prompt(event: AgentEvent, l1: unknown): string {
  return [
    '你的 L1 初判是 abnormal，现在进入深度分析。仍然只输出一个 JSON 对象。',
    '',
    '事件：',
    JSON.stringify(event, null, 2),
    '',
    '你的 L1 输出：',
    JSON.stringify(l1, null, 2),
    '',
    '要求：',
    '- level 必须是 L2，verdict 保持 abnormal。',
    '- 至少一条 falsifier，必须能被我方代码自动判定（三个模板之一），params.from 必须是事件日。',
    '- 如果找不到可核对的事实支撑方向，就把 direction.value 改成先验方向、revision 填 none。',
    '- 不要重复 L1 的措辞；给出「如果这次判断错了，最可能错在哪」。',
  ].join('\n')
}
