/**
 * 路由冒烟检查：确认每个页面真的渲染出了它该有的内容。
 * 只依赖 dev server，不需要浏览器。
 *
 *   node .smoke/check.mjs
 *   BASE=http://localhost:4173 node .smoke/check.mjs
 */
const B = process.env.BASE ?? 'http://localhost:3000'

/** [路径, 期望出现, 期望不出现, 期望状态码] */
const checks = [
  [
    '/',
    [
      '标普500',
      '纳斯达克100',
      '沪深300',
      '中证A500',
      '中证500',
      '创业板指',
      '科创50',
      '恒生指数',
      '恒生科技',
      '日经225',
      '近一年 200 日偏离度',
      '同类位置 20 日超额',
      'A 股',
      '美股',
      '港股',
      '日本',
      '¥',
      // 日元与人民币同为 ¥，所以日元刻意用 JP¥ 消歧；港币用 HK$
      'HK$',
      'JP¥',
      // 每个指数都要有「走势 ↗」外链（桌面表格 + 移动卡片各一处 = 每行 2 个）
      'https://finance.baidu.com/index/ab-000510',
      'https://finance.baidu.com/index/us-NDX',
      'https://finance.baidu.com/index/hk-HSI',
      'https://finance.baidu.com/index/hk-HZ2083',
      'https://finance.baidu.com/index/jp-NK225',
      // 页脚的数据来源覆盖说明是从注册表推导的。这里把「源 → 市场」的对应关系钉住：
      // 它曾经沉默过时过一次（加了日经225 与港股后仍写「Yahoo Finance（美股）·
      // 东方财富（A 股）」），而这类文案没有断言就没人会发现。
      'Yahoo Finance（美股 / 日本）',
      '腾讯行情（A 股 / 港股）',
      '数据抓取于',
    ],
    ['道琼斯工业', '罗素2000'],
    200,
  ],
  [
    '/i/sp500',
    [
      '对数偏离度',
      '底纹为历史级抄底 / 过热区间',
      '概率速查',
      '时代差异',
      // 2026-09（R0）：未触发时改显示**更近**的那条水位，与总览排序同源。
      // 标普的 dev60(-7%) 比 dev200(-10%) 近，所以这里从「到 -10% 水位」
      // 变为「到 -7% 水位」。要改这条判定请改 stats.ts 的 bindingLevel()，
      // 两个页面共用同一个函数，别在这里写第三套。
      '到 -7% 水位',
      '还需跌',
      '常态（不设条件）',
      '1970 年后',
      '2000 年后',
      // 详情页头部也要有外部走势入口（新标签）
      'https://finance.baidu.com/index/us-SPX',
      'target="_blank"',
    ],
    // 美股不该出现 A 股口径的分段；教学文案已下沉方法页
    ['2016 年后', '2019 年后', '价格围绕均线的弹簧', '数据自 1948'],
    200,
  ],
  [
    '/i/nasdaq',
    // 这一条会随市场状态翻转，守的是「水位格描述的是**实际触发**的那一侧」：
    //   · 上涨触发（up60=+4）→ 「已进入（偏高）」+「60 日上涨侧口径」；
    //   · 未触发 → 回落到下跌侧最近的一条（「到 -10% 水位」+「（200 日口径未标定）」）。
    // 2026-12 之前它只看 bindingLevel（下跌侧的「还需跌 %」），上涨触发时也会去描述
    // 下跌侧水位，于是 robust 的 up60 被标成「证据薄弱」—— 那条 bug 的哨兵在这里。
    [
      '已进入（偏高）',
      '60 日上涨侧口径',
      '没有标定出可用的行动水位',
      '常态（不设条件）',
    ],
    ['到 -8% 水位', '无水位', '历史各档位均无超额'],
    200,
  ],
  [
    '/i/hs300',
    [
      'A 股',
      '¥',
      '2016 年后',
      '2019 年后',
      '常态（不设条件）',
    ],
    // A 股不该出现美股口径的分段
    ['1970 年后', '2000 年后'],
    200,
  ],
  // 中证A500 / 中证500 的数据起点早于指数发布日 → 必须标注回溯段
  ['/i/a500', ['中证A500', '含回溯段', '并非真实可交易历史', '2024'], [], 200],
  ['/i/csi500', ['中证500', '含回溯段', '2016 年后'], [], 200],
  // 创业板指发布日（2010-06-01）即数据起点 → 不标回溯段；
  // 且「2010 年后」与全部历史几乎重合，会被 activeErasFor 自动隐藏
  [
    '/i/chinext',
    ['创业板指', '¥', '2016 年后', '2019 年后'],
    ['含回溯段', '2010 年后'],
    200,
  ],
  // 统计页已收敛为「历史证据」页：概览数字 + 复归特性 + 时代矩阵 + 历史极值，
  // 阈值全表与 EraSummaryTable（与详情页重复）已删
  [
    '/stats/sp500',
    ['历史证据', '复归特性', '历史极端低点', '复归耗时中位数', '常态'],
    ['上涨算赢', '下跌算赢', '常态（不设条件）'],
    200,
  ],
  ['/stats/hs300', ['历史证据', '常态', '2016 年后', '2019 年后'], ['1970 年后'], 200],
  // 无标定水位的口径要如实说明（该文案由详情页的行动水位时期表承载）
  ['/stats/nasdaq', ['历史证据', '历史极端低点'], [], 200],
  // 科创50：数据起点 2020-01-02，晚于全部 A 股时代分段的起点，
  // 所以 since2010/2016/2019 都会被 activeErasFor 自动隐藏（只剩「全部历史」）。
  // 统计窗口起自 2020-11-02，已晚于发布日 2020-07-23 → 回溯段进不了统计，不标回溯。
  [
    '/i/star50',
    // 2026-09（R0）：它的 dev60(-4%) 已跌破、dev200(-16%) 没有，所以水位格必须
    // 显示 60 日口径且为「已进入」。改动前这里显示「到 -16% 水位」，与同屏的
    // 「值得关注」标签直接打架 —— 这正是 R0 修掉的那个矛盾，
    // 文件末尾的「水位格不自相矛盾」哨兵就是它的固化。
    // 「已进入 / 还需跌」是**状态相关**文案（取决于当天有没有触发），不放进路由断言；
    // 触发与文案的一致性由交叉断言「水位格不自相矛盾」负责（那条是状态无关的）。
    // 2026-12 科创50 的 dev60 从 −4.15 漂到 +0.05、不再触发，这条曾经就一直红。
    ['科创50', '¥', '到 -4% 水位', '常态（不设条件）'],
    ['到 -16% 水位', '含回溯段', '2010 年后', '2016 年后', '2019 年后'],
    200,
  ],
  ['/stats/star50', ['历史证据', '历史极端低点'], ['1970 年后'], 200],
  // ── 港股 / 日本（2026-09 新增）─────────────────────────────────────
  // 恒生指数：数据自 1989 年（2026-09-24 换源后快照起点前推到 1989-01-02），
  // 三个港股分段（1997/2014/2018）全都晚于数据起点，都该出现；
  // 它没有回溯段（数据起点晚于指数发布），所以不能出现「含回溯段」。
  [
    '/i/hsi',
    ['恒生指数', '港股', 'HK$', '1997 年后', '2014 年后', '2018 年后', '常态（不设条件）'],
    ['含回溯段', '1970 年后', '2016 年后', '2019 年后'],
    200,
  ],
  // 日经225：日股只有 1990/2013 两个分段，且有 1965 年以来的 15170 根样本。
  // 它也不能出现港股 / A 股 / 美股的分段。
  [
    '/i/n225',
    ['日经225', '日本', 'JP¥', 'Yahoo Finance', '1990 年后', '2013 年后', '常态（不设条件）'],
    ['含回溯段', '1970 年后', '2014 年后', '2016 年后'],
    200,
  ],
  // 恒生科技：数据源自官方基日 2014-12-31（基点 3000）开始，前 1370 根是官方标注的
  // back-tested 假设历史 —— 必须显示「含回溯段」。且数据起点 2014-12-31 晚于
  // since1997 / since2014 的起点，这两段会被 activeErasFor 自动隐藏。
  [
    '/i/hstech',
    ['恒生科技', '港股', 'HK$', '含回溯段', '2018 年后', '并非真实可交易历史'],
    ['1997 年后', '2014 年后', '1970 年后', '2016 年后'],
    200,
  ],
  ['/stats/hsi', ['历史证据', '历史极端低点', '2018 年后'], ['1970 年后', '2016 年后'], 200],
  [
    '/method',
    ['统计方法', '为什么逃顶天然更难', 'GET /api/{indexId}', '回溯段（重要）', '百度股市通', '恒生科技',
      // 2026-09 新增：证据分级与「偏离度 vs 等频纯跌幅」对照
      '证据分级（每格都标）', '偏离度比「最近跌了多少」多知道什么'],
    [],
    200,
  ],
  // 非法指数：详情页 404（不是回落到默认指数）
  ['/i/nope', ['这里没有页面'], [], 404],
]

let bad = 0

for (const [path, needles, anti, want] of checks) {
  const res = await fetch(B + path)
  const html = await res.text()
  const miss = needles.filter((n) => !html.includes(n))
  const hit = anti.filter((n) => html.includes(n))
  const sparks = (html.match(/preserveAspectRatio="none"/g) || []).length
  const rows = (html.match(/<tr /g) || []).length
  const ok = res.status === want && miss.length === 0 && hit.length === 0
  if (!ok) bad++
  const problems = []
  if (res.status !== want) problems.push(`状态码 ${res.status}≠${want}`)
  if (miss.length) problems.push(`缺失: ${miss.join(' | ')}`)
  if (hit.length) problems.push(`不应出现: ${hit.join(' | ')}`)
  console.log(
    (ok ? 'OK  ' : 'FAIL') +
      '  ' +
      path.padEnd(16) +
      ' 行 ' +
      String(rows).padStart(3) +
      '  迷你线 ' +
      String(sparks).padStart(2) +
      '  ' +
      (problems.length ? problems.join('；') : '全部命中'),
  )
}

console.log('')
// JSON 接口
const apiPaths = [
  '/api/sp500',
  '/api/nasdaq',
  '/api/hs300',
  '/api/a500',
  '/api/csi500',
  '/api/chinext',
  '/api/star50',
  '/api/hsi',
  '/api/hstech',
  '/api/n225',
  '/api/all',
  '/api/nope',
]
for (const path of apiPaths) {
  const res = await fetch(B + path)
  const json = await res.json()
  let summary
  if (path === '/api/all') {
    summary = `count=${json.count} actionable=${json.actionable}`
    if (json.count !== 10) bad++
  } else if (json.ok) {
    if (!['us', 'cn', 'hk', 'jp'].includes(json.market)) bad++
    // 回归护栏：数据来源只允许这三态，且每一态都必须在 UI 上有对应展示。
    // 若有人加了新来源（如又加一层兜底）却没同步 UI 与文档，这一条就会响。
    if (!['live', 'cached', 'snapshot'].includes(json.meta?.source)) bad++
    // 回归护栏：actionable 必须等于 flags 里那两个阈值的比较本身（状态无关的写法 ——
    // 不依赖今天涨跌，换市况也成立）。若有人把判定改回 tone / 分位口径，这里立刻响：
    // 2026-09 科创50 的浅水位曾让页面与 API 用两套判定而公开分歧，这就是那个 bug 的哨兵。
    if (json.actionable !== json.flags.some((f) => f.triggered)) bad++
    // 回归护栏：纳斯达克100 不再是「两个口径都无水位」。dev60 的 -10% 是 2026-09
    // 按「当前时代」窗口复核补上的（全样本 20 个档位全负，它曾是唯一一格都不给的指数），
    // dev200 仍为空。这一条钉住这两个值，防止有人把 dev60 那格又改回 null。
    if (path === '/api/nasdaq') {
      const lv = (k) => json.flags.find((f) => f.key === k)?.threshold
      if (lv('dev60') !== -10 || lv('dev200') !== null) bad++
    }
    // 只拼下跌侧两条用于打印对齐；上涨侧（up60/up200）也存在，但 4 个数会把这一列撑破
    const lvText = (k) => {
      const f = json.flags.find((x) => x.key === k)
      return f && f.threshold !== null ? f.threshold : 'null'
    }
    const t = `${lvText('dev60')}/${lvText('dev200')}`
    summary =
      (json.name ?? '').padEnd(6) +
      ' ' +
      json.market.padEnd(2) +
      ' ' +
      String(json.close).padStart(9) +
      '  dev60=' +
      String(json.dev60).padStart(7) +
      '  dev200=' +
      String(json.dev200).padStart(7) +
      '  水位 ' +
      t.padEnd(9) +
      ' ' +
      String(json.meta?.source ?? '?').padEnd(8) +
      ' actionable=' +
      json.actionable
  } else {
    summary = `error=${json.error}`
    if (res.status !== 404) bad++
  }
  console.log(`${res.status}  ${path.padEnd(14)} ${summary}`)
}

/**
 * 交叉断言：总览页的触发标记数必须等于 `/api/all` 里 actionable 的个数，
 * 且标记的措辞必须与证据级别相符。
 *
 * 2026-09 用户反馈：「Hero 说触发 1 个，但我看不出是哪一个」—— 原因是
 * `waterTriggered` 在总览页只被用来数了个总数，表格与移动卡片的行里都没有标记，
 * 而同行渲染的状态标签用的是分位口径（于是那行还写着「中性区 · 无极端信号」）。
 * 单看路由断言发现不了这种「两侧各自都能拿出来、但彼此没关系」的问题，
 * 所以这里把「页面标记数」与「接口判定数」钉在一起。
 *
 * 数的是 `data-water-trigger` 属性而**不是文案**：2026-09 重标后触发标记的措辞随证据
 * 级别变（robust 写「值得关注」、fragile 写「已进入水位 · 证据薄弱」），
 * 数文案的哨兵会因为改措辞而误报。
 *
 * 乘 2 是因为桌面表格与移动卡片在 SSR 里都会渲染（用 CSS 切换显隐）。
 */
{
  const allJson = await (await fetch(`${B}/api/all`)).json()
  const expect = allJson.indices.filter((s) => s.actionable).length
  const html = await (await fetch(`${B}/`)).text()
  const grades = [...html.matchAll(/data-water-trigger="([^"]*)"/g)].map((m) => m[1])

  const problems = []
  if (grades.length !== expect * 2) {
    problems.push(`总览页触发标记 ${grades.length} 处，接口 actionable ${expect} 个（应互为 2 倍）`)
  }
  const illegal = grades.filter((g) => !['robust', 'eraOnly', 'fragile'].includes(g))
  if (illegal.length) problems.push(`出现了非法级别：${[...new Set(illegal)].join(',')}`)
  if (grades.includes('fragile') && !html.includes('证据薄弱')) {
    problems.push('有 fragile 级别的触发，却没出现「证据薄弱」字样')
  }
  if (grades.includes('robust') && !html.includes('值得关注')) {
    problems.push('有 robust 级别的触发，却没出现「值得关注」字样')
  }
  // 只在「本次触发的全是 fragile」时才可断言：此时不得出现暗示行动的措辞
  if (grades.length > 0 && grades.every((g) => g === 'fragile') && html.includes('值得关注')) {
    problems.push('本次触发的全是 fragile 级别，却出现了「值得关注」字样 —— 措辞越界')
  }

  const ok = problems.length === 0
  if (!ok) bad++
  console.log(
    (ok ? 'OK  ' : 'FAIL') +
      '  ' +
      '触发标记一致性'.padEnd(14) +
      (ok
        ? ` 触发标记 ${grades.length} 处（${[...new Set(grades)].join('/') || '无'}），接口 actionable ${expect} 个`
        : ' ' + problems.join('；')),
  )
}

/**
 * 交叉断言（排序）：总览页的行顺序必须等于「同温度分组内按「离水位的距离」升序」。
 *
 * 这里是**独立第二实现**：从 `/api/all` 的 dev60/dev200 与 each flag 的 threshold
 * 自己算一遍价格距离（e = e^(Δ/100) − 1），不引用页面任何代码。
 *
 * 为什么值得钉：2026-09 排序只认 `to200`，于是**已触发**的指数被按 dev200 的距离
 * 排到了第 2 / 3 / 8 位（科创50 距 dev200 尚有 18.3%），而它们在页面上看不出异常 ——
 * 单看渲染断言也发现不了。
 *
 * 温度分组用页面上五条状态标题识别（顺序即 cold→hot），**不依赖 class 名** ——
 * 改版式不该让断言失效；指数名取行内最早出现的那个。
 */
const TONE_TITLES = [
  '极值区 · 历史级位置',
  '偏低区 · 可分批',
  '中性区 · 无极端信号',
  '偏热区 · 不宜追高',
  '极值区 · 过热警戒',
]
const INDEX_NAMES = [
  '标普500',
  '纳斯达克100',
  '沪深300',
  '中证A500',
  '中证500',
  '创业板指',
  '科创50',
  '恒生指数',
  '恒生科技',
  '日经225',
]
{
  const allJson = await (await fetch(`${B}/api/all`)).json()
  const html = await (await fetch(`${B}/`)).text()

  // 桌面表格的每一行：<tr class="group …">
  const pageRows = html
    .split('<tr class="group')
    .slice(1)
    .map((chunk) => {
      const name = INDEX_NAMES.map((n) => [chunk.indexOf(n), n])
        .filter(([at]) => at >= 0)
        .sort((a, b) => a[0] - b[0])[0]?.[1]
      return { name, tone: TONE_TITLES.findIndex((t) => chunk.includes(t)) }
    })
    .filter((r) => r.name && r.tone >= 0)

  const priceMove = (cur, level) => Math.abs((Math.exp((level - cur) / 100) - 1) * 100)
  const distance = (s) => {
    if (s.actionable) return 0
    const gaps = s.flags
      .filter((f) => f.threshold !== null)
      .map((f) => priceMove(f.key === 'dev60' ? s.dev60 : s.dev200, f.threshold))
    return gaps.length ? Math.min(...gaps) : Number.POSITIVE_INFINITY
  }
  const byName = new Map(allJson.indices.map((s) => [s.name, s]))

  const problems = []
  if (pageRows.length !== 10) problems.push(`只提取到 ${pageRows.length} 行`)

  const groups = new Map()
  for (const r of pageRows) {
    if (!groups.has(r.tone)) groups.set(r.tone, [])
    groups.get(r.tone).push(r.name)
  }
  const toneOrder = [...groups.keys()]
  if (!toneOrder.every((t, i) => i === 0 || toneOrder[i - 1] <= t))
    problems.push(`温度分组未按 cold→hot 排：${toneOrder.join('>')}`)

  for (const [, names] of [...groups].sort((a, b) => a[0] - b[0])) {
    const ds = names.map((n) => distance(byName.get(n)))
    if (!ds.every((v, i) => i === 0 || ds[i - 1] <= v)) {
      problems.push(
        '组内未按距离升序：' +
          names.map((n, i) => `${n}=${Number.isFinite(ds[i]) ? ds[i].toFixed(1) + '%' : '∞'}`).join(' '),
      )
    }
  }

  const ok = problems.length === 0
  if (!ok) bad++
  console.log(
    (ok ? 'OK  ' : 'FAIL') +
      '  ' +
      '排序 = 离水位距离'.padEnd(14) +
      (ok
        ? ` ${pageRows.length} 行、${groups.size} 个温度分组均为「已触发 → 距离升序」`
        : ' ' + problems.join('；')),
  )
}

/**
 * 交叉断言（水位格）：详情页的「行动水位」格不得与「值得关注」自相矛盾。
 *
 * 2026-09 的真实形状：科创50 已跌破 60 日水位（值得关注），但水位格只认 200 日口径，
 * 于是同一屏里既写着「值得关注」又写着「到 -16% 水位还需跌 17%」。判定「该看哪条水位」
 * 的规则现在唯一收在 stats.ts 的 bindingLevel()，这条断言把它钉住 ——
 * 谁再写第二套判定，这里就会响。
 *
 * 判据只用页面上两个文案串，不依赖 class 名与具体数值，所以与当天涨跌无关：
 *   触发（actionable）→ 必须出现「已进入」，且**不得**出现「还需跌」
 *   未触发            → 不得出现「已进入」
 * （两个串目前只在 SummaryStrip 的水位格里渲染；若哪天别处也用了同样的词，
 *   需要把判据改成更精确的定位。）
 */
{
  const allJson = await (await fetch(`${B}/api/all`)).json()
  const problems = []
  for (const s of allJson.indices) {
    const html = await (await fetch(`${B}/i/${s.indexId}`)).text()
    const entered = html.includes('已进入')
    const drop = html.includes('还需跌')
    if (s.actionable && !entered) problems.push(`${s.name} 已触发却不显示「已进入」`)
    if (s.actionable && drop) problems.push(`${s.name} 已触发却仍显示「还需跌」`)
    if (!s.actionable && entered) problems.push(`${s.name} 未触发却显示「已进入」`)
  }
  const ok = problems.length === 0
  if (!ok) bad++
  const hit = allJson.indices.filter((s) => s.actionable).length
  console.log(
    (ok ? 'OK  ' : 'FAIL') +
      '  ' +
      '水位格不自相矛盾'.padEnd(14) +
      (ok
        ? ` ${allJson.indices.length} 个指数的水位格与「值得关注」一致（当前触发 ${hit} 个）`
        : ' ' + problems.join('；')),
  )
}

/**
 * 交叉断言（binding）：`/api/all` 的 `binding` 字段必须与 `flags` 一致。
 *
 * 这个字段是给 Windows 浮窗用的 —— 客户端据此决定每行写「3 月均价」还是「1 年均价」，
 * **不允许客户端自己再选一遍**。它必须与页面水位格同源（stats.ts 的 actionBinding）。
 *
 * 判据只比「哪一侧」，不比具体数值，所以与当天涨跌无关：
 *   有任一 flag 触发 → binding 必须指向一个**已触发**的口径；
 *   都没触发         → binding 必须指向离阈值**最近**的口径（并列时任一侧都算对）。
 */
{
  const allJson = await (await fetch(`${B}/api/all`)).json()
  const problems = []
  const sideOf = (k) => (k === 'dev60' || k === 'up60' ? 'dev60' : 'dev200')
  for (const s of allJson.indices) {
    if (!Array.isArray(s.flags)) {
      problems.push(`${s.name} 缺 flags`)
      continue
    }
    const cands = s.flags.filter((f) => f.threshold !== null && f.threshold !== undefined)
    if (cands.length === 0) {
      if (s.binding !== null && s.binding !== undefined) problems.push(`${s.name} 无任何水位却给了 binding=${s.binding}`)
      continue
    }
    const hit = cands.filter((f) => f.triggered)
    const okSides = new Set()
    if (hit.length > 0) {
      for (const f of hit) okSides.add(sideOf(f.key))
    } else {
      const gaps = cands.map((f) => Math.abs(f.value - f.threshold))
      const minGap = Math.min.apply(null, gaps)
      for (const f of cands) if (Math.abs(f.value - f.threshold) === minGap) okSides.add(sideOf(f.key))
    }
    if (!okSides.has(s.binding)) {
      problems.push(`${s.name} binding=${s.binding} 但按 flags 应为 ${Array.from(okSides).join(' 或 ')}`)
    }
  }
  const ok = problems.length === 0
  if (!ok) bad++
  console.log(
    (ok ? 'OK  ' : 'FAIL') +
      ' ' +
      'binding 与 flags 同源'.padEnd(14) +
      (ok ? ` ${allJson.indices.length} 个指数的 binding 都能由 flags 推出` : ' ' + problems.join('；')),
  )
}

/**
 * 交叉断言（时区口径）：页面上的抓取时刻必须是**北京时间**（= 页面自己载荷里的 fetchedAt + 8h）。
 *
 * 为什么值得钉：`fmtDateTime` 曾用「运行时本地时区」取小时 —— Worker 上是 UTC，
 * 页面显示「2026-09-23 02:00」而真实抓取是北京时间 10:00，整整差 8 小时且无从察觉；
 * 客户端重渲染时又会用浏览器时区，与 SSR 的值不一致。这里**独立复算**
 * （fetchedAt + 8h 的 YYYY-MM-DD HH:mm）并要求页面包含它，规则变了就会响。
 *
 * 口径注意：比的是页面**自己载荷**里的 fetchedAt（从内嵌 loader JSON 里抠），
 * 不能拿 `/api/*` 现算的时刻比 —— 页面载荷有 20 分钟缓存，比现算的旧 20 分钟是
 * 设计内的（2026-09-24 实测：页面 12:36 vs API 12:58，第一版断言因此误报）。
 * 只看 live/cached 两种状态：snapshot 不渲染时刻（那是「本次读快照的时间」）。
 */
{
  const problems = []
  let checked = 0
  for (const id of ['sp500', 'nasdaq', 'hs300', 'a500', 'csi500', 'chinext', 'star50', 'hsi', 'hstech', 'n225']) {
    const html = await (await fetch(`${B}/i/${id}`)).text()
    const decoded = html.replace(/&amp;/g, '&').replace(/&quot;/g, '"')
    // 内嵌 loader 是 **key 不带引号**的 JS 字面量（`{source:"live",…,fetchedAt:"…"}`），
    // 另一处是转义引号形态（\"source\":\"live\"）—— 两种都要认，不能只当标准 JSON 抳。
    const srcM = decoded.match(/source\\?"?\s*:\s*\\?"(live|cached|snapshot)/)
    const atM = decoded.match(/fetchedAt\\?"?\s*:\s*\\?"([^"\\]+)/)
    if (!srcM || !atM) {
      problems.push(`${id} 内嵌 JSON 里抠不到 meta.source/fetchedAt`)
      continue
    }
    if (srcM[1] === 'snapshot') continue
    checked++
    const iso = new Date(Date.parse(atM[1]) + 8 * 3600 * 1000).toISOString()
    const expected = `${iso.slice(0, 10)} ${iso.slice(11, 16)}`
    if (!decoded.includes(expected)) {
      problems.push(`${id} 页面缺北京时间的抓取时刻 ${expected}（载荷 fetchedAt ${atM[1]}）`)
    }
  }
  const ok = problems.length === 0
  if (!ok) bad++
  const home = await (await fetch(`${B}/`)).text()
  const homeOk = home.includes('数据抓取于') && home.includes('北京时间')
  if (!homeOk) bad++
  console.log(
    (ok ? 'OK  ' : 'FAIL') +
      '  ' +
      '时区口径对拍'.padEnd(14) +
      (ok ? ` ${checked} 个详情页的抓取时刻都是北京时间（载荷 fetchedAt+8h）` : ' ' + problems.join('；')),
  )
  console.log(
    (homeOk ? 'OK  ' : 'FAIL') +
      '  ' +
      '总览新鲜度行'.padEnd(14) +
      (homeOk ? ' Hero 显示「数据抓取于 …（北京时间）」' : ' 缺失「数据抓取于 …（北京时间）」'),
  )
}

/**
 * 交叉断言（来源标签）：详情页展示的数据源标签必须等于 `/api/<id>` 的 `meta.provider`。
 *
 * 为什么不用固定字符串：2026-09-24 数据源改多源轮换后，页面上显示的是**这次实际用的**
 * 源（腾讯行情 / 中证指数官网 / 东方财富 …），写死哪家名字的断言会随源切换乱响。
 * 真正要钉的是「页面必须如实展示来源」这个诚实性要求 —— 所以拿 API 返回的标签去对拍。
 */
{
  const allJson = await (await fetch(`${B}/api/all`)).json()
  const problems = []
  for (const s of allJson.indices) {
    const html = await (await fetch(`${B}/i/${s.indexId}`)).text()
    if (!s.meta?.provider) {
      problems.push(`${s.name} 的 API 响应缺 meta.provider`)
      continue
    }
    // 页面是 SSR HTML，中文可能被 React 转义成实体；先还原再比
    const decoded = html.replace(/&amp;/g, '&')
    if (!decoded.includes(s.meta.provider)) {
      problems.push(`${s.name} 页面没显示来源标签「${s.meta.provider}」`)
    }
  }
  const ok = problems.length === 0
  if (!ok) bad++
  console.log(
    (ok ? 'OK  ' : 'FAIL') +
      '  ' +
      '来源标签对拍'.padEnd(14) +
      (ok ? ` ${allJson.indices.length} 个详情页都如实展示了 meta.provider` : ' ' + problems.join('；')),
  )
}

/**
 * 交叉断言（同类位置着色）：颜色必须等于「幅度 ≥ 3pp 且区间不含 0」这条规则本身。
 *
 * 为什么值得钉：这个数字的着色曾经只看点估计，而小样本指数（科创50 只有 59 个交易日）
 * 的当前值挪动 ±0.2% 就能让点估计在 −0.0pp 与 +6.0pp 之间跳，正好横跨 3pp 分界 ——
 * 颜色完全由噪声决定。规则现在收在 `lib/format.ts` 的 `excessToneOf()`，页面把
 * （点估计, 区间, 色档）三个值以 data-* 属性渲染出来，这里**独立复算规则**并比对。
 *
 * 状态无关：不依赖当天涨跌，只断言「页面渲出来的三者彼此自洽」。
 * 按标签逐个匹配、属性名各自提取，不依赖属性顺序（React 不保证）。
 */
{
  const html = await (await fetch(`${B}/`)).text()
  const expectTone = (excess, ci) => {
    if (excess === null || !Number.isFinite(excess)) return 'neutral'
    if (!ci || !Number.isFinite(ci[0]) || !Number.isFinite(ci[1])) return 'neutral'
    if (Math.abs(excess) < 3) return 'neutral'
    if (ci[0] > 0) return 'up'
    if (ci[1] < 0) return 'down'
    return 'neutral'
  }
  const problems = []
  let seen = 0
  for (const tag of html.matchAll(/<[^>]*data-excess-tone="[^"]*"[^>]*>/g)) {
    const t = tag[0]
    const exRaw = /data-excess="([^"]*)"/.exec(t)?.[1]
    const ciRaw = /data-excess-ci="([^"]*)"/.exec(t)?.[1]
    const tone = /data-excess-tone="([^"]*)"/.exec(t)?.[1]
    if (exRaw === undefined || ciRaw === undefined) {
      problems.push('某个元素只带 data-excess-tone、缺少另两个属性')
      continue
    }
    seen += 1
    const ex = exRaw === 'none' ? null : Number(exRaw)
    const ci = ciRaw === 'none' ? null : ciRaw.split(' ').map(Number)
    const want = expectTone(ex, ci)
    if (tone !== want) {
      problems.push(`超额 ${exRaw} / 区间 ${ciRaw} → 页面给了 ${tone}，规则应为 ${want}`)
    }
  }
  if (seen === 0) problems.push('总览页没找到任何 data-excess 属性 —— 哨兵已失效，检查渲染')
  const ok = problems.length === 0
  if (!ok) bad++
  console.log(
    (ok ? 'OK  ' : 'FAIL') +
      '  ' +
      '同类位置着色'.padEnd(14) +
      (ok
        ? ` ${seen} 处渲染（桌面 + 移动）的色档均等于「|超额|≥3pp 且区间不含 0」`
        : ' ' + problems.join('；')),
  )
}

/**
 * 交叉断言（渲染残留）：页面 HTML 里不应出现 markdown 的 `**` 标记。
 *
 * 这个 bug 光看代码看不出来：方法页的表格与卡片文案是纯字符串，作者在里面写了
 * `**加粗**`，页面上就显示成字面的星号 —— 2026-09 截图才发现，12 处全是裸星号。
 * 而 `Metric` 的 `hint`（string）与 `ThresholdTable` 的模板字符串同样收不了 JSX，
 * 只能写纯文本。这条哨兵把所有路由扫一遍，谁再写进去就会响。
 *
 * 白名单：代码示例里合法出现的 `**`（目前一处也没有）需要在这里显式列出。
 */
{
  const pages = [
    '/',
    '/method',
    '/i/sp500',
    '/i/nasdaq',
    '/i/star50',
    '/stats/sp500',
    '/stats/nasdaq',
  ]
  const problems = []
  for (const p of pages) {
    const html = await (await fetch(`${B}${p}`)).text()
    // 防空转：取不到内容时不能静默算「0 处」通过
    if (html.length < 1000) {
      problems.push(`${p} 只拿到 ${html.length} 字节，无法判定`)
      continue
    }
    const n = (html.match(/\*\*/g) || []).length
    if (n > 0) problems.push(`${p} 有 ${n} 处字面 **`)
  }
  const ok = problems.length === 0
  if (!ok) bad++
  console.log(
    (ok ? 'OK  ' : 'FAIL') +
      '  ' +
      '无 markdown 残留'.padEnd(14) +
      (ok ? ` ${pages.length} 个路由均无字面 ** 标记` : ' ' + problems.join('；')),
  )
}

console.log(bad === 0 ? '\n全部通过 ✓' : `\n有 ${bad} 项未通过 ✗`)
process.exit(bad === 0 ? 0 : 1)
