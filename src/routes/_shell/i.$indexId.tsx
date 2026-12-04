import { Link, createFileRoute, notFound, useNavigate } from '@tanstack/react-router'
import { useMemo } from 'react'
import { z } from 'zod'
import { TimeSeriesChart } from '~/components/TimeSeriesChart'
import { ChartLink, Segmented } from '~/components/ui'
import {
  excessToneOf,
  fmtDate,
  fmtDateTime,
  fmtExcess,
  fmtInt,
  fmtPct,
  fmtPoint,
  fmtProb,
} from '~/lib/format'
import { activeErasFor } from '~/lib/indices/queries'
import {
  EVIDENCE_LABEL,
  MARKET_LABEL,
  currencySymbol,
  evidenceOfLevel,
  indexByIdOrDefault,
  isIndexId,
  type ActionKey,
  type EvidenceGrade,
} from '~/lib/indices/registry'
import {
  DEFAULT_ERA,
  DEFAULT_RANGE,
  eraParam,
  rangeParam,
} from '~/lib/indices/search'
import { getDashboard } from '~/lib/indices/service'
import { bindingLevel, triggeredLevel } from '~/lib/indices/stats'
import { RANGES, type EraId, type RangeId } from '~/lib/indices/types'
import { fmtLevel } from '~/lib/indices/view'

const INK = '#17181a'
const STEEL = '#1f5096'
const AMBER = '#a35a1c'
const WATER = '#b8b3a8'

/** 证据级别的中文短词。只在「证据：…」这一行用，长说法在 EVIDENCE_LABEL 里。
 *  之前直接渲染 `fragile` / `eraOnly`，把内部枚举漏到了界面上。 */
const GRADE_WORD: Record<EvidenceGrade, string> = {
  robust: '站得住',
  eraOnly: '仅当代',
  fragile: '薄弱',
  none: '无',
}

export const Route = createFileRoute('/_shell/i/$indexId')({
  params: {
    parse: (raw) => {
      if (!isIndexId(raw.indexId)) throw notFound()
      return { indexId: raw.indexId }
    },
    stringify: (params) => ({ indexId: params.indexId }),
  },
  validateSearch: z.object({ range: rangeParam, era: eraParam }),
  loaderDeps: ({ search }) => ({
    range: search.range ?? DEFAULT_RANGE,
    era: search.era ?? DEFAULT_ERA,
  }),
  loader: ({ params, deps }) => getDashboard({ data: { indexId: params.indexId, ...deps } }),
  component: DetailPage,
})

function DetailPage() {
  const d = Route.useLoaderData()
  const search = Route.useSearch()
  const { indexId } = Route.useParams()
  const navigate = useNavigate()

  const def = indexByIdOrDefault(indexId)
  const era = search.era ?? DEFAULT_ERA
  const range = search.range ?? DEFAULT_RANGE
  const eras = activeErasFor(d.meta.market, d.meta.firstDate)

  const dateIndex = useMemo(() => {
    const m = new Map<number, number>()
    d.chart.dates.forEach((v, i) => m.set(v, i))
    return m
  }, [d.chart.dates])
  const at = (date: number) => dateIndex.get(date) ?? -1

  const action = d.actionLevel
  const status = d.status
  const bind = bindingLevel(status.toThreshold60, status.toThreshold200)
  const hit = triggeredLevel(status.dev60, status.dev200, action)
  const bindSide = bind?.side ?? null
  // 未触发时证据级别取「离得最近的那条水位」—— 那是页面正在说的那条；
  // 取 none 会把 fragile 的标定说成「无统计优势」，两种说法不是一回事。
  const grade: EvidenceGrade =
    hit !== null
      ? evidenceOfLevel(d.meta.indexId, hit)
      : bindSide !== null
        ? evidenceOfLevel(d.meta.indexId, bindSide)
        : 'none'
  const weak = grade === 'fragile'
  const upSide = status.triggeredSide === 'up'

  const hitKeys: ActionKey[] = []
  if (action.dev60 !== null && status.dev60 <= action.dev60) hitKeys.push('dev60')
  if (action.dev200 !== null && status.dev200 <= action.dev200) hitKeys.push('dev200')
  if (action.up60 !== null && status.dev60 >= action.up60) hitKeys.push('up60')
  if (action.up200 !== null && status.dev200 >= action.up200) hitKeys.push('up200')
  const hitLabels = [...new Set(hitKeys.map((k) => (k === 'dev60' || k === 'up60' ? '60 日' : '200 日')))]

  const side = hit ?? bind?.side ?? null
  const level = side === null ? null : action[side]
  const sideLabel = side === 'dev60' || side === 'up60' ? '60' : '200'
  /**
   * 「看证据」该打开哪个口径：跟页面正在说的那条水位同周期。
   *
   * 详情页可能正在讲上涨侧（恒生科技的 up60），而证据页只有 60/200 两个**下跌侧**
   * 页签（阀值表与复归统计都是下跌口径），所以只映射周期不映射方向。
   * 之前写死 'dev200'：标普500 页面讲的是 60 日 -7% 水位，点过去看到 200 日 -10%，
   * 两个页面各说一条水位。
   */
  const evidenceMa: 'dev60' | 'dev200' =
    side === 'dev60' || side === 'up60' ? 'dev60' : 'dev200'
  const move = bind?.move ?? null
  const hasAnyLevel = Object.values(action).some((v) => v !== null)
  const noLevel = !hasAnyLevel
  const world60 = d.baseline.find((b) => b.days === 60)?.winRate ?? Number.NaN
  const analog = d.analogs.dev200
  const analogTone = excessToneOf(analog.excess20, analog.excessCi20)

  // 已标定水位的证据级别：同一个级别合并写，避免「200 日 fragile / 60 日 fragile」。
  // 已触发时只写**触发的那几条**（上涨触发时满屏「（偏高）」没有信息量）；
  // 未触发时写下跌侧两条，说明「下一次要看哪两个口径」。
  const gradeKeys: ('dev200' | 'dev60' | 'up60' | 'up200')[] = status.waterTriggered
    ? hitKeys
    : ['dev200', 'dev60']
  const gradeGroups = new Map<EvidenceGrade, string[]>()
  for (const k of gradeKeys) {
    if (action[k] === null) continue
    const g = evidenceOfLevel(d.meta.indexId, k)
    const label = `${k === 'dev60' || k === 'up60' ? '60' : '200'} 日${k === 'up60' || k === 'up200' ? '（偏高）' : ''}`
    gradeGroups.set(g, [...(gradeGroups.get(g) ?? []), label])
  }
  const gradeText = [...gradeGroups]
    .map(([g, labels]) => `${labels.join(' / ')}${labels.length > 1 ? '均' : ''}${GRADE_WORD[g]}`)
    .join(' · ')

  const levelText = (key: 'dev60' | 'dev200') => {
    const upKey = key === 'dev60' ? 'up60' : 'up200'
    const down = action[key]
    const up = action[upKey]
    const dev = key === 'dev60' ? status.dev60 : status.dev200
    if (down !== null && dev <= down) {
      return `已破 ${fmtLevel(down)}% 水位（${evidenceOfLevel(d.meta.indexId, key)}）`
    }
    if (up !== null && dev >= up) {
      return `已破 +${fmtLevel(up)}% 上涨侧水位（${evidenceOfLevel(d.meta.indexId, upKey)}）`
    }
    if (down === null && up === null) return '无标定水位'
    if (down === null) return `无下跌侧水位 · 上涨侧 +${fmtLevel(up ?? 0)}%`
    return `未破 ${fmtLevel(down)}% 水位`
  }

  // 水位可能不在 dip200 的固定档位里（恒生科技 -20% 就是），
  // 但 eraSummary 的「全部历史」行一定按这个水位算过。
  const fullEra = d.eraSummary.find((e) => e.id === 'all') ?? null
  const row60 = action.dev200 === null ? null : d.dip200.find((r) => r.threshold === action.dev200)
  const waterWin60 =
    row60?.horizons.find((h) => h.days === 60)?.winRate ?? fullEra?.win60 ?? Number.NaN
  const waterEpisodes = row60?.episodes ?? fullEra?.episodes ?? null
  const excess60 =
    Number.isFinite(waterWin60) && Number.isFinite(world60)
      ? (waterWin60 - world60) * 100
      : null

  return (
    <div className="w-full max-w-[1120px] px-4 pb-8 pt-[18px] sm:px-10 sm:pb-10 sm:pt-6">
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
        <div className="min-w-0">
          <p className="text-[10px] uppercase tracking-[0.13em] text-faint">指数详情</p>
          <h1 className="mt-1 flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
            <span className="text-[24px] font-semibold leading-tight tracking-[-0.025em] sm:text-[29px]">
              {d.meta.name}
            </span>
            <span className="num text-[11px] font-normal text-faint">
              {def.ticker} · {def.enName}
            </span>
            <span className="rounded-[3px] border border-line px-1.5 py-0 text-[10px] text-muted">
              {MARKET_LABEL[def.market]}
            </span>
            {d.meta.backfillDays > 250 ? (
              <span className="rounded-[3px] bg-amber-soft px-1.5 py-0 text-[10px] font-medium text-amber">
                含回溯段
              </span>
            ) : null}
          </h1>
        </div>
        <div className="flex items-center gap-4 text-[11.5px] text-muted">
          <Link
            to="/stats/$indexId"
            params={{ indexId }}
            search={{ era, ma: evidenceMa, horizon: 20 }}
            className="hover:text-ink"
          >
            历史证据 →
          </Link>
          <ChartLink indexId={def.id} />
          <span className="num text-[12px] text-ink">
            <span className="mr-0.5 text-[10px] text-faint">{currencySymbol(d.meta.currency)}</span>
            {fmtPoint(status.close, status.close < 100 ? 2 : 0)}
          </span>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line pb-3.5">
        {status.waterTriggered && hit ? (
          <span
            data-water-trigger={grade}
            className={`inline-flex items-center gap-1 whitespace-nowrap rounded-[4px] px-1.5 py-0.5 text-[10.5px] font-semibold ${
              weak ? 'bg-amber-soft text-amber' : 'bg-steel-soft text-steel'
            }`}
          >
            <span aria-hidden="true" className="h-1 w-1 rounded-full bg-current" />
            {weak ? '证据薄弱' : '值得关注'}
          </span>
        ) : null}
        <h2 className="text-[15px] font-semibold tracking-[-0.01em] sm:text-[17px]">
          {status.waterTriggered
            ? `已进入${hitLabels.length > 0 ? ` ${hitLabels.join(' 与 ')}` : ''}水位${upSide ? '（偏高）' : ''}`
            : noLevel
              ? '没有标定出可用的行动水位'
              : bind === null
                ? '未进入水位 · 只有上涨侧水位'
                : `未进入水位 · 距 ${sideLabel} 日 ${level === null ? '—' : `${fmtLevel(level)}%`} 还需跌 ${Math.abs(move ?? 0).toFixed(1)}%`}
        </h2>
        {gradeText ? <span className="text-[11px] text-muted">证据：{gradeText}</span> : null}
        <span className="text-[10.5px] text-faint sm:ml-auto">
          <span className="num">{fmtDateTime(d.meta.fetchedAt)}</span> · {d.meta.provider}
          {d.meta.source === 'live' ? '' : d.meta.source === 'cached' ? ' · 缓存' : ' · 快照'}
        </span>
      </div>

      <div className="mt-4">
        <div className="flex flex-wrap items-start justify-between gap-x-5 gap-y-2">
          <div>
            <h2 className="text-[16px] font-semibold tracking-[-0.01em]">对数偏离度</h2>
            <p className="mt-0.5 text-[11.5px] text-muted">
              阴影为历史极端区间；虚线为标定的行动水位。
            </p>
          </div>
          <Segmented<RangeId>
            compact
            options={RANGES.map((r) => ({ id: r.id, label: r.label }))}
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
            height={340}
            yFormat={(v) => `${v.toFixed(0)}%`}
            legendExtra={
              <span className="inline-flex items-center gap-1.5">
                <span className="inline-block h-[2px] w-4 bg-[repeating-linear-gradient(90deg,#8a8f96_0_3px,transparent_3px_6px)]" />
                行动水位（下 {action.dev200 === null ? '—' : fmtLevel(action.dev200)} /{' '}
                {action.dev60 === null ? '—' : fmtLevel(action.dev60)}
                {action.up200 === null && action.up60 === null
                  ? ''
                  : ` · 上 ${action.up200 === null ? '—' : fmtLevel(action.up200)} / ${action.up60 === null ? '—' : fmtLevel(action.up60)}`}）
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
                areaOpacity: 0.07,
              },
              {
                key: 'dev60',
                label: '60 日偏离',
                color: STEEL,
                values: d.chart.dev60,
                width: 1.2,
              },
            ]}
            bands={[
              { from: -80, to: action.dev200 ?? -12, fill: '#e9f0f9' },
              { from: 8, to: 80, fill: '#fbeae4' },
            ]}
            refLines={[
              { value: 0, color: '#c9ccc5' },
              ...(action.dev60 === null
                ? []
                : [{ value: action.dev60, color: WATER, dash: '5 4' }]),
              ...(action.dev200 === null
                ? []
                : [{ value: action.dev200, color: WATER, dash: '5 4' }]),
              ...(action.up60 === null
                ? []
                : [{ value: action.up60, color: WATER, dash: '2 4' }]),
              ...(action.up200 === null
                ? []
                : [{ value: action.up200, color: WATER, dash: '2 4' }]),
            ]}
            markers={[
              {
                index: at(d.chartMarks.minDev200.date),
                label: `${fmtDate(d.chartMarks.minDev200.date).slice(0, 7)} · ${d.chartMarks.minDev200.value.toFixed(1)}%`,
                color: INK,
                above: false,
              },
              {
                index: at(d.chartMarks.maxDev200.date),
                label: `${fmtDate(d.chartMarks.maxDev200.date).slice(0, 7)} · +${d.chartMarks.maxDev200.value.toFixed(1)}%`,
                color: AMBER,
                above: true,
              },
            ].filter((m) => m.index >= 0)}
          />
        </div>
      </div>

      <div className="mt-3 grid grid-cols-2 gap-x-5 gap-y-5 border-t border-line pt-4 lg:grid-cols-4">
        <Metric
          label="60 日偏离度"
          value={fmtPct(status.dev60)}
          sub={`该时期分位 ${(status.pct60 * 100).toFixed(1)}% · ${levelText('dev60')}`}
        />
        <Metric
          label="200 日偏离度"
          value={fmtPct(status.dev200)}
          sub={`该时期分位 ${(status.pct200 * 100).toFixed(1)}% · ${levelText('dev200')}`}
        />
        <Metric
          label={!upSide && level !== null ? `到 ${fmtLevel(level)}% 水位` : '行动水位'}
          value={
            noLevel
              ? '无水位'
              : status.waterTriggered
                ? `已进入${upSide ? '（偏高）' : ''}`
                : bind !== null
                  ? `还需跌 ${Math.abs(move ?? 0).toFixed(1)}%`
                  : '未触发'
          }
          accent={status.waterTriggered}
          sub={
            noLevel
              ? '该指数没有标定出可用的行动水位；各档位都不优于常态，不硬凑数字'
              : bind === null && !status.waterTriggered
                ? `只有上涨侧水位 · ${EVIDENCE_LABEL[grade]}`
                : `${sideLabel} 日${upSide ? '上涨侧' : ''}口径 · ${EVIDENCE_LABEL[grade]}`
          }
        />
        <Metric
          label="同类位置 20 日超额"
          value={fmtExcess(analog.excess20)}
          tone={analogTone === 'up' ? 'up' : analogTone === 'down' ? 'down' : 'muted'}
          data-excess={analog.excess20 === null ? 'none' : String(analog.excess20)}
          data-excess-ci={
            analog.excessCi20 === null ? 'none' : `${analog.excessCi20[0]} ${analog.excessCi20[1]}`
          }
          data-excess-tone={analogTone}
          sub={`200 日 ${status.dev200.toFixed(1)}% ±1% 的同类超额 · ${fmtInt(analog.sampleDays)} 天 / ${fmtInt(analog.episodes)} 段${analog.excessCi20 ? ` · 95% CI ${fmtExcess(analog.excessCi20[0])} ~ ${fmtExcess(analog.excessCi20[1])}` : ''} · 最差 60 日 ${fmtPct(analog.worst60 * 100)}`}
        />
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border border-line bg-wash px-3.5 py-2.5 text-[11.5px] leading-relaxed text-ink-2">
        <span>
          <b className="font-semibold">水位成立 ≠ 今天必涨。</b>
          {action.dev200 !== null ? (
            <>
              {' '}
              200 日 {fmtLevel(action.dev200)}% 的 60 日超额{' '}
              <span className="num">{fmtExcess(excess60)}</span>
              {waterEpisodes !== null ? `（${waterEpisodes} 段）` : ''}；当前 {status.dev200.toFixed(1)}% 的同类位置是{' '}
              <span className="num">{fmtExcess(analog.excess20)}</span>。
            </>
          ) : (
            <> 当前 {status.dev200.toFixed(1)}% 的同类位置是 {fmtExcess(analog.excess20)}。</>
          )}
          {' '}两个口径都在证据页。
        </span>
        <Link
          to="/stats/$indexId"
          params={{ indexId }}
          search={{ era, ma: evidenceMa, horizon: 20 }}
          className="text-[11.5px] font-semibold text-steel hover:underline sm:ml-auto"
        >
          看证据 →
        </Link>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="text-[10px] uppercase tracking-[0.1em] text-faint">时代</span>
        <Segmented<EraId>
          compact
          options={eras.map((e) => ({ id: e.id, label: e.label, hint: e.note }))}
          value={era}
          onChange={(next) =>
            navigate({
              to: '/i/$indexId',
              params: { indexId },
              search: (p) => ({ ...p, era: next }),
            })
          }
        />
        {Number.isFinite(world60) ? (
          <span className="text-[10.5px] text-faint">
            常态 60 日 {fmtProb(world60)}
          </span>
        ) : null}
      </div>

      {d.meta.backfillDays > 250 ? (
        <p className="mt-4 border-t border-line pt-3 text-[11px] leading-relaxed text-muted">
          <span className="font-medium text-amber">含回溯段：</span>
          该指数于 <span className="num">{fmtDate(d.meta.liveSince)}</span> 才正式发布，但数据源按基日回溯算到了{' '}
          <span className="num">{fmtDate(d.meta.rawFirstDate)}</span>，即约{' '}
          <span className="num">{fmtInt(d.meta.backfillDays)}</span> 个交易日（≈{' '}
          {(d.meta.backfillDays / 244).toFixed(1)} 年）并非真实可交易历史。统计结论请以真实段为准。
        </p>
      ) : null}
    </div>
  )
}

function Metric({
  label,
  value,
  sub,
  tone = 'muted',
  accent = false,
  ...rest
}: {
  label: string
  value: React.ReactNode
  sub: string
  tone?: 'muted' | 'up' | 'down'
  accent?: boolean
} & React.HTMLAttributes<HTMLDivElement>) {
  const color =
    tone === 'up' ? 'text-up' : tone === 'down' ? 'text-down' : accent ? 'text-steel' : 'text-ink'
  return (
    <div {...rest}>
      <p className="text-[10px] uppercase tracking-[0.06em] text-faint">{label}</p>
      <p className={`num mt-1 text-[20px] font-medium leading-[1.2] tracking-[-0.02em] sm:text-[22px] ${color}`}>
        {value}
      </p>
      <p className="mt-1 text-[10.5px] leading-[1.5] text-muted">{sub}</p>
    </div>
  )
}
