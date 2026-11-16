/**
 * notify worker 的本地测试桩：模拟站点的 `/api/all` 与虾推啥的 `/<token>.send`。
 *
 * 为什么需要它（而不是直接打线上）：①通知逻辑的关键分支是「状态变化」，
 * 线上状态不受控，等它自己变化没法测；②本机到 index.aiconductor.top 的链路受代理
 * 影响不稳定（2026-09-22 实测挂死过）；③自检不该真的往微信发消息。
 *
 * 桩每次请求都**重新读** payload 文件，所以换场景只要改写那个文件，不用重启。
 * 正常用法是交给 `.smoke/notify-check.mjs` 驱动，不单独跑。
 *
 * 用法：node .smoke/notify-stub.mjs [port] [payloadPath]
 */
import { createServer } from 'node:http'
import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'

const port = Number(process.argv[2] ?? 8799)
const payloadPath = resolve(
  process.argv[3] ?? resolve(process.cwd(), '.smoke/_notify-stub/payload.json'),
)

/** 瞬时故障注入：payload 同级的 `fail-next` 文件里写个正整数 N，
 *  接下来 N 次 /api/all 都回 503（每次递减），用于测 worker 的重试分支。
 *  文件不存在或不是正整数时正常返回 payload。*/
const FAIL_NEXT_PATH = resolve(payloadPath, '..', 'fail-next')
/** agent 派发桩：同级的 `agent-fail` 文件里写 N，接下来 N 次 /event 回 500 */
const AGENT_FAIL_PATH = resolve(payloadPath, '..', 'agent-fail')

async function maybeServeTransientFailure(res) {
  let raw
  try {
    raw = await readFile(FAIL_NEXT_PATH, 'utf8')
  } catch {
    return false // 没有注入文件 → 正常返回
  }
  const n = Number(raw.trim())
  if (!Number.isInteger(n) || n <= 0) return false
  await writeFile(FAIL_NEXT_PATH, String(n - 1), 'utf8')
  // 形态照抄线上真身：站点 worker CPU 超限时返回
  // `503 error code: 1102`，notify 的 fetchAll 就是被这个打挂的
  res.writeHead(503, { 'content-type': 'text/plain' })
  res.end('error code: 1102')
  console.log(`[stub] 503 /api/all（注入的瞬时故障，剩 ${n - 1} 次）`)
  return true
}

const server = createServer(async (req, res) => {
  const { pathname } = new URL(req.url ?? '/', `http://127.0.0.1:${port}`)

  // 虾推啥的推送端点：/<token>.send。只回一个和真实接口同构的响应，
  // 不发任何外部请求 —— 这就是自检不会打扰真人的原因。
  if (pathname.endsWith('.send')) {
    const text = new URL(req.url ?? '/', `http://127.0.0.1:${port}`).searchParams.get('text')
    console.log(`[stub] 200 ${pathname.replace(/^\/[^.]*/, '/<token>')} ← text=${text ?? ''}`)
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(
      JSON.stringify({
        code: 200,
        message: 'Message Queue Success',
        msg_id: `stub_${Date.now()}`,
      }),
    )
    return
  }

  // agent worker 的桩：只记一行日志并回 202，用来断言「派发了几条」。
  // agent-fail 文件非 0 时改回 500，用来验「agent 挂了主通知照常」。
  if (pathname === '/event') {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    let event = null
    try {
      event = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    } catch {
      /* 非法 JSON 也照常记录，方便断言 */
    }
    let fail = 0
    try {
      fail = Number((await readFile(AGENT_FAIL_PATH, 'utf8')).trim()) || 0
    } catch {
      fail = 0
    }
    if (fail > 0) {
      await writeFile(AGENT_FAIL_PATH, String(fail - 1), 'utf8')
      res.writeHead(500, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: false, error: 'injected' }))
      console.log(`[stub] 500 /event（注入的故障，剩 ${fail - 1} 次）`)
      return
    }
    res.writeHead(202, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ accepted: true }))
    console.log(
      `[stub] 202 /event ${event?.eventId ?? '(无 eventId)'} hints=${(event?.hints ?? []).join('+') || '-'}`,
    )
    return
  }

  if (pathname !== '/api/all') {
    res.writeHead(404, { 'content-type': 'application/json' })
    res.end(
      JSON.stringify({ ok: false, error: `桩只实现了 /api/all、/event 与 /*.send，收到 ${pathname}` }),
    )
    return
  }

  let body
  try {
    body = await readFile(payloadPath, 'utf8')
  } catch (err) {
    res.writeHead(500, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ ok: false, error: `读不到 ${payloadPath}` }))
    console.log(`[stub] 500 读不到 ${payloadPath}：${err instanceof Error ? err.message : err}`)
    return
  }

  // 瞬时故障优先于 payload：先答 503，让 worker 走重试分支
  if (await maybeServeTransientFailure(res)) return

  // payload 不是合法 JSON 时原样返回 —— 这正是用来测 worker 异常分支的场景
  let parsed = null
  try {
    parsed = JSON.parse(body)
  } catch {
    console.log('[stub] 200 /api/all（非法 JSON，原样返回，用于测 worker 的异常分支）')
  }

  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(body)
  if (parsed) {
    const ids = (parsed.indices ?? []).filter((i) => i.actionable).map((i) => i.indexId)
    console.log(`[stub] 200 /api/all → 触发 [${ids.join(', ') || '无'}]`)
  }
})

// 端口被占是这个自检最常见的**假故障**来源：桩绑不上端口 → worker 的 /api/all 全是 500
// → 自检报出十几条莫名其妙的失败，真因只在 stderr 里（2026-09-24 实测踩过）。
// 必须说清楚再退，不能静默。
server.on('error', (err) => {
  console.error(
    `[stub] 监听失败：${err.code === 'EADDRINUSE' ? `端口 ${port} 已被占用（是不是有上一次跑剩下的桩？）` : err.message}`,
  )
  process.exit(1)
})

server.listen(port, '127.0.0.1', () => {
  console.log(`[stub] 监听 http://127.0.0.1:${port}，payload 来自 ${payloadPath}`)
})
