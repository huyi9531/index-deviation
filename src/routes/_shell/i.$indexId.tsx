import { Link, createFileRoute, notFound, useNavigate } from '@tanstack/react-router'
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
 * 2026-12 极简改版删掉了研究层：该时期分位（不参与判定，却像第二套信号）、
 * 同类位置超额与 95% CI、时代分段、证据页入口。那些是「水位凭什么成立」的论证，
 * 不是日常决策；口径页保留一份口头说明。
 *
 * 同屏不重复同一个数：距离只在水位格出现，水位阈值只在偏离度格的小字出现，
 * 证据级别只在标题旁出现一次。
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
  /** 上涨侧水位只在**已经触发**时画：它的阈值常常离当前很远（标普500 的 +16%），
   *  画进图里会把 y 域拉高一截，虚线又不在任何刻度上，读起来像图的边界。 */
  const upHitSide =
    (action.up60 !== null && status.dev60 >= action.up60) ||
    (action.up200 !== null && status.dev200 >= action.up200)
  const grade: EvidenceGrade = side === null ? 'none' : evidenceOfLevel(d.meta.indexId, side)
  const noLevel = Object.values(action).every((v) => v === null)
  const sourceLabel =
    d.meta.source === 'live' ? '实时' : d.meta.source === 'cached' ? '缓存' : '快照'

  /** 一格同时讲清两侧水位：只写下跌侧，会让上涨触发的指数看起来「没水位」；
   *  下跌侧为空时必须如实写出来（纳斯达克100 的 200 日就是这种情况）。 */
  const levelSub = (down: number | null, up: number | null) =>
    down !== null && up !== null
      ? `${fmtLevel(down)}% / +${fmtLevel(up)}% 水位`
      : down !== null
        ? `${fmtLevel(down)}% 水位`
        : up !== null
          ? `无下跌侧水位 · 上涨侧 +${fmtLevel(up)}%`
          : '无标定水位'

  return (
    <div className="w-full max-w-[880px] px-4 pb-8 pt-5 sm:px-10 sm:pb-10 sm:pt-7">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <h1 className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
            <span className="text-[24px] font-semibold leading-tight tracking-[-0.025em] sm:text-hero">
              {d.meta.name}
            </span>
            <span className="num text-small font-normal text-muted">
              {def.ticker} · {def.enName}
            </span>
            <span className="rounded-[3px] border border-line px-1.5 py-0 text-micro text-muted">
              {MARKET_LABEL[def.market]}
            </span>
            {d.meta.backfillDays > 250 ? (
              <span className="rounded-[3px] bg-amber-soft px-1.5 py-0 text-micro font-medium text-amber">
                含回溯段
              </span>
            ) : null}
          </h1>
        </div>
        <div className="flex items-center gap-4 text-small text-muted">
          <ChartLink indexId={def.id} />
          <span className="num text-small text-ink">
            <span className="mr-0.5 text-micro text-muted">{currencySymbol(d.meta.currency)}</span>
            {fmtPoint(status.close, status.close < 100 ? 2 : 0)}
          </span>
        </div>
      </div>

      <div className="mt-4 border-b border-line pb-3.5">
        <h2 className="text-lead font-semibold tracking-[-0.01em] sm:text-title">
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
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-micro text-muted">
          {grade !== 'none' ? <span>证据：{EVIDENCE_LABEL[grade]}</span> : null}
          <span className="sm:ml-auto">
            <span className="num">{fmtDateTime(d.meta.fetchedAt)}</span> · {d.meta.provider} ·{' '}
            {sourceLabel}
          </span>
        </div>
      </div>

      <div className="mt-4 grid grid-cols-2 gap-x-5 gap-y-4 sm:grid-cols-3">
        <Metric label="60 日偏离" value={fmtPct(status.dev60)} sub={levelSub(action.dev60, action.up60)} />
        <Metric
          label="200 日偏离"
          value={fmtPct(status.dev200)}
          sub={levelSub(action.dev200, action.up200)}
        />
        <Metric
          label="到最近水位"
          className="col-span-2 sm:col-span-1"
          value={
            hit !== null
              ? '已进入'
              : bind !== null
                ? `还需${bind.dir === 'up' ? '涨' : '跌'} ${Math.abs(bind.move).toFixed(1)}%`
                : '无水位'
          }
          accent={hit !== null}
          sub={noLevel ? '该指数没有标定出可用的行动水位' : `${sideLabel} 日${upSide ? '上涨侧' : ''}口径`}
        />
      </div>

      <div className="mt-6">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <h2 className="text-body font-semibold tracking-[-0.01em]">走势</h2>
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
        <div className="mt-1">
          <TimeSeriesChart
            dates={d.chart.dates}
            height={260}
            yFormat={(v) => `${v.toFixed(0)}%`}
            legendExtra={
              <span className="text-micro text-muted">
                虚线 = 标定水位（蓝 60 日 / 深 200 日）
              </span>
            }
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

      {d.meta.backfillDays > 250 ? (
        <p className="mt-5 border-t border-line pt-3 text-small leading-relaxed text-muted">
          <span className="font-medium text-amber">含回溯段：</span>
          指数于 <span className="num">{fmtDate(d.meta.liveSince)}</span> 才正式发布，此前约{' '}
          <span className="num">{fmtInt(d.meta.backfillDays)}</span> 个交易日是按规则回溯构造的，
          并非真实可交易历史。统计结论请以真实段为准。
        </p>
      ) : null}

      <div className="mt-5 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border border-line bg-wash px-3.5 py-2.5 text-small leading-relaxed text-ink-2">
        <span>
          <b className="font-semibold">水位成立 ≠ 今天必涨。</b> 距水位多远、有没有触发，
          由上面的标定水位决定，不看分位。
        </span>
        <Link to="/method" className="font-semibold text-steel hover:underline sm:ml-auto">
          口径 →
        </Link>
      </div>
    </div>
  )
}

function Metric({
  label,
  value,
  sub,
  accent = false,
  className = '',
}: {
  label: string
  value: React.ReactNode
  sub: string
  accent?: boolean
  className?: string
}) {
  return (
    <div className={className}>
      <p className="text-micro uppercase tracking-[0.06em] text-muted">{label}</p>
      <p
        className={`num mt-1 text-kpi font-medium tracking-[-0.02em] ${accent ? 'text-steel' : 'text-ink'}`}
      >
        {value}
      </p>
      <p className="mt-1 text-micro leading-[1.5] text-muted">{sub}</p>
    </div>
  )
}
