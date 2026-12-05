/**
 * 路由冒烟检查：确认每个页面真的渲染出了它该有的内容。
 * 只依赖 dev server，不需要浏览器。
 *
 *   node .smoke/check.mjs
 *   BASE=http://localhost:4173 node .smoke/check.mjs
 *
 * 2026-12 极简改版后（B 档）本脚本只守三件事：
 *   ① 页面上该有的判定与数字（/api 同源，不另算一套）
 *   ② 首页只报「已触发 + 最近 3 个」，其余指数以名单出现（不许整页重复）
 *   ③ 已删掉的页面 / 研究层不会悄悄回来（404 与负向断言）
 */
const B = process.env.BASE ?? 'http://localhost:3000'

/** [路径, 期望出现, 期望不出现, 期望状态码] */
const checks = [
  [
    '/',
    [
      // 10 个指数的名字都必须能点到：已触发的在列表里、最近 3 个在「还没进入」里、
      // 其余在名单里。漏一个就是从首页无法到达。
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
      // 一句话状态 + 数据新鲜度
      '触到标定水位',
      '只看水位，不看分位',
      '最新一次抓取',
      '北京时间',
    ],
    ['道琼斯工业', '罗素2000', '个值得关注', '证据站得住的在前'],
    200,
  ],
  [
    '/i/sp500',
    [
      '标普500',
      '60 日偏离',
      '200 日偏离',
      '到最近水位',
      '% 水位',
      '走势',
      // 详情页头部的外部走势入口（新标签）
      'https://finance.baidu.com/index/us-SPX',
      'target="_blank"',
    ],
    // 研究层已删：分位、同类位置超额、时代分段、证据页入口
    ['该时期分位', '同类位置', '95% CI', '历史证据', '2010 年后', '2000 年后', '1970 年后'],
    200,
  ],
  // nasdaq 的 dev200 至今没有水位 —— 那一格必须如实写「无标定水位」，
  // 不能被行列里任一数字冒充。
  ['/i/nasdaq', ['纳斯达克100', '无下跌侧水位'], ['历史证据', '该时期分位'], 200],
  ['/i/hs300', ['沪深300', '¥', '60 日偏离'], ['1970 年后', '2000 年后'], 200],
  // 中证A500 / 中证500 / 恒生科技 的数据起点早于发布日 → 必须标注回溯段
  ['/i/a500', ['中证A500', '含回溯段', '并非真实可交易历史'], [], 200],
  ['/i/csi500', ['中证500', '含回溯段'], [], 200],
  // 创业板指发布日即数据起点 → 不标回溯段
  ['/i/chinext', ['创业板指', '¥'], ['含回溯段'], 200],
  ['/i/star50', ['科创50', '¥'], ['含回溯段', '到 -16% 水位'], 200],
  // ── 港股 / 日本 ────────────────────────────────────────────────────
  ['/i/hsi', ['恒生指数', 'HK$'], ['含回溯段', '1970 年后'], 200],
  ['/i/n225', ['日经225', 'JP¥'], ['含回溯段', '1970 年后'], 200],
  [
    '/i/hstech',
    ['恒生科技', 'HK$', '含回溯段', '并非真实可交易历史'],
    ['1997 年后', '2014 年后'],
    200,
  ],
  // 口径页：只留判定必要的四件事（定义 / 水位 / 证据分级 / 数据与局限）
  [
    '/method',
    ['方法与数据', '偏离度', '水位', '证据', '回溯段', 'Yahoo Finance', '腾讯行情', '不构成投资建议'],
    ['为什么逃顶天然更难', 'GET /api/{indexId}', '百度股市通'],
    200,
  ],
  // 已删的两页：极简改版后不再有历史证据页与旧路径兜底
  ['/stats/sp500', [], [], 404],
  ['/statistics', [], [], 404],
  // 非法指数：详情页 404（不是回落到默认指数）
  ['/i/nope', ['这里没有页面'], [], 404],
]

let bad = 0

/**
 * 负向断言只看**可见文本**：内嵌 loader JSON 里仍有研究层字段（第二步会删），
 * 但那不是界面契约。时代分段、证据页入口这类词必须从渲染层消失。
 */
function visibleText(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/g, ' ')
    .replace(/<style[\s\S]*?<\/style>/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
}

for (const [path, needles, anti, want] of checks) {
  const res = await fetch(B + path)
  const html = await res.text()
  const miss = needles.filter((n) => !html.includes(n))
  const hit = anti.filter((n) => visibleText(html).includes(n))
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
      '  ' +
      (problems.length ? problems.join('；') : '全部命中'),
  )
}

console.log('')
// JSON 接口：浮窗与通知 worker 的唯一依赖，改版不许动它的形状。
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
    if (!['live', 'cached', 'snapshot'].includes(json.meta?.source)) bad++
    // 回归护栏：actionable 必须等于 flags 里那两个阈值的比较本身（状态无关的写法 ——
    // 不依赖今天涨跌，换市况也成立）。若有人把判定改回 tone / 分位口径，这里立刻响。
    if (json.actionable !== json.flags.some((f) => f.triggered)) bad++
    // 回归护栏：纳斯达克100 的 dev60 是 -10%，dev200 仍为空。
    if (path === '/api/nasdaq') {
      const lv = (k) => json.flags.find((f) => f.key === k)?.threshold
      if (lv('dev60') !== -10 || lv('dev200') !== null) bad++
    }
    // 回归护栏：浮窗只读这三个字段定位「该看哪条均线」，缺一个就退回客户端自己判定。
    if (!('binding' in json) || !('bindingDev' in json) || !('triggeredSide' in json)) bad++
    summary = `${json.ok ? 'ok' : 'err'} ${json.name ?? ''} actionable=${json.actionable}`
  } else {
    summary = `ok=false ${res.status}`
  }
  console.log(`API  ${path.padEnd(14)} ${summary}`)
}

/**
 * 交叉断言（首页三层名单 + 收件箱排序）。
 *
 * 契约（2026-12 极简版）：首页只报「已触发」与「最近 3 个还没进入」，
 * 其余指数以名单（`data-rest-name`）出现 —— 一行小字，不再铺满 10 行 × 2 个数字。
 *
 * 判据只看 data-* 属性，不依赖 class 与文案：
 *   已触发：按证据级别（站得住 → 薄弱）、同级别内按偏离深度（下跌越负、上涨越正）升序；
 *   还没进入：按**价格口径**距离（exp(threshold − value) − 1）升序，列前 3；
 *   名单：剩下的按同一距离顺序全部列出（有水位也有无水位者，一个都不能漏）。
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
        gap: /data-near-gap="([^"]*)"/.exec(head)?.[1],
      }
    })
    .filter((r) => r.name)

  const rest = [...html.matchAll(/data-rest-name="([^"]*)"/g)].map((m) => m[1])
  if (rest.length === 0 && html.includes('data-rest-row')) {
    problems.push('名单容器在但名单为空')
  }

  // 距离用**价格口径**：从阈值的偏离度反解出「还需涨跌多少 %」，
  // 与详情页同一个定义（exp(Δdev) − 1）。四条水位（下跌侧 + 上涨侧）一起比 ——
  // 这是 `actionBinding()` 的规则，页面与浮窗共用同一份。
  const bestOf = (s) => {
    const cands = (s.flags ?? []).filter((f) => f.threshold !== null && f.threshold !== undefined)
    let best = { gap: Number.POSITIVE_INFINITY, key: '', dir: 'down' }
    for (const f of cands) {
      const gap = Math.abs((Math.exp((f.threshold - f.value) / 100) - 1) * 100)
      if (gap < best.gap) {
        best = { gap, key: f.key, dir: String(f.key).startsWith('up') ? 'up' : 'down' }
      }
    }
    return best
  }
  const expected = allJson.indices
    .filter((s) => !s.actionable)
    .map((s) => ({ name: s.name, ...bestOf(s) }))
    .sort((a, b) => a.gap - b.gap)
  const wantNear = expected.slice(0, 3)
  const wantRest = expected.slice(3).map((r) => r.name)

  if (near.map((r) => r.name).join('|') !== wantNear.map((r) => r.name).join('|')) {
    problems.push(
      `「还没进入」应只列最近 3 个 [${wantNear.map((r) => r.name).join('、')}]，页面显示 [${near.map((r) => r.name).join('、')}]`,
    )
  }
  if (rest.join('|') !== wantRest.join('|')) {
    problems.push(`其余名单应为 [${wantRest.join('、')}]，页面显示 [${rest.join('、')}]`)
  }
  // 数字也要对：页面显示的价格距离必须等于由 flags 反解出的值（容差 0.06，
  // 因为页面按 toFixed(1) 渲染、API 的偏离度保留两位）。
  for (const row of near) {
    const want = wantNear.find((r) => r.name === row.name)
    if (!want) continue
    if (!want.key) continue // 无标定水位：页面写的是「无标定水位」，没有数字
    const shown = Number(row.gap)
    if (!Number.isFinite(shown) || Math.abs(shown - want.gap) > 0.06) {
      problems.push(`${row.name} 显示还需涨跌 ${row.gap}%，按 flags 应为 ${want.gap.toFixed(2)}%`)
    }
    if (row.dir !== want.dir) {
      problems.push(`${row.name} 的方向标成 ${row.dir}，按最近的 ${want.key} 应为 ${want.dir}`)
    }
  }

  const ok = problems.length === 0
  if (!ok) bad++
  console.log(
    (ok ? 'OK  ' : 'FAIL') +
      '  ' +
      '首页三层名单'.padEnd(14) +
      (ok
        ? ` ${trigger.length} 条触发（级别 → 深度）、最近 ${near.length} 条、名单 ${rest.length} 个`
        : ' ' + problems.join('；')),
  )
}

/**
 * 交叉断言（水位格）：详情页不得自相矛盾。
 *
 *   触发（actionable）→ 必须出现「已进入」，且**不得**出现「还需跌」
 *   未触发            → 不得出现「已进入」
 *
 * 判据只用页面上两个文案串，不依赖 class 名与具体数值，与当天涨跌无关。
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
 * 这个字段是给 Windows 浮窗用的 —— 客户端据此决定每行写「60 日均价」还是「200 日均价」，
 * **不允许客户端自己再选一遍**。它必须与页面同一把尺子（stats.ts 的 actionBinding）。
 *
 *   有任一 flag 触发 → binding 必须指向一个**已触发**的口径；
 *   都没触发         → binding 必须指向价格口径最近的口径（并列时任一侧都算对）。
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
 * 交叉断言（时区口径）：页面上的抓取时刻必须是**北京时间**（载荷 fetchedAt + 8h）。
 *
 * 为什么值得钉：`fmtDateTime` 曾用「运行时本地时区」取小时 —— Worker 上是 UTC，
 * 页面显示「2026-09-23 02:00」而真实抓取是北京时间 10:00，整整差 8 小时且无从察觉。
 *
 * 口径注意：比的是页面**自己载荷**里的 fetchedAt（从内嵌 loader JSON 里抠），
 * 不能拿 `/api/*` 现算的时刻比 —— 页面载荷有 20 分钟缓存。只看 live/cached。
 */
{
  const problems = []
  let checked = 0
  for (const id of ['sp500', 'nasdaq', 'hs300', 'a500', 'csi500', 'chinext', 'star50', 'hsi', 'hstech', 'n225']) {
    const html = await (await fetch(`${B}/i/${id}`)).text()
    const decoded = html.replace(/&amp;/g, '&').replace(/&quot;/g, '"')
    // 内嵌载荷里 indexId 只在详情 meta 出现，用它锚定，避免抓到 overview 第一行。
    const anchor = decoded.indexOf(`indexId:"${id}"`)
    const seg = anchor >= 0 ? decoded.slice(anchor, anchor + 700) : ''
    // 内嵌 loader 是 key 不带引号的 JS 字面量，另一种是转义引号形态。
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
  // 顶栏的完整新鲜度信息收进了 title（视觉上只留「数据区间 · 实时/缓存」），
  // 但 HTML 里必须有 —— 否则「是不是北京时间」就无从核对。
  const home = await (await fetch(`${B}/`)).text()
  const homeOk = home.includes('最新一次抓取') && home.includes('北京时间')
  if (!homeOk) bad++
  // 日期区间：不同市场的末日不是同一天，顶栏必须给区间，不能拿 max 冒充全部分。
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
      (homeOk ? ' 顶栏 title 带「最新一次抓取 …（北京时间）」' : ' 缺失「最新一次抓取 …（北京时间）」'),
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
 * 为什么不用固定字符串：多源轮换后页面上显示的是**这次实际用的**源，
 * 写死哪家名字的断言会随源切换乱响。要钉的是「页面必须如实展示来源」这个诚实性要求。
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
 * 交叉断言（渲染残留）：页面 HTML 里不应出现 markdown 的 `**` 标记。
 *
 * 方法页的表格与卡片文案是纯字符串，作者写了 `**加粗**` 就会显示成字面星号 ——
 * 2026-09 截图才发现，12 处全是裸星号。这条哨兵把所有路由扫一遍。
 */
{
  const pages = ['/', '/method', '/i/sp500', '/i/nasdaq', '/i/star50']
  const problems = []
  for (const p of pages) {
    const html = await (await fetch(`${B}${p}`)).text()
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
 * 负向断言（措辞哨兵）：这些串一旦回到页面上，就是回退。
 *
 *   `进入水位`     把「现在在水位下」说成「今天新进入」——数据里没有事件，只有状态；
 *   `证据站得住的在前` 排序规则的自我说明（排序规则不该出现在产品界面上）；
 *   `需要你注意`   分组标题把 fragile 的行也框进行动语气；
 *   `fragile` / `eraOnly` 内部枚举漏到界面（/method 例外，那里是在解释分级本身）。
 */
{
  const absent = [
    ['/', ['进入水位', '证据站得住的在前', '需要你注意']],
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
    // 只看**可见文本**：`data-water-trigger="fragile"` 这类机器属性要保留，
    // 内嵌 loader JSON 里也有原始枚举。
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

console.log(bad === 0 ? '\n全部通过 ✓' : `\n有 ${bad} 项未通过 ✗`)
process.exit(bad === 0 ? 0 : 1)
