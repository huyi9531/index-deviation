import { Link, createFileRoute, getRouteApi } from '@tanstack/react-router'
import { fmtDate, fmtMonthDay, fmtPct } from '~/lib/format'
import { inboxRows, fmtLevel, levelOf, nearestWater, triggerSideOfKey } from '~/lib/indices/view'
import type { OverviewRow } from '~/lib/indices/types'

export const Route = createFileRoute('/_shell/')({
  head: () => ({
    meta: [
      { title: '今天 · 指数偏离度监控' },
      {
        name: 'description',
        content:
          '每天先看这一屏：哪些指数已经进入标定的行动水位、哪几个还在接近。只看水位，不看分位。',
      },
    ],
  }),
  component: TodayPage,
})

const shell = getRouteApi('/_shell')

/** 「最近 3 个」：再多就是「一切正常」的噪声，其余只给名单（仍然点得到）。 */
const NEAR_SHOWN = 3

/**
 * 非实时行的来源标签。
 *
 * 缓存（cached）用 fetchedAt：那确实是最近一次成功抓取的时刻。
 * 快照（snapshot）必须用 `date`（末根 K 线的日期）——`fetchedAt` 是「本次读快照」的
 * 时刻，不是数据生成的时刻（架构第 13 条）。
 */
function sourceTag(row: OverviewRow): string {
  return row.source === 'cached'
    ? `缓存 · ${fmtMonthDay(row.fetchedAt)}`
    : `快照 · ${fmtDate(row.date).slice(5)}`
}

/**
 * 首页 = 一屏。根节点按 `100dvh` 排高度，两张白卡用 flex 分配剩余空间：
 * 行高随「今天有事几个」自动伸缩，不再固定 72px —— 6 行时松、10 行时紧，
 * 页面本身不滚。这是「没有常数，只有函数」在布局上的用法。
 */
function TodayPage() {
  const { rows } = shell.useLoaderData()
  const { hit, near } = inboxRows(rows)
  const top = near.slice(0, NEAR_SHOWN)
  const rest = near.slice(NEAR_SHOWN)
  const date = rows.length ? Math.max(...rows.map((r) => r.date)) : 0

  return (
    <div className="mx-auto flex h-[calc(100dvh-49px)] w-full max-w-[1040px] flex-col px-5 pb-4 pt-5 sm:px-6 sm:pb-5 sm:pt-6">
      <div className="shrink-0">
        <p className="text-micro tracking-[0.13em] text-muted">
          今天 · <span className="num">{fmtDate(date)}</span>
        </p>
        <h1 className="mt-1 text-[26px] font-semibold leading-[1.15] tracking-[-0.03em] sm:text-hero">
          {hit.length > 0 ? (
            <>
              <span className="num text-steel">{hit.length}</span> 个指数触到标定水位
            </>
          ) : (
            '没有指数触到标定水位'
          )}
        </h1>
        <p className="mt-1 text-small leading-relaxed text-muted">
          只看水位，不看分位。水位成立 ≠ 今天必涨，证据级别在详情页。
        </p>
      </div>

      <div className="mt-3.5 flex min-h-0 flex-1 flex-col gap-3">
        {hit.length > 0 ? (
          <section
            style={{ flex: `${hit.length} 1 0%` }}
            className="flex min-h-0 flex-col overflow-hidden rounded-[14px] bg-surface shadow-card"
          >
            <div className="flex h-8 shrink-0 items-center justify-between border-b border-line px-4 text-micro uppercase tracking-[0.08em] text-muted">
              <span>已到标定水位</span>
              <span>当前偏离度</span>
            </div>
            <div className="grid min-h-0 flex-1" style={{ gridAutoRows: 'minmax(42px, 1fr)' }}>
              {hit.map((row) => (
                <TriggerRow key={row.id} row={row} />
              ))}
            </div>
          </section>
        ) : null}

        {top.length > 0 ? (
          <section
            style={{ flex: `${top.length} 1 0%` }}
            className="flex min-h-0 flex-col overflow-hidden rounded-[14px] bg-surface shadow-card"
          >
            <div className="flex h-8 shrink-0 items-center justify-between border-b border-line px-4 text-micro uppercase tracking-[0.08em] text-muted">
              <span>还没进入 · 最接近的 {top.length} 个</span>
              <span>到最近一条水位</span>
            </div>
            <div className="grid min-h-0 flex-1" style={{ gridAutoRows: 'minmax(42px, 1fr)' }}>
              {top.map((row) => (
                <NearRow key={row.id} row={row} />
              ))}
            </div>
          </section>
        ) : null}

        <div className="flex shrink-0 items-baseline justify-between gap-4 px-1 text-micro text-muted">
          <p className="min-w-0">
            {rest.length > 0 ? (
              <>
                其余 {rest.length} 个更远：
                {rest.map((row, i) => (
                  <span key={row.id}>
                    {i > 0 ? <span className="mx-1 text-line-strong">·</span> : null}
                    <Link
                      to="/i/$indexId"
                      params={{ indexId: row.id }}
                      data-rest-name={row.name}
                      className="hover:text-ink"
                    >
                      {row.name}
                    </Link>
                  </span>
                ))}
              </>
            ) : (
              <span>全部指数都在水位上方或已列出</span>
            )}
          </p>
          <Link to="/method" className="shrink-0 underline decoration-line hover:text-ink">
            口径 · 不构成建议
          </Link>
        </div>
      </div>
    </div>
  )
}

/** 水位阈值带方向号：正数写 +4%，负数自带负号。 */
function signedLevel(level: number | null, side: 'down' | 'up'): string {
  if (level === null) return '—'
  return `${side === 'up' ? '+' : ''}${fmtLevel(level)}%`
}

function TriggerRow({ row }: { row: OverviewRow }) {
  const key = row.triggerLevel
  const level = key ? levelOf(row, key) : null
  const side = key ? triggerSideOfKey(key) : 'down'
  const sideLabel = key === 'dev60' || key === 'up60' ? '60' : '200'
  const weak = row.triggerGrade === 'fragile'
  const dev = key === 'dev60' || key === 'up60' ? row.dev60 : row.dev200

  return (
    <Link
      to="/i/$indexId"
      params={{ indexId: row.id }}
      // 哨兵：.smoke/check.mjs 用它核对「触发行数 = /api actionable」与排序。
      data-trigger-row=""
      data-trigger-name={row.name}
      data-trigger-grade={row.triggerGrade ?? 'none'}
      data-trigger-key={key ?? ''}
      data-trigger-side={side}
      data-trigger-dev={dev.toFixed(2)}
      className="grid grid-cols-[minmax(0,1fr)_auto_14px] items-center gap-x-4 border-t border-line px-4 first:border-t-0 hover:bg-wash"
    >
      <span className="min-w-0">
        <b className="block truncate text-lead font-semibold tracking-[-0.015em]">{row.name}</b>
        <span className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-1.5 text-micro leading-[1.4] text-muted">
          <span
            data-water-trigger={row.triggerGrade ?? 'none'}
            className={`font-semibold ${weak ? 'text-amber' : 'text-steel'}`}
            title={
              weak
                ? '已进入标定水位，但该水位的样本外（后半段）超额已翻负，只作历史参考线。'
                : '已进入标定水位；证据级别见详情页。'
            }
          >
            {weak ? '证据薄弱' : '值得关注'}
          </span>
          <span aria-hidden="true">·</span>
          <span className="truncate">
            已{side === 'up' ? '涨破' : '跌破'} {sideLabel} 日{' '}
            <span className="num">{signedLevel(level, side)}</span>
          </span>
          {row.source !== 'live' ? (
            <span className="font-medium text-amber">{sourceTag(row)}</span>
          ) : null}
        </span>
      </span>

      <span className="text-right">
        <span className="num block text-[26px] font-medium leading-none tracking-[-0.02em] text-ink">
          {fmtPct(dev)}
        </span>
        <span className="mt-1 block text-micro leading-none text-muted">当前 · {sideLabel} 日</span>
      </span>

      <span aria-hidden="true" className="text-right text-title text-line-strong">
        ›
      </span>
    </Link>
  )
}

function NearRow({ row }: { row: OverviewRow }) {
  const n = nearestWater(row)
  const sideLabel = n?.key === 'dev60' ? '60' : '200'
  return (
    <Link
      to="/i/$indexId"
      params={{ indexId: row.id }}
      data-near-row=""
      data-near-name={row.name}
      data-near-dir={n?.dir ?? ''}
      data-near-gap={n ? n.gapPct.toFixed(2) : ''}
      className="grid grid-cols-[minmax(0,1fr)_auto_14px] items-center gap-x-4 border-t border-line px-4 text-ink-2 first:border-t-0 hover:bg-wash"
    >
      <span className="min-w-0">
        <span className="block truncate text-body font-medium">{row.name}</span>
        <span className="mt-0.5 block truncate text-micro text-muted">
          {n === null ? (
            '无标定水位'
          ) : (
            <>
              距 {sideLabel} 日{n.dir === 'up' ? '上涨侧' : ''}水位{' '}
              <span className="num">
                {n.dir === 'up' ? '+' : ''}
                {fmtLevel(n.level)}%
              </span>
              {row.source !== 'live' ? (
                <span className="ml-1.5 font-medium text-amber">{sourceTag(row)}</span>
              ) : null}
            </>
          )}
        </span>
      </span>
      <span className="whitespace-nowrap text-right">
        {n === null ? null : (
          <>
            <span className="text-micro text-muted">{n.dir === 'up' ? '还需涨' : '还需跌'}</span>{' '}
            <span className="num text-body text-ink">{n.gapPct.toFixed(1)}%</span>
          </>
        )}
      </span>
      <span aria-hidden="true" className="text-right text-title text-line-strong">
        ›
      </span>
    </Link>
  )
}
