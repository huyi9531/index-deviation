# index-deviation-agent

告警分诊 worker（方案 `.agents/plans/2026-11-16-agent-triage-zero-context.md`）。
一个指数一个 Durable Object（`getByName(indexId)`，自带 SQLite），只经 service binding
被 `index-deviation-notify` 与站点调用，**没有公开地址**（`workers_dev: false`）。

## 本地跑

```sh
cd agent
npm install
printf 'AGENT_SECRET=local-dev-secret\n' > .dev.vars   # gitignored
npm run dev                                            # http://127.0.0.1:8787
```

两个本地坑（都实测过）：

- 模型走 **DeepSeek 官方 API**（`https://api.deepseek.com`），本地跑需要
  `DEEPSEEK_API_KEY`（写进 `.dev.vars`）——`wrangler secret put DEEPSEEK_API_KEY` 只管线上。
- 本机的 `env.AI` remote 代理不可用（直接 `env.AI.run` 会返回 internal error），
  所以不要再把模型路径挂在 Workers AI 上。
- 仓库根一旦 `vite build` 过，`.wrangler/deploy/config.json` 会让 `wrangler dev`
  报「同时存在用户配置与 deploy 配置」；把它挪走再起。

## 测试

```sh
node --test src/settle.test.mjs     # 纯函数，零网络
```

## 部署（未做，等验收）

```sh
wrangler secret put AGENT_SECRET -c wrangler.jsonc
wrangler deploy -c wrangler.jsonc
```

模型 ID 在 `vars.DEEPSEEK_MODEL`（默认 `deepseek-flash` = DeepSeek-V4.1-Flash）。
`reasoning_effort` 必须留在 low：默认 high 时 200 个 token 会全被 reasoning 吃掉、
content 为空（实测）。

## 已知约束

- Durable Object 的 SQLite **不允许 `PRAGMA user_version`**（`not authorized: SQLITE_AUTH`），
  版本号存在 `ag_state` 的 `schema_version` 行里。
- 表前缀 `ag_`；`pi_` 留给 PiHarness 自己的会话表。
- `DAILY_DATA` 是**只读**绑定：只读 `daily/<id>` 的 `dates` + `closes`，
  用于结算与 falsifier 判定，不写、不算偏离度。
