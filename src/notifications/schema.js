'use strict';
/**
 * Tables owned by the notification module. They reference work orders and
 * users by id only (no foreign keys), so the module can live beside any app.
 */
const SQL = `
CREATE TABLE IF NOT EXISTS notification_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_type TEXT NOT NULL,
  wo_id INTEGER,
  actor_user_id INTEGER,
  payload TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_nev_wo ON notification_events(wo_id);

CREATE TABLE IF NOT EXISTS notification_log (
  notification_id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER,
  job_id INTEGER,
  wo_id INTEGER,
  recipient_user_id INTEGER,
  recipient_phone TEXT,
  notification_type TEXT NOT NULL,
  message_content TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING',
  waha_message_id TEXT,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  error_message TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  deadline_version INTEGER,
  next_attempt_at TEXT,
  expires_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  sent_at TEXT,
  delivered_at TEXT,
  read_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_nlog_queue ON notification_log(status, next_attempt_at);
CREATE INDEX IF NOT EXISTS idx_nlog_wo ON notification_log(wo_id);
CREATE INDEX IF NOT EXISTS idx_nlog_waha ON notification_log(waha_message_id);

CREATE TABLE IF NOT EXISTS notification_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_type TEXT NOT NULL,
  wo_id INTEGER NOT NULL,
  run_at TEXT NOT NULL,
  deadline_version INTEGER,
  offset_minutes INTEGER,
  status TEXT NOT NULL DEFAULT 'SCHEDULED',
  idempotency_key TEXT NOT NULL UNIQUE,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  result TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  executed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_njob_due ON notification_jobs(status, run_at);
CREATE INDEX IF NOT EXISTS idx_njob_wo ON notification_jobs(wo_id);

CREATE TABLE IF NOT EXISTS notification_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by INTEGER
);

CREATE TABLE IF NOT EXISTS notification_state (
  key TEXT PRIMARY KEY,
  value TEXT,
  updated_at TEXT NOT NULL
);
`;

const done = new WeakSet();

/** Create the module's tables on this connection once. */
function ensure(conn) {
  if (done.has(conn)) return conn;
  conn.exec(SQL);
  done.add(conn);
  return conn;
}

module.exports = { SQL, ensure };
