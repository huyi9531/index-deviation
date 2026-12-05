# Repository Guidelines

## 项目概述

多指数偏离度监控看板：用对数偏离度 `100 × ln(收盘 ÷ N日均线)` 量化 9 个指数
（美股：标普500 / 纳斯达克100；A 股：沪深300 / 中证A500 / 中证500 / 创业板指 / 科创50；
港股：恒生指数 / 恒生科技）
（日经225 已于 2026-12 删除；日本市场的 `jp` / `ERAS_JP` 定义保留，方便以后再加日股指数）
的超买超卖位置，并用全量历史统计各阈值下的前瞻胜率与超额。

技术栈：TanStack Start 1.168（React 19 + TanStack Router，文件路由）+ Vite 8 +
Tailwind v4 + Zod 4，目标运行时 Cloudflare Workers（`@cloudflare/vite-plugin`）。
图表全部为手写 SVG，无图表库依赖，SSR 直出。
线上：<https://index.aiconductor.top（Cloudflare> Workers，worker 名 `index-deviation`）。
另有一个 **Windows 桌面常驻浮窗**（`windows/float/`，C# + WinForms，只读 `/api/all`），
见下方「Windows 桌面浮窗」一节。

## 项目结构与模块组织

```
src/
  lib/indices/          ← 全部业务逻辑，唯一的领域层
    registry.ts         指数注册表：纯元数据（id/market/provider/currency/liveSince/action 水位/
                        chartUrl 外部走势页）。不 import 任何数据，客户端可安全引用。加指数从这里开始。
    types.ts            领域类型 + 载荷类型 + ERAS_US/ERAS_CN/ERAS_HK/ERAS_JP/RANGES 常量
    series.ts           纯计算：CSV 解析、均线、对数偏离度（同构，可进客户端）
    calendar.ts         纯计算：各市场当地日期/小时（Intl 时区）+ 砍掉「还没收盘」的末根 K 线
                        —— 兜底 KV 不许存盘中价，见架构第 13 条
    stats.ts            纯统计：阈值扫描、baselineRates、复归速度、currentStatus、
                        neighborhoodStats（同类位置统计）
    view.ts             首页/详情页导航的纯展示口径：一行读数（readingOf）、越过水位排序、
                        最近水位、状态点。排序键 waterDepth() 只在这里定义。
                        只翻译已有判定，不重新判定触发
    queries.ts          载荷拼装（同构）+ activeErasFor / buildOverviewRow
    search.ts           各路由共享的 zod 搜索参数定义
    service.ts          serverFn 层：缓存 + CACHE_VERSION + alertState
    providers.server.ts 各源取数（腾讯 / 东财 / 中证官网 / 国证官网 / 新浪 / Yahoo，server-only），
                        每源一个 fetcher、失败返回 null 不抛错，解析坑见架构第 9 条
    source.server.ts    编排：轮换 + 节流/冷却 + 合并校验 + 四级兜底（内存 → 平台缓存 → KV → 内置快照）
  lib/format.ts         数字/日期/百分比/超额格式化（fmtExcess 等）—— 注意在 lib/ 下，不在 lib/indices/
  routes/               文件路由：_shell（顶栏，所有页面共用）/ 首页（分布图 + 排序列表）、
                        /i/$indexId 详情（数字卡 + 极简走势图）/ /method 口径、
                        /api/$indexId JSON（indexId 可为 all）
  components/           ui.tsx（Card/Metric/Tag/Segmented/Gauge 等基础件）+ 图表 + 表格
  styles/app.css        设计令牌（@theme 色板）+ num/label-xs/shadow-card 工具类
  data/                 <id>-daily.csv 离线快照 + <id>-meta.json（经 ?raw 打进 server bundle）
scripts/
  build-seed.mjs        抓全量历史刷新快照（npm run seed [id...]）
  verify.mjs            独立复算 + 与 /api 对拍（无应用代码依赖；支持 --base=<url>）
.smoke/                 开发自检脚本（不入部署）：check/overflow/shots/weigh/
                        check-backfill/calibrate（行动水位标定工具）/inspect 等
notify/                 ★ 独立的触发通知 worker（不属于站点构建）：index.ts + wrangler.jsonc，
                        配套 .smoke/notify-check.mjs（自检）、notify-stub.mjs（测试桩）
                        与 notify-audit.mjs（只读排查：cron 记录/实际调用点/KV）
windows/float/          ★ Windows 桌面常驻浮窗（C# 5 + WinForms，csc 直接编译，见下节）
docs/proto/             浮窗的设计规格与原型（float-spec.md / float-n2.html / float-ticker.html /
                        float-motion.html＝过渡动效原型 / float-handle.html＝暗态把手原型）
```

分层规则：`series.ts`/`stats.ts`/`queries.ts` 必须保持同构（无 fetch/缓存）；
一切触网、缓存、快照读取只在 `*.server.ts`。

## 构建、测试与开发命令

| 命令 | 用途 |
| --- | --- |
| `npm run dev` | 开发服务器，<http://localhost:3000> —— **日常 UI 迭代走这里（HMR）** |
| `npm run build` | `vite build && tsc --noEmit`，部署前必须通过 |
| `npm run preview` | workerd 里跑构建产物（**端口 4173**，不读 server.port；重建 dist 后必须重启） |
| `npm run seed [id...]` | 重新抓取并刷新离线快照（`npm run seed` = 全部 10 个） |
| `npm run deploy` | build + `wrangler deploy` |
| `node .smoke/check.mjs` | 路由内容断言（默认 3000；`BASE=<url>` 可指向 preview/线上） |
| `node .smoke/a11y-text.mjs` | 排版与可达性（headless Chrome，需服务在跑）：字号档位 ≤ 8、业务小字对比度 ≥ 4.5:1、390px 命中区 ≥ 32px，另报「常驻解释文本」字数 |
| `node .smoke/overflow.mjs <path> [width]` | 窄屏横向溢出检查（headless Chrome，默认 390px） |
| `node scripts/verify.mjs --base=<url>` | 从 CSV 独立复算并与 `/api/:id` 对拍 |
| `node .smoke/calibrate.mjs` | 行动水位标定（**只读**，不写 registry）：默认出报告，`--check` 与 registry 对拍，`--grade-current` 给现有值定级，`--scenarios` 换门槛看剩多少格 |
| `node .smoke/contrast.mjs` | 「偏离度 vs 等频纯跌幅」对照表（`/method` 的 04 对照 小节由它生成，改数据后重跑并更新那张静态表） |
| `node .smoke/check-calendar.mjs` | 「哪根 K 线算收盘了」的纯函数自检（**离线**，19 条断言，毫秒级） |
| `node .smoke/check-grades.mjs` | 证据级别取「实际触发的那条水位」的自检（**离线**，7 条断言，含一条旧路径的对照组） |
| `node .smoke/check-sources.mjs` | 数据源自检（**联网**，60 条断言）：覆盖矩阵 + 跨源数值一致性 + 占位行过滤 + 合并校验；`SKIP_SLOW=1` 只跑纯函数部分 |
| `node .smoke/notify-check.mjs` | 通知 worker 自检（**全程离线**，两轮二十场景断言，约 3 分钟） |
| `node .smoke/notify-audit.mjs [--days=4]` | 通知排查（**只读**）：cron 记录 + 实际调用点 + KV 状态，异常时退出码 1 |
| `wrangler deploy -c notify/wrangler.jsonc` | 部署通知 worker（独立于站点，见架构第 15 条） |
| `cd windows/float && build.cmd` | 编译浮窗 exe（**先 taskkill 掉运行中的实例**，见浮窗一节） |
| `IndexFloat.exe --selftest` | 浮窗纯逻辑自检（离线，64 条断言，退出码 0 = 全过） |

沙箱环境注意：本机 AI 会话里 `npm run` 系列可能触发 wsl.exe 被沙箱拦截报
`npm_path` 相关错误——绕开方式是 node 直调：
`node_modules/vite/bin/vite.js build`、`node_modules/typescript/bin/tsc --noEmit`、
`node_modules/wrangler/bin/wrangler.js deploy`。
（注意 node 托管版本目录会随升级变号，如 `22.22.2-2` → `22.22.2-3`，报
"No such file or directory" 时先确认真实路径。）

## 最短验证闭环

改完跑**这一条**就算做完（类型 + 构建，站点与浮窗都覆盖不到的部分另算）：

```bash
node node_modules/vite/bin/vite.js build && node node_modules/typescript/bin/tsc --noEmit
```

按改动范围加跑，别自创验证方式：

| 改了什么 | 还要跑 |
| --- | --- |
| `stats.ts` / `queries.ts` / 载荷结构 | 起 preview（4173）后 `BASE=http://localhost:4173 node .smoke/check.mjs` |
| 统计口径本身（胜率、超额、水位） | `node scripts/verify.mjs --base=<preview>` 对拍 |
| 水位的证据级别 / 触发判定 | `node .smoke/check-grades.mjs`（离线，11 条） |
| 字号 / 颜色 / 新增元素 | `node .smoke/a11y-text.mjs`（字号、对比度、命中区三条硬断言） |
| 布局 / 间距 / 一屏 | `node .smoke/shots.mjs`（含首页与详情页的 scrollHeight ≤ innerHeight 断言） |
| `windows/float/` | `cd windows/float && build.cmd && IndexFloat.exe --selftest`，UI 另需真机截图 |
| 只有文案/样式 | `npm run dev` 里看 + `node .smoke/overflow.mjs /<path> 390` |

`--selftest` 全绿**不能**证明浮窗好看或好点——UI 必须跑一次截图看。

## Agent 自主决策与复用约定

- **默认复用**（不要造第二套）：取数只改 `source.server.ts` 的编排，不加第五个 fetcher；
  格式化走 `lib/format.ts`；「是否触发」只调 `stats.ts` 的 `waterTriggered()` /
  `triggeredLevel()`；UI 基础件走 `components/ui.tsx`；阈值口径查询走 `search.ts`。
- **目录落点**：业务逻辑一律 `src/lib/indices/`，触网与缓存只能在 `*.server.ts`，
  图表组件放 `components/`，一次性自检脚本放 `.smoke/`。
- **可以直接拍板**：文案措辞、配色与间距、浮窗交互细节、`.smoke/` 自检脚本、注释与文档。
- **先跑门槛再动手**：改行动水位 → `node .smoke/calibrate.mjs --check` 必须通过；
  改载荷结构 → 三处版本号（见架构第 3 条）一起抬。
- **停下问人**：部署/发版/push、新增依赖、改 `notify/` 的推送规则、动 `registry.ts` 的
  `ID` 或 `providers` 顺序（会改变线上取数路径）。
- **接任务先补齐五件套**（背景 / 交付物 / 不做 / 约束 / 验收），缺项先问；「优化下」「完善下」
  这类词先翻译成可测量标准再动手。拿不准时默认选**最低成本、能复用现有实现**的方案。

## 编码风格与命名约定

- TypeScript strict；`~/*` 别名指向 `src/*`（vite.config 与 tsconfig 双处维护）。
- 组件/常量 PascalCase，路由文件名即 URL（`i.$indexId.tsx` → `/i/:indexId`）。
- Tailwind v4 的设计令牌集中在 `app.css` 的 `@theme`，页面里只引用语义色
  （`text-ink`、`text-amber`、`bg-steel-soft`…），禁止裸写十六进制色值
  （SVG 图表组件内的 `COLOR` 常量表除外）。
- 数字一律加 `num` 工具类（mono + tabular-nums）；A 股配色惯例**红涨绿跌**
  （`text-up`=红=涨，`text-down`=绿=跌），不要照搬美式配色。
- 首页是「一条轴 + 一张排序列表」：轴上九个点按偏离度排，列表九行按越过水位排。
  两个顺序**故意不同**（轴答「谁最偏」，列表答「先看谁」），列头写明排序依据。
  数字在列表右列，别在轴上重复一遍。
  胜率/超额差值用 `pp`（百分点）作单位，格式化走 `format.ts`，不要手拼字符串。
- **多个 Tag 放在一行 flex 里时，容器必须 `flex-wrap` 且 Tag 自带 `whitespace-nowrap`**。
  总览移动端卡片的头部曾同时出现「名称 + ticker + 市场标签 + 来源标签」四个元素，
  390px 下需 202px、实际只有 183px；不换行时 flex 会把标签压成两行竖排的圆形，
  名称也会断行。宁可换行，不可压形。（`Tag` 已内置 `whitespace-nowrap`）
- 中文文案：标题直接、正文克制；解释性长文一律下沉到 `/method`，
  页面内一格一值，同一数字不得在两处重复展示。
- 诚实性优先：没有统计优势就显示「无标定水位 / 无超额」，绝不硬凑数字诱导操作。

## 测试指南

无单测框架，验证靠分层自检：

**日常 UI 迭代**（dev server 跑着时）：

1. HMR 生效即可浏览器直看；改动涉及路由/文案 → 同步更新 `.smoke/check.mjs`
   的 `checks` 表，跑 `node .smoke/check.mjs`（对 3000 端口）；
2. UI 改动加跑 `node .smoke/shots.mjs`（桌面 + 390px 截图、横向溢出、**一屏断言**：
   首页与详情页 scrollHeight 必须 ≤ innerHeight）；只改窄屏再跑 `overflow.mjs /<path> 390`。

**部署前**（停 dev → build → preview 或直接 deploy）：
3. `npm run build`（vite + tsc）；
4. `node scripts/verify.mjs --base=<preview地址>` 统计数字对拍（改了
   stats/queries 逻辑后必跑；A 股盘中时最后一根 K 线是实时值 vs 快照，FAIL 属预期漂移）。

注意验证 SSR 页面时，指数名会出现在详情页侧栏（桌面）/ 顶部横条（移动）、首页触发行、其余名单与内嵌
loader JSON 里（最后一块是未排序原始数据，属正常）；按文档顺序列全部出现位置再判读。

## 提交与 PR 规范

`main` 分支，远端 `github.com/huyi9531/index-deviation`。标题格式：
`[Agent] <type>: <中文祈使句描述>`，type 取 `feat` / `fix` / `chore`。
**默认不 push，需要时显式说明。**

正文写得详细是既有习惯，不是可选装饰。每个提交交代五件事：问题是什么、改成什么、
为什么这么改（含**被否掉的方案及原因**）、踩到的坑、以及**本轮实跑过哪些验证命令**。
第三种尤其重要 —— 多数坑是「看起来能用但不这么写就会坏」，不写下来下一轮会重踩。

提交前排除密钥、凭证、缓存、大产物（`.gitignore` 已覆盖 `dist`、`.dev.vars`、
`.wrangler`、`worker-configuration.d.ts`、`_stockprobe` 的抓取数据等）。
工作区有不属于本轮的未提交改动时，先判归属，不要用 `git add -A` 一把扫进来。

## 架构概览与关键机制（改代码前必读）

这些契约不读源码看不出来，违反任何一条都会返工：

1. **搜索参数经 JSON.parse**。TanStack Router 把 `?era=2010` 解析成数字，字符串枚举
   校验直接失败并 307 丢弃参数。所有枚举参数必须用非数字 id（`since2010` 不是 `2010`），
   且全部 `.optional().catch(undefined)`，定义集中在 `search.ts`。

2. **`*.server.ts` 是硬边界**。构建时客户端环境 import 该后缀的文件会直接报错。
   serverFn 内用 `await import('./source.server')` 动态引入，客户端包永远不含它。
   纯计算放同构模块，不要为了省事把取数逻辑写进组件或 queries。

3. **三个版本号各有各的作用域，别一律「同步递增」**。改统计口径或载荷结构时，
   该动的是前两个，**不是** `daily-v3`：

   | 位置 | 缓存的东西 | 什么时候递增 |
   | --- | --- | --- |
   | `service.ts` 的 `CACHE_VERSION`（现值 23） | 进程内 `bundles`（序列 + meta） | 改统计口径 / 载荷结构 |
   | `source.server.ts` 的 `payload/vN`（现值 v19） | Cache API 里的计算结果 | 同上；只改 action 水位这类「结构没变但值变了」也要 |
   | `source.server.ts` 的 `daily-vN`（现值 v3） | Cache API 里的**原始 CSV 数据** | **只有 DailyData 结构或数据口径变了才动** |

   漏掉前两个，TTL 20 分钟内旧 payload 会一直被命中，表现为「修复没生效」。

   ⚠️ **缓存 key 里必须带「末根收盘价」**（`service.ts` 的 `loadBundle`，2026-09-24 补）。
   原来是 `指数 + 数据末日 + source` —— 盘中每 20 分钟重抓一次，这三项一整天都不变，
   只有收盘价在动，于是 `bundles` 会把当天第一次算出的值钉住一整天。实测：同一秒内
   `/api/n225` 返回两个值（66169.28 fetchedAt 01:04 / 66185.89 fetchedAt 01:24），
   **两个都标 live**，页面看不出差别；通知落在哪个 isolate 上就拿到哪个值。
   加上收盘价后 key 随数据变，收盘后收盘价不再变 → key 稳定，不额外重算。

   注：新增指数本身会自然产生新 key（payload 是按 `indexId + 末日 + source` 分桶的），
   但 `CACHE_VERSION` 仍要递增 —— 它同时是总览页与详情页共用的缓存前缀，
   不递增会跟旧载荷挂在同一个版本号下。

   ⚠️ **`OverviewRow` 是「外壳级」的轻载荷**（2026-12 改版，v20）：它只服务顶栏状态、
   详情页侧栏与首页名单，`buildOverviewRow` 不算任何邻域统计（那是最贵的一段 CPU），
   字段只剩 id/name/date/dev/判定/source/fetchedAt。它由 `_shell` 的 loader 在每个页面
   都调用一次 —— **往这里加字段前先问「侧栏真的需要吗」**，否则每次进详情页都要为
   十个指数多算一遍。2026-12 极简版之后 dashboard 也只保留页面渲染的字段。

4. **行动水位：两半段都要成立，且必须带证据分级**。规则（2026-09 重做）：
   ① 全样本 —— 最浅阈值满足「60 日超额 ≥ +3pp 且 ≥12 段独立信号」；
   ② 样本外 —— 按交易日对半切，**前后两半段都要有 ≥ +3pp 的超额**；
   ③ ① 的档位全不达标时，改用**当前时代窗口**（基线也只在窗口内算）复核一遍。
   标不出就是 `null`，沿类型一路穿透，UI 显示「无统计优势」，不得硬凑数字。
   分级（`registry.ts` 的 `EVIDENCE` 表，UI 读它）：`robust` ①②都过 /
   `eraOnly` 只有 ③ 过 / `fragile` ① 过但 ② 翻负 / `none` 无水位。
   2026-09 重标后：**4 robust / 3 eraOnly / 12 fragile / 1 none**（当时 20 格）。
   2026-12 删掉日经225 后当前表是 **4 / 3 / 10 / 1**（18 格）。
   ⚠️ 但 `--check` **只对拍水位，不对拍级别** —— 级别随样本滚动会漂，且没人会被提醒。
   2026-12 复核时重算给出 **6 robust / 3 eraOnly / 10 fragile / 1 none**（20 格口径；删 n225 后 6 / 3 / 8 / 1），差异全在
   恒生指数（dev60 与 dev200 都已从 fragile 变成 robust），尚未回填 `EVIDENCE`。
   要回填先跑 `node .smoke/calibrate.mjs` 看逐格 grade，再改表 —— 这会让 UI 从
   「证据薄弱」换成「值得关注」，是产品口径变更，别顺手改。

   ⚠️ **上涨侧水位（2026-12 加）**：`ActionLevels` 现有 `up60` / `up200` 四个字段，
   判据与下跌侧完全对称、只翻方向 —— 之后 60 日超额要 **≤ −3pp**（涨到高位之后表现更差）。
   标定命令 `node .smoke/calibrate.mjs --side=up`，结果 18 格里 10 格有水位
   （4 robust：纳指/创业板/科创50 的 up60 与恒生科技的 up60）。
   **不提高门槛是实测结论**：门槛从 +3 抬到 +6，robust 从 4 格掉到 1 格 ——
   「涨得多」比「涨一点点」更不可靠，与「涨多了该卖」的直觉相反。
   沪深300 / 中证A500 / 中证500 的上涨侧**全为 null**，因为它们的全样本超额是
   正的（+3.4 ~ +10.7pp，涨了还涨的动量）—— 这不是漏标，是数据。

   `waterTriggered()` 与 `currentStatus()` 都是双向的；`currentStatus` 另有
   `triggeredSide: 'down' | 'up' | null`，详情页据此决定写「已进入」还是「还需跌/涨」。
   「哪条水位最近」由 `actionBinding()` 统一回答（双向；2026-12 起网页也用它，
   旧的 `bindingLevel()` 已删除，见架构第 12 条）。

   ⚠️ **「值得关注」这个措辞只在 robust / eraOnly 出现**（见 `registry.ts` 的
   `TRIGGER_LABEL`）。fragile 的格子照旧参与触发（判定逻辑不变），但标签写
   「已进入水位 · 证据薄弱」。把「历史频率」说成「统计优势」是这个产品最不能犯的错。

   ⚠️ 试过更严的「置信下界 ≥ +3pp」并打算采纳，**实测会把 18 格全部清零**，而且反直觉：
   12~30 段独立信号时区间半宽就有 ±20~30pp，要求下界 ≥ +3pp 等于要求超额 ≥ 25pp，
   于是它系统性地**选中最深的那一档**（与「取最浅档」的意图相反），水位会深到几乎
   永不触发。所以用「两半段都要」这个**稳健性**门槛，不用显著性门槛。

   ⚠️ 点估计**必须按交易日加权**，不许用「每段只取首次触达日」。首次触达日永远是那一段
   里最浅的一天（刚跨过阈值），而段内更深的日子历史上反弹更好 —— 那个口径系统性低估
   「处于该位置时任意一天买入」的平均体验，实测能翻转 10 格里 5~6 格的样本外结论。
   段数只用于门槛与**置信区间的样本量**（聚类数据的标准保守处理）。

   标定命令：`node .smoke/calibrate.mjs`（只读报告）、`--check`（与 registry 对拍）、
   `--grade-current`（给现有值定级）、`--scenarios`（换门槛看剩多少格）。
   热力图中性点是**常态胜率**（标普 20 日 61.8%），不是 50%。

5. **「同类位置」只展示超额，不展示裸胜率**（⚠️ 2026-12 极简版后**页面不再展示**这个数值：
   证据页与详情页超额格一并下线。口径与函数保留，将来恢复展示时必须仍走这套规则）。
   超额 = 同类位置胜率 − 常态胜率（pp）。
   裸胜率的大头是常态漂移，展示它会诱导「概率高=该买」（用户明确反馈过）。
   点估计按**交易日加权**；着色看 **95% 置信区间**（Newcombe），两道门槛都过才上色：
   幅度 |超额| ≥ 3pp **且** 区间不含 0。规则唯一收在 `lib/format.ts` 的 `excessToneOf()`，
   不要再手写第二套阈值。
   为什么看区间而不是点估计：科创50 的同类位置只有 59 个交易日，当前值挪动 ±0.2%
   就能让点估计在 −0.0pp 与 +6.0pp 之间跳，正好横跨 3pp 分界 —— 颜色会由噪声决定。
   样本 < 30 天如实给 null。

6. **首页 = 一条轴 + 一张按「越过水位」排好序的列表**（2026-12 第二次改版，方案 B）：
   上半是 `components/DeviationAxis.tsx`（九个点摊在同一条偏离度轴上，零点 = 均价线），
   下半是九行列表。**两个视角故意不同序**，各答一个问题：

   - **轴按偏离度从左到右** —— 回答「谁孤零零挂在最左边」，一次扫视。
   - **列表按越过水位降序** —— 回答「今天先看哪个」，与判定同源。
     所以列表**不是**图的注脚；列头写「按越过水位排序 · 已触发的在上」就是在解释
     这个不一致。别把两者改成一个顺序，那样就少掉一半信息（见下面 ⚠️ 排序键）。

   **排序键 = `view.ts` 的 `waterDepth()` = 越过水位多少 pp**（下跌侧 `水位 − 偏离度`，
   上涨侧翻号）。三条实测理由，改之前先读完：
   ① **不能翻面**。用 |偏离度| 排会翻：2026-12-04 纳斯达克100 越过 0.48pp（已涨破
      60 日水位），|dev| 只有 4.48，会被排到**根本没触发的**恒生指数（6.60）后面，
      而这一页的全部结论就是「谁越线了」。判据 `.smoke/check.mjs` 的「列表排序与覆盖」。
   ② **dev 与深度不保序**。同日恒生科技 dev −27.63 / 水位 −20 → 深度 7.63；
      中证500 dev −19.49 / 水位 −10 → 深度 9.49。按 dev 排会把恒生科技放前面，
      按深度则相反——这不是谁对谁错，是**两个不同的量**。
   ③ **|dev| 跨指数不可比**。dev200 的 p1–p99 跨度：恒生科技 72pp、中证500 113pp、
      标普500 39pp。同样 |10%| 在两边是完全不同的罕见程度。

   ⚠️ **证据级别不再参与排序**（2026-12 变更）。robust / eraOnly / fragile 只作为
   行上的标记（`data-water-trigger`、颜色、tooltip），fragile 的行照样按深度排，
   不再整段压到后面。旧规则是「级别 → 深度」，改动的理由是：`inboxRows()` 的读者
   问的是「先看哪个」，而级别回答不了这个问题，它只回答「这个标记可不可信」。
   **这只改了阅读顺序，没有改任何判定** —— `waterTriggered()` 仍然是唯一判定处。

   ② 未触发的按 `view.ts` 的 `nearestWater()` 升序 —— 它直接调 `stats.ts` 的
   `actionBinding()`：**四条水位（下跌侧 + 上涨侧）一起比**，取**价格口径位移**
   `|exp((level − dev)/100) − 1|` 最小的那条（⚠️ 不是 `|dev − level|`，见下）。
   两条水位都没标定才是 Infinity 垫底；`dir` 决定文案写「还需跌」还是「还需涨」。
   页面上显示的距离是**价格口径**的 `gapPct`，与详情页逐字一致；
   `pp` 只用于超额/胜率差，不再表示偏离度差。
   ⚠️ **选那一条与量那一段必须用同一把尺子**（2026-12 修）：旧实现用偏离度差选、
   用价格口径显示，dev60 与 dev200 不在同一水平时两种尺子不保序。实测标普500
   （dev60 +2.05 / dev200 +7.45）：60 日下跌侧水位 -7 差 9.05pp、200 日上涨侧 +16
   差 8.55pp，按 pp 选上涨侧；换成价格是 8.65% 与 8.93%，下跌侧反而更近。
   被 `.smoke/check.mjs` 的全量断言抓住（那次把「最近 3 个」扩到 10 个才暴露）。
   改这条规则要同步递增 `CACHE_VERSION` / `payload/vN`（结构没变、值变了）。
   首页与详情页侧栏共用 `inboxRows()`，排序键**不看** `signal.tone` 的分位口径。
   历史坑：旧总览只认 `to200`，于是跌破 dev60 水位的指数会被按 dev200 的距离排到第 8 位；
   「`to200 === null` 就垫底」又会让纳斯达克100 永远排最后。两处都已修掉。

   ⚠️ **列表必须列全部九个指数**（含无标定水位者）—— 它是首页到达每个详情页的
   唯一入口（首页左栏已删）。`.smoke/check.mjs` 的「列表排序与覆盖」对拍：
   ①九个名字一个不漏；②已触发的在上、未触发的在下，不穿插；③触发行按越过水位
   降序；④未触发行按价格口径还差多少升序；⑤每行的 `data-row-depth` 必须能由
   `/api/all` 的 flags 独立算出来（排序键与判定键同源，页面不许自己再算一套）。

   ⚠️ **分布图的标签必须分带错位，且必须按「名称宽度」算间距**。九个点会挤在一起
   （2026-12-04 有四个点落在 11pp 里）。`DeviationAxis` 的做法是贪心分带：每个点从
   贴轴那条带开始试，放不下才往外挪一级；相邻两个标签的最小间距由
   `textWidth(名称)` 的估算值算出来（不用真实测量 —— SSR 与客户端必须算出同一个结果，
   测量会让每次加载抖一下）。踩过的两个坑：① 带的间距小于标签高度时，上下两层
   标签会直接压住（标普500 与纳斯达克100）；② 标签里放「越过 24pp」会让宽度涨到
   约 91px（占手机绘图区 30%），要么带数翻倍、要么必然重叠 —— **标签里只放指数名**，
   数字在下面那张列表里。

   ⚠️ **首页与详情页是「一屏」布局**（2026-12 第二轮，A+C）：容器 1040 居中，
   首页与详情页根节点都是 `h-[calc(100dvh-49px)]`（顶栏 49；**含 1px 边框**，写 48 会多出 1px）。
   移动端详情页的横条在根内（占 44），不额外加高度。
   两张白卡用 `flex: <行数> 1 0%` 分配剩余高度，行高随触发数伸缩（`gridAutoRows: minmax(42px,1fr)`），
   页面本身不滚。`.smoke/shots.mjs` 的 `fit()` 在 1440×900 与 390×844 下断言
   `scrollHeight ≤ innerHeight` —— 改布局时它红了就是破了这个契约。
   历史代价（记下来别再走回去）：旧版「还没进入」列全 10 行 × 2 个数字，
   9 行永远是「一切正常」，把唯一的信号淹掉；左栏再把同样的 10 行名字重复一遍。

   ⚠️ **指数切换是详情页自己的事**：≥1400px 时左侧栏 **fixed 在内容左侧的空白里**
   （160px，`left: calc(50% - 692px)`），**不参与内容宽度** —— 内容仍是 1040 居中，
   图表宽度与位置和没有侧栏时完全一致（用户明确要求「侧栏从左边多出来，不要塞进去」）。
   视口不够宽时退回顶部横条（自动滚到当前项）。
   首页不放侧栏 —— 那张九行列表已是全量导航，再加一列就是重复。侧栏只给「名称 + 状态点」，
   不带数字，也**不带「N 个指数」这类小标**（九行名字就是全部内容，标签只是又一个要读的元素；
   读屏靠 aside 的 aria-label）。侧栏在**内容区**（`top-[49px] h-[calc(100dvh-49px)]`，
   与根节点同式）里竖直居中 —— 原先 `top-[65px]` 钉在顶上，九行只占 320px，
   剩下半屏空白全堆在下面，看起来像「掉在页面上半截」。

7. **回溯段**。中证A500/中证500 数据起点早于发布日（`liveSince`），前段是回溯构造。
   判断依据 `meta.backfillDays > 250`；详情页给一句提示（「含回溯段 · 并非真实可交易历史」），
   口径页另有一节。两处都不要删。

   2026-09 新增的**恒生科技**是同类问题里最严重的一个：恒生指数公司官方 factsheet
   写明 Launch Date 2020-07-27、Base Date 2014-12-31、Base Index 3000，并注明
   「发布日之前的全部信息均为 back-tested（假设历史表现）」。数据源恰好从基日开始
   （首行 `20141231,3000.00`），于是 2882 根里前 1370 根（48%）是回溯段。
   它的水位按**含回溯段的全样本**标定（与中证A500 先例一致），只用真实段会得到
   更浅的 -6%/-18% —— 两套值不等价，不要混用。

8. **时代分段按市场，四套**。`ERAS_US`（1970/2000/2010）、`ERAS_CN`（2010/2016/2019）、
   `ERAS_HK`（1997/2014/2018）、`ERAS_JP`（1990/2013）；`activeErasFor(market, firstDate)`
   会自动隐藏早于数据起点的段（如纳指100 数据 1985 年起，`since1970` 自动隐藏；
   恒生科技数据 2014-12 起，港股的前两段都隐藏）。

   港股的三个断点不是指数编制规则变化，而是「谁在定价」：1997 回归与亚洲金融危机、
   2014 沪港通（内地资金成为边际定价者）、2018 上市制度改革（同股不同权 +
   未盈利生物科技），恒生科技指数本身就是 2018 那次改革的产物。

   `EraId` 目前是全局联合类型（尚无跨市场共用的分段名）。新增分段要同步三处：
   `types.ts` 的 `ALL_ERA_IDS`、`search.ts` 的 `eraParam`、`service.ts` 的 `ERA`。

9. **多源轮换，按指数逐个派发**（2026-09-24 起）。注册表 `providers: ProviderId[]` 决定
   每个指数的轮换顺序，取第一个通过连续性校验的源；全部失败才回落 KV / 内置快照：

   - **腾讯行情**（主源，A 股 + 港股）：唯一「CF 边缘可达 **且**带盘中实时价」的免费源。
     两个 host：`proxy.finance.qq.com`（主，对机房 IP 友好）/ `web.ifzq.gtimg.cn`
     （备，A 股路径对机房 IP 有 JS 反爬、边缘实测 501）。两个坑：`endDate` 必须填
     **今天**才给盘中那根（填未来日期只回已收盘的）；单次上限 641 根，全历史按年分页、
     窗口会重叠 → **必须按日期去重**（不去重 hs300 会被撑到 14165 根，真实 5279）。
   - **东方财富**（备源，A 股 + 港股）：带实时价，但 kline 路径**按路径封 IP**
     （2026-09-24 实测：CF 边缘三个 host 全 520，本机住宅 IP 连打后也被掐，同 host 的
     `/trends2/get` 却是 200）。所以只当备源；host 列表逐个试，**全失败时用
     `console.error` 留痕**（不要改回静默 return，observability 靠它）。
   - **中证指数官网 / 国证指数官网**（兜底，A 股）：编制方自己（沪深300 / 中证A500 /
     中证500 / 科创50 是中证指数公司，创业板指是国证指数），权威、边缘可达、免费，
     但**只有收盘后**才有当天数据 → 只能兜底不能当主源。两个坑：会给「请求起始日」塞一条
     OHLC 全 null、close=1000 的**占位行**（不滤掉会把 1000 当点位存进序列）；国证的日期
     要 `YYYY-MM-DD`、返回**倒序**。中证有 WAF：本机连打约 10 次即 403（低频单发没事）。
   - **新浪财经**（第四家独立公司，A 股）：1023 根上限、收盘后口径；JSON key **不带引号**。
   - **Yahoo**（美股 2 个 + 恒生指数的末位备源）：一直稳定。

   为什么是这个分工（被数据可得性逼出来的，别想当然地「一市场一源」）：Yahoo 对 A 股指数
   「有代码无历史」、对恒生科技只有 1 根 K 线；而**单点依赖东财，在它被封时会让 A 股/港股
   7 个标的集体退到兜底**（2026-09-24 上午就是这个形状，且当时兜底里还是盘中价）。

   ⚠️ 编排层三道闸门（`source.server.ts` 的 `fetchLive`），缺一不可：
   ①**失败冷却 5 分钟**（`sourceHealth`）：被限流的源越捶封禁越续期，让它歇 5 分钟；
   ②**同一源最多 1 笔在途 + 相邻 ≥1.2s**（`withSourceSlot` 串行队列）：并发突发正是被限流的
   形状，而 `loadDaily` 是 9 个指数并发的。槽位必须**同步预留** —— 「读 lastCall → sleep →
   写」的写法在同一 tick 里会被并发者读到同一个值、一起出发，节流形同虚设（实测踩过）；
   只预留槽位也不够（慢请求未返回时下一笔已出发），所以还要串队列。
   ③**连续性校验**（`series.ts` 的 `mergeRecentBars`）：各源只给「最近一段」（新浪 1023 根、
   腾讯单次 641 根），与本地全历史合并前要核对重叠日期（≥3 根、相对误差 <1e-5；
   两边各自的末根不参与校验 —— 可能是盘中价），对不上就拒源换下一个，防止某个源悄悄改
   口径把序列污染。跨源一致性由 `.smoke/check-sources.mjs` 常驻断言（实测最大相对误差
   3.2e-6；2026-09-24 用官方源仲裁过旧快照的几处历史错误，如恒生指数 2011-12-01
   收盘应为 19002.30、旧数据记成 18002.25）。

   ⚠️ **源方事后修正单个交易日会把整个源判死**（2026-10-10 实测）：Yahoo 回头改了
   2026-09-22 的收盘（NDX 由 nasdaq.com 官方数据确认新版才对：30732.40，旧快照记的
   30606.79 是错的两周前的值；SPX 同一天 7764.64 vs 旧 7774.39）。差别只有一根，
   但 `mergeRecentBars` 的语义是「整源拒绝」→ 美股两个指数从 9/24 起一路显示 `cached`，
   而 KV 写只在实时抓取成功时发生 → **永远自愈不了**（死锁：校验用的底座就是旧值）。
   修法：`node scripts/build-seed.mjs sp500 nasdaq`（并集合并会采纳源的修正，A3 对拍
   把差异逐根打印出来供人工确认），重新 build + deploy 让新快照进 bundle，**再把 KV 的
   `daily/<id>` 按新快照重写一次**（`wrangler kv key put … --remote`）—— 否则底座仍带
   旧值，校验照样拒。教训：**任何指数变成长期 `cached`，先 diff 源与本地的那几根重叠
   日期**，别去折腾取数代码。

10. **dev 与 build 互斥**。dev server 运行时跑 `vite build` 会争抢
    `routeTree.gen.ts`（"modified by another process"），且路由增删后 dev 会一直
    `ERR_LOAD_URL`。顺序：停 dev → build → 重启 dev。dev 刚启动的头几个请求可能
    502（worker 冷启动），重试一次再判断。

11. **部署：`wrangler deploy` 实际读的是 `dist/server/wrangler.json`**（vite 插件
    构建时从根 `wrangler.jsonc` 生成，worker 名、routes 等在 build 时刻固化）。
    改了根配置（worker 名、自定义域名、兼容日期等）**必须重新 build 再 deploy**，
    只改根配置直接 deploy 无效。自定义域名 `index.aiconductor.top`
    （`routes` + `custom_domain: true`，自动建 DNS + 证书）；配置了 `routes` 后
    workers.dev 预览地址默认停用（404），要两个都活需显式 `"workers_dev": true`。

12. **「触发关注」与 `signal.tone` 是两件事，判定的唯一处只有一处**。
    「是否触发」= 是否跌破该指数**标定水位**，由 `stats.ts` 的 `waterTriggered()` 唯一定义，
    首页的「N 个指数触到标定水位」与每一行的状态词、详情页的「值得关注」标签
    （`status.waterTriggered`）、`/api/*` 的 `actionable` **必须都调它**。
    而 `signal.tone`（cold/cool/neutral/warm/hot）只看**该时期内的相对分位**，
    不含统计优势，只配颜色和文案。两套口径曾各自实现：2026-09 科创50 的 −4%
    浅水令它们公开分歧（API 说 actionable=true、页面「触发关注」显示 0 个）。
    判据：纳斯达克100 的 dev200 至今没有水位，**那个口径永远不该被算作触发** ——
    改用分位口径就会把它重新算成「值得关注」，直接达反产品的诚实性立场。
    `.smoke/check.mjs` 里对此加了两条状态无关的哨兵：①`actionable` 必须等于
    `flags` 里那两个阈值的比较本身（不依赖当天涨跌，谁把判定换成分位口径都会响）；
    ②`/api/nasdaq` 的水位必须是 `-10 / null`（2026-09 补的 dev60 不许再被清空）。

    ⚠️ 2026-09 踩的坑：这个标记当时**只存在于详情页**，总览的行里没有 ——
    `waterTriggered` 在总览页仅被用来数了个 Hero 总数。于是用户看到「触发关注 1 个」
    却找不出是哪一个，而同行渲染的状态标签用的是分位口径（那行还写着
    「中性区 · 无极端信号」），两个口径公开打架。另有两个同源现象：
    ① 排序只认 dev200（`to200`），所以已经跌破 dev60 水位的指数会被排到第 8 位，
    等于把 dev60 触发当成不存在；② 详情页的 SummaryStrip 也只显示 dev200 的距离，
    于是会出现「到 -16% 水位还需跌 17%」和「值得关注」同时出现在一屏。
    ① **已于 2026-09 修掉**（改用 `distanceToAction()`，两个口径一起看）；
    ② **2026-12 改版后已不存在**：旧版的 `SummaryStrip` 与它那个「dev200 优先」的
    `use60` 已删除（全仓无引用）。现在详情页头部只写**一条**状态句
    （「已进入 N 日水位」/「未进入水位」），距离与口径只出现在第三个指标格里
    （「还需跌 x%」），同一屏不重复。

    ⚠️ **首页文案是状态，不是事件**：「N 个指数触到标定水位」说的是现在
    （曾写「今天 N 个进入水位」——数据里没有“新进入”这个概念，而通知 worker 只在
    状态变化时推，两个渠道会公开矛盾）。要加「新进入 N 个」得先在 `OverviewRow`
    里加字段并抬 `CACHE_VERSION` / `payload/vN`，见计划 §6.1。
    同理，分组标题是「已到标定水位」而不是「需要你注意」—— fragile 的行不能被
    框进行动语气；侧栏状态点只有两色（钢蓝 = 触到、浅灰 = 未触到），证据级别
    不进侧栏（三色编码要图例才能懂，而图例就是又一个要读的元素）。

    ⚠️ **「哪条水位最近」全站只有一个实现**：`stats.ts` 的 `actionBinding()`
    （详情页、首页、浮窗、`/api/all` 都读它；距离按价格口径，见第 6 条）。
    2026-12 之前是两套：网页的
    `bindingLevel()` 只看下跌侧两条、浮窗的 `actionBinding()` 看四条，于是标普500
    在网页上是「距 60 日 -7%」、在浮窗上是「200 日均价（上涨侧 +16%）」——
    同一份数据两个答案。`bindingLevel()` 已删除；`OverviewRow` 也随之去掉了
    `to60` / `to200`（那是它的入参）。改这条规则就是在改公共契约：
    详情页头部（「未进入水位」）、首页的「还需涨/跌」、
    浮窗的 `binding` 都会跟着变。

    现在首页触发行都渲状态词，位置固定在名称之后、数字之前。
    `.smoke/check.mjs` 有一条交叉断言把「触发行数」与「`/api/all` 的 actionable 数」
    钉成 1:1 —— 单看路由断言发现不了「两侧各自都能拿出来、但彼此没关系」这种问题。

    ⚠️ 数标记靠的是 `data-water-trigger="<级别>"` 属性，**不是文案**：2026-09 重标后
    标记措辞随证据级别变（robust/eraOnly 写「值得关注」、fragile 写「证据薄弱」），
    数文案的哨兵会因为改措辞而误报。级别取**实际触发的那条**（`triggerLevel`），
    与排序、详情页水位格同源；不要再从「离得最近的那条」反推（见 `.smoke/check-grades.mjs`
    的对照组）。

13. **数据兜底是四级链，`DailyData.source` 有三态**。顺序：
    内存缓存（实时，≤20min）→ 平台缓存 Cache API（实时，≤20min）→
    **KV `DAILY_DATA`（上次成功抓取）** → 内置离线快照（构建产物）。
    `source` 取值：`live` / `cached` / `snapshot`，**每一态都必须在 UI 上显式标出**
    （首页触发行 / 最近 3 行的「缓存 · 10-10」「快照 · 09-18」、顶栏的「N 个缓存 / 快照」、
    详情页 meta 行的「· 缓存 / 快照」）—— 兜底数据冒充实时是诚实性问题。
    ⚠️ 行内日期：`cached` 用 `fetchedAt`（那确实上次成功抓取）；`snapshot` **必须用
    `row.date`**——快照的 `fetchedAt` 是「本次读快照」的时刻，实测日经225 的快照内容是
    09-18 的、`fetchedAt` 却是今天，写成「快照 · 12-04」等于把两个半月前的数据说成新的。
    顶栏也不再用 max 冒充全部：末根收盘不唯一时显示区间（`数据 09-18 ~ 12-04 ·
    最新一次抓取 12-04 22:05`），`check.mjs` 的「数据日期区间」由 `/api/all` 独立推出期望值。
    为什么要有 KV 层：内置快照是构建产物，只在重新部署时才变，所以只用它兜底
    等于「实时源挂了就一直显示上次部署那天的数据」。KV 把兜底基准改成「上次成功抓取」。

    ⚠️ **KV 里存的必须是「已收盘」的那根 K 线，不能是盘中价**（2026-09-24 修）。
    实时源在盘中就会把当天那根日线放进返回里，它的「收盘价」只是当时的现价。
    旧实现按「lastDate 推进」去重，于是存下的是当天**第一次**抓到的盘中价，
    之后一整天不再更新：实测线上 KV 里是 9/23 10:00 的盘中价（沪深300 4532.28
    vs 真实收盘 4517.28，中证A500 5616.10 vs 5596.18）。危害不止是数字不准 ——
    创业板指 / 科创50 的 60 日水位都是 −4%，用盘中价算是 −3.97 / −3.74（不触发），
    用真实收盘算是 −4.15 / −4.13（触发），**判定会翻面**。
    现在写入前先调 `calendar.ts` 的 `dropIncompleteLastBar()` 砍掉没收盘的末根，
    去重键也改成（末日, 末根收盘价）：盘中全程不写、收盘后写一次，~10 写/天，
    旧记录（末日相同但收盘价不同）会在下一次成功抓取时自愈。

    两个坑：①KV 写只在（末日, 收盘价）变化时才真写（免费额度 1000 写/天，
    不做去重会到 720 写/天）；②`cloudflare:workers` 的 import 必须带 `@ts-ignore` ——
    模块声明来自 `wrangler types` 生成的 `worker-configuration.d.ts`，而它在
    `.gitignore` 里。（2026-09-22 复核：把该文件移走后 `tsc --noEmit` 实测零错误，
    所以「干净仓库会挂」这句现在不成立；但新增 `*.server.ts` 时仍别依赖那个文件里的
    类型 —— `notify/index.ts` 为此手写了 KV 的结构类型，照那个写法办。）
    改 payload 结构或 `source` 枚举时，缓存版本三处同步（见上一条）。

14. **「走势 ↗」是站外外链，用新标签页打开 —— 不要改成新窗口**。URL 存在 `registry.ts` 的
    `chartUrl`（百度股市通：A 股 `ab-<代码>`、美股 `us-<Baidu代码>`，注意标普是
    `us-SPX`、纳指100 是 `us-NDX`；港股 `hk-<Baidu代码>`、日股 `jp-<Baidu代码>`，
    注意恒生科技在百度是 `HZ2083` 而非 `HSTECH` —— 与东财/Yahoo 的代码不同；拿不准时查 `https://finance.pae.baidu.com/selfselect/sug?wd=<名字>`，
    返回里 `type=index` 那条的 `code` + `market` 就是要用的），由 `ui.tsx` 的
    `ChartLink` 统一渲染：`<a target="_blank" rel="noopener noreferrer">`，零 JS，不走客户端路由、不预加载。

    曾经按需求做过一版「`onClick` 里 `window.open` + width/height 特征强制开新窗口」
    （标签页还是窗口本是浏览器策略，HTML 没这个开关，只能这样强制），**用户实测后明确要回标签页，
    已移除**。两个别踩回去的理由：①. 开新窗口要带尺寸特征，而 features 里一旦包含 `noopener`，
    `window.open` 无论成败都返回 null，调用方就分不清「开窗成功」与「被弹窗拦截」，
    会把两种相反的处理都做错（会窗口+标签页各开一个）；②弹窗拦截器是真实存在的失败模式，
    纯 `<a>` 没有这两个问题。

    它**不参与任何取数与计算**，也不进 payload —— 所以总览页是现查 registry，
    而不是把 URL 塞进 `OverviewRow`（那要同步递增缓存版本，白增成本）。
    另一个坑：总览移动端卡片的外链必须是卡片 `<Link>` 的**兄弟节点**，
    不能嵌进去（`<a>` 套 `<a>` 是非法 HTML，hydration 会报错）——
    所以卡片样式留在外层 `<div>`，别把两个链接合并回一个。

15. **触发通知是独立的 Cron worker，不是站点的一部分**。`notify/`（`index.ts` +
    `wrangler.jsonc`）跑在自己的 worker `index-deviation-notify` 上，每工作日
    UTC 02:00 与 07:20（北京 10:00 与 15:20）各读一次 `/api/all`，
    **只在触发状态发生变化时**推送到微信。

    ⚠️ **cron 只是闹钟：哪天、哪个时点算数由 `index.ts` 的闸门决定**（2026-10-12 改的
    分工，见下）。配置里是 `0 2 * * *` / `20 7 * * *`（**每天**两次，星期字段刻意留 `*`），
    周末与窗口外的触发在代码里跳过。

    为什么必须独立：站点 worker 的 `main` 是 `@tanstack/react-start/server-entry`
    （框架托管入口），没有地方挂 `scheduled` handler。所以它只依赖一个公开 HTTP 接口，
    不 import 站点任何代码（也解析不了 `~/*` 别名），三个格式化函数因此手抄了一份。

    九条不能改的约束（细节与理由写在 `notify/index.ts` 文件头，⑧⑨ 见下面
    2026-10-12 那条）：
    ①「是否触发」直接用接口的 `actionable`，**不许在 notify 里重算** —— 那会造出
    第二套判定，站点刚为同类问题返工过；②**同一件事最多推 2 次** —— 状态变化时推第 1 条，
    下一个时间点若仍未变再推 1 条「再次提醒」，之后静默；计数存 KV 的 `pushes`，
    **状态一变就归零重算**（它是「同一件事」的计数，不是「今天」的计数）；
    ③**「推送成功」≠「送达」**：虾推啥对错误 token 也返回 `HTTP 200 + code 200`
    （2026-09-22 实测，连完全瞎编的 token 也一样），所以能发现的失败只有
    网络层异常 / 非 200 / 响应 code ≠ 200；④先推、后写 KV —— 顺序反了的话，
    一次网络抖动就会把「新触发」记成已通知，通知永久丢失；⑤所有出网请求必须带
    `AbortSignal.timeout` —— 实测网络挂起时 `fetch` 会一直挂着，整个 cron 卡死且毫无日志。

    ⚠️ **第六条（2026-09-24 加）：数据不可信时宁可不报。** `/api/all` 每个指数都带
    `meta.source`（`live` / `cached` / `snapshot`）与 `meta.fetchedAt`。判定前先过
    `trusted()`：`source !== 'live'`、或 fetchedAt 超过 3 小时（防「标着 live 但是旧值」
    那类 bug）→ **不参与判定，沿用上次已知状态**（既不报「新触发」也不报「已解除」），
    状态消息只报可信指数的变化、并加一行尾注说明有几个没判。
    线上假信号就是这么来的：东财源被按路径封 → A 股全退到兜底 → 兜底里是前一日盘中价
    → 创业板指/科创50 的判定翻面 → 10:00 那次 cron 推一条假的「已解除 2 个」。
    另外：源挂掉时单独推一条「数据源异常」提醒（20 小时冷却，存 KV 的 `staleNotifiedAt`）
    —— **静默不等于正常**，但也不能每个 cron 都推。
    「再次提醒」也受这条约束：它说的是「现在还在水位下」，数据不可信就不说。

    另一个已定的行为：**提醒只在「当前确实有指数在水位下」时发** —— 最后一条若是
    「已解除」、现在一个都不在，再提醒一次「当前触发 0 个」是纯噪声。

    改频率：`wrangler.jsonc` 的 `crons`（UTC，+8 得北京时间，**只写钟点、别写星期**）
    + `index.ts` 的 `SLOT_UTC_MINUTES`（约定时点）/ `MAX_PUSHES`，然后重新部署。

    自检：`node .smoke/notify-check.mjs`（全程离线，不发真微信，可重复跑）。
    改通知逻辑后必跑；改文案也要跑，它分两轮断言二十个场景：
    第一轮 ①~⑰ 状态迁移 —— 其中 ⑩~⑮ 专测「数据不可信」那几条（含 ⑬：已触发指数退成
    不触发的缓存数据时**不得**推「已解除」），⑯/⑰ 专测 2026-10-10 加重试后的两个方向
    （503 一次要重试并照常推送；一直失败要抛错且不写 KV）；
    第二轮 ⑱~⑳ 闸门：北京周日、窗口外（用的是线上残留触发那个真实时刻 05:24）
    必须**跳过且不取数**，窗口内必须照常判定推送（后半条是防「闸门把正常触发也拦了」）。
    触发时刻由 `TEST_FORCE_SCHEDULED_TIME` 钉死（`--test-scheduled` 没法自己指定
    scheduledTime，永远是 now）—— 没有它就只能等真实的星期与钟点凑巧。
    桩侧断言（`stub: [/正则/]`）用来证明「注入的故障真的发生过」，否则重试分支会被空验。
    写新断言时记得它可以配 `workerNot: [/正则/]`、桩侧也可以配 `stubNot: [/正则/]`
    做反向断言，否则「不该推」这类用例只能靠推送次数间接验证。

    ⚠️ **2026-10-10 事故：整天没通知，两个原因叠在一起**（细节写在本轮提交正文）：
    ① 上一轮排查时用 `* * * * *` 的 cron 做实时调试，改回正常 cron 之后
    **每分钟的触发没有消失** —— Cloudflare 的 schedule 记录与实际触发不一致
    （`GET /workers/scripts/index-deviation-notify/schedules` 只返回两条，worker 却仍
    每分钟被叫醒，跑的还是最新版本的代码）。它每分钟打一次 `/api/all`，把站点 worker 的
    CPU 预算抽干 → `/api/all` 持续 `503 error code: 1102` → 本 worker 每次都抛错、
    KV 一直不更新。**修法是重新 `wrangler deploy -c notify/wrangler.jsonc`**
    （实测约 6 分钟后收敛），然后用 `wrangler tail index-deviation-notify` 确认不再有
    非 cron 时点的调用。注意：直接 `PUT /schedules` 改记录**不会**让新 cron 生效
    （试了两次，等 15 分钟也没触发），换 cron 一律走 deploy。
    ② 站点在 Workers 免费版上跑，CPU 有额度且是 isolate 级突发预算：命中缓存时每请求
    十几毫秒，冷算一次 `/api/all` 要 100~400ms，重负载下约 1/4 的请求会被砍
    （`cpuTime: 10ms → exceededCpu`，表现为 503/1102）。单发没事（实测 10/10 成功），
    并发打会倒一片。所以 ⑦ 要求取数带重试。

    ⚠️ **2026-10-12：配置里的 `1-5` 三周都没按预期跑 —— 周五从不触发，周日却跑**。
    实测三天周五（09-25 / 10-02 / 10-09）零触发、三个周日（09-27 / 10-04 / 10-11）
    各两次。这是 cron 星期字段的「差一位」静默 bug（Cloudflare 自己的博客记过同一件事：
    几套解析器各解释各的 DOW，用户填的周一到周五在后端变成周日到周四），所以不再赌它：
    **cron 每天响两次，工作日与两个时点由代码判定**（`timeGateReason()`，北京时间周末跳过 +
    UTC 02:00/07:20 ±45 分钟窗口）。同一天还发现平台上一个**残留触发**：10-11、10-12
    每天 05:24 UTC 各一次，而 `GET …/scripts/…/schedules` 里只有两条 —— 窗口闸门把它
    挡在取数之前，不再让它消耗「再次提醒」的额度（这是本文件里第三次见到
    「schedule 记录与实际触发不一致」）。

    ⚠️ **每次触发都留一条运行记录**（KV `last-run-v1`：cron 串、scheduledTime、
    判定还是跳过、跳过原因、本轮推了什么、触发集合）。理由：`wrangler tail` 在
    「worker 根本没被调用」和「tail 没连上」两种情况下都是静默（实测盯 100 秒零输出，
    差点把排查带进死胡同）。用户再问「今天为什么没推」时，先看这条记录。

    **排查「通知不响」先用工具问一遍**：`node .smoke/notify-audit.mjs`（**只读**）
    一次打印 cron 记录、近几天的实际调用点（标出窗口外触发与缺失的工作日时点）、
    KV 状态与上次运行记录，异常时退出码 1。
    它替代了原来的手工三步 —— 因为第①步「先 tail 看日志」在「根本没有触发」时是
    静默的，会白花时间。然后再按需下钻：
    ① `curl https://index.aiconductor.top/api/all` 看是不是在返 503/1102；
    ② `wrangler kv key get last-run-v1 --binding ALERT_STATE --remote -c notify/wrangler.jsonc`
    看上一次触发干了什么（**必须带 `--remote`**，否则读的是本机开发 KV —— 本轮就被
    这个骗过一次）；③ 真要看日志再用 `wrangler tail index-deviation-notify`
    （注意它只在**有触发时**才有输出）。

### 新增一个指数（最短路径）

总览、详情、API、离线兜底会自动生效，无需新增页面。
但下面 8 处必须手动接线 —— 前 4 处是数据链路（漏了页面就 500），
后 4 处是断言与文案（漏了不会报错，但会静默不覆盖 / 数字写错）。
**若是新增一个市场，后面还有 4 处。**

**数据链路**

1. `registry.ts` 的 `INDICES` 加条目（id / symbol / market / `providers`（数组，取数优先级）/ currency /
   liveSince / chartUrl 外部走势页 / 标定后的 action 水位，未标定写 `null`），
   并同步 `IndexId` 联合类型；
2. `src/data/<id>-daily.csv` 加离线快照；
3. `source.server.ts` 的 `SEEDS` 加一条 `?raw` 导入；
4. 跑 `node scripts/build-seed.mjs <id>` 生成快照（清单已从 registry 的 INDICES 推导，
   不用再手改 TARGETS；它会自动与旧快照对拍、并合并保留旧的回溯段）。

**断言与文案**
5. `.smoke/check.mjs`：`checks` 表补路由断言，**同时**在 `apiPaths` 加 `/api/<id>`，
   并把 `/api/all` 的 `json.count !== N` 断言 +1；
6. `scripts/verify.mjs` 的 `INDICES` 手抄表加条目（它故意不引用 registry，
   靠人抄来保证「独立复算」的独立性 —— 漏了就不会校验新指数）；
7. `src/routes/_shell/index.tsx` 首页与 `.smoke/check.mjs` 首页 needles 里的 9 个指数名
   （首页那张列表必须含全部指数：它是到达每个详情页的唯一入口）；
8. `src/routes/_shell/method.tsx` 的「数据与更新」段（覆盖标的、市场数、数据源）；
   另：`.smoke/calibrate.mjs` 的 `LIST` 也有一份手抄清单，漏了不会报错、
   只是那个工具静默地少覆盖几个标的。

**新增市场另需 3 处**（漏了时代分段会全部落到美股口径上，不会报错）：

1. `types.ts`：加 `ERAS_XX` 常量、挂进 `ERAS_BY_MARKET`、把 `EraId` 与 `ALL_ERA_IDS` 补齐；
2. `search.ts` 的 `eraParam` 与 `service.ts` 的 `ERA` 两处 `z.enum` 同步；
3. `registry.ts` 的 `MARKET_LABEL` 与 `currencySymbol` 的 `CURRENCY_SYMBOL` 表
    （注意 `¥` 同时属于人民币和日元，新币种要想清楚怎么消歧 —— 日元的 `JP¥` 就是这么来的）。

市场**不用再加颜色**：2026-12 定稿后市场只是文字标签（红涨绿跌 + 钢蓝信号 + 琥珀可信度
已经占满色相）。`app.css` 的 `--color-market-*` 与 `Tag` 的 cn/us/hk/jp tone 已删除，
不要再加回来 —— 那会让「A 股红」和「涨/过热红」撞车。

最后 `node .smoke/calibrate.mjs` 标定水位；`--check` 会**直接读 registry 的 action 值对拍**，
不一致就退出码 1。**改水位必须让 `--check` 通过** —— provenance 从此由命令保证，不靠注释。

✅ **2026-09 已完成**：标定工具与 registry 的口径已经统一（都是「60 日超额 + 两半段」，
见第 4 条），`calibrate.mjs` 的旧「20 日绝对胜率」口径已删除。下面这段保留的是**重标前**
的体检结论 —— 它解释了为什么要改规则，读它比读规则本身更能理解这个产品处在什么水平：

- **旧口径没有区分度**：26 个候选指数（A 股宽基/红利/行业 + 港股 + 美股 + 欧日印巴澳）
  里 22 个（85%）都能标出 dev60 水位。一个放过 85% 的筛子不叫筛子。
- **旧口径经不起分段**：水位表里只有 3 个三段都成立、2 个在后半段直接翻负。
- **弱显著是常态而不是例外**：按独立信号数做的单侧检验，p 值大多落在 0.1~0.35。
  **别拿 p 值去单独推翻某一个水位** —— 要改就整表一起改。

重标（新规则）后的现实是：**18 格里只有 4 格 robust，10 格样本外已翻负**
（删日经225 前的 20 格口径是 4 / 3 / 12 / 1；n225 两格都是 fragile，故删后只少 2 格 fragile）。
这不是标注失误，是实测结论 —— 整个水位体系处在弱显著水平，**任何一格都不该被当成
「统计上已验证的买卖信号」来读**。所以 UI 用 `TRIGGER_LABEL` 把措辞与证据级别绑定。

每个指数的水位来源、段数与局限都写在 `registry.ts` 标定结果表及其后的 ⚠️ 段落里，
改任何一个水位前先把那几段读完。

## Windows 桌面浮窗（windows/float）

屏幕右下角的常驻小舌：**平时只有一条 40×12 的边缘把手，有指数刚变了才亮一条，点一下就确认。**
**只读 `/api/all`，不做任何判定。** 规格 `docs/proto/float-spec.md`（v2），
视觉定稿 `docs/proto/float-n2.html`。

技术栈：.NET Framework 4.x + WinForms，用系统自带的
`C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe` 直接编译成单个 exe
（**约 100 KB，无 dotnet SDK / MSBuild / VS 依赖**）。C# 5：无字符串插值、无 `?.`、无 `nameof`。

```text
windows/float/
  build.cmd      一行编译（csc /target:winexe /win32icon）
  Program.cs     入口：单实例 Mutex、DPI 感知、--selftest / --dump / --base= / --interval=
  FloatForm.cs   窗口：无边框、TopMost、全自绘、三态（暗/亮/展开）、详情卡、拖动、右键菜单
  AppState.cs    轮询与状态机：退避、数据三态、state.json 的唯一写者（acked/ages/常亮）
  EventTracker.cs 纯逻辑：事件差集、确认、老化记账、序列化（可被 --selftest 直接验）
  ApiClient.cs   WebClient + 30s 硬超时 + 解析 → FloatSnapshot
  Json.cs        迷你 JSON 解析器（不引 System.Web.Extensions，否则 exe 涨到 200 KB+）
  Models.cs      IndexRow / FloatSnapshot + Fmt（偏离度格式化、北京时区、口径标签）
  SelfTest.cs    --selftest 的 64 条纯逻辑断言
  Motion.cs      纯逻辑：弹簧积分、生长进度、圆角命中（动画与点击穿透共用）
  AutoStart.cs   HKCU Run 键读写
  stub.mjs       本地 /api/all 桩，按场景返回（验三态/事件，不用等真实触发）
  shot.ps1       截一张浮窗（按 pid 枚举窗口 + DPI 感知）
  click.ps1      PostMessage 投递一次单击
```

### 客户端零判定（硬约束）

是否触发读 `actionable` / `flags[].triggered`；该看哪条均线读 `binding`
（`dev60` → 「60日均价」，`dev200` → 「200日均价」）；数据是否新鲜读
`meta.source` + 3 小时（与 `notify/index.ts` 的 `trusted()` 同口径）。
**客户端自己比一次阈值就是第二套判定** —— 站点为此返工过（架构第 12 条）。

`/api/all` 的 `binding` / `bindingDev` / `triggeredSide` 是专为浮窗加的
（`stats.ts` 的 `actionBinding()`）。改这三个字段或它们的语义，
**必须同步抬 `CACHE_VERSION` 与 `payload/vN`** —— 结构变了 key 不变，旧负载会一直被命中。

### 三态与确认（v2）

**暗（40×12 小舌，命中 40×40）/ 亮（252×40）/ 展开（252×336），启动即贴工作区右下角（不留边距、位置不落盘）。**
暗态**没有 logo**：一条 40×12 的小舌 + 向上 chevron，贴着屏幕底边、右下直角；
可见的只有它，命中区是它上方的 40×40。屏幕上没有可读的字；有未确认事件、
数据不可信、或开了常亮模式才亮。

⚠️ **逐像素 alpha 为 0 的地方，系统不派鼠标消息**：`UpdateLayeredWindow` 的命中测试看 alpha。
小舌上方那 28px 是透明的，鼠标根本到不了；`Render` 先用 alpha=1 的近乎透明填充把
40×40 命中区「点亮」给系统看（肉眼不可见）。这是暗态把手能“看得见的只有 12，可点是 40”的前提。

`make-logo.py` 只生成 `IndexFloat.ico`（带圆角底，给资源管理器/任务栏）；
浮窗不再用 `Logo.png`（已删）。换图标 = 改 `make-logo.py` 的几何常量 → 重跑 → 重新 build。

事件 = **触发集合的变化**（相对「上次观测」，不是相对「上次确认」），
一次显示一条（`|bindingDev|` 最大的那个），其余用 `+N`。
**单击即确认**：点暗态、点亮态、点行看详情都算；确认后同一状态不再亮。
悬停不算、也不定时熄灭 —— 你不在桌前时它等你。

为什么不用「当前有几个触发」当信号：拿十个指数的 CSV 按 registry 的水位复算，
**任意一天有 44.3% 的概率至少一个触发**，一段平均持续 6~14 个交易日（恒生指数最长
连续 323 个），而折叠态轮播在 25.6% 的交易日里每 3 秒动一次。状态几乎恒定，事件才是信息。

老化的口径：按服务端给的 `date`（**数字**，20261202）计交易日，本机记录满 10 个
交易日算「长期」，不进头部涨跌计数、行照旧显示。

数值显示与网页的「60 日偏离 / 200 日偏离」列逐字一致（两位小数、正数带 `+`）。
v1 曾在浮窗里换算成价格差（−30.84 显示成「低 27%」），2026-12 改回 dev：水位、统计、
API、排序键全是 dev，另立一套会让阈值对不上、且显示值与排序键不同源。

头部计数是**阈值口径**（`5 个跌到低位`），不写「N 个信号」——证据级别只在站点侧，
浮窗没有 `EVIDENCE` 表，也不该复制一份。要让浮窗按证据点亮，得给 `/api/all` 加
`grade` 字段并抬两个版本号，是另一件事。

不可信期间**不判定、不产生事件**（与 `notify/index.ts` 的 `trusted()` 同口径）；
从不可信恢复后的第一批只 `Rebase` 基线、不报事件 —— 否则「快照里的旧集合 → 实时的
集合」会被当成一串真实的触发/解除。不可信时点确认是空操作（窗口照常收起，`acked` 不动）。

### 过渡动效与逐像素透明（v3）

三态之间不再瞬切：**窗口尺寸固定**（252×336 + 22px 阴影留白），浮窗是画在
`UpdateLayeredWindow` 位图里的一个圆角矩形外壳，按弹簧长大/缩回；内容按**最终尺寸**
画进两张图层（亮 252×40 / 展开 252×336），贴住正在生长的左/上边缘，只被外壳裁出来。

- 弹簧：`Motion.Lively()` = ζ 0.78 / 响应周期 0.28s，实测过冲 1.3%、稳定约 330ms
- 帧循环：`System.Threading.Timer`（5ms）+ `timeBeginPeriod(1)`，按**墙钟**积分；
  静止时 `Change(Infinite)`，零重绘
- 交叉淡入：暗→亮 亮层从第一帧就是实的（贴边滑出）；亮→展开 两段错开（0~28% / 12~50%）
- **`aDark` 只在 `fromMode == Dark` 时非零**：亮→展开、展开→亮都不该出现把手。
  曾经无条件从 1 开始淡出，结果是「向上弹出时中间过程冒出一枚 logo」（用户实测抓到）
- 减少动画：`SPI_GETCLIENTAREAANIMATION` 关掉时直接瞬切（前庭敏感人群的伤害是真实的）
- 命中：`WndProc` 对 `WM_NCHITTEST` 返回 `HTTRANSPARENT`，否则包围盒在桌面右下角
  留一块看不见却吃点击的死区

### 指针、颜色与版式（v3.3）

- **暗态是入口，不是仪表也不是应用图标**：40×12 小舌 + 向上 chevron，没有 logo、不画阴影；
  圆角 6（12 高 = 圆头；`BuildPath` 短边等于直径也走弧线，别再退成直角）。
  命中区是 40×40；hover 小舌提亮 + chevron 变亮 + 手形。原型 `docs/proto/float-handle.html`。
  品牌留在 exe 图标（温度计）和展开后的面板里。
- **抗锯齿**：`canvas` 的 `SmoothingMode` 默认是 `None`；外壳 / 阴影 / 描边 / chevron 必须
  `AntiAlias`，否则三种形态的圆角都是硬台阶。图层文字的 ClearType 在 `Prep` 里单独设，互不影响。

- **常态没有状态点**：只有快照（灰）/ 过期 / 断开（琥珀）才画；它编码的每个状态都
  已经有文字。**蓝只表示「可操作」**（详情卡链接、菜单勾选），不再兼作状态色；
  `+N` 用中性小 chip，不借琥珀。详情卡里只有 binding 那条、且确实触发时才上色。
- **hover**：行 / 头部 / 脚注 / 链接提亮 4~6% + 手形光标，离开恢复；只在命中态变化时
  重画一次，不加过渡。鼠标从体内移到透明区时 `WM_MOUSELEAVE` 不会来（包围盒没变），
  所以在 `WM_NCHITTEST` 的 `HTTRANSPARENT` 分支里清悬停。
- **亮态写方向词 + 绝对值**：`沪深300 低 11.20%`。裸 `-11.20%` 没有列头，会被读成
  「跌了 11.20%」；`低 -11.20%` 是双重否定。
- **展开 252×336**：头/脚同为 38，上下对称；脚注不再画分隔线（分组交给留白）。
  头部「数字粗一档、说明暗一档」，用字重拿层级，不放大字号。
- **右键菜单与面板同材质**：自绘暗色 Renderer（同底色 / 8px 圆角 / 同字色 / 蓝色勾选），
  位置先按 `WorkingArea` 夹一遍 —— 贴右边时默认会顶到屏幕最后一列像素。

### 踩过的坑（都实测过）

1. **编译前必须先退出正在运行的 exe**，否则 `CS0016 另一个进程正在使用此文件`
2. **`build.cmd` 必须全 ASCII**：UTF-8 写中文注释时 cmd 按 GBK 解析，括号块断行，
   报 `'exist' 不是内部或外部命令`
3. **`WebClient.Timeout` 对异步方法无效**：配了 15 秒实测挂了 **85 秒**才返回，
   `正在获取…` 一直转。必须 `Task.WhenAny` + `CancelAsync` 兜底
4. **`QUNS_BUSY(2)` 不等于全屏**：窗口最大化、系统「忙」时也返回 2，浮窗会每 5 秒
   隐藏/显示来回闪。只认 3（D3D 全屏）和 4（演示模式）
5. **截图脚本必须自己 `SetProcessDPIAware`**：PowerShell 默认拿逻辑坐标，窗口在物理坐标上，
   按逻辑坐标裁右下角根本截不到（曾一度以为窗口没显示）
6. **颜色只回答「有没有到极端」**，不回答涨跌：只有 `actionable` 才上色，
   否则科创50 涨 0.05% 也是红的，看着像「到极端了」
7. **拖动阈值 3 逻辑像素**：低于它算点击，否则点一下展开会顺带把窗口挪偏
8. **部署时 `workers/routes` 需要 Zone 权限**：token 有 Account 级的 Workers Scripts
   但没有 `Zone → Workers Routes · Edit` 时，脚本能上传、最后更新路由那步报
   `No access to the specified resource`。不影响已绑定域名的服务，但改路由会失败
9. **`date` 是数字不是字符串**：`Json.GetStr` 读它会回落成空串，症状是「本机记录」
   永远停在 1 天且不报错。用 `Json.GetScalarText`
10. **自动化验浮窗不能用 `Process.MainWindowHandle`**：它是 `WS_EX_TOOLWINDOW` +
    `ShowInTaskbar=false`，那个属性返回 0，会误判成「窗口没显示」。按 pid 枚举顶层窗口
11. **点击注入用 `PostMessage` 而不是 `mouse_event`**：自动化环境里真实鼠标事件会被
    前台窗口吞掉，测出来「点没反应」却分不清是我们的代码还是注入失败。但**拖动**必须
    移动真实光标（`SetCursorPos`）—— `OnMouseMove` 读的是 `Cursor.Position`，只发消息拖不动
12. **（已废弃）窗口形状必须靠 `Region` 裁，不能只改自绘路径**：只改 `GraphicsPath` 的话，圆角
    之外的三角形会被 `BackColor` 填成深色，看着仍是方的（v1 一直是这样，没人发现）。
    现在裁成「三个圆角 + 右下直角」，还要显式 `DwmSetWindowAttribute(33, DWMWCP_DONOTROUND)`，
    否则 Win11 会再给右下角磨一次圆。`Region` 算错的后果是**整个窗口不可见且不报错**，
    所以设之前先验路径尺寸（Bounds 必须覆盖窗口 90% 以上）
13. **`Region` 裁圆角是二值掩码，一定有台阶**：实测角点 alpha 只有 `0 → 255` 一跳，
    同一条路径直接填充则有 `40 → 96 → 183 → 247` 的渐变。40px 的块上肉眼可见，
    所以 v3 换成了逐像素 alpha（`WS_EX_LAYERED` + `UpdateLayeredWindow`）
14. **`new Bitmap` 默认 96 DPI**：`Graphics.FromImage` 用它把 pt 折成 px，125% 屏上
    9pt 会算成 12px（该 15px），又小又糊；必须 `bmp.SetResolution(96*scale, 96*scale)`，
    `DrawImage` 也才会 1:1 直通（否则双三次重采样 = 一层薄雾）
15. **透明位图上 GDI+ 会静默退回灰度抗锯齿**（ClearType 要求不透明背景）：图层必须
    先铺一条和外壳同色的底色再画字，否则整块文字比老版本发虚
16. **`HTTRANSPARENT` 是跨进程有效的，但 `PostMessage` 绕过了命中测试**：自动化验证
    点击穿透要用 `WindowFromPoint`（它会走 `WM_NCHITTEST`），别用投递点击去试
    —— 投递的消息与真实鼠标输入不是同一条路径，测出来的结论是假的
17. **逐像素 alpha 为 0 的地方，系统不派鼠标消息**：`UpdateLayeredWindow` 的命中测试看 alpha。
    暗态可见的只有 40×12 小舌，命中区 40×40；小舌上方 28px 全透明，鼠标根本到不了。
    `Render` 先用 alpha=1 的近乎透明填充把 40×40 命中区「点亮」给系统看，肉眼不可见。
    不填的话，`WM_NCHITTEST` 写得再对也收不到消息 —— 现象是「点小舌上方没反应，光标也不变手形」。
18. **悬停态不能烘进图层缓存，命中也不能按「生长中那一截」算**（2026-12 修）：
    原先 `RebuildLayers` 把 `hoverBody` / `hoverHeader` 一起画进亮层与展开层，可同一张位图
    会被当成另一种形态复用（亮层 252×40 就是展开面板顶部那一条）。从把手点开时，暗态的
    `hoverBody` 在亮层里只是一个 300ms 的过渡，但那条比正文浅的顶栏会一直留着：表现为
    「鼠标没动、头部一直是悬停色」，动一下鼠标才消失。另有一层原因：
    `UpdateHover` 拿 `cur`（生长中的外壳）算命中 —— 动画起手那 15px 里光标必然落在头部高度
    以内，于是开局那一下 `SyncHover` 就把 `hoverHeader` 置成了 true。
    现在：提亮一律在 `Render` 里按帧画（`PaintHover`，不碰缓存图层），命中按 `target` 几何算，
    动画落定再 `SyncHover()` 一次（行数变化会改高度，命中的格子会变）。
    回归：`powershell -File probe-hover.ps1 -Exe .\IndexFloat.exe`（需 stub 跑在 4180）——
    ① 光标压在把手上展开，头部亮度必须等于移开后的；② 头部/行/脚注各只点亮自己；
    ③ 收起后小舌无残影、悬停仍提亮。旧版这条有 **1/3 概率碰巧过**（竞态），别拿单次通过当结论。

### 修改与验证流程

```cmd
cd windows/float
taskkill /IM IndexFloat.exe /F        :: 必须先退出，否则写不进 exe
build.cmd                             :: 出 IndexFloat.exe
IndexFloat.exe --selftest             :: 64 条断言，退出码 0 = 全过（离线、不联网）
IndexFloat.exe --base=http://localhost:4173   :: 连本地 preview 验证尚未部署的字段
```

验三态、事件、确认（不用等真实触发）：

```cmd
node stub.mjs                                   :: 另一个窗口，4180
IndexFloat.exe --base=http://localhost:4180 --interval=3
curl "http://localhost:4180/__set?name=one-add"  :: quiet/one-add/two-add/mixed/quiet2/snapshot/cached/stale
powershell -File shot.ps1 -Out s.png
powershell -File click.ps1 -X <屏幕X> -Y <屏幕Y>
```

- `--selftest` 是**唯一能离线自动验证**的部分（JSON 解析、偏离度格式化、时区、载荷形状、
  事件差集/确认/老化）
- ⚠️ **`--base` 不隔离 `state.json`**：测试实例和日常实例共用 `%APPDATA%\index-deviation-float\state.json`，
  切场景会改写 `acked` / `ages`。跑之前先备份、跑完还原。设 `APPDATA` 环境变量也没用
  （`Environment.GetFolderPath` 不认它，2026-12-04 实测踩过）。
- UI 只能靠截图目视：编译 → 运行 → 截图 → 看图。`shot-*.png` 与 exe 都在 `.gitignore`
- 实际用的那份是**部署副本** `D:\software\IndexFloat.exe`（重新编译后手动复制覆盖），
  仓库里的 exe 只是构建产物、不进 git
- ⚠️ **自启写的是全路径，副本一挪就静默失效**：2026-12 实测 `HKCU\...\Run` 指向
  `D:\桌面\IndexFloat.exe`，而那个文件早已不存在 —— 开机不会报错，只是永远不启动。
  换副本位置后在**新位置**跑一次 `IndexFloat.exe --autostart=on` 重写路径
- 开机自启写 `HKCU\...\Run`（值名 `IndexDeviationFloat`，**带引号**的 exe 全路径），
  不写 HKLM —— 不需要管理员权限。路径有空格时不带引号会被拆成「程序名 + 参数」，开机静默失败

### 验证边界

`check.mjs` 对**线上并发**跑会 503（免费版 Worker 的 CPU 预算被十几个并发请求打爆），
报出的 FAIL 是假阳性 —— 线上只能串行单发验证，`check.mjs` 留给 preview 用。

## 文档维护约定（常驻，不删除）

当本文档缺失/过时导致你走弯路时，在任务收尾顺手更新对应章节，只改受影响的最小范围。
公共接口、命令、目录约定变化必须同步更新；一次性的会话经验不写入，只收下次还会踩的坑。
