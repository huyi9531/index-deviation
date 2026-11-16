/**
 * `index-deviation-agent` —— 告警分诊 worker（方案 §4.4 / §6 / §9.2）。
 *
 * 结构：
 *   · 一个指数一个 Durable Object（`getByName(indexId)`），DO 自带 SQLite。
 *   · 只有三个入口：`POST /event`（notify 调）、`GET /ledger/:id`（站点 `/journal` 调）、
 *     `POST /settle` + 每日 cron（自己调）。
 *   · `workers_dev: false`，只经 service binding 可达；即便如此仍校验
 *     `x-agent-secret` —— 部署配置写错时不要靠「应该没人知道地址」兜底。
 *
 * 本文件只管**摄取与结算**。提示词、模型调用、证据门槛在 agent.ts / rules.ts
 * （下一步接），表结构在 db.ts，结构校验在 schema.ts。
 */
import { DurableObject } from 'cloudflare:workers'
import { initSchema } from './db'
import { agentEventSchema, type AgentEvent, type Direction } from './schema'
import {
  evaluateFalsifier,
  forwardReturn,
  indexOfDate,
  isCorrect,
  loadCloses,
  type Closes,
} from './settle'
import type { FalsifierKind } from './schema'

interface Env {
  AI: Ai
  DAILY_DATA: KVNamespace
  IndexAgent: DurableObjectNamespace<IndexAgent>
  /** 与 notify 共享的调用凭证。未配置时**拒绝所有请求**（fail closed） */
  AGENT_SECRET?: string
  /** Workers AI 模型 ID；留空时事件落 failed（不会假装分析过） */
  MODEL_ID?: string
}

const SECRET_HEADER = 'x-agent-secret'
const LEDGER_LIMIT = 100

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })

/** KV 里 `daily/<id>` 的键才是有效指数 —— agent 不 import 站点代码，靠这个发现标的 */
async function listIndexIds(kv: KVNamespace): Promise<string[]> {
  const ids = new Set<string>()
  let cursor: string | undefined
  for (;;) {
    const page = await kv.list({ prefix: 'daily/', cursor })
    for (const key of page.keys) ids.add(key.name.slice('daily/'.length))
    if (page.list_complete) break
    cursor = page.cursor
  }
  return [...ids].sort()
}

async function settleAll(env: Env): Promise<number> {
  let settled = 0
  for (const id of await listIndexIds(env.DAILY_DATA)) {
    settled += (await env.IndexAgent.getByName(id).settle()).settled
  }
  return settled
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const secret = env.AGENT_SECRET
    if (!secret) {
      console.error('[agent] AGENT_SECRET 未配置，拒绝所有请求')
      return json({ ok: false, error: 'agent not configured' }, 503)
    }
    if (request.headers.get(SECRET_HEADER) !== secret) {
      return json({ ok: false, error: 'unauthorized' }, 401)
    }

    const url = new URL(request.url)
    const method = request.method

    try {
      if (method === 'POST' && url.pathname === '/event') {
        const parsed = agentEventSchema.safeParse(await request.json())
        if (!parsed.success) {
          // 结构问题回 400：notify 侧看到它会重试或被 zod 拒绝，
          // 与「运行时崩了」（500）必须能区分
          return json(
            { ok: false, error: 'invalid event', issues: parsed.error.issues.slice(0, 5) },
            400,
          )
        }
        const event: AgentEvent = parsed.data
        await env.IndexAgent.getByName(event.index.id).handleEvent(event)
        return json({ accepted: true }, 202)
      }

      if (method === 'POST' && url.pathname === '/settle') {
        return json({ settled: await settleAll(env) })
      }

      if (method === 'GET' && url.pathname.startsWith('/ledger/')) {
        const indexId = decodeURIComponent(url.pathname.slice('/ledger/'.length))
        if (!indexId) return json({ ok: false, error: 'missing indexId' }, 400)
        return json(await env.IndexAgent.getByName(indexId).ledger())
      }

      return json({ ok: false, error: 'not found' }, 404)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      console.error(`[agent] ${method} ${url.pathname} 失败：${message}`)
      return json({ ok: false, error: message }, 500)
    }
  },

  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(
      settleAll(env)
        .then((n) => {
          if (n > 0) console.log(`[agent] 结算 ${n} 条`)
        })
        .catch((err) => {
          // 抛错不会有人看；但要留痕（settle 失败只影响结算，不影响通知）
          console.error(`[agent] settle 失败：${err instanceof Error ? err.message : String(err)}`)
        }),
    )
  },
}

/**
 * 单指数台账。
 *
 * 并发：DO 单线程，同一指数的摄取/结算天然串行（方案 §2.4 约束 2）。
 * 写库一律带 `ON CONFLICT DO NOTHING` —— 同一 eventId 重投是常态（notify 先推后写 KV、
 * 平台残留触发都会重放），主键冲突不该变成 500。
 */
export class IndexAgent extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    ctx.blockConcurrencyWhile(async () => {
      initSchema(ctx.storage.sql)
    })
  }

  private get sql(): SqlStorage {
    return this.ctx.storage.sql
  }

  private get indexId(): string {
    return this.ctx.id.name ?? ''
  }

  /** 摄取：先把原始载荷写成 pending 行，分析由 agent.ts 接力（方案 §9.2.6） */
  async handleEvent(event: AgentEvent): Promise<void> {
    this.sql.exec(
      `INSERT INTO ag_journal (event_id, as_of, index_id, payload_json, status, generated_at)
       VALUES (?, ?, ?, ?, 'pending', ?)
       ON CONFLICT(event_id) DO NOTHING`,
      event.eventId,
      event.asOf,
      event.index.id,
      JSON.stringify(event),
      new Date().toISOString(),
    )
  }

  /** `/journal` 页的数据源：台账 + 论点 + falsifier，不做任何加工 */
  async ledger(): Promise<unknown> {
    const journal = this.sql
      .exec(
        `SELECT event_id, as_of, status, verdict, direction, horizon_td, confidence,
                prior_dir, generated_at, settled_at, reject_reason, output_json
           FROM ag_journal
          WHERE index_id = ?
          ORDER BY as_of DESC, event_id
          LIMIT ?`,
        this.indexId,
        LEDGER_LIMIT,
      )
      .toArray()
      .map((row) => ({
        eventId: String(row.event_id),
        asOf: Number(row.as_of),
        status: String(row.status),
        verdict: row.verdict === null ? null : String(row.verdict),
        direction: row.direction === null ? null : String(row.direction),
        horizonTd: row.horizon_td === null ? null : Number(row.horizon_td),
        confidence: row.confidence === null ? null : Number(row.confidence),
        priorDirection: row.prior_dir === null ? null : String(row.prior_dir),
        generatedAt: String(row.generated_at),
        settledAt: row.settled_at === null ? null : Number(row.settled_at),
        rejectReason: row.reject_reason === null ? null : String(row.reject_reason),
        output: parseJson(row.output_json),
      }))

    const thesis = this.sql
      .exec(
        `SELECT thesis_id, created, status, claim FROM ag_thesis ORDER BY created DESC LIMIT 20`,
      )
      .toArray()

    const falsifiers = this.sql
      .exec(
        `SELECT id, thesis_id, desc_text, kind, params_json, check_at, status, checked_at
           FROM ag_falsifier ORDER BY check_at, id LIMIT 50`,
      )
      .toArray()

    return { indexId: this.indexId, journal, thesis, falsifiers }
  }

  /**
   * 结算：到期事件写 `ag_outcome`，到点 falsifier 判 hit/cleared（方案 §5.6 / §5.7）。
   * 幂等：`ag_outcome` 主键是 event_id，`ag_journal.settled_at` 回填后再扫不到。
   */
  async settle(): Promise<{ settled: number; falsifiers: number }> {
    const closes = await loadCloses(this.env.DAILY_DATA, this.indexId)
    if (!closes) {
      console.error(`[agent] ${this.indexId} 的 daily/ 记录读不到，跳过结算`)
      return { settled: 0, falsifiers: 0 }
    }
    const today = closes.dates[closes.dates.length - 1]

    let settled = 0
    const due = this.sql
      .exec(
        `SELECT event_id, as_of, direction, prior_dir, horizon_td
           FROM ag_journal
          WHERE settled_at IS NULL AND output_json IS NOT NULL
            AND direction IS NOT NULL AND horizon_td IS NOT NULL`,
      )
      .toArray()

    for (const row of due) {
      const i = indexOfDate(closes.dates, Number(row.as_of))
      const horizon = Number(row.horizon_td)
      if (i < 0) continue
      const fwd = forwardReturn(closes.closes, i, horizon)
      if (fwd === null) continue // 还没走到结算日

      const direction = String(row.direction) as Direction
      const priorDir = String(row.prior_dir ?? 'neutral') as Direction
      const agentCorrect = isCorrect(direction, fwd)
      const priorCorrect = isCorrect(priorDir, fwd)
      this.sql.exec(
        `INSERT INTO ag_outcome
           (event_id, direction, prior_dir, horizon_td, settled_at, forward_return,
            agent_correct, prior_correct, excess_vs_prior)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(event_id) DO NOTHING`,
        String(row.event_id),
        direction,
        priorDir,
        horizon,
        closes.dates[i + horizon],
        fwd,
        agentCorrect ? 1 : 0,
        priorCorrect ? 1 : 0,
        Number(agentCorrect) - Number(priorCorrect),
      )
      this.sql.exec(`UPDATE ag_journal SET settled_at = ? WHERE event_id = ?`, closes.dates[i + horizon], String(row.event_id))
      settled += 1
    }

    return { settled, falsifiers: this.runFalsifiers(closes, today) }
  }

  /** 到点 falsifier 判定；模板外的 kind 保持 pending 并留痕，不猜 */
  private runFalsifiers(closes: Closes, today: number): number {
    const due = this.sql
      .exec(
        `SELECT id, kind, params_json, check_at
           FROM ag_falsifier
          WHERE status = 'pending' AND check_at <= ?`,
        today,
      )
      .toArray()

    let n = 0
    for (const row of due) {
      const params = parseJson(row.params_json)
      const kind = String(row.kind) as FalsifierKind
      if (!params || typeof params !== 'object') {
        console.error(`[agent] falsifier ${String(row.id)} 的 params 不是对象，跳过`)
        continue
      }
      const verdict = evaluateFalsifier(
        { kind, params: params as Record<string, number | string>, checkAt: Number(row.check_at) },
        closes,
        today,
      )
      if (verdict === null) continue
      this.sql.exec(
        `UPDATE ag_falsifier SET status = ?, checked_at = ? WHERE id = ?`,
        verdict,
        today,
        String(row.id),
      )
      n += 1
    }
    return n
  }
}

/** SQLite 里存的是 TEXT；坏数据不该把整个台账打成 500 */
function parseJson(value: unknown): unknown {
  if (typeof value !== 'string' || value.length === 0) return null
  try {
    return JSON.parse(value)
  } catch {
    return null
  }
}
