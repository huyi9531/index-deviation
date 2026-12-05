/**
 * 量一屏余量：首页在 1440×900 与 390×844 下还剩多少竖直空间，
 * 以及每一行现在有多高。改布局前先跑一次，改完再跑一次对拍。
 *
 *   node .smoke/measure-fit.mjs
 *   BASE=http://localhost:4173 node .smoke/measure-fit.mjs
 *
 * 只读：不改页面、不写文件。
 */
import { spawn } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const PORT = 9361
const BASE = process.env.BASE ?? 'http://localhost:3000'
const VIEWPORTS = [
  { name: '1440x900', width: 1440, height: 900 },
  { name: '390x844', width: 390, height: 844 },
]

const chrome = spawn(CHROME, [
  '--headless=new',
  '--disable-gpu',
  '--no-sandbox',
  '--hide-scrollbars',
  `--remote-debugging-port=${PORT}`,
  'about:blank',
])
chrome.on('error', (e) => {
  console.error('chrome spawn failed', e)
  process.exit(1)
})

async function cdpTarget() {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/json/list`)
      const list = await r.json()
      const page = list.find((t) => t.type === 'page')
      if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl
    } catch {
      /* 还没起来 */
    }
    await sleep(400)
  }
  throw new Error('找不到 CDP target')
}

const ws = new WebSocket(await cdpTarget())
await new Promise((res, rej) => {
  ws.onopen = res
  ws.onerror = rej
})

let id = 0
const pending = new Map()
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data)
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id)
    pending.delete(msg.id)
    msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result)
  }
}
const send = (method, params = {}) => {
  const mid = ++id
  ws.send(JSON.stringify({ id: mid, method, params }))
  return new Promise((res, rej) => pending.set(mid, { resolve: res, reject: rej }))
}

await send('Page.enable')
await send('Runtime.enable')

for (const vp of VIEWPORTS) {
  await send('Emulation.setDeviceMetricsOverride', {
    width: vp.width,
    height: vp.height,
    deviceScaleFactor: 1,
    mobile: vp.width < 500,
  })
  await send('Page.navigate', { url: BASE + '/' })
  await sleep(2600)

  const { result } = await send('Runtime.evaluate', {
    returnByValue: true,
    expression: `(() => {
      const root = document.querySelector('h1').closest('div')
      const rows = [...document.querySelectorAll('[data-trigger-row],[data-near-row]')]
      const cards = [...document.querySelectorAll('section')]
      const h1 = document.querySelector('h1')
      return {
        scrollHeight: document.documentElement.scrollHeight,
        innerHeight: innerHeight,
        slack: innerHeight - document.documentElement.scrollHeight,
        rootHeight: Math.round(root.getBoundingClientRect().height),
        h1: Math.round(h1.getBoundingClientRect().height),
        rowCount: rows.length,
        rowHeights: rows.map(r => Math.round(r.getBoundingClientRect().height)),
        cardHeights: cards.map(c => Math.round(c.getBoundingClientRect().height)),
        rowWidth: rows.length ? Math.round(rows[0].getBoundingClientRect().width) : 0,
        nameBlock: rows.length
          ? Math.round(rows[0].firstElementChild.getBoundingClientRect().width)
          : 0,
        numBlock: rows.length
          ? Math.round(rows[0].children[1].getBoundingClientRect().width)
          : 0,
      }
    })()`,
  })
  console.log(`\n=== ${vp.name} ===`)
  console.log(JSON.stringify(result.value, null, 2))
}

ws.close()
chrome.kill()
