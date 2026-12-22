'use strict';
const fs = require('fs');
const Database = require('better-sqlite3');
const bcrypt = require('bcryptjs');
const config = require('./config');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS departments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  code TEXT NOT NULL UNIQUE,
  is_engineering INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  full_name TEXT NOT NULL,
  role TEXT NOT NULL,
  department_id INTEGER REFERENCES departments(id),
  phone TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS work_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  wo_number TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  location TEXT NOT NULL,
  priority TEXT NOT NULL DEFAULT 'MEDIUM',
  department_id INTEGER NOT NULL REFERENCES departments(id),
  requester_id INTEGER NOT NULL REFERENCES users(id),
  status TEXT NOT NULL,
  required_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  hod_id INTEGER REFERENCES users(id),
  hod_action_at TEXT,
  hod_note TEXT,
  assigned_by INTEGER REFERENCES users(id),
  assigned_at TEXT,
  estimate_hours REAL,
  due_at TEXT,
  unassigned_ce_escalated_at TEXT,
  unassigned_gm_escalated_at TEXT,
  overdue_escalated_at TEXT,
  overdue_escalated_to TEXT,
  ce_extension_count INTEGER NOT NULL DEFAULT 0,
  completed_at TEXT,
  completed_by INTEGER REFERENCES users(id),
  completion_note TEXT
);
CREATE INDEX IF NOT EXISTS idx_wo_status ON work_orders(status);
CREATE INDEX IF NOT EXISTS idx_wo_dept ON work_orders(department_id);

CREATE TABLE IF NOT EXISTS wo_assignees (
  wo_id INTEGER NOT NULL REFERENCES work_orders(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  PRIMARY KEY (wo_id, user_id)
);

CREATE TABLE IF NOT EXISTS wo_photos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  wo_id INTEGER NOT NULL REFERENCES work_orders(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('before','after')),
  filename TEXT NOT NULL,
  original_name TEXT,
  uploaded_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS wo_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  wo_id INTEGER NOT NULL REFERENCES work_orders(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id),
  action TEXT NOT NULL,
  detail TEXT,
  old_due_at TEXT,
  new_due_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_hist_wo ON wo_history(wo_id);

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  wo_id INTEGER REFERENCES work_orders(id) ON DELETE CASCADE,
  message TEXT NOT NULL,
  is_read INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notif_user ON notifications(user_id, is_read);

CREATE TABLE IF NOT EXISTS sessions (
  sid TEXT PRIMARY KEY,
  sess TEXT NOT NULL,
  expires INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by INTEGER
);
`;

const DEFAULT_DEPARTMENTS = [
  ['Engineering', 'ENG', 1],
  ['Front Office', 'FO', 0],
  ['Housekeeping', 'HK', 0],
  ['Food & Beverage Service', 'FBS', 0],
  ['Food & Beverage Kitchen', 'FBK', 0],
  ['Sales & Marketing', 'SM', 0],
  ['Finance & Accounting', 'FIN', 0],
  ['Human Resources', 'HR', 0],
  ['Security', 'SEC', 0],
  ['Executive Office', 'EO', 0],
];

function open(file) {
  if (file !== ':memory:') {
    fs.mkdirSync(config.dataDir, { recursive: true });
    fs.mkdirSync(config.uploadDir, { recursive: true });
  }
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA);
  migrate(db);
  seed(db);
  return db;
}

/** Additive column migrations for databases created by older versions. */
const MIGRATIONS = {
  work_orders: {
    deadline_version: 'INTEGER NOT NULL DEFAULT 0',
    original_due_at: 'TEXT',
    timeline_change_count: 'INTEGER NOT NULL DEFAULT 0',
    est_start_at: 'TEXT',
    work_done_at: 'TEXT',
    work_done_by: 'INTEGER REFERENCES users(id)',
    validated_at: 'TEXT',
    validated_by: 'INTEGER REFERENCES users(id)',
    area: 'TEXT', // ROOM | PUBLIC_AREA | OFFICE (lihat AREA di constants)
    hotel: 'TEXT', // ROYAL_ALANA | ALANA (lihat src/hotels.js)
  },
  users: {
    phone_validated_at: 'TEXT',
    wa_chat_id: 'TEXT',
    email: 'TEXT', // akun Google di Alana Accounts (login SSO dicocokkan lewat email)
    avatar_url: 'TEXT', // foto profil dari Alana Accounts
    hotels: 'TEXT', // hotel penempatan di Accounts, mis. "ROYAL_ALANA,ALANA"; kosong = semua hotel
  },
};

function migrate(db) {
  for (const [table, cols] of Object.entries(MIGRATIONS)) {
    const have = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
    for (const [col, def] of Object.entries(cols)) {
      if (have.has(col)) continue;
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
      // WO lama: lokasi berisi nomor kamar ("Kamar 512", "Room 1203A", "512") dianggap Room; selain itu belum ditentukan.
      // WO lama: hotel = hotel WO ini (ACCOUNTS_HOTEL) bila diatur.
      if (table === 'work_orders' && col === 'hotel') {
        const h = require('./hotels').normalize(require('./config').accounts.hotel);
        if (h) db.prepare('UPDATE work_orders SET hotel = ?').run(h);
      }
      if (table === 'work_orders' && col === 'area') {
        const { roomOf } = require('./services/defects');
        const set = db.prepare("UPDATE work_orders SET area = 'ROOM' WHERE id = ?");
        for (const w of db.prepare('SELECT id, location FROM work_orders').all()) if (roomOf(w.location)) set.run(w.id);
      }
    }
  }
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS users_email_unique ON users (email COLLATE NOCASE) WHERE email IS NOT NULL');
}

function seed(db) {
  const deptCount = db.prepare('SELECT COUNT(*) c FROM departments').get().c;
  if (deptCount === 0) {
    const ins = db.prepare('INSERT INTO departments (name, code, is_engineering) VALUES (?,?,?)');
    for (const d of DEFAULT_DEPARTMENTS) ins.run(...d);
  }
  const userCount = db.prepare('SELECT COUNT(*) c FROM users').get().c;
  if (userCount === 0) {
    db.prepare(
      'INSERT INTO users (username, password_hash, full_name, role, department_id) VALUES (?,?,?,?,NULL)'
    ).run(config.admin.username, bcrypt.hashSync(config.admin.password, 10), 'Administrator', 'admin');
  }
}

let instance = null;
module.exports = {
  get() {
    if (!instance) instance = open(config.dbFile);
    return instance;
  },
  /** Used by tests: replace the singleton with a fresh in-memory database. */
  useMemory() {
    instance = open(':memory:');
    return instance;
  },
};
