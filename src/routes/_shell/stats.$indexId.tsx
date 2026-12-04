import { Link, createFileRoute, notFound, useNavigate } from '@tanstack/react-router'
import { z } from 'zod'
import { ExtremesTable } from '~/components/Blocks'
import { Segmented } from '~/components/ui'
import { fmtExcess, fmtInt, fmtProb } from '~/lib/format'
import { activeErasFor } from '~/lib/indices/queries'
import {
  EVIDENCE_LABEL,
  actionOf,
  evidenceOfLevel,
  indexByIdOrDefault,
  isIndexId,
  type EvidenceGrade,
} from '~/lib/indices/registry'
import {
  DEFAULT_ERA,
  DEFAULT_HORIZON,
  DEFAULT_MA,
  eraParam,
  horizonParam,
  maParam,
} from '~/lib/indices/search'
import { getDashboard, getExtremes, getStats } from '~/lib/indices/service'
import type { EraId, MaKey } from '~/lib/indices/types'
import { fmtLevel } from '~/lib/indices/view'

const MA_LABEL: Record<MaKey, string> = {
  dev60: '60 日偏离度',
  dev200: '200 日偏离度',
}

const GRADE_COPY: Record<EvidenceGrade, { title: string; tone: 'ok' | 'weak' | 'none' }> = {
  robust: { title: '证据站得住', tone: 'ok' },
  eraOnly: { title: '只在当前时代成立', tone: 'ok' },
  fragile: { title: '证据薄弱', tone: 'weak' },
  none: { title: '没有标定水位', tone: 'none' },
}

export const Route = createFileRoute('/_shell/stats/$indexId')({
  params: {
    parse: (raw) => {
      if (!isIndexId(raw.indexId)) throw notFound()
      return { indexId: raw.indexId }
    },
    stringify: (params) => ({ indexId: params.indexId }),
  },
  validateSearch: z.object({ era: eraParam, ma: maParam, horizon: horizonParam }),
  loaderDeps: ({ search }) => ({
    era: search.era ?? DEFAULT_ERA,
    ma: search.ma ?? DEFAULT_MA,
    horizon: search.horizon ?? DEFAULT_HORIZON,
  }),
  loader: async ({ params, deps }) => {
    const [stats, extremes, dash] = await Promise.all([
      getStats({ data: { indexId: params.indexId, ...deps } }),
      getExtremes({ data: { indexId: params.indexId, era: deps.era } }),
      getDashboard({ data: { indexId: params.indexId, era: deps.era } }),
    ])
    return { stats, extremes, dash }
  },
  component: StatsPage,
})

function StatsPage() {
  const { stats, extremes, dash } = Route.useLoaderData()
  const search = Route.useSearch()
  const { indexId } = Route.useParams()
  const navigate = useNavigate()

  const def = indexByIdOrDefault(indexId)
  const era = search.era ?? DEFAULT_ERA
  const ma = stats.ma
  const eras = activeErasFor(stats.meta.market, stats.meta.firstDate)

  const action = actionOf(indexId)
  const level = action[ma]
  const hasUp = action.up60 !== null || action.up200 !== null
  const grade: EvidenceGrade = level === null ? 'none' : evidenceOfLevel(indexId, ma)
  const copy = GRADE_COPY[grade]
  const emptyTitle = level === null && hasUp ? '没有下跌侧水位' : copy.title

  const row = level === null ? null : stats.dip.find((r) => r.threshold === level) ?? null
  const base60 = stats.baseline.find((b) => b.days === 60)?.winRate ?? Number.NaN
  // 水位可能不在阈值表的固定档位里（恒生科技 -20%），但 eraSummary 的
  // 「全部历史」行一定按这个水位算过 —— 用它兜底，不显示「—」。
  const fullEra = stats.eraSummary.find((e) => e.id === 'all') ?? null
  const win60 = row?.horizons.find((h) => h.days === 60)?.winRate ?? fullEra?.win60 ?? Number.NaN
  const episodes = row?.episodes ?? fullEra?.episodes ?? null
  const excess60 =
    Number.isFinite(win60) && Number.isFinite(base60) ? (win60 - base60) * 100 : null
  const analog = dash.analogs[ma]
  const analogCi = analog.excessCi20
    ? `（95% CI ${fmtExcess(analog.excessCi20[0])} ~ ${fmtExcess(analog.excessCi20[1])}）`
    : ''
  const status = dash.status
  const sideLabel = ma === 'dev60' ? '60 日' : '200 日'
  /** 当前偏离度：必须与页签同口径。这里曾写死 status.dev200，
   *  结果切到「60 日线」时句子变成「当前 0.6%（200 日的值）的精确同类位置是
   *  -0.5pp（60 日的统计）」——数字与统计来自两条不同的序列。 */
  const devOfMa = ma === 'dev60' ? status.dev60 : status.dev200

  // 阈值表的行：固定档位 + 当前标定水位（可能不在固定档位里，如恒生科技 -20%）。
  const thresholdRows = stats.dip.map((r) => {
    const win = r.horizons.find((h) => h.days === 60)?.winRate ?? Number.NaN
    const ex = Number.isFinite(win) && Number.isFinite(base60) ? (win - base60) * 100 : null
    return { threshold: r.threshold, win, episodes: r.episodes, ex }
  })
  if (level !== null && !thresholdRows.some((r) => r.threshold === level) && fullEra) {
    const ex =
      Number.isFinite(fullEra.win60) && Number.isFinite(base60)
        ? (fullEra.win60 - base60) * 100
        : null
    thresholdRows.push({ threshold: level, win: fullEra.win60, episodes: fullEra.episodes, ex })
    thresholdRows.sort((a, b) => b.threshold - a.threshold)
  }

  const setSearch = (patch: Record<string, unknown>) =>
    navigate({
      to: '/stats/$indexId',
      params: { indexId },
      search: (prev) => ({ ...prev, ...patch }),
    })

  return (
    <div className="w-full max-w-[1120px] px-4 pb-10 pt-[18px] sm:px-10 sm:pb-11 sm:pt-6">
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <Link
            to="/i/$indexId"
            params={{ indexId }}
            search={{ era }}
            className="text-[11.5px] text-muted hover:text-ink"
          >
            ← 回到 {def.name} 详情
          </Link>
          <p className="mt-3 text-[10px] uppercase tracking-[0.13em] text-faint">历史证据</p>
          <h1 className="mt-1 flex flex-wrap items-baseline gap-x-2.5">
            <span className="text-[24px] font-semibold leading-tight tracking-[-0.02em] sm:text-[26px]">
              {stats.meta.name}
            </span>
            <span className="num text-[10.5px] text-faint">
              {MA_LABEL[ma]}
              {level === null ? '' : ` · ${fmtLevel(level)}% 水位`}
            </span>
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <Segmented<MaKey>
            compact
            options={[
              { id: 'dev200', label: '200 日线' },
              { id: 'dev60', label: '60 日线' },
            ]}
            value={ma}
            onChange={(next) => setSearch({ ma: next })}
          />
          <Segmented<EraId>
            compact
            options={eras.map((e) => ({ id: e.id, label: e.label, hint: e.note }))}
            value={era}
            onChange={(next) => setSearch({ era: next })}
          />
        </div>
      </div>

      <div className="mt-4 rounded-lg border border-line px-4 py-4 sm:px-5">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
          <span
            className={`inline-flex items-center gap-1 whitespace-nowrap rounded-[4px] px-1.5 py-0.5 text-[10.5px] font-semibold ${
              copy.tone === 'ok'
                ? 'bg-steel-soft text-steel'
                : copy.tone === 'weak'
                  ? 'bg-amber-soft text-amber'
                  : 'bg-surface-2 text-muted'
            }`}
          >
            <span aria-hidden="true" className="h-1 w-1 rounded-full bg-current" />
            {grade}
          </span>
          <h2 className="text-[17px] font-semibold tracking-[-0.01em]">{emptyTitle}</h2>
          <span className="num text-[11px] text-muted">
            {sideLabel} · {level === null ? '无水位' : `${fmtLevel(level)}% 水位`}
          </span>
        </div>

        <div className="mt-3.5 grid grid-cols-2 gap-x-4 gap-y-3.5 border-t border-line pt-3.5 sm:grid-cols-4">
          <Num
            value={fmtExcess(excess60)}
            label="全样本 60 日超额"
            accent={excess60 !== null && excess60 > 0}
          />
          <Num
            value={
              grade === 'robust'
                ? '通过'
                : grade === 'eraOnly'
                  ? '仅当前时代'
                  : grade === 'fragile'
                    ? '未通过'
                    : '—'
            }
            label="样本外两半段"
            accent={grade === 'robust' || grade === 'eraOnly'}
          />
          <Num value={episodes === null || episodes <= 0 ? '—' : fmtInt(episodes)} label="段独立信号" />
          <Num
            value={fmtExcess(analog.excess20)}
            label="当前精确位置"
            warn
          />
        </div>

        <p className="mt-3 border-t border-line pt-2.5 text-[11px] leading-relaxed text-muted">
          <b className="font-semibold text-ink">阈值上成立 ≠ 当前这一天成立。</b>{' '}
          {level === null ? (
            <>
              这个口径没有标定出可用的行动水位；
              {hasUp ? `上涨侧另有 ${action.up60 !== null ? `+${fmtLevel(action.up60)}%` : ''}${action.up60 !== null && action.up200 !== null ? ' / ' : ''}${action.up200 !== null ? `+${fmtLevel(action.up200)}%` : ''} 水位，但本页的阈值与复归统计是下跌侧口径，不涉及它。` : ''}
              当前 {devOfMa.toFixed(1)}% 的精确同类位置是 {fmtExcess(analog.excess20)}
              {analogCi}。
            </>
          ) : (
            <>
              {sideLabel} {fmtLevel(level)}% 的 60 日超额是 {fmtExcess(excess60)}
              {episodes === null || episodes <= 0 ? '' : `（${episodes} 段）`}；但当前 {devOfMa.toFixed(1)}% 的精确同类位置是{' '}
              {fmtExcess(analog.excess20)}。两个口径都给你，不替你做决定。{analogCi}
            </>
          )}
        </p>
      </div>

      <div className="mt-6 grid gap-6 sm:grid-cols-3">
        <EvidenceCard kicker="01 复归" title="深跌后多快回均线">
          <Row k="20 日内回到 ±1%" v={fmtProb(stats.revert.dip.within20)} />
          <Row k="60 日内" v={fmtProb(stats.revert.dip.within60)} />
          <Row k="250 日内" v={fmtProb(stats.revert.dip.within250)} />
          <Row
            k="复归耗时中位数"
            v={stats.revert.dip.medianDays < 0 ? '—' : `${Math.round(stats.revert.dip.medianDays)} 个交易日`}
          />
          <p className="mt-2 text-[10px] leading-relaxed text-muted">
            样本 {fmtInt(stats.revert.dip.samples)} 天。超涨后 20 日复归 {fmtProb(stats.revert.top.within20)}、250 日{' '}
            {fmtProb(stats.revert.top.within250)}、中位{' '}
            {stats.revert.top.medianDays < 0 ? '—' : `${Math.round(stats.revert.top.medianDays)} 天`}。
          </p>
        </EvidenceCard>

        <EvidenceCard kicker="02 分段" title="样本外还成立吗">
          {level === null ? (
            <p className="text-[10.5px] leading-relaxed text-muted">
              这个口径没有水位，分段表不适用。证据级别为 none。
            </p>
          ) : (
            stats.eraSummary.map((r) => (
              <Row
                key={r.id}
                k={r.label}
                v={`${fmtProb(r.win60)} · n=${fmtInt(r.episodes)}`}
              />
            ))
          )}
          <p className="mt-2 text-[10px] leading-relaxed text-muted">
            常态 60 日 {fmtProb(base60)}。只有前后两半段都成立才算 robust；{EVIDENCE_LABEL[grade]}。
          </p>
        </EvidenceCard>

        <EvidenceCard kicker="03 尾部" title="最差的时候">
          <Row k="最差 60 日" v={fmtProb(analog.worst60)} warn />
          {extremes.lows.slice(0, 3).map((p) => (
            <Row
              key={p.date}
              k={`${String(p.date).slice(0, 4)}-${String(p.date).slice(4, 6)}-${String(p.date).slice(6, 8)} 之后 60 日`}
              v={fmtProb(p.fwd60)}
            />
          ))}
          <p className="mt-2 text-[10px] leading-relaxed text-muted">
            胜率与超额都是平均值；尾部风险单独给。最差 60 日是 {fmtProb(analog.worst60)}，
            不是「大概不会发生」。
          </p>
        </EvidenceCard>
      </div>

      <div className="mt-7 border-t border-line pt-4">
        <div className="flex flex-wrap items-baseline gap-x-2.5">
          <span className="text-[10.5px] uppercase tracking-[0.08em] text-faint">
            阈值表 · {sideLabel}线
          </span>
          <span className="ml-auto text-[10.5px] text-faint">
            超额 = 60 日胜率 − 常态 {fmtProb(base60)}
          </span>
        </div>
        <div className="thin-scroll mt-1 overflow-x-auto">
          <table className="w-full min-w-[520px] border-collapse text-[11.5px]">
            <thead>
              <tr className="border-b border-line text-[9.5px] uppercase tracking-[0.06em] text-faint">
                <th className="py-2 pr-2 text-left font-medium">阈值</th>
                <th className="px-2 py-2 text-right font-medium">独立信号</th>
                <th className="px-2 py-2 text-right font-medium">60 日胜率</th>
                <th className="py-2 pl-2 text-right font-medium">超额</th>
              </tr>
            </thead>
            <tbody>
              {thresholdRows.map((r) => {
                const now = level !== null && r.threshold === level
                return (
                  <tr
                    key={r.threshold}
                    className={`border-b border-line ${now ? 'bg-steel-soft' : ''}`}
                  >
                    <td className={`num py-1.5 pr-2 text-left ${now ? 'font-semibold text-steel' : 'text-ink-2'}`}>
                      ≤ {fmtLevel(r.threshold)}%{now ? ' · 当前水位' : ''}
                    </td>
                    <td className="num px-2 py-1.5 text-right text-muted">{fmtInt(r.episodes)}</td>
                    <td className="num px-2 py-1.5 text-right text-ink-2">{fmtProb(r.win)}</td>
                    <td className={`num py-1.5 pl-2 text-right ${r.ex !== null && r.ex > 0 ? 'text-steel' : 'text-faint'}`}>
                      {fmtExcess(r.ex)}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        <p className="mt-2 text-[10px] leading-relaxed text-faint">
          阈值只在出现独立信号时计算；没有样本的档位不进入表格。超额是点估计，置信区间需要按独立信号段数聚类，
          本站不在运行时临时造一个。
        </p>
      </div>

      {level !== null ? (
      <div className="mt-6 border-t border-line pt-4">
        <div className="flex flex-wrap items-baseline gap-x-2.5">
          <span className="text-[10.5px] uppercase tracking-[0.08em] text-faint">
            时代表 · {sideLabel} ≤ {fmtLevel(level)}%
          </span>
          <span className="ml-auto text-[10.5px] text-faint">20 日胜率 / 60 日胜率 · 独立信号</span>
        </div>
        <div className="thin-scroll mt-1 overflow-x-auto">
          <table className="w-full min-w-[560px] border-collapse text-[11.5px]">
            <thead>
              <tr className="border-b border-line text-[9.5px] uppercase tracking-[0.06em] text-faint">
                <th className="py-2 pr-2 text-left font-medium">时期</th>
                <th className="px-2 py-2 text-left font-medium">区间</th>
                <th className="px-2 py-2 text-right font-medium">n</th>
                <th className="px-2 py-2 text-right font-medium">20 日</th>
                <th className="py-2 pl-2 text-right font-medium">60 日</th>
              </tr>
            </thead>
            <tbody>
              {stats.eraSummary.map((r) => (
                <tr key={r.id} className={`border-b border-line ${r.id === stats.era ? 'bg-wash' : ''}`}>
                  <td className="py-1.5 pr-2 text-left text-ink-2">{r.label}</td>
                  <td className="num px-2 py-1.5 text-left text-muted">{r.years}</td>
                  <td className="num px-2 py-1.5 text-right text-muted">{fmtInt(r.episodes)}</td>
                  <td className="num px-2 py-1.5 text-right text-ink-2">{fmtProb(r.win20)}</td>
                  <td className="num py-1.5 pl-2 text-right text-ink">{fmtProb(r.win60)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-2 text-[10px] leading-relaxed text-faint">
          {EVIDENCE_LABEL[grade]}。分段按市场各自定义；起点早于数据起点的分段会自动隐藏。
        </p>
      </div>
      ) : null}

      <div className="mt-6">
        <ExtremesTable
          title="历史极端低点（200 日偏离度最深的 10 次）"
          hint="这些日子之后的走势，是「深跌后反弹」最直接的证据。"
          points={extremes.lows}
          mode="low"
        />
        <details className="mt-4">
          <summary className="cursor-pointer list-none text-[11.5px] text-muted hover:text-ink">
            ▸ 历史极端高点（逃顶那侧的对照）
          </summary>
          <div className="mt-3">
            <ExtremesTable
              title="历史极端高点（200 日偏离度最高的 10 次）"
              hint="注意「回到均线」这一列：很多次并不是跌回去的，而是横盘等均线追上来。"
              points={extremes.highs}
              mode="high"
            />
          </div>
        </details>
      </div>

      <p className="mt-6 text-[10.5px] leading-relaxed text-faint">
        历史频率不是预测；样本外翻负的格子照旧参与触发，但标签写「证据薄弱」。
        <Link to="/method" className="ml-1 text-muted underline decoration-line hover:text-ink">
          口径与局限
        </Link>
      </p>
    </div>
  )
}

function Num({
  value,
  label,
  accent = false,
  warn = false,
}: {
  value: React.ReactNode
  label: string
  accent?: boolean
  warn?: boolean
}) {
  return (
    <div>
      <b
        className={`num block text-[19px] font-semibold tracking-[-0.02em] sm:text-[22px] ${
          accent ? 'text-steel' : warn ? 'text-amber' : 'text-ink'
        }`}
      >
        {value}
      </b>
      <span className="mt-0.5 block text-[10px] text-faint">{label}</span>
    </div>
  )
}

function EvidenceCard({
  kicker,
  title,
  children,
}: {
  kicker: string
  title: string
  children: React.ReactNode
}) {
  return (
    <section className="border-t border-line pt-3">
      <p className="text-[9.5px] uppercase tracking-[0.1em] text-faint">{kicker}</p>
      <h3 className="mt-0.5 text-[13.5px] font-semibold">{title}</h3>
      <div className="mt-2">{children}</div>
    </section>
  )
}

function Row({ k, v, warn = false }: { k: string; v: string; warn?: boolean }) {
  return (
    <div className="flex justify-between gap-2 border-b border-line py-1 text-[10.5px] last:border-0">
      <span className="text-muted">{k}</span>
      <span className={`num font-medium ${warn ? 'text-amber' : 'text-ink-2'}`}>{v}</span>
    </div>
  )
}
