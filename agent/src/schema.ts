/**
 * 事件的载荷校验（方案 §4.2 / §4.3）。
 *
 * 这里只做**结构**校验：字段缺失、类型不对、枚举越界。业务规则（证据门槛、
 * 置信度天花板）在 rules.ts 里，落库前另跑一遍 —— 两者失败的含义不同，
 * 混在一起会让「模型输出格式错」和「模型越权」看起来是同一种错误。
 *
 * `window` / `stats` / `hints` / `context` 是 `.optional().nullable()`：
 * `/api/all` 带 `max-age=300`，滚动部署当天可能拿到没有新字段的旧载荷；
 * 缺字段应当落 `insufficient_data`（不推送），而不是把事件打成 400。
 */
import { z } from 'zod'

export const directionSchema = z.enum(['long', 'neutral', 'avoid', 'reduce'])
export const evidenceSchema = z.enum(['robust', 'eraOnly', 'fragile', 'none'])

const horizonSchema = z.object({
  winRate: z.number(),
  median: z.number(),
  baseline: z.number(),
})

export const alertStatsSchema = z.object({
  ma: z.enum(['dev60', 'dev200']),
  threshold: z.number(),
  episodes: z.number().int().nonnegative(),
  sampleDays: z.number().int().nonnegative(),
  windowRule: z.enum(['full', 'era']),
  windowFrom: z.number().int(),
  windowTo: z.number().int(),
  post20: horizonSchema,
  post60: horizonSchema,
})

export const alertPriorSchema = z.object({
  direction20: directionSchema,
  direction60: directionSchema,
  confidence20: z.number().min(0).max(1),
  confidence60: z.number().min(0).max(1),
  rule: z.string(),
  evidence: evidenceSchema,
  actionIsNull: z.boolean(),
})

export const agentEventSchema = z.object({
  eventId: z.string().min(1).max(128),
  kind: z.enum(['enter', 'exit']),
  asOf: z.number().int(),
  index: z.object({
    id: z.string().min(1).max(32),
    name: z.string(),
    market: z.string(),
    currency: z.string(),
  }),
  trigger: z.object({
    ma: z.enum(['dev60', 'dev200']).nullable(),
    level: z.number().nullable(),
    dev: z.number(),
    /** 距上次同类事件的交易日数；由 agent 侧从 ag_journal 填，notify 不掌握 */
    tdSinceLastEvent: z.number().int().nullable(),
  }),
  window: z
    .object({ dev: z.array(z.number()), close: z.array(z.number()) })
    .optional()
    .nullable(),
  stats: alertStatsSchema.optional().nullable(),
  // prior 缺失时不 400，而是让 agent 落 insufficient_data（方案 §5.1）——
  // 滚动部署当天可能拿到旧载荷，丢事件比慢一步更糟。
  prior: alertPriorSchema.optional().nullable(),
  context: z
    .object({
      peTtm: z.number().nullable(),
      pb: z.number().nullable(),
      pctRank: z
        .object({
          y1: z.number().nullable(),
          y5: z.number().nullable(),
          y10: z.number().nullable(),
        })
        .nullable(),
      rankSource: z.string().nullable(),
      cgb10y: z.number().nullable(),
    })
    .optional()
    .nullable(),
  peers: z
    .array(z.object({ id: z.string(), dev60: z.number(), actionable: z.boolean() }))
    .default([]),
  hints: z.array(z.string()).default([]),
  dataTrust: z.object({ source: z.string(), fetchedAt: z.string() }),
  lastAnalysis: z
    .object({
      thesisId: z.string(),
      date: z.number().int(),
      verdict: z.enum(['routine', 'abnormal', 'insufficient_data']),
      direction: directionSchema,
      falsifiers: z.array(
        z.object({ id: z.string(), status: z.enum(['pending', 'hit', 'cleared']) }),
      ),
    })
    .optional()
    .nullable(),
})

export const falsifierKindSchema = z.enum(['dev_above', 'fwd_return', 'new_high'])

export const agentOutputSchema = z.object({
  eventId: z.string().min(1).max(128),
  level: z.enum(['L1', 'L2']),
  verdict: z.enum(['routine', 'abnormal', 'insufficient_data']),
  /** 一句话理由，≤80 字（方案 §4.3） */
  reason: z.string().min(1).max(80),
  direction: z.object({
    value: directionSchema,
    horizonTd: z.union([z.literal(20), z.literal(60)]),
    confidence: z.number().min(0).max(1),
    priorDirection: directionSchema,
    revision: z.enum(['none', 'weaken', 'strengthen', 'flip']),
    revisionReason: z.string().nullable(),
  }),
  evidence: z.array(
    z.object({
      factId: z.string().nullable(),
      tag: z.enum(['verified', 'rumor', 'inference']),
      claim: z.string(),
    }),
  ),
  rebuttal: z.string().min(1),
  uncovered: z.array(z.string()),
  falsifiers: z.array(
    z.object({
      id: z.string().min(1).max(64),
      kind: falsifierKindSchema,
      params: z.record(z.string(), z.union([z.number(), z.string()])),
      desc: z.string().min(1),
      checkAt: z.number().int(),
      status: z.literal('pending'),
    }),
  ),
  thesisRef: z.string().nullable(),
  hintsUsed: z.array(z.string()),
  generatedAt: z.string(),
  model: z.string(),
})

/**
 * 模型只负责它真能负责的部分（方案 §4.3 的“降级版契约”）。
 *
 * 不让模型写 eventId / level / priorDirection / generatedAt / model：
 * 那些它写不对（实测 llama-3.3 会把 eventId 丢掉、把 level 写成别的词），
 * 而且写错一次就整条丢弃。**代码补全比要求模型照抄更可靠**，也符合「数字由代码产生」。
 */
export const modelOutputSchema = z.object({
  verdict: z.enum(['routine', 'abnormal', 'insufficient_data']),
  reason: z.string().min(1).max(80),
  direction: z.object({
    value: directionSchema,
    horizonTd: z.union([z.literal(20), z.literal(60)]),
    confidence: z.number().min(0).max(1),
    revision: z.enum(['none', 'weaken', 'strengthen', 'flip']),
    revisionReason: z.string().nullable().optional(),
  }),
  evidence: z
    .array(
      z.object({
        factId: z.string().nullable().optional(),
        tag: z.enum(['verified', 'rumor', 'inference']),
        claim: z.string(),
      }),
    )
    .default([]),
  rebuttal: z.string().min(1),
  uncovered: z.array(z.string()).default([]),
  // id / desc / checkAt 都是**可缺省**的：模型只负责 kind + params（它真正能判定的部分），
  // 其余由 toAgentOutput 补（实测 DeepSeek 只给 kind/params，缺 id/desc/checkAt）
  falsifiers: z
    .array(
      z.object({
        id: z.string().min(1).max(64).optional(),
        kind: falsifierKindSchema,
        params: z.record(z.string(), z.union([z.number(), z.string()])),
        desc: z.string().min(1).optional(),
        checkAt: z.number().int().optional(),
      }),
    )
    .default([]),
  hintsUsed: z.array(z.string()).default([]),
  thesisRef: z.string().nullable().optional(),
})

export type AgentEvent = z.infer<typeof agentEventSchema>
export type ModelOutput = z.infer<typeof modelOutputSchema>
export type AlertPrior = z.infer<typeof alertPriorSchema>
export type AgentOutput = z.infer<typeof agentOutputSchema>
export type Direction = z.infer<typeof directionSchema>
export type FalsifierKind = z.infer<typeof falsifierKindSchema>
