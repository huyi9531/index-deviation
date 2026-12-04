import type { ReactNode } from 'react'
import { CHART_SITE, indexByIdOrDefault, type IndexId } from '~/lib/indices/registry'

export function Card({
  children,
  className = '',
  id,
}: {
  children: ReactNode
  className?: string
  id?: string
}) {
  return (
    <section
      id={id}
      // min-w-0：网格/弹性子项的默认 min-width 是 auto，
      // 里面放固定宽度的 SVG 时会被撑破容器，导致整页横向滚动。
      // 扁平面板：只留一条上发丝线，不用边框和投影堆层次。
      className={`min-w-0 border-t border-line pt-6 ${className}`}
    >
      {children}
    </section>
  )
}

/** 状态词：唯一带圆的标签。ok = 值得关注，weak = 证据薄弱，none = 中性。 */
export function Token({
  tone = 'none',
  children,
  ...rest
}: {
  tone?: 'ok' | 'weak' | 'none'
  children: ReactNode
} & React.HTMLAttributes<HTMLSpanElement>) {
  const map = {
    ok: 'bg-steel-soft text-steel',
    weak: 'bg-amber-soft text-amber',
    none: 'bg-surface-2 text-muted',
  }
  return (
    <span
      {...rest}
      className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-[4px] px-[7px] py-0.5 text-micro font-semibold leading-[1.5] ${map[tone]} ${rest.className ?? ''}`}
    >
      <span aria-hidden="true" className="h-1 w-1 rounded-full bg-current" />
      {children}
    </span>
  )
}

export function SectionHead({
  label,
  title,
  hint,
  right,
  className = '',
}: {
  label?: string
  title: ReactNode
  hint?: ReactNode
  right?: ReactNode
  className?: string
}) {
  return (
    <div
      className={`flex flex-wrap items-end justify-between gap-x-6 gap-y-2 ${className}`}
    >
      <div className="min-w-0">
        {label ? <p className="label-xs">{label}</p> : null}
        <h2 className="mt-1.5 text-title font-semibold tracking-[-0.01em] text-ink">
          {title}
        </h2>
        {hint ? (
          <p className="mt-1.5 max-w-[62ch] text-body leading-relaxed text-muted">
            {hint}
          </p>
        ) : null}
      </div>
      {right ? <div className="shrink-0">{right}</div> : null}
    </div>
  )
}

export interface SegmentedOption<T extends string> {
  id: T
  label: string
  hint?: string
}

export function Segmented<T extends string>({
  options,
  value,
  onChange,
  compact = false,
}: {
  options: readonly SegmentedOption<T>[]
  value: T
  onChange: (id: T) => void
  compact?: boolean
}) {
  return (
    <div
      role="tablist"
      className="inline-flex flex-wrap gap-0.5 rounded-md bg-surface-2 p-0.5"
    >
      {options.map((o) => {
        const active = o.id === value
        return (
          <button
            key={o.id}
            role="tab"
            type="button"
            aria-selected={active}
            title={o.hint}
            onClick={() => onChange(o.id)}
            className={`inline-flex items-center justify-center rounded transition-colors ${
              // min-h-8：390px 上分段控件是切 200/60 日线与时代的主路径，
              // 24.8px 高的命中区太窄；min-h 只撑高盒子，不改变桌面上的视觉密度。
              compact ? 'min-h-8 px-2 py-1 text-micro' : 'min-h-8 px-3 py-1.5 text-small'
            } ${
              active
                ? 'bg-surface font-medium text-ink shadow-[0_1px_2px_rgba(23,24,26,0.06)]'
                : 'text-muted hover:text-ink'
            }`}
          >
            {o.label}
          </button>
        )
      })}
    </div>
  )
}

export function Tag({
  children,
  tone = 'neutral',
}: {
  children: ReactNode
  /** 语义 tone；市场不再是颜色维度，用文字标签即可 */
  tone?: 'neutral' | 'up' | 'down' | 'amber' | 'steel' | 'warn'
}) {
  const map: Record<string, string> = {
    neutral: 'border-line bg-surface-2 text-muted',
    up: 'border-[#f0d3cc] bg-[#fcf1ef] text-up',
    down: 'border-[#c8e0d5] bg-[#eff7f3] text-down',
    amber: 'border-[#ecdcbf] bg-amber-soft text-amber',
    steel: 'border-[#d0dcee] bg-steel-soft text-steel',
    warn: 'border-[#e9cfb6] bg-[#fbf2e9] text-[#9c5718]',
  }
  return (
    <span
      className={`inline-flex items-center gap-1 whitespace-nowrap rounded-[3px] border px-1.5 py-0 text-micro font-medium ${map[tone]}`}
    >
      {children}
    </span>
  )
}


export function Divider({ className = '' }: { className?: string }) {
  return <div className={`h-px w-full bg-line ${className}`} />
}

/**
 * 「走势 ↗」外链：跳到该指数的外部行情走势页，**新标签页**打开。
 *
 * ⚠️ 就用 `<a target="_blank">`，**不要**改成 `window.open` 开新窗口：
 * 曾经按需求做过一版「带尺寸特征强制新窗口」，用户实测后明确要回标签页。
 * （而且那版本还有坑：features 里带 noopener 时无论成败都返回 null，
 *  分不清「开窗成功」与「被拦截」，会窗口+标签页各开一个。）
 * 现在不需要任何 JS：标签页是浏览器默认行为，没有弹窗、没有拦不拦的问题。
 *
 * 用原生 <a> 而不是 <Link>：目标是站外站点，不该走客户端路由，
 * 也不该被 TanStack Router 预加载。URL 从 registry 取（chartUrl），
 * 所以调用方只需要给 indexId。
 *
 * 注意：不要把它嵌在指向详情页的 <Link> 里面 —— <a> 套 <a> 是非法 HTML，
 * 移动端卡片因此拆成了「标题链接 + 内容链接 + 底部外链」，不要合并回去。
 */
export function ChartLink({
  indexId,
  label = '走势',
  className = '',
}: {
  indexId: IndexId
  label?: string
  className?: string
}) {
  const def = indexByIdOrDefault(indexId)
  return (
    <a
      href={def.chartUrl}
      target="_blank"
      rel="noopener noreferrer"
      title={`${def.name} · ${CHART_SITE}（新标签打开）`}
      aria-label={`${def.name} 走势（${CHART_SITE}，新标签打开）`}
      className={`inline-flex shrink-0 items-center gap-1 text-small font-medium text-muted transition-colors hover:text-ink ${className}`}
    >
      {label}
      <span aria-hidden="true" className="text-micro leading-none opacity-70">
        ↗
      </span>
    </a>
  )
}
