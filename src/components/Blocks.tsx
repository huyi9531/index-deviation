import { fmtDate, fmtPct, fmtPoint } from '~/lib/format'
import type { ExtremePoint } from '~/lib/indices/types'
import { Card } from './ui'

/**
 * 历史极值样本。
 *
 * 这里曾经还有 `SummaryStrip`（旧版详情页的状态区）与它的 `sourceNote`、
 * 四个 TONE_* 常量、`pctTone`。2026-12 改版后详情页自带一套 Metric，
 * 全仓再无引用——删掉，别让下一轮的人以为它还在用。
 */

/** 历史极值样本 */
export function ExtremesTable({
  title,
  hint,
  points,
  mode,
}: {
  title: string
  hint: string
  points: ExtremePoint[]
  mode: 'low' | 'high'
}) {
  return (
    <Card className="p-6">
      <h3 className="text-[14px] font-semibold text-ink">{title}</h3>
      <p className="mt-1.5 text-[12px] leading-relaxed text-muted">{hint}</p>
      <div className="thin-scroll mt-4 overflow-x-auto">
        <table className="w-full min-w-[560px] border-collapse text-[12.5px]">
          <thead>
            <tr className="border-b border-line text-left">
              <th className="py-2.5 pr-3 font-medium text-faint">日期</th>
              <th className="py-2.5 pr-3 text-right font-medium text-faint">点位</th>
              <th className="py-2.5 pr-3 text-right font-medium text-faint">200 日偏离</th>
              <th className="py-2.5 pr-3 text-right font-medium text-faint">之后 20 日</th>
              <th className="py-2.5 pr-3 text-right font-medium text-faint">之后 60 日</th>
              <th className="py-2.5 text-right font-medium text-faint">回到均线</th>
            </tr>
          </thead>
          <tbody>
            {points.map((p) => (
              <tr key={p.date} className="border-b border-line/70 last:border-0">
                <td className="num py-2.5 pr-3 whitespace-nowrap text-ink-2">
                  {fmtDate(p.date)}
                </td>
                <td className="num py-2.5 pr-3 text-right font-medium text-ink">{fmtPoint(p.close)}</td>
                <td className="num py-2.5 pr-3 text-right font-medium text-ink-2">
                  {p.dev200 > 0 ? '+' : ''}
                  {p.dev200.toFixed(2)}%
                </td>
                <td className="py-2.5 pr-3 text-right">
                  <Fwd v={p.fwd20} />
                </td>
                <td className="py-2.5 pr-3 text-right">
                  <Fwd v={p.fwd60} />
                </td>
                <td className="num py-2.5 text-right text-muted">
                  {p.daysToRevert < 0 ? '—' : `${p.daysToRevert} 日`}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-4 text-[11.5px] leading-relaxed text-faint">
        {mode === 'low'
          ? '极值之间至少间隔 60 个交易日，避免同一次下跌被重复计入。「回到均线」指偏离度回到 ±1% 以内所需交易日。'
          : '长期向上的指数，横盘等均线追上来也算复归。'}
      </p>
    </Card>
  )
}

function Fwd({ v }: { v: number }) {
  const cls = v > 0 ? 'text-up' : v < 0 ? 'text-down' : 'text-muted'
  return <span className={`num ${cls}`}>{fmtPct(v * 100)}</span>
}
