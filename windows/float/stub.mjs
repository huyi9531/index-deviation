// 本地 /api/all 桩。用来验浮窗的三态与事件，不用等真实的触发。
//
//   node stub.mjs                 → http://localhost:4180
//   node stub.mjs --port=4190
//
//   curl "http://localhost:4180/__set?name=one-add"   → 切场景
//   curl "http://localhost:4180/__state"              → 看当前场景
//
// 场景：
//   quiet     全都不触发（暗态）
//   one-add   hs300 刚跌破（亮态：新增）
//   two-add   hs300 + 纳斯达克100（亮态：+1）
//   mixed     纳斯达克100 仍在，hs300 解除（亮态：解除）
//   quiet2    全部退出（亮态：解除）
//   snapshot  meta.source=snapshot（故障灯：快照）
//   stale     fetchedAt 4 小时前（故障灯：过期）

import http from 'node:http'

const PORT = Number((process.argv.find((a) => a.startsWith('--port=')) || '').slice(7)) || 4180

const INDICES = [
  ['sp500', '标普500', 'us', 2.1, 7.5],
  ['nasdaq', '纳斯达克100', 'us', 4.5, 11.1],
  ['hs300', '沪深300', 'cn', -2.5, -3.9],
  ['a500', '中证A500', 'cn', -2.5, -4.1],
  ['csi500', '中证500', 'cn', -1.1, -3.2],
  ['chinext', '创业板指', 'cn', -4.1, -4.1],
  ['star50', '科创50', 'cn', -4.1, 4.9],
  ['hsi', '恒生指数', 'hk', -1.1, -3.0],
  ['hstech', '恒生科技', 'hk', -5.6, -13.3],
  ['n225', '日经225', 'jp', -1.9, 8.5],
]

const SCENARIOS = {
  quiet: {},
  'one-add': { hs300: { side: 'down', dev: -11.2 } },
  'two-add': { hs300: { side: 'down', dev: -11.2 }, nasdaq: { side: 'up', dev: 4.6 } },
  mixed: { nasdaq: { side: 'up', dev: 4.6 } },
  quiet2: {},
  snapshot: { hs300: { side: 'down', dev: -11.2 }, source: 'snapshot' },
  cached: { hs300: { side: 'down', dev: -11.2 }, source: 'cached' },
  stale: { hs300: { side: 'down', dev: -11.2 }, ageHours: 4 },
}

let current = 'quiet'

function payload() {
  const sc = SCENARIOS[current] || {}
  const ageHours = sc.ageHours || 0
  const fetchedAt = new Date(Date.now() - ageHours * 3600 * 1000).toISOString()
  const date = 20261203

  const indices = INDICES.map(([id, name, market, dev60, dev200]) => {
    const hit = sc[id]
    const actionable = !!hit
    const side = hit ? hit.side : null
    const binding = side === 'up' || (side === null && Math.abs(dev60) >= Math.abs(dev200))
      ? 'dev60'
      : 'dev200'
    const bindingDev = hit ? hit.dev : binding === 'dev60' ? dev60 : dev200
    return {
      indexId: id,
      name,
      market,
      currency: market === 'us' ? 'USD' : market === 'jp' ? 'JPY' : market === 'hk' ? 'HKD' : 'CNY',
      symbol: id.toUpperCase(),
      meta: {
        source: sc.source || 'live',
        indexId: id,
        name,
        provider: 'stub',
        market,
        fetchedAt,
        lastDate: date,
      },
      date,
      close: 1000,
      ma60: 1000,
      ma200: 1000,
      dev60,
      dev200,
      flags: [
        { key: 'dev60', value: dev60, threshold: -4, triggered: actionable && side === 'down' && binding === 'dev60' },
        { key: 'dev200', value: dev200, threshold: -10, triggered: actionable && side === 'down' && binding === 'dev200' },
        { key: 'up60', value: dev60, threshold: 4, triggered: actionable && side === 'up' && binding === 'dev60' },
        { key: 'up200', value: dev200, threshold: 20, triggered: actionable && side === 'up' && binding === 'dev200' },
      ],
      actionable,
      binding,
      bindingDev,
      triggeredSide: side,
    }
  })

  return {
    ok: true,
    generatedAt: new Date().toISOString(),
    count: indices.length,
    actionable: indices.some((i) => i.actionable),
    indices,
    definition: { deviation: '100 * ln(close / movingAverage)', maWindows: [60, 200] },
    note: '历史统计频率，非预测，不构成投资建议。',
  }
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost')
  if (url.pathname === '/__set') {
    const name = url.searchParams.get('name') || ''
    if (!(name in SCENARIOS)) {
      res.writeHead(400, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: false, error: 'unknown scenario', available: Object.keys(SCENARIOS) }))
      return
    }
    current = name
    console.log('[stub] scenario ->', name)
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ ok: true, scenario: current }))
    return
  }
  if (url.pathname === '/__state') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ scenario: current }))
    return
  }
  if (url.pathname === '/api/all') {
    console.log('[stub] /api/all ->', current)
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify(payload()))
    return
  }
  res.writeHead(404, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ ok: false, error: 'not found' }))
})

server.listen(PORT, () => console.log('[stub] listening on http://localhost:' + PORT))
