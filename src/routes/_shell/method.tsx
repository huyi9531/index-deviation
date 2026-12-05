import { createFileRoute } from '@tanstack/react-router'
import { EVIDENCE, type EvidenceGrade } from '~/lib/indices/registry'

export const Route = createFileRoute('/_shell/method')({
  head: () => ({
    meta: [
      { title: '方法与数据 · 指数偏离度监控' },
      {
        name: 'description',
        content:
          '偏离度怎么算、行动水位怎么标定、证据为什么分四级，以及数据的来源与局限。',
      },
    ],
  }),
  component: MethodPage,
})

/**
 * 口径页。2026-12 极简改版后它只解释**页面上出现的判定**：
 * 偏离度、水位怎么来、证据四级、数据三态与局限。取数轮换的工程细节
 * （host、限流、连续性校验）属于仓库文档，不再是用户要读的东西。
 *
 * 分级计数直接读 registry 的 EVIDENCE 表 —— 与 UI 的标签同源，
 * 不会出现「页面写 4 格、表里已是 6 格」那种两份口径。
 */
function MethodPage() {
  const cells = Object.values(EVIDENCE).flatMap((g) => Object.values(g))
  const count = (grade: EvidenceGrade) => cells.filter((g) => g === grade).length

  const grades: { key: EvidenceGrade; title: string; desc: string }[] = [
    {
      key: 'robust',
      title: '站得住',
      desc: '全样本成立，且按交易日前后对半切之后，两半段都仍然成立。',
    },
    {
      key: 'eraOnly',
      title: '仅当前时代',
      desc: '全样本不成立，但在当前时代窗口内（基线也只按窗口重算）成立。',
    },
    {
      key: 'fragile',
      title: '证据薄弱',
      desc: '全样本成立，但后半段已经翻负。照旧参与触发，只作历史参考线，标签写「证据薄弱」。',
    },
    {
      key: 'none',
      title: '无水位',
      desc: '所有档位都不优于常态。不硬凑数字，页面直接写「无标定水位」。',
    },
  ]

  return (
    <div className="mx-auto w-full max-w-[760px] px-5 pb-10 pt-5 sm:px-6 sm:pb-12 sm:pt-6">
      <div className="rounded-[14px] bg-surface px-5 py-6 shadow-card sm:px-8 sm:py-8">
      <p className="text-micro tracking-[0.13em] text-muted">口径</p>
      <h1 className="mt-1.5 text-[24px] font-semibold leading-tight tracking-[-0.025em] sm:text-hero">
        方法与数据
      </h1>

      <Section title="偏离度是什么">
        <p>
          偏离度 = <span className="num">100 × ln(收盘 ÷ N 日均线)</span>。正数表示价格在均线上方，
          负数在下方。它回答「现在离常态位置有多远」，不回答「涨了还是跌了」。
          本站用 60 日与 200 日两条均线，正数高于均线、负数低于均线，与涨跌方向无关。
        </p>
      </Section>

      <Section title="行动水位怎么标定">
        <p>
          对每个指数、每条均线，从浅到深扫一遍阈值，取<b className="font-semibold text-ink">最浅</b>的那一档：
          此后 60 日相对常态的超额 ≥ +3pp，且至少 12 段独立信号。再做一次样本外复核 ——
          按交易日前后对半切，两半段都要成立；不成立时改用当前时代窗口重算一遍。
        </p>
        <p>
          满足就有一个水位（如「200 日 −10%」），不满足就是「无标定水位」。
          上涨侧用同一套规则、只翻方向：涨到高位之后 60 日超额 ≤ −3pp 才算水位。
        </p>
        <p className="text-muted">
          注意：水位是历史频率，不是概率承诺。标定不出来不代表不会发生，只代表没有统计优势。
        </p>
      </Section>

      <Section title="证据分四级">
        <p>每一格水位都标了级别，页面上的措辞直接由它决定：</p>
        <ul className="mt-2 space-y-2">
          {grades.map((g) => (
            <li key={g.key} className="flex gap-3">
              <span className="w-20 shrink-0 text-small font-semibold text-ink">{g.title}</span>
              <span className="min-w-0 text-small leading-relaxed text-muted">
                {g.desc}
                <span className="num ml-1 text-ink-2">（{count(g.key)} 格）</span>
              </span>
            </li>
          ))}
        </ul>
        <p className="mt-3 text-muted">
          {cells.length} 格里只有 {count('robust')} 格站得住，这是实测结论，不是标注失误 ——
          整个水位体系处在弱显著水平，任何一格都不该被当成「统计上已验证的买卖信号」。
        </p>
      </Section>

      <Section title="数据与更新">
        <p>
          覆盖 10 个指数、4 个市场（美股、A 股、港股、日本）。A 股与港股按
          腾讯行情 → 东方财富 → 中证 / 国证官网 → 新浪财经的顺序轮换；美股、日经与恒生指数的
          末位备源是 Yahoo Finance。每个指数取第一个通过连续性校验的源。
        </p>
        <p>
          每个指数都带来源标签：<b className="font-semibold text-ink">实时</b>（当天抓到）、
          <b className="font-semibold text-ink">缓存</b>（上次成功抓取）、
          <b className="font-semibold text-ink">快照</b>（构建时的离线数据）。非实时数据不产生新提醒，
          页面也会逐行标出。时刻一律按北京时间展示。
        </p>
        <p>
          <span className="font-medium text-amber">回溯段：</span>
          中证A500、中证500、恒生科技的数据起点早于指数发布日，前段是按规则回溯构造的，
          并非真实可交易历史，详情页会注明。这三者的水位按含回溯段的全样本标定。
        </p>
      </Section>

      <Section title="局限">
        <p>
          水位体系整体是弱显著的：样本段数常只有十几到几十段，置信区间很宽。
          页面不展示分位与胜率，是因为裸胜率的大头是常态漂移，容易被读成「概率高 = 该买」。
          判断是否需要行动，看标定水位与证据级别；尾部风险与个例，本页不提供。
        </p>
        <p>仅供研究参考，不构成投资建议。</p>
      </Section>
      </div>
    </div>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mt-7 border-t border-line pt-4">
      <h2 className="text-body font-semibold tracking-[-0.01em]">{title}</h2>
      <div className="mt-2 space-y-2 text-small leading-relaxed text-ink-2">{children}</div>
    </section>
  )
}
