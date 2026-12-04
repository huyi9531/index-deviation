import { createFileRoute } from '@tanstack/react-router'
import { Card, Divider, SectionHead, Tag } from '~/components/ui'

/**
 * 把文案里的 `**强调**` 渲染成粗体。
 *
 * 本页的表格与卡片文案是**纯字符串**，里面用了不少 `**…**` 标记 —— 不处理的话页面上
 * 会直接显示字面的星号（2026-09 截图确认过：12 处全是裸星号，是既有 bug）。
 * 这里只支持 `**粗体**` 一种标记，不做完整 markdown：为一句强调引入解析器不值当。
 * 单星号 `*` 不处理 —— 文案里没有用到。
 *
 * key 用**段落在原文里的起始偏移**而不是数组下标：下标键会被 no-array-index-key 拦，
 * 而且重复文本时会撞；偏移量随文本天然唯一、渲染顺序变了也不会错位。
 */
function RichText({ text }: { text: string }) {
  const segments: { start: number; bold: boolean; body: string }[] = []
  const re = /\*\*(.+?)\*\*/g
  let last = 0
  let m: RegExpExecArray | null = re.exec(text)
  while (m !== null) {
    if (m.index > last) segments.push({ start: last, bold: false, body: text.slice(last, m.index) })
    segments.push({ start: m.index, bold: true, body: m[1] })
    last = m.index + m[0].length
    m = re.exec(text)
  }
  if (last < text.length) segments.push({ start: last, bold: false, body: text.slice(last) })
  return (
    <>
      {segments.map((s) =>
        s.bold ? (
          <strong key={`b${s.start}`} className="font-medium text-ink">
            {s.body}
          </strong>
        ) : (
          <span key={`t${s.start}`}>{s.body}</span>
        ),
      )}
    </>
  )
}

export const Route = createFileRoute('/_shell/method')({
  head: () => ({
    meta: [
      { title: '方法与数据说明 · 多指数偏离度监控' },
      {
        name: 'description',
        content:
          '偏离度（乖离率）的定义、对数口径的理由、统计方法、数据来源与已知局限。',
      },
    ],
  }),
  component: MethodPage,
})

const TOC = [
  { id: 'm1', label: '01 定义' },
  { id: 'm2', label: '02 统计方法' },
  { id: 'm3', label: '03 关键结论' },
  { id: 'm35', label: '03.5 对照' },
  { id: 'm4', label: '04 数据' },
  { id: 'm5', label: '05 局限' },
] as const

function MethodPage() {
  return (
    <div className="w-full max-w-[1120px] px-4 pb-10 pt-[18px] sm:px-10 sm:pb-12 sm:pt-[26px]">
      <div className="grid gap-6 lg:grid-cols-[170px_minmax(0,760px)] lg:gap-12">
        <nav className="flex gap-1 overflow-x-auto border-b border-line pb-2 lg:sticky lg:top-20 lg:flex-col lg:gap-0.5 lg:overflow-visible lg:border-b-0 lg:pb-0 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {TOC.map((t) => (
            <a
              key={t.id}
              href={`#${t.id}`}
              className="shrink-0 whitespace-nowrap border-b-2 border-transparent px-1.5 py-1 text-[11.5px] text-muted hover:text-ink lg:border-b-0 lg:border-l-2 lg:border-transparent lg:px-0 lg:pl-2.5 lg:py-1"
            >
              {t.label}
            </a>
          ))}
        </nav>

        <div className="min-w-0">
          <p className="text-[10px] uppercase tracking-[0.16em] text-faint">Method &amp; Data</p>
          <h1 className="mt-2 text-[26px] font-semibold leading-tight tracking-[-0.02em]">
            这个看板只做一件事
          </h1>
          <p className="mt-2 max-w-[660px] text-[13.5px] leading-[1.8] text-ink-2">
            把「某个指数现在离它的中长期均线有多远」量化出来，然后用尽可能长的历史告诉你，
            处在这个距离上之后通常会发生什么。同一套逻辑服务每一个指数，页面结构与数字口径完全一致。
          </p>
          <div className="mt-6 space-y-7">

      {/* 1 */}
      <Card id="m1" className="p-0">
        <SectionHead label="01 定义" title="偏离度（乖离率）到底在量什么" />
        <div className="mt-5 grid gap-6 lg:grid-cols-[1.1fr_1fr]">
          <div className="space-y-4 text-[13px] leading-relaxed text-ink-2">
            <p>
              均线是过去 N 天收盘价的平均值，可以理解成「市场最近 N 天的平均持仓成本」。
              价格像一个被弹簧拴在均线上的球：涨得太远会被拉回来，跌得太深也会弹回去。
            </p>
            <p>
              「偏离度」量化的就是这根弹簧被拉长了多少 —— 学术上叫乖离率（BIAS）。
              本看板采用<strong className="font-medium text-ink">对数口径</strong>：
            </p>
            <div className="num thin-scroll overflow-x-auto rounded-lg border border-line bg-surface-2 px-4 py-3 text-[13.5px] whitespace-nowrap text-ink">
              <span className="font-semibold">偏离度</span> = 100 × ln( 收盘价 ÷ N 日均线 )
            </div>
            <p>
              为什么不用常见的 <span className="num">(收盘 ÷ 均线 − 1)</span>？
              算术口径下 +10% 和 −10% 的幅度并不对称（−10% 后要涨 11.1% 才回本），
              75 年跨度的价格又翻了几十倍。取对数之后，正负两侧幅度可直接比较，
              长周期上的极端值也不会被复合效应放大。
            </p>
          </div>
          <div className="rounded-lg border border-line bg-surface-2 p-5">
            <p className="label-xs">为什么是 60 日 / 200 日</p>
            <ul className="mt-3 space-y-3 text-[12.5px] leading-relaxed text-muted">
              <li>
                <span className="font-medium text-ink-2">60 日 ≈ 一个季度</span>
                —— 反映中期情绪偏离，波动快，给的信号多但噪音也大。
              </li>
              <li>
                <span className="font-medium text-ink-2">200 日 ≈ 一年交易日</span>
                —— 机构最常用来划分牛熊的均线，反映长期估值偏离，信号少但更重。
              </li>
              <li>
                两条一起看：60 日告诉你「现在情绪多躁」，200 日告诉你「现在离长期中枢多远」。
                两者同时落到极端位置，才是历史级别的机会或风险。
              </li>
            </ul>
          </div>
        </div>
      </Card>

      {/* 2 */}
      <Card id="m2" className="p-0">
        <SectionHead
          label="02 统计方法"
          title="页面里的每个数字是怎么算出来的"
          hint="全部指标都基于同一份日线收盘价序列，不使用任何拟合、模型或预测。"
        />
        <div className="mt-5 overflow-hidden rounded-lg border border-line">
          <table className="w-full border-collapse text-[12.5px]">
            <tbody>
              {[
                [
                  '样本天数',
                  '历史上偏离度满足该阈值的所有交易日数量。与视频里的口径一致，直观但会因一次暴跌持续数周而重复计数。',
                ],
                [
                  '独立信号',
                  '把连续满足条件的区间合并为一次机会后的次数。判断「真正出现了多少次机会」应该看这个数字。',
                ],
                [
                  '胜率（抄底）',
                  '在这些日子买入并持有 N 个交易日后，收益 > 0 的比例。',
                ],
                [
                  '胜率（逃顶）',
                  '在这些日子离场，其后 N 个交易日内收益 < 0 的比例。',
                ],
                [
                  '均值 / 中位数',
                  '前瞻收益的平均值与中位数。均值容易被极端值拉动，中位数更抗噪。',
                ],
                [
                  '复归',
                  '偏离度回到 ±1% 以内视为「被拉回均线」。之所以用 ±1% 而不是 0，是为了避免长期小幅震荡导致永不判定复归。',
                ],
                [
                  '同类位置超额',
                  '历史上偏离度落在当前值 ±1% 内的**所有交易日**，其后 20 日上涨率减去常态上涨率（百分点）。刻意不直接展示裸胜率：胜率的大头是常态漂移（美股无条件 20 日上涨率就有六成），单看「63%」会误读成机会。只有相对常态的超额才回答「这个位置有没有优势」。着色要过两道门槛：幅度 |超额| ≥ 3pp，**且** 95% 置信区间（Newcombe）不含 0 —— 小样本的区间很宽，会因此自动落灰，不拿噪声当优势；鼠标悬停在数字上可看到具体区间。恒为「上涨」口径，与当前偏离度正负无关；样本少于 30 天时不给数。',
                ],
                [
                  '点估计用交易日，置信区间的样本量用独立信号段数',
                  '两处都按**交易日**加权算胜率 —— 回答的是「处于这个位置时，平均而言会怎样」。用户可能在第 1 天被告知，也可能在第 40 天打开页面才看到，交易日加权才是那个平均值。但置信区间的样本量用的是**独立信号段数**：同一段下跌里连着 30 天低于阈值，这 30 天的前瞻收益高度相关，拿交易日数当样本量会把区间压得假窄。⚠️ 另一个陷阱是「每段只取首次触达日」那个口径：首次触达日永远是那一段里**最浅**的一天（刚跨过阈值），而段内更深的日子历史上反弹更好 —— 它回答的是「恰好在穿越那天买入」，与用户的实际行为不是同一个问题。2026-09 实测：这个口径能翻转 10 格里 5~6 格的样本外结论，所以**不得**用它做点估计。',
                ],
                [
                  '行动水位',
                  '「跌破这里之后，历史上买进确实比随便挑一天更好」的那条线，逐指数标定，允许为空。规则同时要求两件事：① 全样本上独立信号 ≥ 12 段、且 60 日胜率相对常态**超额 ≥ +3pp**（取达标的最浅一档）；② **前后两半段都要有 ≥ +3pp 的超额**。② 是 2026-09 加的 —— 只看全样本会放过太多东西（实测 22/26 个候选指数都能标出水位，一个放过 85% 的筛子不叫筛子），而且样本外一测就翻负。全样本标不出时，再用「当前时代」窗口（基线也只在窗口内算）复核一遍，达标则采用并标明它只在当前时代成立。仍然标不出来的格子显示「无统计优势」—— 目前只剩纳斯达克100 的 200 日口径。',
                ],
                [
                  '证据分级（每格都标）',
                  '水位按能不能过样本外分四级：**robust** = 全样本与前后两半段都成立；**eraOnly** = 全样本不成立、但当前时代窗口内成立；**fragile** = 全样本成立但样本外已翻负；**none** = 无水位。2026-09 重标后 20 格里只有 4 格 robust、3 格 eraOnly，其余 12 格 fragile —— **这不是标注失误，是实测结论**。所以「值得关注」这个措辞只在 robust / eraOnly 出现，fragile 一律写「已进入水位 · 证据薄弱」：历史频率与统计上站得住的优势是两件事，不能靠同一个词蒙过去。',
                ],
                [
                  '距离行动水位',
                  '按价格口径折算：偏离度从当前值走到水位，需要指数变动 e^(Δ/100) − 1（假设均线短期不动）。',
                ],
                [
                  '触发关注（即 JSON 接口的 actionable）',
                  '判定只有一条：当前偏离度是否已**跌破该指数标定的行动水位**（60 日或 200 日任一）。它与状态标签（极值区 / 偏低区 / 中性区…）是**两件不同的事**：状态标签只看当前值在该时期分布里的**相对分位**，不含统计优势；水位则是逐指数标定、有实测超额支撑的门槛。两者可以不一致 —— 科创50 在 2026-09-16 处于「中性区」（200 日偏离度 +2.71%，接近该时期中位），但 60 日偏离度 −9.08% 已跌破它 −4% 的水位，所以它会被计入触发。反过来，纳斯达克100 的 200 日口径至今没标定出水位（全样本与当前时代都为负），所以它只会由 60 日那条触发 —— 这正是「没有统计优势就不诱导操作」的落实：若改用分位判定，它就会在自己没有优势的那个口径上被算成「值得关注」。',
                ],
                [
                  '为什么逃顶天然更难',
                  '价格在均线上方偏离得再远，也不必然靠下跌来消化 —— 横盘不动、均线继续上移，同样能让偏离度回落。这是「抄底比逃顶容易」的根本原因，也是同类位置一律用上涨口径的原因。',
                ],
                [
                  '常态（不设条件）',
                  '不设任何条件、任意一天买入并持有 N 日的胜率与均值。**这是判断某个阈值胜率算不算高的唯一参照**。标普 1950 年以来无条件持有的 20 日上涨率是 61.8%、60 日是 66.7% —— 所以「≤ −10% 时胜率 62.4%」其实几乎没有超额，而「62.4%」单看却很像机会。概率表首行与热力底色的中性点都以此为准，而非 50%。',
                ],
                [
                  '历史时期切分',
                  '分段按**市场各自定义**，因为分段的意义来自该市场自身的制度变迁：美股是 1970 / 2000 / 2010（战后重建、布雷顿森林体系解体、互联网泡沫、QE 常态化）；A 股是 2010 / 2016 / 2019（四万亿与创业板开板、供给侧改革与沪深港通、科创板与注册制）；港股按「谁在定价」切 —— 1997（回归与亚洲金融危机）、2014（沪港通开通，内地资金成为边际定价者）、2018（上市制度改革：同股不同权与未盈利生物科技公司才被允许上市，恒生科技指数本身就是这次改革的产物）；日股只切两个断点 —— 1990（泡沫破裂，估值体系被重建）与 2013（安倍经济学与 QQE，央行成为最大买家）。拿「1970 年后」去套沪深300（2005 年才有数据）没有意义。当某个分段的起点早于数据起点时，它会与「全部历史」完全重合，页面会自动隐藏该分段 —— 例如恒生科技的数据起点是 2014-12-31，它的「1997 年后」与「2014 年后」都会被隐藏。',
                ],
              ].map(([k, v]) => (
                <tr key={k} className="border-b border-line/70 last:border-0">
                  <td className="w-[120px] bg-surface-2 px-4 py-3 align-top font-medium text-ink">
                    {k}
                  </td>
                  <td className="px-4 py-3 leading-relaxed text-muted">
                    <RichText text={v} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      {/* 3 */}
      <Card id="m3" className="p-0">
        <SectionHead
          label="03 关键结论"
          title="「抄底容易、逃顶难」要加上一个前提"
          hint="这不是主观判断，而是同一套数据算出来的不对称 —— 但也比通常说的更微妙。"
        />
        <div className="mt-5 grid gap-5 sm:grid-cols-3">
          {[
            {
              tone: 'steel' as const,
              tag: '必须比常态',
              title: '胜率要跟常态比，不是跟 50% 比',
              body: '指数长期是上涨的，无条件持有本来就有胜率。标普 20 日上涨率 61.8%、60 日 66.7%；A 股宽基也有 53~56%。只有明显高于这个「常态」的阈值才算真有超额。',
            },
            {
              tone: 'amber' as const,
              tag: '向上无限',
              title: '超涨后可以不跌',
              body: '价格在均线上方偏离得再远，也不必然回撤 —— 横盘不动、均线继续上移，同样能让偏离度回落。所以逃顶的超额天然更薄，这也是「同类位置」一律用上涨口径的原因。',
            },
            {
              tone: 'neutral' as const,
              tag: '分指数',
              title: '不是每个指数都适用',
              body: '2026-09 用「前后两半段都要成立」重标了一遍：创业板指两个口径都过（20 格里 4 格 robust 它占两格）、沪深300 的 200 日口径也过；而恒生指数、恒生科技、日经225 的六个格子全在样本外翻负，标普500 两个口径也是。所以水位按指数逐个标定，每格都带证据级别，标不出来的格子如实留空 —— 不硬凑，也不把「历史频率」说成「统计优势」。',
            },
          ].map((c) => (
            <div key={c.title} className="rounded-lg border border-line bg-surface-2 p-5">
              <Tag tone={c.tone}>{c.tag}</Tag>
              <h3 className="mt-3 text-[13px] font-semibold text-ink">{c.title}</h3>
              <p className="mt-2 text-[12px] leading-relaxed text-muted">
                <RichText text={c.body} />
              </p>
            </div>
          ))}
        </div>
      </Card>

      {/* 3.5 */}
      <Card id="m35" className="p-0">
        <SectionHead
          label="03.5 对照"
          title="偏离度比「最近跌了多少」多知道什么"
          hint="偏离度是过去 N 天收盘价的确定性函数，所以它和「最近跌了多少」天然高度相关。那就把两者放在一起比。"
        />
        <p className="mt-5 text-[13px] leading-relaxed text-ink-2">
          <RichText text="做法：对每个指数，取它**标定的 60 日水位**信号，再找一个**独立信号数与之尽量相等**的「近 60 日跌幅 ≤ t」信号，两者比同一个东西 —— 60 日胜率相对常态基线的超额（交易日加权）。如果两者差不多，说明「乖离率」只是「最近跌了多少」的重包装。" />
        </p>
        <div className="thin-scroll mt-4 overflow-x-auto rounded-lg border border-line">
          <table className="w-full min-w-[560px] border-collapse text-[12.5px]">
            <thead>
              <tr className="border-b border-line bg-surface-2 text-left">
                <th className="px-4 py-2.5 font-medium text-faint">指数</th>
                <th className="px-4 py-2.5 font-medium text-faint">偏离度信号（水位）</th>
                <th className="px-4 py-2.5 font-medium text-faint">等频的纯跌幅信号</th>
                <th className="px-4 py-2.5 font-medium text-faint">差值</th>
              </tr>
            </thead>
            <tbody>
              {[
                ['标普500', '≤ -7%', '+3.5pp', '134 段', '≤ -9.5%', '+0.5pp', '+3.0pp'],
                ['纳斯达克100', '≤ -10%', '-11.0pp', '84 段', '≤ -12.2%', '-8.8pp', '-2.1pp'],
                ['沪深300', '≤ -4%', '-3.9pp', '124 段', '≤ -4.7%', '-3.8pp', '-0.1pp'],
                ['中证A500', '≤ -4%', '-2.9pp', '141 段', '≤ +0.3%', '-2.7pp', '-0.2pp'],
                ['中证500', '≤ -7%', '+3.0pp', '79 段', '≤ -8.7%', '+0.8pp', '+2.2pp'],
                ['创业板指', '≤ -4%', '+4.5pp', '95 段', '≤ -7.7%', '+3.9pp', '+0.6pp'],
                ['科创50', '≤ -4%', '+6.8pp', '50 段', '≤ -5.0%', '+1.3pp', '+5.5pp'],
                ['恒生指数', '≤ -7%', '+4.7pp', '134 段', '≤ -8.7%', '+3.0pp', '+1.7pp'],
                ['恒生科技', '≤ -8%', '+3.8pp', '71 段', '≤ +1.8%', '-1.5pp', '+5.3pp'],
                ['日经225', '≤ -10%', '+3.0pp', '128 段', '≤ -12.7%', '-4.0pp', '+7.0pp'],
              ].map((r) => (
                <tr key={r[0]} className="border-b border-line/70 last:border-0">
                  <td className="px-4 py-2.5 font-medium text-ink">{r[0]}</td>
                  <td className="num px-4 py-2.5 text-muted">
                    {r[1]} → {r[2]}（{r[3]}）
                  </td>
                  <td className="num px-4 py-2.5 text-muted">
                    {r[4]} → {r[5]}
                  </td>
                  <td
                    className={`num px-4 py-2.5 font-medium ${Number.parseFloat(r[6]) > 0 ? 'text-up' : 'text-faint'}`}
                  >
                    {r[6]}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="mt-4 space-y-2 text-[12px] leading-relaxed text-muted">
          <p>
            <RichText text="结论：10 个指数里 7 个偏离度更好（平均多 +2.3pp），但**另外 3 个几乎没差别甚至更差**（纳斯达克100 −2.1pp、沪深300 −0.1pp、中证A500 −0.2pp）—— 在那些指数上，「乖离率」确实只是「最近跌了多少」的重包装。这是同一套数据算出来的，不是主观判断。" />
          </p>
          <p>
            <RichText text="⚠️ 两个读法上的限制：① 匹配方式是让两个信号的**独立信号数**尽量接近，所以对触发极频繁的指数（如中证A500 的水位在 20 年里出现 141 段），匹配出的纯跌幅阈值会松到接近「没涨」—— 那种情况下这张表只能说明「两者都没优势」，不能说明偏离度更好；② 两者高度相关，差值很小的时候不宜过度解读。" />
          </p>
          <p className="text-faint">
            数据截止 2026-09-22。重跑：<span className="num">node .smoke/contrast.mjs</span>
          </p>
        </div>
      </Card>

      {/* 4 */}
      <Card id="m4" className="p-0">
        <SectionHead label="04 数据" title="数据来源与更新机制" />
        <dl className="mt-5 grid gap-x-10 gap-y-4 text-[12.5px] sm:grid-cols-2">
          {[
            [
              '数据源',
              '6 个免费、无需密钥的公开接口，按指数逐个派发并**多源轮换**（2026-09-24 起）。A 股 5 个与港股 2 个的顺序是：腾讯行情（主源，唯一「能从 Cloudflare 边缘直连且带盘中实时价」的免费源）→ 东方财富 push2his 日线接口（同样带实时价，但会被按路径封 IP）→ 中证指数官网 / 国证指数官网（沪深300、中证A500、中证500、科创50 的编制方是中证指数公司，创业板指的编制方是国证指数 —— 权威但只有收盘后才有当天数据）→ 新浪财经（第四家独立公司，1023 根上限、同样是收盘后口径）。美股 2 个与日经225 仍走 Yahoo Finance chart API（^GSPC / ^NDX / ^N225，一直稳定）。之所以统一不到一个源，是因为各家都有盲区：Yahoo 对 A 股指数基本是「有代码无历史」、对恒生科技只有 1 根 K 线；反过来东方财富没有日经225。\n\n为什么不再单点依赖一家：东财的 kline 路径会被按路径封 IP（2026-09 实测从机房 IP 三个节点全 520），单一源一封，A 股与港股 7 个标的就集体退到兜底。现在每个源串行节流（同一源最多 1 笔在途、相邻 ≥1.2 秒、失败冷却 5 分钟）以免触发限流；取回的「最近一段」与本地全历史合并前还有一道**连续性校验**（重叠日期数值对不上就拒绝该源换下一个），防止某个源悄悄改口径把序列污染。\n\n各源数值的一致性是自动核对的：同一标的多源重叠日期的收盘价最大相对误差实测 0.0003%。2026-09-24 还用编制方官方源与公开历史记录仲裁过历史差异，修正了旧数据里的几处错误（例如恒生指数 2011-12-01 收盘应为 19002.30，旧数据记成 18002.25）。',
            ],
            [
              '走势外链',
              '每个指数的「走势 ↗」按钮在新标签页打开百度股市通对应指数的行情页，只用来查看该指数更长时间的 K 线与分时。那是站外页面，数据不参与本站任何计算 —— 本站的点位与偏离度仍然只来自上面那条多源链。注意百度有自己的一套代码，与本站用的不一定同名：恒生科技在百度是 HZ2083（不是 HSTECH）、标普500 是 SPX（不是 ^GSPC），链接里的代码是按百度口径逐个手写并核对过的。',
            ],
            [
              '覆盖标的',
              '10 个指数，四个市场。美股 2 个：标普500（^GSPC，数据自 1950 年）、纳斯达克100（^NDX，自 1985 年）；A 股 5 个：沪深300（000300）、中证A500（000510）、中证500（000905）、创业板指（399006）、科创50（000688）；港股 2 个：恒生指数（HSI，数据自 1989 年）、恒生科技（HSTECH，数据自 2014 年）；日本 1 个：日经225（N225，数据自 1965 年）。沪、深宽基（沪深300 / 中证A500 / 中证500）数据可回溯到 2005 年前后；创业板指自发布日 2010-06-01 起；科创50 自基日 2019-12-31 起（发布日 2020-07-23，2020-11 起进入统计窗口）。',
            ],
            [
              '回溯段（重要）',
              '有些指数的历史早于它自己的发布日 —— 中证A500 于 2024-09-23 才发布，但数据源按基日回溯算到了 2005 年；中证500 发布日为 2007-01-15，数据同样回溯到 2005 年。这些交易日并非真实可交易历史，页面会标注「含回溯段」并给出天数。为判断这段是否可用，我们把回溯段与真实段分别对沪深300 计算日收益相关性：中证A500 回溯段 0.9914 / 真实段 0.9886，中证500 回溯段 0.9153 / 真实段 0.9222 —— 两段没有明显断点，说明回溯路径与真实市场结构一致（中证500 相关性整体偏低是因为它是中小盘、与大盘股沪深300 本就不同步）。但它终究是事后构造的路径，严谨的结论仍应以真实段为准。恒生科技是第三个、也是最极端的一个：恒生指数公司官方 factsheet 写明 Launch Date 2020-07-27、Base Date 2014-12-31、Base Index 3000，并注明「发布日之前的全部信息均为 back-tested（假设历史表现）」。数据源正好从基日 2014-12-31 开始（收盘 3000.00，与基点完全吻合），于是 2882 根数据里前 1370 根是回溯构造段，占 48%。它的行动水位是按**含回溯段的全样本**标定的（与中证A500 的先例一致）；只用真实段（2020-07-27 之后）会得到更浅的 −6% / −18%，两套值不等价，不要混用。',
            ],
            [
              '缓存',
              '实时数据缓存 20 分钟（内存 + Cloudflare Cache API 两级），同一指数的不同页面与不同参数共用同一份计算结果。',
            ],
            [
              '离线兜底',
              '项目内置了每个指数的全量离线快照（随构建打包）。当实时接口不可达时自动回落，页面不会空白，但会标记为「离线快照」。A 股快照在交易时段刷新时，最后一根 K 线是盘中价，会随行情变动。',
            ],
            [
              '运行环境',
              'TanStack Start + Cloudflare Workers。页面服务端渲染，全部计算在 Worker 内完成，浏览器只拿到结果。',
            ],
            [
              '刷新快照',
              'npm run seed（可加指数 id 只刷新某一个，如 npm run seed nasdaq）。',
            ],
            [
              'JSON 接口',
              'GET /api/{indexId} —— 返回当前点位、两条偏离度与行动水位触发状态；GET /api/all 一次返回全部指数，适合「任意一个触发就报警」。',
            ],
          ].map(([k, v]) => (
            <div key={k}>
              <dt className="label-xs">{k}</dt>
              <dd className="mt-1.5 leading-relaxed text-ink-2">
                <RichText text={v} />
              </dd>
            </div>
          ))}
        </dl>
      </Card>

      {/* 5 */}
      <Card id="m5" className="p-0">
        <SectionHead label="05 局限" title="这个看板不能做什么" />
        <ul className="mt-5 space-y-3 text-[12.5px] leading-relaxed text-muted">
          {[
            '只统计历史频率，不做预测。历史胜率高不等于这一次也会赢，统计上的 70% 意味着 10 次里仍有 3 次是亏的。',
            '偏离度不识别基本面变化。2000 年与 2008 年的深度偏离，最终是靠长达数年的下跌与横盘才收敛，过程中「历史胜率」会持续给错信号。',
            '样本不足的阈值不可信。页面在样本少于 30 天时会直接标注，请以「独立信号」次数而非天数衡量。',
            '被广泛使用本身会削弱有效性。当所有人都用同一条均线做同样的判断时，策略会向自我实现或自我消解的方向漂移。',
          ].map((t) => (
            <li key={t} className="flex gap-2.5">
              <span className="mt-[7px] h-1 w-1 shrink-0 rounded-full bg-line-strong" />
              <span>{t}</span>
            </li>
          ))}
        </ul>
        <Divider className="my-5" />
        <p className="text-[12px] text-faint">
          本看板为研究与教学用途，所有内容不构成任何投资建议。
        </p>
      </Card>
          </div>
        </div>
      </div>
    </div>
  )
}
