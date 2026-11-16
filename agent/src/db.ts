/**
 * DO 的 SQLite 结构（方案 §6.2）。
 *
 * **一处与方案不同的决定**：`level / verdict / direction / horizon_td / confidence /
 * prior_dir` 允许为 NULL。方案 §9.2.6 要求「先写 pending 行、分析完再补 output」，
 * 而还没分析的事件没有方向与置信度 —— 用 `'neutral'` / `0` 去填就是把「不知道」
 * 记成「中性偏空」，之后结算统计会被这些假值污染。NULL 才是诚实的表达。
 *
 * 表名统一 `ag_` 前缀：`pi_` 留给 PiHarness 自己的会话表（方案 §2.4 约束 3）。
 */

export const SCHEMA_VERSION = 1

const DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS ag_journal (
    event_id      TEXT PRIMARY KEY,
    as_of         INTEGER NOT NULL,
    index_id      TEXT    NOT NULL,
    level         TEXT,
    verdict       TEXT,
    direction     TEXT,
    horizon_td    INTEGER,
    confidence    REAL,
    prior_dir     TEXT,
    payload_json  TEXT    NOT NULL,
    output_json   TEXT,
    model         TEXT,
    status        TEXT    NOT NULL,   -- pending | ok | rejected | failed | skipped_budget
    reject_reason TEXT,
    settled_at    INTEGER,            -- 结算日（YYYYMMDD）；NULL = 未结算
    generated_at  TEXT    NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS ix_journal_asof ON ag_journal(as_of DESC)`,
  `CREATE INDEX IF NOT EXISTS ix_journal_due ON ag_journal(settled_at, as_of)`,
  `CREATE TABLE IF NOT EXISTS ag_fact (
    fact_id       TEXT PRIMARY KEY,
    claim         TEXT NOT NULL,
    status        TEXT NOT NULL,      -- unverified | verified | refuted
    corroboration INTEGER NOT NULL DEFAULT 0,
    sources_json  TEXT NOT NULL DEFAULT '[]',
    first_seen    INTEGER NOT NULL,
    last_checked  INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS ag_thesis (
    thesis_id     TEXT PRIMARY KEY,
    created       INTEGER NOT NULL,
    status        TEXT NOT NULL,      -- active | under_test | refuted | retired
    claim         TEXT NOT NULL,
    evidence_json TEXT NOT NULL DEFAULT '[]',
    superseded_by TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS ag_falsifier (
    id          TEXT PRIMARY KEY,
    thesis_id   TEXT NOT NULL,
    desc_text   TEXT NOT NULL,
    kind        TEXT NOT NULL,        -- dev_above | fwd_return | new_high（方案 §5.7）
    params_json TEXT NOT NULL DEFAULT '{}',
    check_at    INTEGER NOT NULL,
    status      TEXT NOT NULL,        -- pending | hit | cleared
    checked_at  INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS ix_falsifier_due ON ag_falsifier(status, check_at)`,
  `CREATE TABLE IF NOT EXISTS ag_outcome (
    event_id        TEXT PRIMARY KEY,
    direction       TEXT NOT NULL,
    prior_dir       TEXT NOT NULL,
    horizon_td      INTEGER NOT NULL,
    settled_at      INTEGER NOT NULL,
    forward_return  REAL NOT NULL,
    agent_correct   INTEGER NOT NULL,
    prior_correct   INTEGER NOT NULL,
    excess_vs_prior INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS ag_revision (
    event_id    TEXT NOT NULL,
    revision    TEXT NOT NULL,
    reason      TEXT,
    evidence    TEXT,
    accepted    INTEGER NOT NULL,
    rejected_by TEXT,                 -- gate_level | no_primary | confidence_delta | ceiling
    at          TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS ag_state (
    k TEXT PRIMARY KEY,
    v TEXT NOT NULL
  )`,
]

/**
 * 建表 + 版本号。幂等：`IF NOT EXISTS` 让空库与已建库都走同一条路径，
 * 以后加列要在 `migrations` 里按 `user_version` 增量做（`CREATE TABLE IF NOT EXISTS`
 * 对已存在的表不会补列 —— 方案 §6.3 第 6 条）。
 */
export function initSchema(sql: SqlStorage): void {
  for (const stmt of DDL) sql.exec(stmt)
  // **不能用 `PRAGMA user_version`**：Durable Object 的 SQLite 会直接
  // `not authorized: SQLITE_AUTH`（2026-11-16 本地实测，wrangler 4.162）。
  // 版本号只能自己存 —— `ag_state` 就是这张表。
  const row = sql.exec(`SELECT v FROM ag_state WHERE k = 'schema_version'`).toArray()[0]
  if (row?.v === undefined || Number(row.v) !== SCHEMA_VERSION) {
    sql.exec(
      `INSERT INTO ag_state (k, v) VALUES ('schema_version', ?)
       ON CONFLICT(k) DO UPDATE SET v = excluded.v`,
      String(SCHEMA_VERSION),
    )
  }
}
