/**
 * 一次性测量：9 个指数的 dev60 / dev200 分布。
 *
 * 目的只有一个：给「首页要不要用共享横轴」提供数字依据 ——
 * 共享轴只有在 9 个标的大体落在同一段里才成立；如果某个标的一根针
 * 就把其余 8 个压成一条线，那就不是轴的问题，是设计的问题。
 *
 *   node .smoke/measure-dev-range.mjs
 *
 * 只读 CSV，不联网、不引用应用代码（避免「用实现验证实现」）。
 */
import { readFileSync, readdirSync } from 'node:fs'

const DIR = 'src/data'
const NAMES = {
  a500: '中证A500',
  chinext: '创业板指',
  csi500: '中证500',
  hs300: '沪深300',
  hsi: '恒生指数',
  hstech: '恒生科技',
  nasdaq: '纳斯达克100',
  sp500: '标普500',
  star50: '科创50',
}

function parse(file) {
  const rows = []
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const t = line.trim()
    if (!t || t.startsWith('date')) continue
    const [d, c] = t.split(',')
    const v = Number(c)
    if (!Number.isFinite(v)) continue
    rows.push([d, v])
  }
  return rows
}

/** 对数偏离度：100 * ln(close / MA) */
function dev(rows, n) {
  const out = []
  let sum = 0
  for (let i = 0; i < rows.length; i++) {
    sum += rows[i][1]
    if (i >= n) sum -= rows[i - n][1]
    if (i >= n - 1) out.push([rows[i][0], 100 * Math.log(rows[i][1] / (sum / n))])
  }
  return out
}

function pct(arr, p) {
  const s = [...arr].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.floor((p / 100) * (s.length - 1)))]
}

const rows = []
for (const f of readdirSync(DIR).filter((x) => x.endsWith('-daily.csv'))) {
  const id = f.replace('-daily.csv', '')
  const csv = parse(`${DIR}/${f}`)
  const d60 = dev(csv, 60)
  const d200 = dev(csv, 200)
  rows.push({
    id,
    name: NAMES[id] ?? id,
    last: csv.at(-1)[0],
    dev60: d60.at(-1)[1],
    dev200: d200.at(-1)[1],
    v60: d60.map((x) => x[1]),
    v200: d200.map((x) => x[1]),
  })
}

console.log('\n=== 当前（末根 K 线）===')
console.log('name'.padEnd(12), 'dev60'.padStart(8), 'dev200'.padStart(8))
for (const r of rows.sort((a, b) => a.dev200 - b.dev200)) {
  console.log(
    r.name.padEnd(12),
    r.dev60.toFixed(2).padStart(8),
    r.dev200.toFixed(2).padStart(8),
  )
}

const all200 = rows.flatMap((r) => r.v200)
const all60 = rows.flatMap((r) => r.v60)
console.log('\n=== 全样本分布（9 个指数 × 全部历史）===')
for (const [label, xs] of [
  ['dev200', all200],
  ['dev60 ', all60],
]) {
  console.log(
    label,
    'p1', pct(xs, 1).toFixed(1).padStart(6),
    'p5', pct(xs, 5).toFixed(1).padStart(6),
    'p50', pct(xs, 50).toFixed(1).padStart(6),
    'p95', pct(xs, 95).toFixed(1).padStart(6),
    'p99', pct(xs, 99).toFixed(1).padStart(6),
    'min', Math.min(...xs).toFixed(1).padStart(6),
    'max', Math.max(...xs).toFixed(1).padStart(6),
  )
}

// 单指数最宽的一段：决定共享轴要么被撑宽、要么把别人压扁
console.log('\n=== 每个指数自己的 p1~p99 跨度（共享轴的代价来源）===')
for (const r of rows) {
  console.log(
    r.name.padEnd(12),
    'p1', pct(r.v200, 1).toFixed(1).padStart(6),
    'p99', pct(r.v200, 99).toFixed(1).padStart(6),
    'span', (pct(r.v200, 99) - pct(r.v200, 1)).toFixed(1).padStart(6),
  )
}

// 今天的日内排序间隔：最密的那一对决定 390px 上能不能分开
const today = rows.map((r) => r.dev200).sort((a, b) => a - b)
const gaps = today.slice(1).map((v, i) => v - today[i])
console.log('\n=== 今天相邻两档的最小间隔 ===')
console.log('min gap', Math.min(...gaps).toFixed(2), 'pp（相邻最近的两个指数）')
console.log('390px 上若横轴域宽 60pp、轨道可用 150px → 2.5px/pp →', (Math.min(...gaps) * 2.5).toFixed(1), 'px')

// ── 追加：水位「深度」的分布（决定行内标尺的量程常数）────────────────────
// depth = 已越过水位多少 pp（正 = 越过，负 = 还差）。与 stats.ts 的 actionBinding 同式。
import { INDICES } from '../src/lib/indices/registry.ts'
