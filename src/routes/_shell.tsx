import { Link, Outlet, createFileRoute, useRouterState } from '@tanstack/react-router'
import { fmtDate, fmtDateTime, fmtPct } from '~/lib/format'
import { INDICES, MARKET_LABEL, PROVIDER_COVERAGE } from '~/lib/indices/registry'
import { getOverview } from '~/lib/indices/service'
import { displayedDev, inboxRows, railRows, railStatus } from '~/lib/indices/view'
import type { OverviewRow } from '~/lib/indices/types'

export const Route = createFileRoute('/_shell')({
  loader: () => getOverview(),
  component: Shell,
})

function Shell() {
  const data = Route.useLoaderData()
  const atHome = useRouterState({ select: (s) => s.location.pathname === '/' })
  const actionable = data.rows.filter((r) => r.waterTriggered).length
  const lastDate = data.rows.length ? Math.max(...data.rows.map((r) => r.date)) : 0
  const firstDate = data.rows.length ? Math.min(...data.rows.map((r) => r.date)) : 0
  /** 不同市场的「最后一根收盘」不是同一天（美股比 A 股晚一个交易日）→ 给区间，
   *  而不是拿 max 冒充全部分。 */
  const dateRange =
    !firstDate || !lastDate
      ? '—'
      : firstDate === lastDate
        ? fmtDate(lastDate).slice(5)
        : `${fmtDate(firstDate).slice(5)} ~ ${fmtDate(lastDate).slice(5)}`
  const ordered = railRows(data.rows)
  const nonLive = data.rows.filter((r) => r.source !== 'live').length
  const { near } = inboxRows(data.rows)

  // 快照的 fetchedAt 是「本次读快照」的时刻，不是数据生成时刻；把它混进
  // 「抓取于」窗口会得到跨越两个月的假区间。只聚合 live / cached。
  const fetchedRows = data.rows.filter((r) => r.source !== 'snapshot')
  const fetches = (fetchedRows.length ? fetchedRows : data.rows).map((r) => r.fetchedAt).sort()
  // 只给最新一次抓取：把「某些行是旧缓存」混进时间区间会得到跨月的假区间
  // （2026-12 dev 实测 10-10 → 12-04）。行级的旧数据由「N 个缓存 / 快照」提示。
  const latest = fetches.length ? fmtDateTime(fetches[fetches.length - 1]) : '—'
  const fresh = latest.slice(5)

  return (
    <div className="min-h-dvh bg-surface">
      <header className="sticky top-0 z-30 border-b border-line bg-surface/95 backdrop-blur-md">
        <div className="flex h-[46px] items-center gap-3 px-4 lg:h-14 lg:gap-[18px] lg:px-6">
          <Link to="/" className="flex min-h-8 min-w-0 shrink-0 items-center gap-2.5">
            <span className="grid h-5 w-5 place-items-center rounded-[6px] bg-ink">
              <svg viewBox="0 0 32 32" className="h-3 w-3" aria-hidden="true" focusable="false">
                <path
                  d="M4 23l7-9 5 5 7-11"
                  fill="none"
                  stroke="#fcfbf8"
                  strokeWidth="3"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </span>
            <span className="flex flex-col leading-[1.15]">
              <b className="whitespace-nowrap text-small font-semibold tracking-[-0.01em] lg:text-body">
                指数偏离度监控
              </b>
              <span className="hidden text-micro uppercase tracking-[0.17em] text-muted lg:block">
                Deviation Monitor
              </span>
            </span>
          </Link>

          <p className="hidden items-center gap-1.5 whitespace-nowrap text-small text-muted lg:flex">
            <span
              aria-hidden="true"
              className={`h-[5px] w-[5px] shrink-0 rounded-full ${nonLive ? 'bg-amber' : 'bg-steel'}`}
            />
            数据 <span className="num">{dateRange}</span>
            <span className="text-muted">·</span>
            最新一次抓取 <span className="num">{fresh}</span>（北京时间）
            <span className="text-muted">
              · {nonLive ? `${nonLive} 个缓存 / 快照` : '实时'}
            </span>
          </p>

          <div className="ml-auto flex items-center gap-3 text-small text-muted lg:gap-4 lg:text-small">
            <Link to="/method" className="inline-flex h-8 items-center whitespace-nowrap hover:text-ink">
              方法与数据
            </Link>
            <span className="hidden h-3 w-px bg-line lg:block" />
            <span className="hidden lg:block">
              {INDICES.length} 个指数 · {new Set(INDICES.map((d) => d.market)).size} 个市场
            </span>
          </div>
        </div>
      </header>

      <div className="lg:flex lg:items-start">
        {/* 左栏：十个指数的常驻列表。有几个触到水位，从这里一眼看到。 */}
        <aside className="hidden w-[248px] shrink-0 border-r border-line px-3 py-3.5 lg:sticky lg:top-14 lg:block lg:h-[calc(100dvh-56px)] lg:overflow-y-auto">
          <TodayChip n={actionable} atHome={atHome} />
          <p className="mb-1.5 mt-[18px] px-3 text-micro uppercase tracking-[0.12em] text-muted">
            {INDICES.length} 个指数
          </p>
          {ordered.map((row) => (
            <RailRow key={row.id} row={row} />
          ))}
          <div className="mt-4 flex items-center gap-2 border-t border-line px-2.5 pt-3">
            <Link to="/method" className="text-small text-muted hover:text-ink">
              方法与数据
            </Link>
            <span className="num ml-auto text-micro text-muted">
              {lastDate ? `${String(lastDate).slice(4, 6)}-${String(lastDate).slice(6, 8)}` : '—'}
            </span>
          </div>
        </aside>

        {/* 手机 / 窄屏：左栏压成一条可横滑的指数带。 */}
        <nav className="sticky top-[46px] z-20 flex h-12 items-center gap-1 overflow-x-auto border-b border-line bg-surface px-2.5 lg:hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <HomePill n={actionable} atHome={atHome} />
          {ordered.map((row) => (
            <Link
              key={row.id}
              to="/i/$indexId"
              params={{ indexId: row.id }}
              activeProps={{ className: 'bg-wash text-ink' }}
              className="flex min-h-8 shrink-0 items-center gap-1 rounded-md px-1.5 py-1 text-small text-ink-2"
            >
              {row.name}
              <StatusDot status={railStatus(row)} />
            </Link>
          ))}
        </nav>

        <main className="min-w-0 flex-1">
          <Outlet />
          <footer className="w-full max-w-[1120px] px-4 pb-10 pt-6 text-micro leading-relaxed text-muted sm:px-10">
            <p>
              数据来源：{PROVIDER_COVERAGE}。偏离度 = 100 × ln(收盘 ÷ 均线)；
              水位为逐指数标定的历史门槛，非预测。
            </p>
            <p className="mt-1">
              {MARKET_LABEL.us} / {MARKET_LABEL.cn} / {MARKET_LABEL.hk} / {MARKET_LABEL.jp}
              <span className="mx-2 text-line-strong">·</span>
              <a href="/api/sp500" className="hover:text-ink" title="JSON 接口：把 sp500 换成任意指数 id，或用 all 一次取全部">
                JSON 接口 /api/&#123;indexId&#125;
              </a>
              <span className="mx-2 text-line-strong">·</span>
              仅供研究参考，不构成投资建议
            </p>
          </footer>
        </main>
      </div>

      {/* 收件箱的「最近 3 个」在数据为空时也要有去处；这里只给屏幕阅读器一个稳定锚点。 */}
      <span className="sr-only">还没触到水位的指数：{near.slice(0, 3).map((r) => r.name).join('、')}</span>
    </div>
  )
}

function TodayChip({ n, atHome }: { n: number; atHome: boolean }) {
  const cls = 'flex w-full items-baseline gap-2 rounded-lg bg-steel-soft px-3 py-2.5 text-left'
  const body = (
    <>
      <span className="text-small font-semibold text-steel">水位</span>
      <span className="num text-kpi font-semibold leading-none text-steel">{n}</span>
      <span className="text-micro text-steel/80">个</span>
    </>
  )
  // 首页上这个 chip 是状态，不是入口：`<a href="/">` 点了什么都不发生（指针变了、没跳转）。
  return atHome ? (
    <div className={cls}>{body}</div>
  ) : (
    <Link to="/" className={cls}>
      {body}
    </Link>
  )
}

/** 手机横条上的首页入口：在首页时同样是状态而不是链接。 */
function HomePill({ n, atHome }: { n: number; atHome: boolean }) {
  const cls =
    'flex min-h-8 shrink-0 items-center gap-1 rounded-md bg-steel-soft px-2 py-1 text-steel'
  const body = (
    <>
      <span className="text-small font-semibold">水位</span>
      <span className="num text-lead font-semibold leading-none">{n}</span>
    </>
  )
  return atHome ? (
    <div className={cls}>{body}</div>
  ) : (
    <Link to="/" className={cls}>
      {body}
    </Link>
  )
}

function RailRow({ row }: { row: OverviewRow }) {
  // 同一列里混着 60 日与 200 日两个量（取哪条由显示的数值与排序共同决定），
  // 不标口径就会被横向比较。2–3 字符，不新开一列。
  const dev = displayedDev(row)
  return (
    <Link
      to="/i/$indexId"
      params={{ indexId: row.id }}
      activeProps={{ className: 'bg-wash text-ink shadow-[inset_2px_0_0_var(--color-steel)]' }}
      className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-ink-2 hover:bg-wash"
    >
      <span className="min-w-0 flex-1 truncate text-body">{row.name}</span>
      <span className="num shrink-0 text-micro text-muted">{fmtPct(dev.value)}</span>
      <span
        className="shrink-0 text-micro text-muted"
        title={dev.key === 'dev60' ? '60 日偏离度' : '200 日偏离度'}
      >
        {dev.key === 'dev60' ? '60' : '200'}
      </span>
      <StatusDot status={railStatus(row)} />
    </Link>
  )
}

function StatusDot({ status }: { status: 'hit' | 'quiet' }) {
  const cls = status === 'hit' ? 'bg-steel' : 'bg-[#cfcbc2]'
  return <span aria-hidden="true" className={`h-[5px] w-[5px] shrink-0 rounded-full ${cls}`} />
}
