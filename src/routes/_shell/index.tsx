import { Link, createFileRoute, getRouteApi } from '@tanstack/react-router'
import { fmtDate, fmtMonthDay, fmtPct } from '~/lib/format'
import { Token } from '~/components/ui'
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

/**
 * 非实时行的来源标签。
 *
 * 缓存（cached）用 fetchedAt：那确实是最近一次成功抓取的时刻。
 * 快照（snapshot）必须用 `date`（末根 K 线的日期）——`fetchedAt` 是「本次读快照」的
 * 时刻，不是数据生成的时刻（架构第 13 条）。实测：日经225 的快照内容是 09-18 的，
 * fetchedAt 却是今天，写成「快照 · 12-04」等于把两个半月前的数据说成新的。
 */
function sourceTag(row: OverviewRow): string {
  return row.source === 'cached'
    ? `缓存 · ${fmtMonthDay(row.fetchedAt)}`
    : `快照 · ${fmtDate(row.date).slice(5)}`
}

function TodayPage() {
  const { rows } = shell.useLoaderData()
  const { hit, near } = inboxRows(rows)
  const worth = hit.filter((r) => r.triggerGrade !== 'fragile').length
  const weak = hit.length - worth
  const nonLive = rows.filter((r) => r.source !== 'live')
  const date = rows.length ? Math.max(...rows.map((r) => r.date)) : 0

  return (
    <div className="w-full max-w-[1020px] px-4 pb-7 pt-[18px] sm:px-10 sm:pb-9 sm:pt-[30px]">
      <p className="text-micro uppercase tracking-[0.13em] text-muted">
        今天 · <span className="num">{fmtDate(date)}</span>
      </p>
      <h1 className="mt-1.5 text-[24px] font-semibold leading-[1.2] tracking-[-0.025em] sm:text-hero">
        {hit.length > 0 ? (
          <>
            <span className="num text-steel">{hit.length}</span> 个指数触到标定水位
          </>
        ) : (
          '现在没有指数触到标定水位'
        )}
      </h1>
      <p className="mt-1.5 text-small leading-relaxed text-muted sm:text-body">
        {hit.length > 0 ? (
          <>
            {worth > 0 ? (
              <b className="font-semibold text-ink">{worth} 个值得关注</b>
            ) : null}
            {worth > 0 && weak > 0 ? <span className="mx-2 text-muted">·</span> : null}
            {weak > 0 ? (
              <b className="font-semibold text-amber">{weak} 个证据薄弱</b>
            ) : null}
            <span className="mx-2 text-muted">·</span>
          </>
        ) : null}
        只看水位，不看分位
      </p>

      {nonLive.length > 0 ? (
        <div className="mt-4 flex items-start gap-2 rounded-md border border-[#ead9c4] bg-[#fbf3e8] px-3 py-2 text-small leading-relaxed text-amber">
          <span aria-hidden="true" className="mt-[1px]">
            ◐
          </span>
          <span>
            <b className="font-semibold">
              {nonLive
                .slice(0, 3)
                .map((r) => `${r.name}（${sourceTag(r)}）`)
                .join('、')}
              {nonLive.length > 3 ? ` 等 ${nonLive.length} 个` : ''}
            </b>{' '}
            不是实时数据，按最近一次成功抓取展示；不据此产生新的提醒。
          </span>
        </div>
      ) : null}

      {hit.length > 0 ? (
        <>
          <div className="mt-[26px] border-t border-line">
            <div className="flex items-baseline gap-2.5 pt-3.5 text-micro uppercase tracking-[0.08em] text-muted">
              <span>已到标定水位</span>
            </div>
            {hit.map((row) => (
              <TriggerRow key={row.id} row={row} />
            ))}
          </div>

          {near.length > 0 ? (
            <div className="mt-[22px]">
              <div className="flex items-baseline gap-2.5 text-micro uppercase tracking-[0.08em] text-muted">
                <span>还没进入，但最近</span>
                <span className="ml-auto normal-case tracking-normal">到最近一条水位</span>
              </div>
              <div className="mt-0.5">
                {near.slice(0, 3).map((row) => (
                  <NearRow key={row.id} row={row} />
                ))}
              </div>
            </div>
          ) : null}
        </>
      ) : (
        <div className="mt-6 border-t border-line pt-6">
          <p className="max-w-[560px] text-body leading-relaxed text-muted">
            这不等于「没事」，只是没有到标定线。下面是最近的 3 个；全部 10 个仍在左栏。
          </p>
          <div className="mt-5 flex flex-wrap gap-x-5 gap-y-2">
            {near.slice(0, 3).map((row) => {
              const n = nearestWater(row)
              return (
                <Link
                  key={row.id}
                  to="/i/$indexId"
                  params={{ indexId: row.id }}
                  className="border-b border-line pb-0.5 text-small text-ink-2 hover:text-ink"
                >
                  {row.name}
                  {n ? (
                    <span className="ml-2 text-micro text-muted">
                      {n.dir === 'up' ? '还需涨' : '还需跌'}
                    </span>
                  ) : null}
                  {n ? <span className="num ml-1 text-muted">{n.gapPct.toFixed(1)}%</span> : null}
                </Link>
              )
            })}
          </div>
        </div>
      )}

      <p className="mt-8 border-t border-line pt-3.5 text-micro leading-relaxed text-muted">
        水位成立 ≠ 今天必涨。证据级别在详情页。
        <Link to="/method" className="ml-1 text-muted underline decoration-line hover:text-ink">
          怎么看这些数
        </Link>
      </p>
    </div>
  )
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
      // 哨兵：.smoke/check.mjs 用它核对「收件箱行数 = /api actionable」与排序。
      // `dev` 是**触发的那条水位的**偏离度（不总是 dev200）；`side` 决定排序方向：
      // 下跌侧越负越深，上涨侧越正越深。
      data-trigger-row=""
      data-trigger-name={row.name}
      data-trigger-grade={row.triggerGrade ?? 'none'}
      data-trigger-key={key ?? ''}
      data-trigger-side={side}
      data-trigger-dev={dev.toFixed(2)}
      className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 border-b border-line px-0.5 py-3 hover:bg-wash sm:grid-cols-[minmax(190px,1.1fr)_minmax(250px,1.35fr)_110px_14px] sm:py-[13px]"
    >
      <span className="min-w-0">
        <b className="text-body font-semibold tracking-[-0.01em] sm:text-lead">{row.name}</b>
      </span>

      <span className="col-span-2 flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 sm:col-span-1">
        <span
          data-water-trigger={row.triggerGrade ?? 'none'}
          className="inline-flex"
          title={
            weak
              ? '已进入标定水位，但该水位的样本外（后半段）超额已翻负，只作历史参考线。'
              : '已进入标定水位；证据级别见详情页。'
          }
        >
          <Token tone={weak ? 'weak' : 'ok'}>{weak ? '证据薄弱' : '值得关注'}</Token>
        </span>
        <span className="truncate text-small text-muted">
          {level !== null ? (
            <>
              已{side === 'up' ? '涨破' : '跌破'} {sideLabel} 日水位{' '}
              <span className="num">{fmtLevel(level)}%</span>
            </>
          ) : (
            '已进入标定水位'
          )}
        </span>
        {row.source !== 'live' ? (
          <span className="rounded bg-surface-2 px-1 py-0 text-micro font-medium text-amber">
            {sourceTag(row)}
          </span>
        ) : null}
      </span>

      <span className="col-start-2 row-start-1 text-right sm:col-start-3">
        <span className="num block text-body font-medium text-ink sm:text-lead">
          {fmtPct(dev)}
        </span>
        <span className="block text-micro text-muted">当前 · {sideLabel} 日</span>
      </span>

      <span aria-hidden="true" className="hidden text-right text-kpi text-muted sm:block">
        ›
      </span>
    </Link>
  )
}

function NearRow({ row }: { row: OverviewRow }) {
  const n = nearestWater(row)
  if (!n) return null
  const sideLabel = n.key === 'dev60' ? '60' : '200'
  return (
    <Link
      to="/i/$indexId"
      params={{ indexId: row.id }}
      data-near-row=""
      data-near-name={row.name}
      data-near-dir={n.dir}
      data-near-gap={n.gapPct.toFixed(2)}
      className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-0.5 border-b border-line px-0.5 py-2 text-ink-2 hover:bg-wash sm:grid-cols-[1fr_190px_104px_14px] sm:py-[9px]"
    >
      <span className="text-body">{row.name}</span>
      <span className="text-micro text-muted sm:text-small">
        距 {sideLabel} 日{n.dir === 'up' ? '上涨侧' : ''}水位{' '}
        <span className="num">
          {n.dir === 'up' ? '+' : ''}
          {fmtLevel(n.level)}%
        </span>
        {row.source !== 'live' ? (
          <span className="ml-1.5 text-micro font-medium text-amber">{sourceTag(row)}</span>
        ) : null}
      </span>
      <span className="col-start-2 row-start-1 whitespace-nowrap text-right sm:col-start-3">
        <span className="text-micro text-muted">{n.dir === 'up' ? '还需涨' : '还需跌'}</span>{' '}
        <span className="num text-small text-ink">{n.gapPct.toFixed(1)}%</span>
      </span>
      <span aria-hidden="true" className="hidden text-right text-title text-muted sm:block">
        ›
      </span>
    </Link>
  )
}
