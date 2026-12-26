import type { DatabaseSync } from 'node:sqlite';

export const SCHEMA_VERSION = '2';

export function initSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS source_watermarks (
      source          TEXT NOT NULL,
      source_key      TEXT NOT NULL,
      mtime_ms        INTEGER NOT NULL DEFAULT 0,
      size_bytes      INTEGER NOT NULL DEFAULT 0,
      watermark_seq   INTEGER NOT NULL DEFAULT 0,
      session_id      TEXT,
      indexed_at      INTEGER NOT NULL,
      PRIMARY KEY (source, source_key)
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id                  TEXT PRIMARY KEY,
      source              TEXT NOT NULL,
      raw_id              TEXT NOT NULL,
      title               TEXT NOT NULL,
      preview             TEXT NOT NULL DEFAULT '',
      project_path        TEXT NOT NULL DEFAULT '',
      project_name        TEXT NOT NULL DEFAULT '',
      primary_model       TEXT NOT NULL DEFAULT '',
      primary_provider    TEXT NOT NULL DEFAULT '',
      started_at          INTEGER NOT NULL,
      updated_at          INTEGER NOT NULL,
      day_key             TEXT NOT NULL,
      message_count       INTEGER NOT NULL DEFAULT 0,
      step_count          INTEGER NOT NULL DEFAULT 0,
      tool_call_count     INTEGER NOT NULL DEFAULT 0,
      tool_error_count    INTEGER NOT NULL DEFAULT 0,
      has_thinking        INTEGER NOT NULL DEFAULT 0,
      has_tool_error      INTEGER NOT NULL DEFAULT 0,
      tokens_input        INTEGER NOT NULL DEFAULT 0,
      tokens_cache_read   INTEGER NOT NULL DEFAULT 0,
      tokens_cache_write  INTEGER NOT NULL DEFAULT 0,
      tokens_output       INTEGER NOT NULL DEFAULT 0,
      tokens_reasoning    INTEGER NOT NULL DEFAULT 0,
      est_tokens_input    INTEGER NOT NULL DEFAULT 0,
      est_tokens_output   INTEGER NOT NULL DEFAULT 0,
      cost_usd            REAL NOT NULL DEFAULT 0,
      parent_session_id   TEXT,
      native_session_id   TEXT,
      agent_role          TEXT,
      team_preset         TEXT,
      source_file         TEXT NOT NULL DEFAULT '',
      is_internal         INTEGER NOT NULL DEFAULT 0,
      indexed_at          INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_sessions_updated ON sessions(updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_sessions_source_updated ON sessions(source, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_sessions_day ON sessions(day_key);
    CREATE INDEX IF NOT EXISTS idx_sessions_project ON sessions(project_path);
    CREATE INDEX IF NOT EXISTS idx_sessions_model ON sessions(primary_model);
    CREATE INDEX IF NOT EXISTS idx_sessions_parent ON sessions(parent_session_id) WHERE parent_session_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_sessions_native ON sessions(native_session_id) WHERE native_session_id IS NOT NULL;

    CREATE TABLE IF NOT EXISTS session_model_usage (
      session_id          TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      provider            TEXT NOT NULL,
      model               TEXT NOT NULL,
      calls               INTEGER NOT NULL DEFAULT 0,
      tokens_input        INTEGER NOT NULL DEFAULT 0,
      tokens_cache_read   INTEGER NOT NULL DEFAULT 0,
      tokens_cache_write  INTEGER NOT NULL DEFAULT 0,
      tokens_output       INTEGER NOT NULL DEFAULT 0,
      tokens_reasoning    INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (session_id, provider, model)
    );
    CREATE INDEX IF NOT EXISTS idx_smu_model ON session_model_usage(model, provider);

    CREATE TABLE IF NOT EXISTS session_tool_usage (
      session_id          TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      tool_name           TEXT NOT NULL,
      calls               INTEGER NOT NULL DEFAULT 0,
      errors              INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (session_id, tool_name)
    );
    CREATE INDEX IF NOT EXISTS idx_stu_tool ON session_tool_usage(tool_name);

    CREATE VIRTUAL TABLE IF NOT EXISTS sessions_fts USING fts5(
      session_id UNINDEXED,
      title_norm,
      project_norm,
      body_norm,
      tokenize = 'unicode61 remove_diacritics 2'
    );

    CREATE TABLE IF NOT EXISTS starred_sessions (
      session_id          TEXT PRIMARY KEY,
      pinned              INTEGER NOT NULL DEFAULT 0,
      note                TEXT NOT NULL DEFAULT '',
      starred_at          INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS vault_cards (
      id                  TEXT PRIMARY KEY,
      title               TEXT NOT NULL,
      tags_json           TEXT NOT NULL DEFAULT '[]',
      source_session_id   TEXT,
      markdown            TEXT NOT NULL,
      commands_json       TEXT NOT NULL DEFAULT '[]',
      files_json          TEXT NOT NULL DEFAULT '[]',
      created_at          INTEGER NOT NULL,
      updated_at          INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_vault_updated ON vault_cards(updated_at DESC);

    CREATE TABLE IF NOT EXISTS skill_backups (
      id                  TEXT PRIMARY KEY,
      action              TEXT NOT NULL,
      skill_name          TEXT NOT NULL,
      target_root         TEXT NOT NULL,
      target_path         TEXT NOT NULL,
      had_previous        INTEGER NOT NULL,
      previous_kind       TEXT NOT NULL,
      previous_symlink    TEXT,
      previous_hash       TEXT,
      backup_dir          TEXT NOT NULL,
      summary             TEXT NOT NULL DEFAULT '',
      created_at          INTEGER NOT NULL,
      restored_at         INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_backups_created ON skill_backups(created_at DESC);

    CREATE TABLE IF NOT EXISTS meta_kv (
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);

  // v2 迁移：老库补 est_tokens_* 列，并清掉 trae/doubao 水位让估算值回填
  const sessionCols = new Set(
    (db.prepare('PRAGMA table_info(sessions)').all() as Array<{ name: string }>).map((c) => c.name),
  );
  const addedEstCols = !sessionCols.has('est_tokens_input') || !sessionCols.has('est_tokens_output');
  if (!sessionCols.has('est_tokens_input')) {
    db.exec('ALTER TABLE sessions ADD COLUMN est_tokens_input INTEGER NOT NULL DEFAULT 0');
  }
  if (!sessionCols.has('est_tokens_output')) {
    db.exec('ALTER TABLE sessions ADD COLUMN est_tokens_output INTEGER NOT NULL DEFAULT 0');
  }
  if (addedEstCols) {
    db.exec("DELETE FROM source_watermarks WHERE source IN ('trae', 'doubao')");
  }

  db.prepare(
    `INSERT INTO meta_kv (key, value) VALUES ('schema_version', ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  ).run(SCHEMA_VERSION);
}
