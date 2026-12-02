/**
 * 个股偏离度明细表 —— 给定几只 A 股，出「产品口径的总览行 + 逐票阈值/复归明细」。
 *
 * 与 .smoke/_stockprobe/render-stocks.mjs 的区别：那个是沪深300 全池的批量总览表，
 * 这个是给「少量指定标的」看的深度表。
 *
 * 同口径保证：总览行直接调产品自身的 buildOverviewRow（经 esbuild 打包成 lib.mjs），
 * 不是重写的逻辑；阈值/复归部分沿用 .smoke/stock-probe.mjs 里已验证过的计算。
 *
 * 用法: node .smoke/_stockprobe/stock-detail.mjs [code:name ...]
 *       node .smoke/_stockprobe/stock-detail.mjs 600667:太极实业 002552:宝鼎科技
 */
import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { buildSeries, buildOverviewRow, fmtPoint, fmtPct, fmtExcess } from './lib.mjs'

const ROOT = process.cwd()
const P = resolve(ROOT, '.smoke/_stockprobe')
const RAW = resolve(P, 'raw')

/** 默认标的；命令行可覆盖。code 里的市场后缀由 6/9 开头判为沪市，其余深市 */
const DEFAULT_LIST = ['600667:太极实业', '002552:宝鼎科技']

const argList = process.argv.slice(2)
const SPECS = (argList.length ? argList : DEFAULT_LIST).map((s) => {
  const [code, name] = s.split(':')
  const sym = code.startsWith('6') || code.startsWith('9') ? `${code}.SS` : `${code}.SZ`
  return { code, name: name ?? code, sym }
})

/** 标定规则（AGENTS.md 文档口径）：60 日胜率 − 常态基线 ≥ +3pp，独立信号 ≥ 12，取最浅档 */
const MIN_EPISODES = 12
const MIN_LIFT_PP = 3
const DEV60 = [-4, -5, -6, -7, -8, -9, -10, -12, -15, -18]
const DEV200 = [-6, -8, -10, -12, -14, -16, -18, -20, -25, -30]

// ── 产品设计令牌（src/styles/app.css 的 @theme，逐值抄来与线上同色）
const C = {
  canvas: '#f2f3f1', surface: '#fdfdfc', surface2: '#f6f7f5',
  line: '#e2e4df', lineStrong: '#c9ccc5',
  ink: '#15171a', ink2: '#43464c', muted: '#6b6e75', faint: '#999da3',
  amber: '#a85e06', steel: '#1f5096', up: '#c0392b', down: '#0e7a52',
  coldBand: '#e9f0f9', hotBand: '#fbeae4',
  cnBg: '#fbeeea', cnFg: '#a23222', cnLine: '#f0d3cc',
}
const SPARK_COLOR = {
  cold: { line: '#1f5096', fill: 'rgba(31,80,150,0.12)' },
  cool: { line: '#1f5096', fill: 'rgba(31,80,150,0.08)' },
  neutral: { line: '#9ba0a6', fill: 'rgba(153,160,166,0.08)' },
  warm: { line: '#c0392b', fill: 'rgba(192,57,43,0.08)' },
  hot: { line: '#c0392b', fill: 'rgba(192,57,43,0.13)' },
}
const TONE_DOT = { cold: C.steel, cool: 'rgba(31,80,150,0.6)', neutral: C.faint, warm: 'rgba(192,57,43,0.6)', hot: C.up }
const TONE_PILL = {
  cold: [`background:${C.coldBand}`, `color:${C.steel}`, 'border-color:#d0dcee'],
  cool: ['background:rgba(228,237,248,0.7)', `color:${C.steel}`, 'border-color:#dbe4f1'],
  neutral: [`background:${C.surface2}`, `color:${C.muted}`, `border-color:${C.line}`],
  warm: [`background:${C.hotBand}`, `color:${C.up}`, 'border-color:#f0d2ca'],
  hot: [`background:${C.hotBand}`, `color:${C.up}`, 'border-color:#ecc3ba'],
}
const excessColor = (v) =>
  v === null || !Number.isFinite(v) || Math.abs(v) < 3 ? C.faint : v > 0 ? C.up : C.down

/** 逐字节对应 src/components/Sparkline.tsx */
function sparkline(values, { line, fill, height = 32 }) {
  const pts = values.filter((v) => Number.isFinite(v))
  if (pts.length < 2) return `<div style="height:${height}px;background:${C.surface2};border-radius:3px"></div>`
  const W = 100, H = 28
  const min = Math.min(0, ...pts), max = Math.max(0, ...pts), span = max - min || 1
  const x = (i) => (i / (pts.length - 1)) * W
  const y = (v) => H - ((v - min) / span) * (H - 4) - 2
  const d = pts.map((v, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(2)},${y(v).toFixed(2)}`).join(' ')
  const y0 = y(0)
  return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" style="height:${height}px;display:block;width:100%;overflow:visible" aria-hidden="true">
    <path d="${d} L${W},${H} L0,${H} Z" fill="${fill}" stroke="none"/>
    <line x1="0" x2="${W}" y1="${y0}" y2="${y0}" stroke="${C.lineStrong}" stroke-width="1" stroke-dasharray="3 3" vector-effect="non-scaling-stroke"/>
    <path d="${d}" fill="none" stroke="${line}" stroke-width="1.4" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/></svg>`
}

// ── 统计（沿用 stock-probe.mjs 里已验证的实现）
function forwardStats(close, idx, h) {
  const r = []
  for (const i of idx) {
    const j = i + h
    if (j >= close.length) continue
    r.push(close[j] / close[i] - 1)
  }
  if (!r.length) return { n: 0, win: NaN, med: NaN }
  return { n: r.length, win: r.filter((x) => x > 0).length / r.length, med: median(r) }
}
function median(a) {
  if (!a.length) return NaN
  const b = [...a].sort((x, y) => x - y), n = b.length
  return n % 2 ? b[(n - 1) / 2] : (b[n / 2 - 1] + b[n / 2]) / 2
}
function scan(s, key, t) {
  const dev = s[key], idx = []
  let ep = 0
  for (let i = 0; i < dev.length; i++) {
    if (dev[i] > t) continue
    idx.push(i)
    if (!(i > 0 && dev[i - 1] <= t)) ep++
  }
  return { episodes: ep, samples: idx.length, h20: forwardStats(s.close, idx, 20), h60: forwardStats(s.close, idx, 60) }
}
function baseline(s, h) {
  const idx = []
  for (let i = 0; i + h < s.close.length; i++) idx.push(i)
  return forwardStats(s.close, idx, h)
}
/** 跌破 -15%（dev200）后 250 个交易日内回到 ±1% 的比例 */
function revert(s) {
  const dev = s.dev200
  let total = 0, back = 0, never = 0
  for (let i = 0; i < dev.length; i++) {
    if (dev[i] > -15) continue
    total++
    let found = false
    const end = Math.min(dev.length, i + 251)
    for (let j = i + 1; j < end; j++) if (Math.abs(dev[j]) <= 1) { found = true; break }
    if (found) back++
    else never++
  }
  return { total, back, never }
}

// ── 取数
async function load(spec) {
  const j = JSON.parse(await readFile(resolve(RAW, `${spec.sym}.json`), 'utf8'))
  const r = j?.chart?.result?.[0]
  if (!r?.timestamp?.length) return null
  const src = r.indicators?.adjclose?.[0]?.adjclose ?? r.indicators?.quote?.[0]?.close
  const dates = [], closes = []
  for (let i = 0; i < r.timestamp.length; i++) {
    const v = src?.[i]
    if (v === null || v === undefined || !Number.isFinite(v) || v <= 0) continue
    dates.push(Number(new Date(r.timestamp[i] * 1000).toISOString().slice(0, 10).replace(/-/g, '')))
    closes.push(v)
  }
  if (dates.length < 260) return null
  return { s: buildSeries(dates, closes), rawBars: dates.length, rawFirst: dates[0] }
}

const results = []
for (const spec of SPECS) {
  const loaded = await load(spec)
  if (!loaded) {
    console.log(`跳过 ${spec.name}（数据不足）`)
    continue
  }
  const { s, rawBars, rawFirst } = loaded
  // 总览行 —— 直接调产品代码。个股没有标定水位（见上一轮实测结论），action 如实给 null
  const row = buildOverviewRow(
    s,
    { market: 'cn', source: 'live' },
    { id: spec.code, name: spec.name, enName: spec.name, ticker: spec.code, symbol: spec.sym,
      market: 'cn', currency: 'CNY', provider: 'yahoo', liveSince: 0, action: { dev60: null, dev200: null } },
    { dev60: null, dev200: null },
  )
  const base60 = baseline(s, 60)
  const rows = []
  for (const key of ['dev60', 'dev200']) {
    for (const t of key === 'dev60' ? DEV60 : DEV200) {
      const r = scan(s, key, t)
      rows.push({ key, t, ...r, lift: (r.h60.win - base60.win) * 100 })
    }
  }
  const pick = (key) => {
    const cand = rows.filter((r) => r.key === key && r.episodes >= MIN_EPISODES && Number.isFinite(r.h60.win))
    const sorted = [...cand].sort((a, b) => b.t - a.t)
    return { chosen: sorted.find((r) => r.lift >= MIN_LIFT_PP) ?? null, best: [...cand].sort((a, b) => b.lift - a.lift)[0] ?? null }
  }
  const cal = { dev60: pick('dev60'), dev200: pick('dev200') }
  results.push({
    ...spec, row, s, rawBars, rawFirst, base60, rows, cal,
    action: { dev60: cal.dev60.chosen?.t ?? null, dev200: cal.dev200.chosen?.t ?? null },
    revert: revert(s),
  })
  console.log(`已分析 ${spec.name}（${spec.code}）`)
}

// ── 渲染
const dd = (d) => `${String(d).slice(0, 4)}-${String(d).slice(4, 6)}-${String(d).slice(6, 8)}`
const sgn = (v, n = 1) => (Number.isFinite(v) ? (v > 0 ? '+' : '') + v.toFixed(n) : '—')
const verdict = (enough, liftOk) => (!enough ? '样本不足' : liftOk ? '✓' : '×')

function thresholdTable(r, key) {
  const list = r.rows.filter((x) => x.key === key)
  const body = list.map((x) => {
    const enough = x.episodes >= MIN_EPISODES
    const ok = x.lift >= MIN_LIFT_PP
    const hit = enough && ok
    return `<tr class="${hit ? 'ok' : ''}">
      <td class="num">${x.t}%</td>
      <td class="num ${enough ? '' : 'dim'}">${x.episodes}<span class="sub">${x.samples} 天</span></td>
      <td class="num ${enough ? '' : 'dim'}">${Number.isFinite(x.h60.win) ? fmtPct(x.h60.win * 100, 1) : '—'}</td>
      <td class="num ${ok ? 'pos' : 'neg'}">${sgn(x.lift)}pp</td>
      <td class="mark">${verdict(enough, ok)}</td></tr>`
  }).join('')
  return `<table class="th"><thead><tr>
    <th>阈值</th><th>独立信号<br><span class="hh">≥${MIN_EPISODES} 次</span></th>
    <th>60 日胜率</th><th>超额<br><span class="hh">≥+${MIN_LIFT_PP}pp</span></th><th>判定</th>
  </tr></thead><tbody>${body}</tbody></table>`
}

const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>个股偏离度明细 · ${results.map((r) => r.name).join(' / ')}</title>
<style>
:root{--canvas:${C.canvas};--surface:${C.surface};--surface2:${C.surface2};--line:${C.line};
--ink:${C.ink};--ink2:${C.ink2};--muted:${C.muted};--faint:${C.faint};--amber:${C.amber};--steel:${C.steel};--up:${C.up};--down:${C.down}}
*{box-sizing:border-box}
body{margin:0;background:var(--canvas);color:var(--ink);
 font:15px/1.6 -apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;
 -webkit-font-smoothing:antialiased}
.num{font-family:ui-monospace,'SF Mono','Cascadia Mono',Menlo,Consolas,monospace;font-variant-numeric:tabular-nums}
.wrap{max-width:1180px;margin:0 auto;padding:46px 28px 84px}
h1{margin:0 0 8px;font-size:29px;font-weight:650;letter-spacing:-.01em}
h2{font-size:20px;margin:56px 0 16px;font-weight:640;padding-bottom:10px;border-bottom:1px solid var(--line)}
h3{margin:0;font-size:19px;font-weight:640}
.sub0{color:var(--muted);font-size:13.5px;margin:0}
.sub{display:block;font-size:11px;color:var(--muted);font-weight:400;font-family:inherit}
.dim{color:#a9a5a0}.pos{color:var(--up)}.neg{color:var(--down)}
.panel{background:var(--surface);border:1px solid var(--line);border-radius:14px;overflow:hidden;
 margin-top:22px;box-shadow:0 1px 2px rgba(21,23,26,.04)}
table{width:100%;border-collapse:collapse}
th{text-align:left;font-size:11.5px;font-weight:500;color:var(--faint);padding:15px 14px 13px 0;border-bottom:1px solid var(--line);white-space:nowrap}
th:first-child,td:first-child{padding-left:22px}
th:last-child,td:last-child{padding-right:22px}
td{padding:14px 14px 14px 0;border-bottom:1px solid rgba(226,228,223,.7);vertical-align:middle}
tbody tr:last-child td{border-bottom:0}
tbody tr:hover{background:rgba(246,247,245,.7)}
.cellname{display:flex;align-items:center;gap:9px}
.nm{font-size:14px;font-weight:600}.tk{font-size:11px;color:var(--faint)}
.tag{display:inline-block;font-size:10.5px;font-weight:500;padding:2px 7px;border-radius:5px;background:${C.cnBg};color:${C.cnFg};border:1px solid ${C.cnLine}}
.pill{display:inline-flex;align-items:center;gap:6px;border:1px solid;border-radius:999px;padding:4px 10px;font-size:12px;font-weight:500;white-space:nowrap}
.dot{width:6px;height:6px;border-radius:99px;display:inline-block}
.spark{width:190px;padding:12px 14px 12px 0}
.card{background:var(--surface);border:1px solid var(--line);border-radius:14px;padding:22px 24px;margin:16px 0;box-shadow:0 1px 2px rgba(21,23,26,.04)}
.card header{display:flex;justify-content:space-between;gap:20px;flex-wrap:wrap;align-items:flex-start}
.meta{font-size:12px;color:var(--muted);margin:5px 0 0}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(132px,1fr));gap:12px;margin:18px 0 0}
.kpi{background:var(--surface2);border-radius:9px;padding:12px 14px}
.kpi .k{font-size:11px;color:var(--muted)}
.kpi .v{font-size:19px;font-weight:640;letter-spacing:-.01em;margin-top:3px}
.grid2{display:grid;grid-template-columns:1fr 1fr;gap:26px;margin-top:20px}
@media(max-width:860px){.grid2{grid-template-columns:1fr}}
table.th{width:100%;border-collapse:collapse;font-size:12.5px}
table.th th{text-align:left;font-size:11px;padding:0 8px 8px 0;border-bottom:1px solid var(--line)}
table.th td{padding:6px 8px 6px 0;border-bottom:1px solid #f2f0ec;text-align:left}
table.th tr.ok{background:#fdf6f5}
table.th tr.ok td.mark{color:var(--up);font-weight:700}
td.mark{font-size:11px;color:var(--muted)}
.hh{font-weight:400;font-size:10px;color:#a9a5a0}
.caveat{background:var(--surface);border:1px solid var(--line);border-left:3px solid var(--amber);border-radius:10px;padding:18px 22px;margin:26px 0 0;font-size:13px;color:var(--ink2);line-height:1.85}
.caveat b{color:var(--ink)}
.foot{margin-top:64px;padding-top:20px;border-top:1px solid var(--line);font-size:12px;color:var(--muted)}
ul{padding-left:20px;margin:10px 0}li{margin:6px 0}li::marker{color:#c3bfb8}
</style></head><body><div class="wrap">

<h1>个股偏离度明细</h1>
<p class="sub0">${results.map((r) => `${r.name}（${r.code}）`).join(' · ')} —— 60 / 200 日均线对数偏离度 + 全历史阈值统计</p>
<p class="sub0" style="margin-top:8px;font-size:12.5px;color:${C.faint}">
总览行由产品自身的 <code>buildOverviewRow</code> 算出（口径与线上一致）；价格用 Yahoo 复权收盘价。</p>

<h2>一、总览（产品同款口径）</h2>
<div class="panel"><table>
<thead><tr><th>股票</th><th>最新点位</th><th>60 日偏离</th><th>200 日偏离</th>
<th>近一年 200 日偏离度</th><th>同类位置 20 日超额</th><th>状态</th></tr></thead><tbody>
${results.map((r) => {
  const sp = SPARK_COLOR[r.row.signal.tone], pill = TONE_PILL[r.row.signal.tone]
  return `<tr>
  <td><span class="cellname"><span class="nm">${r.name}</span><span class="num tk">${r.code}</span><span class="tag">A 股</span></span></td>
  <td class="num" style="font-weight:500"><span style="color:var(--faint);font-size:.75em">¥</span>${fmtPoint(r.row.close, r.row.close < 100 ? 2 : 0)}</td>
  <td class="num" style="font-weight:500;color:var(--amber)">${fmtPct(r.row.dev60, 2)}</td>
  <td class="num" style="font-weight:600;color:var(--steel)">${fmtPct(r.row.dev200, 2)}</td>
  <td class="spark">${sparkline(r.row.spark, sp)}</td>
  <td class="num" style="font-weight:500;color:${excessColor(r.row.analogExcess)}">${fmtExcess(r.row.analogExcess)}
    <span class="sub" style="font-family:inherit">${r.row.analogExcess === null ? `同类样本仅 ${r.row.analogSamples} 天` : `n=${r.row.analogSamples} 天`}</span></td>
  <td><span class="pill" style="${pill.join(';')}"><span class="dot" style="background:${TONE_DOT[r.row.signal.tone]}"></span>${r.row.signal.title}</span></td>
</tr>`
}).join('')}
</tbody></table></div>

<h2>二、逐票明细</h2>
${results.map((r) => {
  const rv = r.revert
  const revPct = rv.total ? rv.back / rv.total : NaN
  const revCls = !Number.isFinite(revPct) ? '' : revPct >= 0.85 ? 'pos' : revPct >= 0.7 ? '' : 'neg'
  const badge = (v) => (v === null ? '<span class="pill" style="background:' + C.surface2 + ';color:' + C.muted + ';border-color:' + C.line + '">无标定水位</span>' : `<span class="pill" style="background:${C.coldBand};color:${C.steel};border-color:#d0dcee">${v}%</span>`)
  return `<section class="card">
  <header>
    <div>
      <h3>${r.name} <span class="num" style="font-size:12px;color:var(--muted);font-weight:400">${r.code}</span></h3>
      <p class="meta">A 股 · 数据 ${dd(r.rawFirst)} 起（${r.rawBars} 根）· 统计窗口 ${r.s.dates.length} 个交易日 · 至 ${dd(r.s.dates.at(-1))}</p>
    </div>
    <div style="display:flex;gap:22px;flex-wrap:wrap">
      <div style="text-align:right"><span class="sub" style="margin-bottom:4px">60 日线水位</span>${badge(r.action.dev60)}</div>
      <div style="text-align:right"><span class="sub" style="margin-bottom:4px">200 日线水位</span>${badge(r.action.dev200)}</div>
    </div>
  </header>
  <div class="kpis">
    <div class="kpi"><div class="k">最新收盘</div><div class="v num">¥${fmtPoint(r.row.close, 2)}</div></div>
    <div class="kpi"><div class="k">60 日偏离</div><div class="v num" style="color:var(--amber)">${fmtPct(r.row.dev60, 2)}</div></div>
    <div class="kpi"><div class="k">200 日偏离</div><div class="v num" style="color:var(--steel)">${fmtPct(r.row.dev200, 2)}</div></div>
    <div class="kpi"><div class="k">常态 60 日胜率</div><div class="v num">${fmtPct(r.base60.win * 100, 1)}</div></div>
    <div class="kpi"><div class="k">跌破 −15% 后<br>250 日内复归</div><div class="v num ${revCls}">${Number.isFinite(revPct) ? (revPct * 100).toFixed(0) + '%' : '—'}</div>
      <div class="k" style="margin-top:2px">${rv.total ? `${rv.back}/${rv.total}${rv.never ? ` · 从未复归 ${rv.never}` : ''}` : '无样本'}</div></div>
  </div>
  <div class="grid2">
    <div><h4 style="margin:0 0 10px;font-size:13px;font-weight:600;color:var(--muted)">200 日均线口径</h4>${thresholdTable(r, 'dev200')}</div>
    <div><h4 style="margin:0 0 10px;font-size:13px;font-weight:600;color:var(--muted)">60 日均线口径</h4>${thresholdTable(r, 'dev60')}</div>
  </div>
</section>`
}).join('')}

<h2>三、怎么看这两个数（务必先读）</h2>
<div class="caveat">
<b>1. 总览行照搬了指数总览的全部列，但「同类位置 20 日超额」在个股上没有指数的可信度。</b>
在指数上，7 个指数各自独立标定出的同类超额相差不到 1.5pp，互相印证；
个股上这个数只能回答「这只票过去在相似位置表现如何」，
换个标的就从 +9pp 散到 +3pp，且换抽样相位可以再浮动几十 pp。
它描述历史，不预测未来，也不是买入信号。
<br><br>
<b>2. 「样本不足」是这张表最常见的判定，不是异常。</b>
标定要求「独立信号 ≥ ${MIN_EPISODES} 次」—— 把连续跌破同一阈值的日子并成一次机会。
标的上市时间短、深跌次数少时，深档位的独立信号经常连两位数都到不了，
标定结果只能是 <code>null</code>，页面会如实显示「无标定水位」而不是硬凑一个数。
<br><br>
<b>3. 幸存者偏差在这里最强。</b>
这两只是**手工挑出来**的，不是任何规则筛出来的池子 —— 选择偏差比沪深300 成分股还重。
上一轮实测：4 只已退市标的（乐视网 / 中弘退 / Bed Bath & Beyond / 雷曼），
数据源里**一只都取不到**。所有「超卖后买入」的胜率统计，分母只剩活下来的公司。
<br><br>
<b>4. 复归率是比胜率更值得看的指标。</b>
指数的超卖会复归（沪深300 / 中证A500 实测 100%），因为成分股会新陈代谢；
个股不会 —— 一家持续价值毁灭的公司可以永远贴着均线下方走。
上一轮实测里隆基绿能从 −30% 处复归的比例只有 <b>64%</b>、万科A 76%，
而「从未复归」的样本在胜率统计里只是「还没到期」，不会显示成亏损。
<br><br>
<b>5. 水位只作参考，不可横向比。</b>
不同标的的波动性差得远，−4% 对一只高波动票可能一年触发 9 次、
对一只低波动票可能三年一次。本表的水位按 AGENTS.md 的文档口径标定
（60 日胜率 − 常态基线 ≥ +3pp、独立信号 ≥ ${MIN_EPISODES} 次、取最浅档）。
</div>

<p class="foot">由 <code>.smoke/_stockprobe/stock-detail.mjs</code> 生成，属一次性调研产物，不参与构建与部署。<br>
数据源：Yahoo Finance chart API 的 <code>adjclose</code>（含股息拆股复权）· 生成时间 ${new Date().toISOString().replace('T', ' ').slice(0, 16)} UTC</p>

</div></body></html>`

const out = resolve(P, 'stock-detail.html')
await writeFile(out, html, 'utf8')
console.log(`\n已写出 ${out}\n`)

for (const r of results) {
  const f = (v) => (v === null ? '  无水位' : String(v).padStart(5) + '%')
  const rv = r.revert
  console.log(
    `${r.name.padEnd(6)}${r.code}  ${String(r.rawBars).padStart(5)}根  现价 ${fmtPoint(r.row.close, 2).padStart(7)}` +
      `  dev60 ${fmtPct(r.row.dev60, 2).padStart(7)}  dev200 ${fmtPct(r.row.dev200, 2).padStart(7)}` +
      `  超额 ${fmtExcess(r.row.analogExcess).padStart(7)}  水位 ${f(r.action.dev60)}/${f(r.action.dev200)}` +
      `  复归 ${rv.total ? ((rv.back / rv.total) * 100).toFixed(0) + '%' : '—'}  ${r.row.signal.title}`,
  )
}
