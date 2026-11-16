/**
 * 外部模型调用：DeepSeek 官方 API（OpenAI 兼容）。
 *
 * 为什么不是 Workers AI / PiHarness：
 *   · 免费计划上 `@cf/deepseek-ai/deepseek-v4.1-flash-1017` 直接被拒（code 5035）；
 *   · 可用的免费模型里，llama-3.3 让它在散文里夹 JSON、且丢了 eventId/level；
 *   · Pi 的 durable session 对「单次分类」没有收益，却多一层能挂住请求的耦合。
 * 现在只做一件事：把 messages 发过去，拿回 content。失败就抛，由调用方落 failed。
 *
 * ⚠️ `reasoning_effort: 'low'` 不是可选项：实测默认 high 时，200 个 max_tokens
 * 全被 reasoning 吃掉、content 为空（completion_tokens_details.reasoning_tokens=200）。
 * 调到 low 后 1.2 秒返回、reasoning 121 tokens，content 是干净 JSON。
 */
export interface ChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

export interface LlmEnv {
  /** `wrangler secret put DEEPSEEK_API_KEY` */
  DEEPSEEK_API_KEY?: string
  /** 默认 deepseek-flash（= DeepSeek-V4.1-Flash） */
  DEEPSEEK_MODEL?: string
  /** 默认官方端点；留出口只为将来换代理 */
  DEEPSEEK_BASE?: string
}

const TIMEOUT_MS = 60_000

export async function chat(env: LlmEnv, messages: ChatMessage[]): Promise<string> {
  const key = env.DEEPSEEK_API_KEY
  if (!key) throw new Error('DEEPSEEK_API_KEY 未配置')
  const base = (env.DEEPSEEK_BASE ?? 'https://api.deepseek.com').replace(/\/+$/, '')

  let res: Response
  try {
    res = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model: env.DEEPSEEK_MODEL ?? 'deepseek-flash',
        messages,
        // 分诊只要一个 JSON 对象，不要散文
        response_format: { type: 'json_object' },
        reasoning_effort: 'low',
        temperature: 0.2,
        // 4096 而不是 1200：L2 的提示（事件 + L1 原文）更长，实测 1200 会被
        // reasoning 吃干净、content 为空。这是天花板，正常调用用不到。
        max_tokens: 4096,
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
  } catch (err) {
    // 注意：不能把带 key 的 URL 打进日志
    throw new Error(
      `DeepSeek 请求失败（${TIMEOUT_MS / 1000}s 超时或网络异常）：${err instanceof Error ? err.message : String(err)}`,
    )
  }

  const body = await res.text()
  if (!res.ok) throw new Error(`DeepSeek HTTP ${res.status}：${body.slice(0, 200)}`)

  let parsed: {
    choices?: Array<{ message?: { content?: string }; finish_reason?: string }>
    usage?: { completion_tokens?: number; completion_tokens_details?: { reasoning_tokens?: number } }
  }
  try {
    parsed = JSON.parse(body) as typeof parsed
  } catch {
    throw new Error(`DeepSeek 响应不是 JSON：${body.slice(0, 160)}`)
  }
  const choice = parsed.choices?.[0]
  const text = choice?.message?.content ?? ''
  if (!text.trim()) {
    // 把 finish_reason 与 token 明细带出来 —— 「空内容」有两种完全不同的原因：
    // reasoning 吃满（length）与供应商侧提前结束（content_filter / stop）
    throw new Error(
      `DeepSeek 返回空内容：finish=${choice?.finish_reason ?? '?'} completion=${parsed.usage?.completion_tokens ?? '?'} reasoning=${parsed.usage?.completion_tokens_details?.reasoning_tokens ?? '?'}`,
    )
  }
  return text
}
