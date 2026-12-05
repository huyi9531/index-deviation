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

/** 「最近 3 个」：再多就是「一切正常」的噪声，其余只给名单（仍然点得到）。 */
const NEAR_SHOWN = 3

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

/**
 * 首页只回答一个问题：现在有没有事。
 *
 * 三层，层级递减：
 *   ① 已触发 —— 一行一个，带证据级别、触发的哪条水位、当前偏离度；
 *   ② 最近 3 个还没进入 —— 名字 + 距离；
 *   ③ 其余名单 —— 一行小字，只给入口，不给数字。
 *
 * 2026-12 之前这里是「还没进入」列全 10 行 × 2 个数字：9 行永远是「一切正常」，
 * 把唯一的信号淹掉。同一屏不再重复「值得关注 N 个」这类计数（行内标签已经说了）。
 */
function TodayPage() {
  const { rows } = shell.useLoaderData()
  const { hit, near } = inboxRows(rows)
  const top = near.slice(0, NEAR_SHOWN)
  const rest = near.slice(NEAR_SHOWN)
  const date = rows.length ? Math.max(...rows.map((r) => r.date)) : 0

  return (
    <div className="w-full max-w-[880px] px-4 pb-7 pt-5 sm:px-10 sm:pb-9 sm:pt-7">
      <p className="text-micro uppercase tracking-[0.13em] text-muted">
        今天 · <span className="num">{fmtDate(date)}</span>
      </p>
      <h1 className="mt-1.5 text-[24px] font-semibold leading-[1.2] tracking-[-0.025em] sm:text-hero">
        {hit.length > 0 ? (
          <>
            <span className="num text-steel">{hit.length}</span> 个指数触到标定水位
          </>
        ) : (
          '没有指数触到标定水位'
        )}
      </h1>

      {hit.length > 0 ? (
        <div className="mt-[26px] border-t border-line">
          <div className="flex items-baseline gap-2.5 pt-3.5 text-micro uppercase tracking-[0.08em] text-muted">
            <span>已到标定水位</span>
          </div>
          {hit.map((row) => (
            <TriggerRow key={row.id} row={row} />
          ))}
        </div>
      ) : null}

      {top.length > 0 ? (
        <div className={hit.length > 0 ? 'mt-[22px]' : 'mt-[26px] border-t border-line pt-3.5'}>
          <div className="flex items-baseline gap-2.5 text-micro uppercase tracking-[0.08em] text-muted">
            <span>还没进入 · 最接近的 {top.length} 个</span>
            <span className="ml-auto normal-case tracking-normal">到最近一条水位</span>
          </div>
          <div className="mt-0.5">
            {top.map((row) => (
              <NearRow key={row.id} row={row} />
            ))}
          </div>
          {rest.length > 0 ? (
            <p data-rest-row="" className="mt-2 flex flex-wrap items-baseline gap-x-1 text-micro text-muted">
              <span>其余 {rest.length} 个更远：</span>
              {rest.map((row, i) => (
                <span key={row.id}>
                  {i > 0 ? <span className="mx-0.5 text-line-strong">·</span> : null}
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
            </p>
          ) : null}
        </div>
      ) : null}

      <p className="mt-8 border-t border-line pt-3.5 text-micro leading-relaxed text-muted">
        只看水位，不看分位。水位成立 ≠ 今天必涨，证据级别在详情页。
        <Link to="/method" className="ml-1 underline decoration-line hover:text-ink">
          口径
        </Link>
      </p>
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
      className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 border-b border-line px-0.5 py-3 hover:bg-wash sm:grid-cols-[minmax(180px,1fr)_minmax(230px,1.2fr)_104px_14px] sm:py-[13px]"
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
              <span className="num">{signedLevel(level, side)}</span>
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
        <span className="num block text-body font-medium text-ink sm:text-lead">{fmtPct(dev)}</span>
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
  const sideLabel = n?.key === 'dev60' ? '60' : '200'
  return (
    <Link
      to="/i/$indexId"
      params={{ indexId: row.id }}
      data-near-row=""
      data-near-name={row.name}
      data-near-dir={n?.dir ?? ''}
      data-near-gap={n ? n.gapPct.toFixed(2) : ''}
      className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-0.5 border-b border-line px-0.5 py-2 text-ink-2 hover:bg-wash sm:grid-cols-[1fr_190px_104px_14px] sm:py-[9px]"
    >
      <span className="text-body">{row.name}</span>
      <span className="text-micro text-muted sm:text-small">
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
              <span className="ml-1.5 text-micro font-medium text-amber">{sourceTag(row)}</span>
            ) : null}
          </>
        )}
      </span>
      <span className="col-start-2 row-start-1 whitespace-nowrap text-right sm:col-start-3">
        {n === null ? null : (
          <>
            <span className="text-micro text-muted">{n.dir === 'up' ? '还需涨' : '还需跌'}</span>{' '}
            <span className="num text-small text-ink">{n.gapPct.toFixed(1)}%</span>
          </>
        )}
      </span>
      <span aria-hidden="true" className="hidden text-right text-title text-muted sm:block">
        ›
      </span>
    </Link>
  )
}
