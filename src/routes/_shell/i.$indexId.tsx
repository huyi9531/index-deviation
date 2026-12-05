import { Link, createFileRoute, notFound, useNavigate } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { TimeSeriesChart } from '~/components/TimeSeriesChart'
import { ChartLink, Segmented } from '~/components/ui'
import { fmtDate, fmtDateTime, fmtInt, fmtPct, fmtPoint } from '~/lib/format'
import {
  EVIDENCE_LABEL,
  MARKET_LABEL,
  currencySymbol,
  evidenceOfLevel,
  indexByIdOrDefault,
  isIndexId,
  type EvidenceGrade,
} from '~/lib/indices/registry'
import { DEFAULT_ERA, DEFAULT_RANGE, rangeParam } from '~/lib/indices/search'
import { getDashboard } from '~/lib/indices/service'
import { actionBinding, triggeredLevel } from '~/lib/indices/stats'
import type { RangeId } from '~/lib/indices/types'
import { fmtLevel } from '~/lib/indices/view'

const INK = '#17181a'
const STEEL = '#1f5096'

/** 图只给两档：看当前位置用 5 年，看历史极值用全部。 */
const RANGE_OPTIONS: { id: RangeId; label: string }[] = [
  { id: '5y', label: '5 年' },
  { id: 'max', label: '全部' },
]

export const Route = createFileRoute('/_shell/i/$indexId')({
  params: {
    parse: (raw) => {
      if (!isIndexId(raw.indexId)) throw notFound()
      return { indexId: raw.indexId }
    },
    stringify: (params) => ({ indexId: params.indexId }),
  },
  validateSearch: z.object({ range: rangeParam }),
  loaderDeps: ({ search }) => ({ range: search.range ?? DEFAULT_RANGE }),
  loader: ({ params, deps }) =>
    getDashboard({ data: { indexId: params.indexId, range: deps.range, era: DEFAULT_ERA } }),
  component: DetailPage,
})

/**
 * 详情页只回答三件事：现在偏离多少、离标定水位多远、这条水位可不可信。
 *
 * 布局按 `100dvh` 排，图吃掉剩余高度（不是固定 260）——900 高的笔记本上
 * 一屏看全，屏幕越高图越大。研究层（分位 / 同类超额 / 时代 / 证据页）已下线。
 */
function DetailPage() {
  const d = Route.useLoaderData()
  const search = Route.useSearch()
  const { indexId } = Route.useParams()
  const navigate = useNavigate()

  const def = indexByIdOrDefault(indexId)
  const range = search.range ?? DEFAULT_RANGE
  const action = d.actionLevel
  const status = d.status

  // 「离哪条水位最近」全站一条规则（stats.ts 的 actionBinding）——网页与浮窗
  // 曾经各算一套，标普500 在网页上是「距 60 日 -7%」、在浮窗上是上涨侧 +16%。
  const bind = actionBinding(status.dev60, status.dev200, action)
  const hit = triggeredLevel(status.dev60, status.dev200, action)
  const side = hit ?? bind?.side ?? null
  const sideLabel = side === 'dev60' || side === 'up60' ? '60' : '200'
  const upSide = status.triggeredSide === 'up'
  const grade: EvidenceGrade = side === null ? 'none' : evidenceOfLevel(d.meta.indexId, side)
  const noLevel = Object.values(action).every((v) => v === null)
  const sourceLabel = d.meta.source === 'live' ? '实时' : d.meta.source === 'cached' ? '缓存' : '快照'

  /** 上涨侧水位只在已触发时画：它常常离当前很远，画进来会把 y 域拉高、虚线又不在刻度上。 */
  const upHitSide =
    (action.up60 !== null && status.dev60 >= action.up60) ||
    (action.up200 !== null && status.dev200 >= action.up200)

  /** 图吃掉剩余高度：容器多高，SVG 就多高。 */
  const chartWrap = useRef<HTMLDivElement | null>(null)
  const [chartH, setChartH] = useState(230)
  useEffect(() => {
    const el = chartWrap.current
    if (!el) return
    // 容器里还有图例（series + legendExtra），SVG 只能吃剩下的高度；
    // 留 56px 给图例与换行，否则 x 轴日期会被卡片 overflow-hidden 裁掉。
    const measure = () => setChartH(Math.max(150, Math.round(el.clientHeight) - 56))
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  /** 一格同时讲清两侧水位：只写下跌侧会让上涨触发的指数看起来「没水位」。
   *  双向时不写「水位」二字 —— 390px 下会多断一行；单侧时才带。 */
  const levelSub = (down: number | null, up: number | null) =>
    down !== null && up !== null
      ? `${fmtLevel(down)}% / +${fmtLevel(up)}%`
      : down !== null
        ? `${fmtLevel(down)}% 水位`
        : up !== null
          ? `无下跌侧水位 · 上涨侧 +${fmtLevel(up)}%`
          : '无标定水位'

  return (
    <div className="mx-auto flex h-[calc(100dvh-94px)] w-full max-w-[1040px] flex-col px-5 pb-4 pt-4 sm:px-6 sm:pb-5 sm:pt-5">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <h1 className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-1">
          <span className="text-[26px] font-semibold leading-none tracking-[-0.03em] sm:text-hero">
            {d.meta.name}
          </span>
          <span className="num text-small font-normal text-muted">
            {def.ticker} · {def.enName}
          </span>
          <span className="rounded-[4px] border border-line px-1.5 py-0 text-micro text-muted">
            {MARKET_LABEL[def.market]}
          </span>
          {d.meta.backfillDays > 250 ? (
            <span className="rounded-[4px] bg-amber-soft px-1.5 py-0 text-micro font-medium text-amber">
              含回溯段
            </span>
          ) : null}
        </h1>
        <div className="flex items-center gap-4 text-small text-muted">
          <ChartLink indexId={def.id} />
          <span className="num text-small text-ink">
            <span className="mr-0.5 text-micro text-muted">{currencySymbol(d.meta.currency)}</span>
            {fmtPoint(status.close, status.close < 100 ? 2 : 0)}
          </span>
        </div>
      </div>

      <div className="mt-2.5 flex shrink-0 flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 className="text-title font-semibold tracking-[-0.01em]">
          {hit !== null ? (
            <>
              已进入 {sideLabel} 日{upSide ? '上涨侧' : ''}水位
            </>
          ) : noLevel ? (
            '没有标定出可用的行动水位'
          ) : (
            '未进入水位'
          )}
        </h2>
        {grade !== 'none' ? (
          <span className="text-micro text-muted">证据：{EVIDENCE_LABEL[grade]}</span>
        ) : null}
        <span className="text-micro text-muted sm:ml-auto">
          <span className="num">{fmtDateTime(d.meta.fetchedAt)}</span> · {d.meta.provider} ·{' '}
          {sourceLabel}
        </span>
      </div>

      <div className="mt-3 grid shrink-0 grid-cols-3 divide-x divide-line rounded-[14px] bg-surface shadow-card">
        <Metric label="60 日偏离" value={fmtPct(status.dev60)} sub={levelSub(action.dev60, action.up60)} />
        <Metric
          label="200 日偏离"
          value={fmtPct(status.dev200)}
          sub={levelSub(action.dev200, action.up200)}
        />
        <Metric
          label="到最近水位"
          value={
            hit !== null
              ? '已进入'
              : bind !== null
                ? `${Math.abs(bind.move).toFixed(1)}%`
                : '无水位'
          }
          accent={hit !== null}
          sub={
            noLevel
              ? '没有标定水位'
              : `${hit !== null ? '已进入' : `还需${bind?.dir === 'up' ? '涨' : '跌'}`} · ${sideLabel} 日`
          }
        />
      </div>

      <div className="mt-3 flex min-h-0 flex-1 flex-col overflow-hidden rounded-[14px] bg-surface shadow-card">
        <div className="flex shrink-0 items-center justify-between gap-x-4 px-4 pt-2.5">
          <div className="flex min-w-0 items-baseline gap-x-2.5">
            <h2 className="shrink-0 whitespace-nowrap text-body font-semibold tracking-[-0.01em]">走势</h2>
            <span className="hidden truncate text-micro text-muted sm:inline">
              虚线 = 标定水位（蓝 60 日 / 深 200 日）
            </span>
          </div>
          <div className="shrink-0">
            <Segmented<RangeId>
            compact
            options={RANGE_OPTIONS}
            value={range}
            onChange={(next) =>
              navigate({
                to: '/i/$indexId',
                params: { indexId },
                search: (p) => ({ ...p, range: next }),
              })
            }
          />
          </div>
        </div>
        <div ref={chartWrap} className="min-h-0 flex-1 px-1 pb-1">
          <TimeSeriesChart
            dates={d.chart.dates}
            height={chartH}
            yFormat={(v) => `${v.toFixed(0)}%`}
            series={[
              {
                key: 'dev200',
                label: '200 日偏离',
                color: INK,
                values: d.chart.dev200,
                width: 2,
                area: true,
                areaOpacity: 0.06,
              },
              {
                key: 'dev60',
                label: '60 日偏离',
                color: STEEL,
                values: d.chart.dev60,
                width: 1.2,
              },
            ]}
            refLines={[
              { value: 0, color: '#c9ccc5' },
              ...(action.dev60 === null
                ? []
                : [{ value: action.dev60, color: STEEL, dash: '4 4' }]),
              ...(action.dev200 === null
                ? []
                : [{ value: action.dev200, color: INK, dash: '4 4' }]),
              ...(upHitSide && action.up60 !== null
                ? [{ value: action.up60, color: STEEL, dash: '2 4' }]
                : []),
              ...(upHitSide && action.up200 !== null
                ? [{ value: action.up200, color: INK, dash: '2 4' }]
                : []),
            ]}
          />
        </div>
      </div>

      <div className="mt-2 flex shrink-0 flex-wrap items-baseline gap-x-3 gap-y-1 text-micro leading-relaxed text-muted">
        {d.meta.backfillDays > 250 ? (
          <span>
            <span className="font-medium text-amber">含回溯段</span> ·{' '}
            <span className="num">{fmtDate(d.meta.liveSince)}</span> 之前约{' '}
            <span className="num">{fmtInt(d.meta.backfillDays)}</span> 个交易日为回溯构造，并非真实可交易历史
          </span>
        ) : null}
        <span className="sm:ml-auto">
          水位成立 ≠ 今天必涨 · 仅供研究参考 ·{' '}
          <Link to="/method" className="underline decoration-line hover:text-ink">
            口径
          </Link>
        </span>
      </div>
    </div>
  )
}

function Metric({
  label,
  value,
  sub,
  accent = false,
}: {
  label: string
  value: React.ReactNode
  sub: string
  accent?: boolean
}) {
  return (
    <div className="min-w-0 px-4 py-3">
      <p className="truncate text-micro tracking-[0.04em] text-muted">{label}</p>
      <p
        className={`num mt-1 text-[26px] font-medium leading-none tracking-[-0.02em] ${accent ? 'text-steel' : 'text-ink'}`}
      >
        {value}
      </p>
      <p className="mt-1 text-micro leading-[1.4] text-muted">{sub}</p>
    </div>
  )
}
