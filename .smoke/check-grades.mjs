// 证据级别的口径自检（离线，纯函数，不联网）。
//
//   node .smoke/check-grades.mjs
//
// 守的是什么：**触发标记的证据级别必须取「实际触发的那条水位」**，不能取 binding。
// 2026-12 的 bug：`triggerGrade()` 拿 bindingLevel(to60, to200) 再取级别，而那两个数
// 是下跌侧的「还需跌 %」。上涨触发时它们都是大正数，于是随手挑一条下跌侧水位 ——
// 恒生科技的 up60 是 robust，上涨触发时却被标成「证据薄弱」。
//
// 为什么不在 check.mjs 里守：那条路是渲染断言，会随市场状态（哪一侧触发、数据源是否
// 退化到快照）翻转，方向正确时也可能红。这里是纯函数，输入固定、结论固定。

import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')
const dir = mkdtempSync(join(tmpdir(), 'grades-'))
const entry = join(dir, 'entry.ts')
const bundle = join(dir, 'entry.mjs')

const src = `
import { bindingLevel, gradeOfTriggered, priceMoveTo, triggeredLevel } from ${JSON.stringify(
  join(root, 'src/lib/indices/stats.ts'),
)}
import { evidenceOf } from ${JSON.stringify(join(root, 'src/lib/indices/registry.ts'))}

export function grade(id: string, dev60: number, dev200: number, a: any) {
  return gradeOfTriggered(id, dev60, dev200, a)
}
export function level(dev60: number, dev200: number, a: any) {
  return triggeredLevel(dev60, dev200, a)
}
export function oldWay(id: any, dev60: number, dev200: number, a: any) {
  const bind = bindingLevel(priceMoveTo(dev60, a.dev60), priceMoveTo(dev200, a.dev200))
  return bind === null ? null : evidenceOf(id, bind.side)
}
`
writeFileSync(entry, src, 'utf8')

let failed = 0
const lines = []
function check(name, ok, detail) {
  if (!ok) {
    failed++
    lines.push('FAIL  ' + name + (detail ? '  → ' + detail : ''))
  }
}

try {
  execFileSync(
    join(root, 'node_modules/@esbuild/win32-x64/esbuild.exe'),
    [entry, '--bundle', '--platform=node', '--format=esm', '--outfile=' + bundle, '--log-level=error'],
    { stdio: 'inherit' },
  )
  const m = await import('file://' + bundle.replace(/\\/g, '/'))

  const HSTE_CH = { dev60: -8, dev200: -20, up60: 6, up200: 30 }
  const NASD = { dev60: -10, dev200: null, up60: 4, up200: 20 }
  const A_SHARE = { dev60: -4, dev200: -8, up60: null, up200: null }

  // ①上涨触发必须报上涨侧那条水位的级别（旧路径会误报成下跌侧的 fragile）
  check(
    'hstech 上涨触发 = robust',
    m.grade('hstech', 7, -5, HSTE_CH) === 'robust',
    m.grade('hstech', 7, -5, HSTE_CH),
  )
  check(
    'nasdaq 上涨触发 = robust',
    m.grade('nasdaq', 5, -2, NASD) === 'robust',
    m.grade('nasdaq', 5, -2, NASD),
  )
  // ②旧路径确实会报错 —— 这条是 bug 的对照组，红了说明修法被改回去了
  check(
    '旧路径（binding）在上涨触发时确实报错',
    m.oldWay('hstech', 7, -5, HSTE_CH) === 'fragile',
    m.oldWay('hstech', 7, -5, HSTE_CH),
  )
  // ③下跌侧不受影响
  check('hs300 dev200 触发 = robust', m.grade('hs300', -3, -9, A_SHARE) === 'robust')
  check('csi500 dev200 触发 = fragile', m.grade('csi500', -8, -17, A_SHARE) === 'fragile')
  // ④未触发时必须是 null（不是 'none'：后者是「有水位但没证据」）
  check('未触发 = null', m.grade('sp500', 1, 2, HSTE_CH) === null)
  // ⑤两侧同时成立时下跌优先（与 binding 的取法同序）
  check('两侧同时 → 下跌侧优先', m.level(-9, -21, HSTE_CH) === 'dev200', m.level(-9, -21, HSTE_CH))
} finally {
  rmSync(dir, { recursive: true, force: true })
}

if (failed === 0) {
  console.log('全部通过 ✓（7 条证据级别断言）')
} else {
  for (const l of lines) console.log(l)
  console.log('有 ' + failed + ' 项未通过 ✗')
  process.exitCode = 1
}
