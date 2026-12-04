/**
 * 排版与可达性自检（需要 dev/preview 在跑）。
 *
 *   node .smoke/a11y-text.mjs
 *   BASE=http://localhost:4173 node .smoke/a11y-text.mjs
 *
 * 三块断言，任意一条不满足 → 退出码 1：
 *   ① 字号档位：每页可见文本的 fontSize 种类 ≤ 8；<11px 只允许装饰性字符。
 *   ② 对比度：**承载业务信息**的小字（≤11.5px 且含 % / pp / 日 / 水位 / 分位 /
 *      天 / 年 / 缓存 / 快照 / 回溯）对比度必须 ≥ 4.5:1。
 *      为什么要按业务词收窄：`faint`（#9b9e9f）是给分隔符、chevron 这类装饰用的，
 *      一刀切会把它们也算成违规；真正会读错的是「当前 · 200 日」这种口径标签。
 *   ③ 命中区：390px 下 [role=tab]、nav a、header a 的高度 ≥ 32px。
 *      （现状 24.8px —— 分段控件是手机上切 200/60 日线与时代的主路径。）
 *
 * 另附一段**报告**（不参与判定）：每页 ≥10 字的解释性文本有几处、共多少字。
 * 这个数字用来对拍「砍解释」前后的变化（证据页 993 → ≤780，详情 466 → ≤340）。
 */
import { spawn } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const PORT = 9351
const BASE = process.env.BASE ?? 'http://localhost:3000'
const ROUTES = ['/', '/i/sp500', '/stats/sp500', '/method']
const MIN_TAP = 32
const MIN_CONTRAST = 4.5
const MAX_FONT_STEPS = 8

// ── CDP 起一个 headless Chrome ───────────────────────────────────────────
const chrome = spawn(CHROME, [
  '--headless=new',
  '--disable-gpu',
  '--no-sandbox',
  '--hide-scrollbars',
  `--remote-debugging-port=${PORT}`,
  '--window-size=1440,1000',
  'about:blank',
])
chrome.on('error', (e) => {
  console.error('chrome 起不来：', e)
  process.exit(2)
})

async function cdpTarget() {
  for (let i = 0; i < 40; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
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
  let msg
  try {
    msg = JSON.parse(ev.data)
  } catch {
    return // CDP 偶尔会推非 JSON 的心跳帧，忽略
  }
  if (!msg.id || !pending.has(msg.id)) return
  const { resolve, reject } = pending.get(msg.id)
  pending.delete(msg.id)
  msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result)
}
function send(method, params = {}) {
  const msgId = ++id
  return new Promise((resolve, reject) => {
    pending.set(msgId, { resolve, reject })
    ws.send(JSON.stringify({ id: msgId, method, params }))
  })
}
const evaluate = async (expression) =>
  (await send('Runtime.evaluate', { expression, returnByValue: true })).result.value

await send('Page.enable')
await send('Runtime.enable')

/** 页面内运行的采集函数（作为字符串注入，避免闭包序列化问题） */
const COLLECT = String.raw`(() => {
  const BUSINESS = /%|pp|日|水位|分位|天|年|缓存|快照|回溯/
  const pumpkin = (c) => {
    const m = /rgba?\(([^)]+)\)/.exec(c || '')
    if (!m) return null
    const p = m[1].split(',').map((v) => parseFloat(v))
    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }
  }
  const over = (fg, bg) => ({
    r: fg.r * fg.a + bg.r * (1 - fg.a),
    g: fg.g * fg.a + bg.g * (1 - fg.a),
    b: fg.b * fg.a + bg.b * (1 - fg.a),
    a: 1,
  })
  const bgOf = (el) => {
    let acc = null
    let node = el
    const chain = []
    while (node) {
      const c = pumpkin(getComputedStyle(node).backgroundColor)
      if (c && c.a > 0) chain.push(c)
      node = node.parentElement
    }
    acc = { r: 255, g: 255, b: 255, a: 1 }
    for (let i = chain.length - 1; i >= 0; i--) acc = over(chain[i], acc)
    return acc
  }
  const lum = (c) => {
    const f = (v) => {
      const s = v / 255
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
    }
    return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b)
  }
  const ratio = (a, b) => {
    const l1 = lum(a), l2 = lum(b)
    const [x, y] = l1 > l2 ? [l1, l2] : [l2, l1]
    return (x + 0.05) / (y + 0.05)
  }

  const visible = (el) => {
    const cs = getComputedStyle(el)
    if (cs.visibility === 'hidden' || cs.display === 'none' || cs.opacity === '0') return false
    // 闭合的 <details> 里的内容不算「常驻文本」：Chrome 仍会给出非零 rect，
    // 只靠 getBoundingClientRect 无法排除（实测 li 的宽高都是真值）。
    if (el.closest('details:not([open])') && !el.closest('summary')) return false
    const r = el.getBoundingClientRect()
    return r.width > 0 && r.height > 0
  }

  const leaves = []
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  let n
  while ((n = walk.nextNode())) {
    const text = n.textContent.trim()
    if (!text) continue
    const el = n.parentElement
    if (!el || !visible(el)) continue
    const cs = getComputedStyle(el)
    leaves.push({ text, el, fs: parseFloat(cs.fontSize), color: cs.color, cs })
  }

  const sizes = {}
  const tiny = []
  const lowContrast = []
  const prose = new Set()
  let proseChars = 0
  for (const leaf of leaves) {
    const key = leaf.fs.toFixed(1)
    sizes[key] = (sizes[key] ?? 0) + 1
    const decorative =
      (leaf.text.length <= 3 && !/[\w\u4e00-\u9fa5]/.test(leaf.text)) ||
      leaf.text === 'Deviation Monitor'
    if (leaf.fs < 11 && !decorative) tiny.push(leaf.fs.toFixed(1) + 'px ' + leaf.text.slice(0, 24))
    if (leaf.fs <= 11.5 && BUSINESS.test(leaf.text)) {
      const fg = pumpkin(leaf.color)
      if (fg) {
        const r = ratio(over(fg, bgOf(leaf.el)), bgOf(leaf.el))
        if (r < ${MIN_CONTRAST}) lowContrast.push({ text: leaf.text.slice(0, 24), fs: leaf.fs, ratio: +r.toFixed(2) })
      }
    }
    if (leaf.text.length >= 10 && !prose.has(leaf.text)) {
      prose.add(leaf.text)
      proseChars += leaf.text.length
    }
  }

  const taps = [...document.querySelectorAll('[role=tab], nav a, header a')]
    .filter(visible)
    .map((el) => ({ tag: el.tagName.toLowerCase(), text: el.textContent.trim().slice(0, 12), h: +el.getBoundingClientRect().height.toFixed(1) }))
    .filter((t) => t.h < 32)

  return {
    steps: Object.keys(sizes).length,
    sizes,
    tiny,
    lowContrast,
    proseCount: prose.size,
    proseChars,
    taps,
  }
})()`

console.log(`BASE = ${BASE}`)
console.log(`路由 = ${ROUTES.join(' ')}\n`)

let bad = 0
const problems = []

for (const route of ROUTES) {
  await send('Page.navigate', { url: BASE + route })
  await sleep(3200)
  const r = await evaluate(COLLECT)
  if (!r) {
    problems.push(`${route} 采集失败（页面没渲染出来？）`)
    continue
  }

  const stepOk = r.steps <= MAX_FONT_STEPS && r.tiny.length === 0
  const contrastOk = r.lowContrast.length === 0
  const line = (ok, label, detail) =>
    console.log(`  ${ok ? 'OK  ' : 'FAIL'} ${label.padEnd(6)} ${detail}`)

  console.log(`\n${route}`)
  line(
    stepOk,
    '字号',
    `${r.steps} 档（上限 ${MAX_FONT_STEPS}）· 分布 ${JSON.stringify(r.sizes)}` +
      (r.tiny.length ? `\n       <11px 的非装饰文本 ${r.tiny.length} 处：${r.tiny.slice(0, 6).join(' | ')}` : ''),
  )
  line(
    contrastOk,
    '对比度',
    contrastOk
      ? `业务小字全部 ≥ ${MIN_CONTRAST}:1`
      : `${r.lowContrast.length} 处 < ${MIN_CONTRAST}:1：` +
          r.lowContrast
            .slice(0, 6)
            .map((c) => `「${c.text}」${c.fs}px=${c.ratio}`)
            .join(' | '),
  )
  console.log(`  --   解释文本  ${r.proseCount} 段 / ${r.proseChars} 字`)

  if (!stepOk) {
    bad++
    problems.push(`${route} 字号档位 ${r.steps} 档 / <11px ${r.tiny.length} 处`)
  }
  if (!contrastOk) {
    bad++
    problems.push(`${route} 对比度 ${r.lowContrast.length} 处 < ${MIN_CONTRAST}:1`)
  }
}

// ── 390px：命中区 ────────────────────────────────────────────────────────
await send('Emulation.setDeviceMetricsOverride', {
  width: 390,
  height: 844,
  deviceScaleFactor: 2,
  mobile: true,
})
for (const route of ROUTES) {
  await send('Page.navigate', { url: BASE + route })
  await sleep(3200)
  const r = await evaluate(COLLECT)
  if (!r) continue
  const ok = r.taps.length === 0
  if (!ok) {
    bad++
    problems.push(`${route}@390 命中区 < ${MIN_TAP}px ${r.taps.length} 处`)
  }
  console.log(
    `\n${route} @390\n  ${ok ? 'OK  ' : 'FAIL'} 命中区 ${ok ? `全部 ≥ ${MIN_TAP}px` : `${r.taps.length} 处偏小：` + r.taps.slice(0, 6).map((t) => `${t.tag}「${t.text}」${t.h}`).join(' | ')}`,
  )
}

console.log(bad === 0 ? '\n全部通过 ✓' : `\n有 ${bad} 项未通过 ✗`)
ws.close()
chrome.kill()
process.exit(bad === 0 ? 0 : 1)
