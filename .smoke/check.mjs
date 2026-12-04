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
      // 收件箱：一句话状态 + 只看水位 + 新鲜度
      '触到标定水位',
      '只看水位，不看分位',
      '最新一次抓取',
      '北京时间',
    ],
    ['道琼斯工业', '罗素2000'],
    200,
  ],
  [
    '/i/sp500',
    [
      '对数偏离度',
      '极端区间',
      // 不写死「到 -7% 水位 / 还需跌」：binding 现在按 stats.ts 的 actionBinding()
      // 在四条水位里取最近的那条，涨跌两侧都可能（标普500 曾因上涨侧 +16% 更近
      // 而改成「到 +16% 水位 / 还需涨」）。方向正确性由下面「水位格不自相矛盾」
      // 与「证据入口口径」两条交叉断言守，路由断言只守结构。
      '% 水位',
      '还需',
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
    // 只断言**与方向无关**的部分：dev200 没有水位这件事，以及页面的基本结构。
    // 「已进入（偏高）」/「到 -10% 水位」这类文案会随市场状态翻转，而且 preview 里
    // 美股常因 Yahoo 403 退化到快照（数值与线上不同）—— 渲染断言守不住它。
    // 方向相关的判定由 `.smoke/check-grades.mjs` 守。
    ['无下跌侧水位'],
    ['到 -8% 水位', '历史各档位均无超额'],
    200,
  ],
  [
    '/i/hs300',
    ['A 股', '¥', '2016 年后', '2019 年后'],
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
  // 统计页 = 历史证据页：verdict + 复归 + 分段 + 阈值表 + 时代表 + 历史极值
  [
    '/stats/sp500',
    ['历史证据', '深跌后多快回均线', '历史极端低点', '复归耗时中位数', '常态'],
    ['上涨算赢', '下跌算赢', '常态（不设条件）'],
    200,
  ],
  ['/stats/hs300', ['历史证据', '常态', '2016 年后', '2019 年后'], ['1970 年后'], 200],
  // 无标定水位的口径要如实说明
  ['/stats/nasdaq', ['历史证据', '历史极端低点'], [], 200],
  // 科创50：绑定的是 dev60(-4%)，不应再去描述没有触发的 dev200(-16%)。
  [
    '/i/star50',
    ['科创50', '¥', '到 -4% 水位'],
    ['到 -16% 水位', '含回溯段', '2010 年后', '2016 年后', '2019 年后'],
    200,
  ],
  ['/stats/star50', ['历史证据', '历史极端低点'], ['1970 年后'], 200],
  // ── 港股 / 日本（2026-09 新增）─────────────────────────────────────
  [
    '/i/hsi',
    ['恒生指数', '港股', 'HK$', '1997 年后', '2014 年后', '2018 年后'],
    ['含回溯段', '1970 年后', '2016 年后', '2019 年后'],
    200,
  ],
  [
    '/i/n225',
    ['日经225', '日本', 'JP¥', '1990 年后', '2013 年后'],
    ['含回溯段', '1970 年后', '2014 年后', '2016 年后'],
    200,
  ],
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
      '证据分级（每格都标）', '偏离度比「最近跌了多少」多知道什么',
      // 数据源覆盖从注册表推导；页脚与 /method 共用同一份
      'Yahoo Finance（美股 / 日本）', '腾讯行情（A 股 / 港股）'],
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
 * 交叉断言：收件箱里的触发行数必须等于 `/api/all` 里 actionable 的个数，
 * 且标记的措辞必须与证据级别相符。
 *
 * 2026-09 用户反馈：「Hero 说触发 1 个，但我看不出是哪一个」—— 原因是
 * `waterTriggered` 在总览页只被用来数了个总数，表格与移动卡片的行里都没有标记，
 * 而同行渲染的状态标签用的是分位口径。单看路由断言发现不了这种「两侧各自都能
 * 拿出来、但彼此没关系」的问题，所以这里把「页面行数」与「接口判定数」钉在一起。
 *
 * 数的是 `data-water-trigger` / `data-trigger-row` 属性而**不是文案**：重标后
 * 标记的措辞随证据级别变（robust 写「值得关注」、fragile 写「证据薄弱」），
 * 数文案的哨兵会因为改措辞而误报。
 *
 * 2026-12 改版后收件箱只有一份（不再同时渲染桌面表格与移动卡片），所以是 1 倍。
 */
{
  const allJson = await (await fetch(`${B}/api/all`)).json()
  const expect = allJson.indices.filter((s) => s.actionable).length
  const html = await (await fetch(`${B}/`)).text()
  const grades = [...html.matchAll(/data-water-trigger="([^"]*)"/g)].map((m) => m[1])
  const triggerRows = (html.match(/data-trigger-row/g) || []).length

  const problems = []
  if (grades.length !== expect) {
    problems.push(`收件箱触发标记 ${grades.length} 处，接口 actionable ${expect} 个`)
  }
  if (triggerRows !== expect) {
    problems.push(`收件箱触发行 ${triggerRows} 处，接口 actionable ${expect} 个`)
  }
  const illegal = grades.filter((g) => !['robust', 'eraOnly', 'fragile'].includes(g))
  if (illegal.length) problems.push(`出现了非法级别：${[...new Set(illegal)].join(',')}`)
  if (grades.includes('fragile') && !html.includes('证据薄弱')) {
    problems.push('有 fragile 级别的触发，却没出现「证据薄弱」字样')
  }
  if (grades.some((g) => g === 'robust' || g === 'eraOnly') && !html.includes('值得关注')) {
    problems.push('有 robust / eraOnly 级别的触发，却没出现「值得关注」字样')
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
        ? ` 触发行 ${triggerRows} 处（${[...new Set(grades)].join('/') || '无'}），接口 actionable ${expect} 个`
        : ' ' + problems.join('；')),
  )
}

/**
 * 交叉断言（收件箱排序）：已触发的按证据级别分组、同组内按偏离深度降序；
 * 「还没进入」按离水位距离升序，且**全量**与从 `/api/all` 独立算出的序列一致
 * （2026-12 起首页列全量，左栏只做导航；旧版只比前 3 个）。
 *
 * 这里不依赖 class 名与温度文案：改版式不该让断言失效。
 * 判据只看 data-trigger-* / data-near-* 属性。距离用**价格口径**
 * （`exp(threshold − value) − 1`，即「还需跌多少 %」），与详情页逐字一致；
 * 阈值取 `flags` 里的 dev60 / dev200 两档。
 */
{
  const allJson = await (await fetch(`${B}/api/all`)).json()
  const html = await (await fetch(`${B}/`)).text()
  const actionable = allJson.indices.filter((s) => s.actionable).length

  const trigger = html
    .split('data-trigger-row')
    .slice(1)
    .map((chunk) => {
      const head = chunk.slice(0, 800)
      return {
        name: /data-trigger-name="([^"]*)"/.exec(head)?.[1] ?? '',
        grade: /data-trigger-grade="([^"]*)"/.exec(head)?.[1] ?? '',
        key: /data-trigger-key="([^"]*)"/.exec(head)?.[1] ?? '',
        side: /data-trigger-side="([^"]*)"/.exec(head)?.[1] ?? '',
        dev: Number(/data-trigger-dev="([^"]*)"/.exec(head)?.[1]),
      }
    })
    .filter((r) => r.grade)

  const rank = (g) => (g === 'robust' || g === 'eraOnly' ? 0 : g === 'fragile' ? 1 : 2)
  // 深度 = 远离常态的绝对值：下跌侧越负越深，上涨侧越正越深（翻号后用升序比）
  const depth = (r) => (r.side === 'up' ? -r.dev : r.dev)
  const problems = []
  if (trigger.length !== actionable) {
    problems.push(`触发行 ${trigger.length} 条，接口 actionable ${actionable} 个`)
  }
  for (let i = 1; i < trigger.length; i++) {
    if (rank(trigger[i].grade) < rank(trigger[i - 1].grade)) {
      problems.push(`触发行未按证据级别排序：${trigger[i - 1].grade} → ${trigger[i].grade}`)
      break
    }
    if (rank(trigger[i].grade) === rank(trigger[i - 1].grade) && depth(trigger[i]) < depth(trigger[i - 1])) {
      problems.push(
        `同一证据级别内未按深度排序：${trigger[i - 1].key}=${trigger[i - 1].dev}（${trigger[i - 1].side}）→ ${trigger[i].key}=${trigger[i].dev}（${trigger[i].side}）`,
      )
      break
    }
  }
  // 行上的键与值必须是 /api/all 里真实触发的那一条（防止页面自己又选一套）
  const byName = new Map(allJson.indices.map((s) => [s.name, s]))
  for (const t of trigger) {
    const s = byName.get(t.name)
    if (!s) {
      problems.push(`页面上的「${t.name}」不在 /api/all 里`)
      continue
    }
    const flag = s.flags?.find((f) => f.key === t.key)
    if (!flag) {
      problems.push(`${t.name} 的 ${t.key} 不在 /api/all 的 flags 里`)
      continue
    }
    if (!flag.triggered) problems.push(`${t.name} 的 ${t.key} 在接口里并未触发`)
    if (!Number.isFinite(t.dev) || Math.abs(flag.value - t.dev) > 0.02) {
      problems.push(`${t.name} 页面写 dev=${t.dev}，接口是 ${flag.value}`)
    }
    if ((t.side === 'up') !== String(t.key).startsWith('up')) {
      problems.push(`${t.name} 的 ${t.key} 方向标成了 ${t.side}`)
    }
  }

  const near = html
    .split('data-near-row')
    .slice(1)
    .map((chunk) => {
      const head = chunk.slice(0, 800)
      return {
        name: /data-near-name="([^"]*)"/.exec(head)?.[1] ?? '',
        dir: /data-near-dir="([^"]*)"/.exec(head)?.[1] ?? '',
        gap: Number(/data-near-gap="([^"]*)"/.exec(head)?.[1]),
      }
    })
    .filter((r) => r.name)

  if (!near.every((r, i) => i === 0 || near[i - 1].gap <= r.gap)) {
    problems.push(`最近列表未按距离升序：${near.map((r) => `${r.name}=${r.gap}`).join(' ')}`)
  }

  // 距离用**价格口径**：从阈值的偏离度反解出「还需涨跌多少 %」，
  // 与详情页同一个定义（exp(Δdev) − 1）。四条水位（下跌侧 + 上涨侧）一起比 ——
  // 这是 `actionBinding()` 的规则，页面与浮窗共用同一份。
  // 不是抄页面里的数：期望值只依赖 /api/all 的 flags。
  const gapOf = (s) => {
    const gaps = (s.flags ?? [])
      .filter((f) => f.threshold !== null && f.threshold !== undefined)
      .map((f) => Math.abs((Math.exp((f.threshold - f.value) / 100) - 1) * 100))
    return gaps.length ? Math.min(...gaps) : Number.POSITIVE_INFINITY
  }
  const expected = allJson.indices
    .filter((s) => !s.actionable)
    .map((s) => ({ name: s.name, gap: gapOf(s) }))
    .filter((r) => Number.isFinite(r.gap))
    .sort((a, b) => a.gap - b.gap)
  // 全量对比，不是前 3 个：首页那一组列的是所有未触发指数，
  // 漏一行 / 多一行都是「左栏与中间分工」这条契约的破坏。
  const shown = near.map((r) => r.name)
  if (expected.map((r) => r.name).join('|') !== shown.join('|')) {
    problems.push(
      `还没进入应列全 [${expected.map((r) => r.name).join('、')}]，页面显示 [${shown.join('、')}]`,
    )
  }
  // 数字也要对：页面显示的价格距离必须等于由 flags 反解出的值（容差 0.06，
  // 因为页面按 toFixed(1) 渲染、API 的偏离度保留两位）。
  const nearFlagOf = (s) => {
    const cands = (s.flags ?? []).filter((f) => f.threshold !== null && f.threshold !== undefined)
    return cands.reduce(
      (best, f) => {
        const gap = Math.abs((Math.exp((f.threshold - f.value) / 100) - 1) * 100)
        return gap < best.gap ? { gap, key: f.key } : best
      },
      { gap: Number.POSITIVE_INFINITY, key: '' },
    )
  }
  for (const row of near) {
    const s = allJson.indices.find((x) => x.name === row.name)
    if (!s) continue
    const want = nearFlagOf(s)
    if (!Number.isFinite(row.gap) || Math.abs(row.gap - want.gap) > 0.06) {
      problems.push(`${row.name} 显示还需涨跌 ${row.gap}%，按 flags 应为 ${want.gap.toFixed(2)}%`)
    }
    const wantDir = String(want.key).startsWith('up') ? 'up' : 'down'
    if (row.dir !== wantDir) {
      problems.push(`${row.name} 的方向标成 ${row.dir}，按最近的 ${want.key} 应为 ${wantDir}`)
    }
  }

  const ok = problems.length === 0
  if (!ok) bad++
  console.log(
    (ok ? 'OK  ' : 'FAIL') +
      '  ' +
      '收件箱排序'.padEnd(14) +
      (ok
        ? ` ${trigger.length} 条触发（级别 → 深度）、${near.length} 条最近（距离升序）`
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
 * （两个串目前只在详情页的水位格里渲染；若哪天别处也用了同样的词，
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
 *                       最近 = 价格口径（`exp(threshold − value) − 1`），与页面显示的那个
 *                       「还需涨跌 x%」同一把尺子；pp 不保序（2026-12 修）。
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
      const gaps = cands.map((f) => Math.abs((Math.exp((f.threshold - f.value) / 100) - 1) * 100))
      const minGap = Math.min.apply(null, gaps)
      for (const f of cands) {
        const g = Math.abs((Math.exp((f.threshold - f.value) / 100) - 1) * 100)
        if (g === minGap) okSides.add(sideOf(f.key))
      }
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
    // 页面里现在有两份内嵌载荷：左栏的 overview（10 行）与详情 dashboard。
    // 先锚定详情 meta（indexId 只在 DataMeta 里出现），否则会抓到 overview 第一行的
    // fetchedAt，得到一个不属于这页的时刻（2026-12 改版后踩过）。
    const anchor = decoded.indexOf(`indexId:"${id}"`)
    const seg = anchor >= 0 ? decoded.slice(anchor, anchor + 700) : ''
    // 内嵌 loader 是 **key 不带引号**的 JS 字面量（`{source:"live",…,fetchedAt:"…"}`），
    // 另一处是转义引号形态（\"source\":\"live\"）—— 两种都要认，不能只当标准 JSON 抳。
    const srcM =
      seg.match(/source\\?"?\s*:\s*\\?"(live|cached|snapshot)/) ??
      decoded.match(/source\\?"?\s*:\s*\\?"(live|cached|snapshot)/)
    const atM =
      seg.match(/fetchedAt\\?"?\s*:\s*\\?"([^"\\]+)/) ??
      decoded.match(/fetchedAt\\?"?\s*:\s*\\?"([^"\\]+)/)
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
  const homeOk = home.includes('最新一次抓取') && home.includes('北京时间')
  if (!homeOk) bad++
  // 日期区间：不同市场的末日不是同一天（美股比 A 股晚一个交易日），
  // 顶栏必须给区间，不能拿 max 冒充全部分。期望值从 /api/all 独立推出。
  const allDates = [...new Set((await (await fetch(`${B}/api/all`)).json()).indices.map((s) => s.date))].sort()
  const md = (d) => `${String(d).slice(4, 6)}-${String(d).slice(6, 8)}`
  const wantRange =
    allDates.length > 1 ? `${md(allDates[0])} ~ ${md(allDates[allDates.length - 1])}` : md(allDates[0])
  const rangeOk = home.includes(wantRange)
  if (!rangeOk) bad++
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
      (homeOk ? ' Hero 显示「数据区间 · 最新一次抓取（北京时间）」' : ' 缺失「最新一次抓取 …（北京时间）」'),
  )
  console.log(
    (rangeOk ? 'OK  ' : 'FAIL') +
      '  ' +
      '数据日期区间'.padEnd(14) +
      (rangeOk
        ? ` 顶栏显示 ${wantRange}（${allDates.length} 个不同末日）`
        : ` 顶栏没出现 ${wantRange}，而 /api/all 的末日是 ${allDates.join('、')}`),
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
 * 2026-12 改版后这个数字从总览表格移到了详情页（总览只回答「今天有没有事」），
 * 所以逐个详情页扫，覆盖更全。状态无关：不依赖当天涨跌，只断言三者自洽。
 */
{
  const allJson = await (await fetch(`${B}/api/all`)).json()
  const pages = await Promise.all(
    allJson.indices.map(async (s) => ({ name: s.name, html: await (await fetch(`${B}/i/${s.indexId}`)).text() })),
  )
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
  for (const page of pages) {
    const found = [...page.html.matchAll(/<[^>]*data-excess-tone="[^"]*"[^>]*>/g)]
    if (found.length === 0) problems.push(`${page.name} 详情页没找到 data-excess 属性`)
    for (const tag of found) {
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
      problems.push(`${page.name} 超额 ${exRaw} / 区间 ${ciRaw} → 页面给了 ${tone}，规则应为 ${want}`)
    }
    }
  }
  if (seen === 0) problems.push('所有详情页都没找到任何 data-excess 属性 —— 哨兵已失效，检查渲染')
  const ok = problems.length === 0
  if (!ok) bad++
  console.log(
    (ok ? 'OK  ' : 'FAIL') +
      '  ' +
      '同类位置着色'.padEnd(14) +
      (ok
        ? ` ${seen} 个详情页渲染的色档均等于「|超额|≥3pp 且区间不含 0」`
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

/**
 * 负向断言（措辞与解释的哨兵）：这些串一旦回到页面上，就是回退。
 *
 * 每一条都对应 2026-12 审查里确认过的一处「说错话 / 说废话」：
 *   `进入水位`     把「现在在水位下」说成「今天新进入」——数据里没有事件，只有状态；
 *   `证据站得住的在前` 排序规则的自我说明（排序规则不该出现在产品界面上）；
 *   `需要你注意`   分组标题把 fragile 的行也框进行动语气（与 TRIGGER_LABEL 的意图相反）；
 *   `本站不在运行时临时造一个` 实现旁白（跟评审说话，不是跟用户说话）；
 *   `不是「大概不会发生」` 与同卡第一行同一个数字的重复；
 *   `fragile` / `eraOnly` / `robust` 内部枚举漏到界面（/method 例外，那里是在解释分级本身）。
 */
{
  const absent = [
    ['/', ['进入水位', '证据站得住的在前', '需要你注意']],
    ['/stats/sp500', ['本站不在运行时临时造一个', '不是「大概不会发生」', 'fragile', 'eraOnly', 'robust']],
    ['/i/sp500', ['fragile', 'eraOnly']],
    ['/i/star50', ['fragile', 'eraOnly']],
  ]
  const problems = []
  for (const [path, words] of absent) {
    const html = await (await fetch(B + path)).text()
    if (html.length < 1000) {
      problems.push(`${path} 只拿到 ${html.length} 字节，无法判定`)
      continue
    }
    // 只看**可见文本**：`data-water-trigger="fragile"` 这类机器属性要保留
    // （.smoke 的其它断言靠它数标记），内嵌 loader JSON 里也有原始枚举。
    const text = html
      .replace(/<script[\s\S]*?<\/script>/g, ' ')
      .replace(/<style[\s\S]*?<\/style>/g, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
    const found = words.filter((w) => text.includes(w))
    if (found.length) problems.push(`${path} 仍有：${found.join(' | ')}`)
  }
  const ok = problems.length === 0
  if (!ok) bad++
  console.log(
    (ok ? 'OK  ' : 'FAIL') +
      '  ' +
      '措辞与解释的哨兵'.padEnd(14) +
      (ok ? ` ${absent.length} 个路由均无已删措辞` : ' ' + problems.join('；')),
  )
}

/**
 * 交叉断言（证据入口的口径）：详情页头部说的是哪个周期，「历史证据」链接就必须带哪个。
 *
 * 2026-12 的真实现状：链接写死 `ma=dev200`，而标普500 页面正讲的是 60 日 -7% 水位 ——
 * 点过去看到的是 200 日 -10%，两个页面各说一条水位。
 *
 * 判据刻意只看「页面自身是否自洽」（头部「距 60 日」 ↔ 链接 ma=dev60），
 * 不去比 `/api/all` 的 binding：两边的选择对象不同（链接只映射周期、不映射方向），
 * 比了会把「上涨侧水位也归到 200 日页签」误判成不一致。
 * 「哪条最近」的规则本身由 stats.ts 的 `actionBinding()` 唯一实现，
 * 页面、收件箱、浮窗、`/api/all` 都调它（2026-12 起价格口径，pp 不保序）。
 */
{
  const allJson = await (await fetch(`${B}/api/all`)).json()
  const problems = []
  let checked = 0
  for (const s of allJson.indices) {
    const html = await (await fetch(`${B}/i/${s.indexId}`)).text()
    const href = new RegExp(`href="/stats/${s.indexId}\\?[^"]*"`).exec(html)?.[0] ?? ''
    const ma = /ma=(dev\d+)/.exec(href)?.[1]
    if (!ma) {
      problems.push(`${s.name} 的「历史证据」链接里抠不到 ma=`)
      continue
    }
    const near = /距 (60|200) 日/.exec(html)?.[1]
    if (!near) continue // 已触发的页面头部不写「距 N 日」，不适用
    checked++
    if (ma !== `dev${near}`) {
      problems.push(`${s.name} 头部说「距 ${near} 日」，证据链接却带 ma=${ma}`)
    }
  }
  const ok = problems.length === 0
  if (!ok) bad++
  console.log(
    (ok ? 'OK  ' : 'FAIL') +
      '  ' +
      '证据入口口径'.padEnd(14) +
      (ok ? ` ${checked} 个未触发的详情页，证据链接与头部同一周期` : ' ' + problems.join('；')),
  )
}

/**
 * 交叉断言（证据页的当前值口径）：`/stats/:id?ma=dev60` 里那句「当前 x%」里的 x
 * 必须是**这个页签口径**的当前偏离度。
 *
 * 2026-12 的真实现状：句子写死 `status.dev200`，而 `analog` 是 `analogs[ma]` ——
 * 切到 60 日线时变成「当前 0.6%（200 日）的精确同类位置是 -0.5pp（60 日）」，
 * 数字与统计来自两条序列。期望值直接取 `/api/<id>` 的 dev60 / dev200，不重算。
 */
{
  const allJson = await (await fetch(`${B}/api/all`)).json()
  const problems = []
  let checked = 0
  for (const s of allJson.indices) {
    for (const ma of ['dev60', 'dev200']) {
      const html = await (await fetch(`${B}/stats/${s.indexId}?ma=${ma}`)).text()
      const text = html
        .replace(/<!--.*?-->/g, '')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
      const m = /当前\s*(-?[\d.]+)\s*%/.exec(text)
      if (!m) {
        problems.push(`${s.name}?ma=${ma} 找不到「当前 x%」`)
        continue
      }
      const shown = Number(m[1])
      const want = ma === 'dev60' ? s.dev60 : s.dev200
      const other = ma === 'dev60' ? s.dev200 : s.dev60
      checked++
      if (!Number.isFinite(shown) || Math.abs(shown - want) > 0.11) {
        problems.push(`${s.name}?ma=${ma} 写 ${shown}%，该口径是 ${want}%`)
      } else if (Math.abs(want - other) > 0.2 && Math.abs(shown - other) <= 0.11) {
        problems.push(`${s.name}?ma=${ma} 写的是另一口径的 ${other}%`)
      }
    }
  }
  const ok = problems.length === 0
  if (!ok) bad++
  console.log(
    (ok ? 'OK  ' : 'FAIL') +
      '  ' +
      '证据页口径'.padEnd(14) +
      (ok ? ` ${checked} 个证据页的「当前 x%」都与页签口径一致` : ' ' + problems.join('；')),
  )
}

console.log(bad === 0 ? '\n全部通过 ✓' : `\n有 ${bad} 项未通过 ✗`)
process.exit(bad === 0 ? 0 : 1)
