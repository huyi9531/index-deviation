import { Link, Outlet, createFileRoute, useRouterState } from '@tanstack/react-router'
import { useEffect, useRef } from 'react'
import { fmtDate, fmtDateTime } from '~/lib/format'
import { getOverview } from '~/lib/indices/service'
import { railRows, railStatus } from '~/lib/indices/view'
import type { OverviewRow } from '~/lib/indices/types'

export const Route = createFileRoute('/_shell')({
  loader: () => getOverview(),
  component: Shell,
})

/**
 * 外壳 = 顶栏 + 指数条 + 内容 + 一行页脚。
 *
 * 2026-12 极简改版：删掉左侧常驻导航。它在首页只是把中间的 10 行再说一遍，
 * 在详情页也只是 10 个名字 —— 而任何页面都需要的「换一个指数」由一条横向指数条
 * 就够了（原来只有移动端有，现在两端统一）。
 *
 * 顶栏只回答两件事：这是哪、数据可不可信。市场计数、数据源清单、JSON 接口
 * 这些低频内容下线（口径页还有）。完整抓取时刻收进 title：视觉上不占位，
 * 但 HTML 里能核对（`.smoke/check.mjs` 的时区断言读它）。
 */
function Shell() {
  const data = Route.useLoaderData()
  const atHome = useRouterState({ select: (s) => s.location.pathname === '/' })
  const nonLive = data.rows.filter((r) => r.source !== 'live').length

  const lastDate = data.rows.length ? Math.max(...data.rows.map((r) => r.date)) : 0
  const firstDate = data.rows.length ? Math.min(...data.rows.map((r) => r.date)) : 0
  /** 不同市场的「最后一根收盘」不是同一天（美股比 A 股晚一个交易日）→ 给区间。 */
  const dateRange =
    !firstDate || !lastDate
      ? '—'
      : firstDate === lastDate
        ? fmtDate(lastDate).slice(5)
        : `${fmtDate(firstDate).slice(5)} ~ ${fmtDate(lastDate).slice(5)}`

  // 快照的 fetchedAt 是「本次读快照」的时刻，不是数据生成时刻；只聚合 live / cached。
  const fetchedRows = data.rows.filter((r) => r.source !== 'snapshot')
  const fetches = (fetchedRows.length ? fetchedRows : data.rows).map((r) => r.fetchedAt).sort()
  const latest = fetches.length ? fmtDateTime(fetches[fetches.length - 1]) : '—'

  const ordered = railRows(data.rows)
  const freshHint = `最新一次抓取 ${latest}（北京时间）${nonLive ? ` · ${nonLive} 个指数不是实时数据` : ''}`

  return (
    <div className="min-h-dvh bg-surface">
      <header className="sticky top-0 z-30 border-b border-line bg-surface/95 backdrop-blur-md">
        <div className="flex h-12 items-center gap-3 px-4 sm:px-6">
          <Link to="/" className="flex min-h-8 min-w-0 shrink-0 items-center gap-2">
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
            <b className="whitespace-nowrap text-small font-semibold tracking-[-0.01em] sm:text-body">
              指数偏离度
            </b>
          </Link>

          <p
            title={freshHint}
            className="flex min-w-0 items-center gap-1.5 whitespace-nowrap text-micro text-muted sm:text-small"
          >
            <span aria-hidden="true" className={`h-[5px] w-[5px] shrink-0 rounded-full ${nonLive ? 'bg-amber' : 'bg-steel'}`} />
            <span className="hidden sm:inline">数据 </span>
            <span className="num">{dateRange}</span>
            <span className="text-muted">·</span>
            <span className="hidden sm:inline">{nonLive ? `${nonLive} 个缓存 / 快照` : '实时'}</span>
            <span className="sm:hidden">{nonLive ? `${nonLive} 个非实时` : '实时'}</span>
          </p>

          <Link
            to="/method"
            className="ml-auto inline-flex h-8 items-center whitespace-nowrap text-small text-muted hover:text-ink"
          >
            口径
          </Link>
        </div>
      </header>

      {atHome ? null : <IndexBar rows={ordered} />}

      <main className="min-w-0">
        <Outlet />
        <footer className="w-full max-w-[880px] px-4 pb-10 pt-4 text-micro leading-relaxed text-muted sm:px-10">
          仅供研究参考，不构成投资建议 ·{' '}
          <Link to="/method" className="underline decoration-line hover:text-ink">
            数据来源与口径
          </Link>
        </footer>
      </main>
    </div>
  )
}

/** 全站唯一的指数导航：10 个名字 + 状态点（钢蓝 = 已到水位）。
 *  进入详情页后把当前项滚到可见处 —— 排序是「触发在前」，刚点的那一行
 *  可能在横条最右端（390px 下最容易碰到）。 */
function IndexBar({ rows }: { rows: OverviewRow[] }) {
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const activeId = pathname.startsWith('/i/') ? pathname.slice(3) : ''
  const activeRef = useRef<HTMLAnchorElement | null>(null)

  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: 'nearest', inline: 'center' })
  }, [activeId])

  return (
    <nav className="sticky top-12 z-20 flex h-11 items-center gap-0.5 overflow-x-auto border-b border-line bg-surface px-2 sm:px-4 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      {rows.map((row) => (
        <Link
          key={row.id}
          ref={row.id === activeId ? activeRef : undefined}
          to="/i/$indexId"
          params={{ indexId: row.id }}
          activeProps={{ className: 'bg-wash text-ink' }}
          className="flex min-h-8 shrink-0 items-center gap-1.5 rounded-md px-2 py-1 text-small text-ink-2 hover:bg-wash"
        >
          {row.name}
          <StatusDot status={railStatus(row)} />
        </Link>
      ))}
    </nav>
  )
}

function StatusDot({ status }: { status: 'hit' | 'quiet' }) {
  const cls = status === 'hit' ? 'bg-steel' : 'bg-[#cfcbc2]'
  return <span aria-hidden="true" className={`h-[5px] w-[5px] shrink-0 rounded-full ${cls}`} />
}
