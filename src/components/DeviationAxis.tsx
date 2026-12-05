import { readingOf, type RowReading } from '~/lib/indices/view'
import type { OverviewRow } from '~/lib/indices/types'

/**
 * 首页的分布图：九个指数摊在**同一条轴**上。
 *
 * 为什么不是九条小尺子：那样每行一个坐标系，读者得逐行读；一条轴把「谁孤零零挂在
 * 最左边」变成一次扫视的结果。轴量的是**当前偏离度**（各指数按自己被水位绑定的口径：
 * 触发时是触发那条、未触发时是最近那条），零点是均价线本身。
 *
 * 已知取舍：dev60 与 dev200 混在一条轴上。两者典型离散度差一倍（dev60 的 p1–p99 是
 * −21/+11.5，dev200 是 −37/+42），所以**点与点的横向间距只在同口径内严格可比**。
 * 之所以仍然混用：行上的数字就是它，图与表必须说同一句话；若改成一刀切 dev200，
 * 图上的点会和列表里的数字对不上，那比离散度不一致更难解释。
 *
 * ## 标签为什么要分「带」
 * 九个点会挤在一起（2026-12-04：四个点落在 11pp 里），标签必须错开。贪心分配：
 * 每个点从**贴轴的那一带**开始试，放不下才往外挪一级 —— 越远的带引线越长，
 * 于是标签总是尽量靠近自己的点。
 *
 * 原型里那版「按序号上下循环」不能照抄：它在今天刚好没撞，换一天就撞。
 *
 * ## 高度为什么是算出来的
 * 用到几条带就留多高，最少 150px。固定高度在平静的日子会留下大片空白，
 * 而首页每一像素都要拿去放那九行。
 *
 * 纯函数（无 window / 无 effect），SSR 直出。整块 `aria-hidden`：它只是下面那张
 * 列表的图形摘要，读屏走列表。
 */

/**
 * 每条带的引线长度（px）：贴轴 → 中 → 远，上下各三条，按「先贴后远」交替。
 *
 * ⚠️ 相邻两条带之间必须差 **≥ LABEL_H**，否则两层标签会叠在一起（实测踩过：
 * 差 26px、标签 30px，标普500 与纳斯达克100 的副行直接压住）。这里差 24。
 */
const BAND_GAP = [16, 40, 64]
/**
 * 估算标签宽度用的「最窄绘图区宽度」（px）。
 *
 * 390px 屏：卡片 px-4(32) + 本组件 px-5(40) → 绘图区 318；360px 屏只剩 288。
 * 取 240 是为了给更小的屏也留出余量 —— 这个值只影响同一带里放不放得下，
 * 宁可多开一条带，也不要两个标签叠在一起。
 */
const ASSUMED_PLOT_W = 240

/**
 * 按字符估宽：中文 11px 一个字，西文/数字 6.6px 一个字符（11px 等宽下的实测均值）。
 * 不用真实测量，是为了 SSR 与客户端渲染出同一个结果 —— 测量会让每次加载都抖一下。
 */
function textWidth(text: string): number {
  let w = 0
  for (const ch of text) w += ch.charCodeAt(0) > 0x2e80 ? 11 : 6.6
  return w
}

/** 相邻两个标签不重叠所需的最小间距（域宽的百分比）。 */
function minGapPct(a: string, b: string): number {
  return ((textWidth(a) + textWidth(b)) / 2 + 8) / (ASSUMED_PLOT_W / 100)
}
/** 标签一行文字的高度（11px × 1.35 ≈ 15，取 18 留一点余量）。 */
const LABEL_H = 18
const PAD = 6
const MIN_PLOT_H = 150

const TONE = {
  signal: { dot: 'bg-steel', stem: 'bg-steel/40' },
  fragile: { dot: 'bg-amber', stem: 'bg-amber/40' },
  quiet: { dot: 'bg-faint', stem: 'bg-line-strong' },
} as const

const sideOfBand = (band: number) => (band % 2 === 0 ? 'top' : 'bottom')

export function DeviationAxis({
  rows,
  className = '',
}: {
  rows: readonly OverviewRow[]
  className?: string
}) {
  const items: { row: OverviewRow; r: RowReading }[] = []
  for (const row of rows) {
    const r = readingOf(row)
    if (r !== null) items.push({ row, r })
  }
  items.sort((a, b) => a.r.dev - b.r.dev)
  if (items.length === 0) return null

  const devs = items.map((x) => x.r.dev)
  // 至少留出 [-40, +20]：绝大多数日子的读数都在这段里，轴不该一天一个样。
  // 真出界了（历史上 dev200 到过 −81 / +79）按 10 的整数倍放宽，绝不裁点。
  const lo = Math.min(-40, Math.floor(Math.min(...devs) / 10) * 10)
  const hi = Math.max(20, Math.ceil(Math.max(...devs) / 10) * 10)
  const span = hi - lo || 1
  const xOf = (v: number) => ((v - lo) / span) * 100

  // 上=偶数带、下=奇数带，所以带数组要按 6 条来建：0,2,4 用 gap[0..2]，1,3,5 同理。
  const BANDS = BAND_GAP.length * 2
  const gapOfBand = (band: number) => BAND_GAP[Math.floor(band / 2)]
  const last: ({ px: number; name: string } | null)[] = Array.from({ length: BANDS }, () => null)
  const marks = items.map((x) => {
    const px = xOf(x.r.dev)
    let band = BANDS - 1
    for (let i = 0; i < BANDS; i++) {
      const prev = last[i]
      if (prev === null || px - prev.px >= minGapPct(prev.name, x.row.name)) {
        band = i
        break
      }
    }
    last[band] = { px, name: x.row.name }
    return { ...x, px, band }
  })

  let topNeed = PAD
  let bottomNeed = PAD
  for (const m of marks) {
    const need = gapOfBand(m.band) + LABEL_H + PAD
    if (sideOfBand(m.band) === 'top') topNeed = Math.max(topNeed, need)
    else bottomNeed = Math.max(bottomNeed, need)
  }
  const plotH = Math.max(MIN_PLOT_H, topNeed + bottomNeed)
  const axisY = topNeed + (plotH - topNeed - bottomNeed) / 2

  const ticks: number[] = []
  for (let t = lo; t <= hi; t += 10) ticks.push(t)

  return (
    <div aria-hidden="true" className={`select-none px-5 sm:px-2 ${className}`}>
      <div className="relative w-full" style={{ height: plotH }}>
        <div className="absolute inset-x-0 h-px bg-line-strong" style={{ top: axisY }} />

        {ticks.map((t) => {
          const zero = t === 0
          return (
            <div
              key={t}
              className={`absolute w-px ${zero ? 'bg-ink-2' : 'bg-line-strong'}`}
              style={{
                left: `${xOf(t)}%`,
                top: axisY - (zero ? 7 : 4),
                height: zero ? 15 : 9,
              }}
            />
          )
        })}

        {marks.map(({ row, r, px, band }) => {
          const tone = !r.triggered
            ? TONE.quiet
            : row.triggerGrade === 'fragile'
              ? TONE.fragile
              : TONE.signal
          const gap = gapOfBand(band)
          const top = sideOfBand(band) === 'top'
          return (
            <div key={row.id} className="absolute inset-y-0 w-px" style={{ left: `${px}%` }}>
              <div
                className={`absolute w-px ${tone.stem}`}
                style={{ top: top ? axisY - gap : axisY + 4.5, height: gap - 4.5 }}
              />
              <div
                className={`absolute h-[9px] w-[9px] -translate-x-1/2 rounded-full ${tone.dot}`}
                style={{ top: axisY - 4.5 }}
              />
              <div
                className="absolute left-0 -translate-x-1/2 whitespace-nowrap text-center leading-[1.35]"
                style={top ? { bottom: plotH - (axisY - gap) } : { top: axisY + gap }}
              >
                <b
                  className={`block whitespace-nowrap text-micro font-semibold sm:text-small ${
                    r.triggered ? 'text-ink' : 'text-muted'
                  }`}
                >
                  {row.name}
                </b>
              </div>
            </div>
          )
        })}
      </div>

      {/* 刻度文字单独一行：摆进图里会跟「远-下」那层标签撞在一起。 */}
      <div className="relative h-4">
        {ticks.map((t) => (
          <span
            key={t}
            className={`num absolute text-micro ${t === 0 ? 'text-ink-2' : 'text-muted'}`}
            style={{ left: `${xOf(t)}%`, transform: 'translateX(-50%)' }}
          >
            {t > 0 ? `+${t}%` : `${t}%`}
          </span>
        ))}
      </div>
    </div>
  )
}
