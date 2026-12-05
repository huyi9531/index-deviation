import { Link, createFileRoute, getRouteApi } from '@tanstack/react-router'
import { DeviationAxis } from '~/components/DeviationAxis'
import { fmtDate, fmtMonthDay, fmtPct } from '~/lib/format'
import { fmtLevel, inboxRows, readingOf } from '~/lib/indices/view'
import type { OverviewRow } from '~/lib/indices/types'

export const Route = createFileRoute('/_shell/')({
  head: () => ({
    meta: [
      { title: '今天 · 指数偏离度监控' },
      {
        name: 'description',
        content:
          '每天先看这一屏：九个指数摊在同一条偏离度轴上，谁越过了标定水位一眼可见。只看水位，不看分位。',
      },
    ],
  }),
  component: TodayPage,
})

const shell = getRouteApi('/_shell')

/**
 * 非实时行的来源标签（缓存用 fetchedAt，快照必须用末日 `date`，见架构第 13 条）。
 */
function sourceTag(row: OverviewRow): string {
  return row.source === 'cached'
    ? `缓存 · ${fmtMonthDay(row.fetchedAt)}`
    : `快照 · ${fmtDate(row.date).slice(5)}`
}

/**
 * 首页 = 一屏。上半是**一条轴**（九个点摊开），下半是按越过水位排好序的列表。
 *
 * 两个视角各回答一个问题：
 *   轴     —— 谁孤零零挂在最左边（相对位置，一次扫视）
 *   列表   —— 今天先看哪一个（越过水线多少，与判定同源）
 * 两者顺序**故意不一致**：轴按偏离度从左到右，列表按越过水位从上到下。列头写明
 * 「按越过水位排序」，就是为了不让读者以为是排序出错。理由见 `view.ts` 的注释。
 */
function TodayPage() {
  const { rows } = shell.useLoaderData()
  const { hit, near } = inboxRows(rows)
  const ordered = [...hit, ...near]

  return (
    <div className="mx-auto flex h-[calc(100dvh-49px)] w-full max-w-[1040px] flex-col px-5 pb-4 pt-4 sm:px-6 sm:pb-5 sm:pt-5">
      <h1 className="shrink-0 text-[26px] font-semibold leading-[1.15] tracking-[-0.03em] sm:text-hero">
        {hit.length > 0 ? (
          <>
            <span className="num text-steel">{hit.length}</span> 个指数触到标定水位
          </>
        ) : (
          '没有指数触到标定水位'
        )}
      </h1>

      <section className="mt-4 shrink-0 rounded-[14px] bg-surface px-4 pb-2 pt-4 shadow-card sm:px-5">
        <DeviationAxis rows={rows} />
      </section>

      <section className="mt-3 flex min-h-0 flex-1 flex-col overflow-hidden rounded-[14px] bg-surface shadow-card">
        <div className="flex h-8 shrink-0 items-center justify-between border-b border-line px-4 text-micro text-muted">
          <span>按越过水位排序 · 已触发的在上</span>
          <span>当前偏离度</span>
        </div>
        <div
          className="grid min-h-0 flex-1"
          style={{ gridAutoRows: 'minmax(40px, 1fr)' }}
        >
          {ordered.map((row) => (
            <ListRow key={row.id} row={row} />
          ))}
        </div>
      </section>

      <div className="mt-2 flex shrink-0 items-baseline justify-end gap-4 px-1 text-micro text-muted">
        <Link to="/method" className="shrink-0 underline decoration-line hover:text-ink">
          口径 · 不构成建议
        </Link>
      </div>
    </div>
  )
}

/**
 * 一行 = 名称 / 状态 / 距离 / 偏离度。
 *
 * 手机两行排（名称+偏离度在上，状态+距离在下），≥sm 一行排四列。
 * 这一行的 `data-*` 是 `.smoke/check.mjs` 的判据：排序键、触发行数、名单覆盖
 * 全靠它，不依赖 class 与文案。
 */
function ListRow({ row }: { row: OverviewRow }) {
  const r = readingOf(row)
  const weak = row.triggerGrade === 'fragile'
  const triggered = r?.triggered ?? false

  const status =
    r === null
      ? '无标定水位'
      : r.triggered
        ? `已${r.side === 'up' ? '涨破' : '跌破'} ${r.ma} 日 ${signed(r.level)}%`
        : `距 ${r.ma} 日${r.side === 'up' ? '上涨侧' : ''}水位 ${signed(r.level)}%`

  const distance =
    r === null
      ? null
      : r.triggered
        ? `越过 ${r.depth.toFixed(1)} pp`
        : `还需${r.side === 'up' ? '涨' : '跌'} ${r.gapPct.toFixed(1)}%`

  // 触发行额外挂 data-trigger-*：check.mjs 用它核对「触发行数 = /api actionable」
  // 与排序。不触发时整组都不输出，否则会被相邻块的正则扫到。
  const triggerAttrs: Record<string, string> =
    triggered && r
    ? {
        'data-trigger-row': '',
        'data-trigger-name': row.name,
        'data-trigger-grade': row.triggerGrade ?? 'none',
        // 必须是**实际触发的那条**，与 /api/all 的 flags[].key 逐字一致
        'data-trigger-key': row.triggerLevel ?? '',
        'data-trigger-side': r.side,
        'data-trigger-dev': r.dev.toFixed(2),
      }
    : {}

  return (
    <Link
      to="/i/$indexId"
      params={{ indexId: row.id }}
      data-row-name={row.name}
      data-row-depth={r === null ? '' : r.depth.toFixed(2)}
      data-row-dev={r === null ? '' : r.dev.toFixed(2)}
      data-row-triggered={triggered ? '1' : '0'}
      {...triggerAttrs}
      className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 gap-y-0.5 border-t border-line px-4 py-1.5 first:border-t-0 hover:bg-wash sm:grid-cols-[auto_minmax(0,1fr)_auto_auto] sm:gap-x-5 sm:items-center"
    >
      {/* 未触发的名称退成灰色：这一列扫下去，「今天有事」的那几个自然浮出来，
          不必先读右边那串数字。色值仍走语义令牌（muted 在白卡上 5.4:1）。 */}
      <span
        className={`min-w-0 truncate text-body font-medium sm:text-lead sm:font-semibold ${
          triggered ? 'text-ink' : 'text-muted'
        }`}
      >
        {row.name}
      </span>

      <span className="num col-start-2 row-start-1 whitespace-nowrap text-right text-body text-ink sm:col-start-4 sm:row-start-1 sm:text-lead sm:font-medium">
        {r === null ? '—' : fmtPct(r.dev)}
      </span>

      <span className="col-start-1 row-start-2 min-w-0 truncate text-micro text-muted sm:col-start-2 sm:row-start-1">
        {triggered ? (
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
        ) : null}
        {triggered ? <span aria-hidden="true"> · </span> : null}
        <span>{status}</span>
        {row.source !== 'live' ? (
          <span className="ml-1.5 font-medium text-amber">{sourceTag(row)}</span>
        ) : null}
      </span>

      <span className="col-start-2 row-start-2 whitespace-nowrap text-right text-micro text-muted sm:col-start-3 sm:row-start-1 sm:text-body">
        {distance}
      </span>
    </Link>
  )
}

/** 水位阈值带方向号：正数写 +4%，负数自带负号（与详情页同一口径）。 */
function signed(level: number | null): string {
  if (level === null) return '—'
  return `${level > 0 ? '+' : ''}${fmtLevel(level)}`
}
