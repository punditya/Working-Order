'use strict';
/**
 * Notification settings, stored as one JSON document in notification_settings.
 * Missing keys fall back to DEFAULTS, so new settings need no migration.
 */
const ctx = require('./context');
const schema = require('./schema');

const conn = () => schema.ensure(ctx.db());

/** Notification types that can be switched on or off one by one. */
const TYPES = {
  WO_SUBMITTED: 'A · WO baru → HOD',
  WO_APPROVED: 'B · WO disetujui → Eng SPV & ACE',
  WO_REJECTED: 'C · WO ditolak → pengaju',
  WO_ASSIGNED: 'D · Penugasan → teknisi',
  ESCALATION_UNASSIGNED_CE: 'E · Belum ditugaskan → CE',
  ESCALATION_UNASSIGNED_GM: 'F · Belum ditugaskan → GM',
  DEADLINE_REMINDER: 'G · Pengingat tenggat → teknisi & SPV/ACE',
  ESCALATION_OVERDUE: 'H · Lewat tenggat → CE',
  WO_TIMELINE_CHANGED: 'I · Timeline berubah → teknisi, pengaju, HOD',
  WO_STATUS_CHANGED: 'J · Status berubah → pengaju, HOD, SPV/ACE',
  WO_COMPLETED: 'K · WO selesai → pengaju & HOD',
  ADMIN_ALERT: 'Peringatan sistem → admin',
};

const DEFAULTS = {
  enabled: true,
  types: Object.fromEntries(Object.keys(TYPES).map((t) => [t, true])),
  reminder_offsets_minutes: [1440, 60],
  unassigned_escalation_hours: 24,
  gm_escalation_enabled: false,
  gm_escalation_hours: 24,
  quiet_hours: { enabled: true, start: '22:00', end: '06:00', types: ['DEADLINE_REMINDER'] },
  retry: { max_attempts: 5, backoff_minutes: [1, 5, 15, 60, 180] },
  send_spacing_ms: 2500,
  sender_name: '',
};

let cache = null;

function merge(base, over) {
  if (!over || typeof over !== 'object' || Array.isArray(over)) return over === undefined ? base : over;
  const out = { ...base };
  for (const [k, v] of Object.entries(over)) {
    out[k] = base && typeof base[k] === 'object' && !Array.isArray(base[k]) ? merge(base[k], v) : v;
  }
  return out;
}

function get() {
  if (cache && cache.conn === ctx.db()) return cache.value;
  const row = conn().prepare(`SELECT value FROM notification_settings WHERE key='config'`).get();
  let stored = {};
  try { stored = row ? JSON.parse(row.value) : {}; } catch { stored = {}; }
  const value = merge(structuredClone(DEFAULTS), stored);
  cache = { conn: ctx.db(), value };
  return value;
}

class SettingsError extends Error {
  constructor(message) { super(message); this.status = 400; }
}

const isHHMM = (v) => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
const int = (v, min, max, name) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new SettingsError(`${name} harus bilangan bulat ${min}–${max}`);
  return n;
};
const bool = (v) => v === true || v === 'true' || v === '1' || v === 1 || v === 'on';

/** Validate a full settings object (already merged over the current one). */
function validate(s) {
  const out = {
    enabled: bool(s.enabled),
    types: {},
    reminder_offsets_minutes: [],
    unassigned_escalation_hours: int(s.unassigned_escalation_hours, 1, 720, 'Interval eskalasi belum ditugaskan (jam)'),
    gm_escalation_enabled: bool(s.gm_escalation_enabled),
    gm_escalation_hours: int(s.gm_escalation_hours, 1, 720, 'Interval eskalasi GM (jam)'),
    quiet_hours: {
      enabled: bool(s.quiet_hours && s.quiet_hours.enabled),
      start: s.quiet_hours && s.quiet_hours.start,
      end: s.quiet_hours && s.quiet_hours.end,
      types: [],
    },
    retry: {
      max_attempts: int(s.retry && s.retry.max_attempts, 1, 10, 'Maksimal percobaan'),
      backoff_minutes: [],
    },
    send_spacing_ms: int(s.send_spacing_ms, 0, 60000, 'Jeda antar pesan (ms)'),
    sender_name: String(s.sender_name || '').trim().slice(0, 60),
  };
  for (const t of Object.keys(TYPES)) out.types[t] = s.types && t in s.types ? bool(s.types[t]) : true;

  const offsets = Array.isArray(s.reminder_offsets_minutes) ? s.reminder_offsets_minutes : [];
  out.reminder_offsets_minutes = [...new Set(offsets.map((v) => int(v, 1, 10080, 'Pengingat (menit)')))]
    .sort((a, b) => b - a);
  if (out.reminder_offsets_minutes.length > 5) throw new SettingsError('Maksimal 5 waktu pengingat');

  if (!isHHMM(out.quiet_hours.start) || !isHHMM(out.quiet_hours.end)) throw new SettingsError('Jam tenang harus format HH:MM');
  const qTypes = (s.quiet_hours && Array.isArray(s.quiet_hours.types)) ? s.quiet_hours.types : [];
  out.quiet_hours.types = qTypes.filter((t) => t in TYPES);

  const backoff = (s.retry && Array.isArray(s.retry.backoff_minutes)) ? s.retry.backoff_minutes : [];
  out.retry.backoff_minutes = backoff.map((v) => int(v, 0, 1440, 'Jeda retry (menit)'));
  if (!out.retry.backoff_minutes.length) throw new SettingsError('Jeda retry minimal satu nilai');
  return out;
}

/** Apply a partial update. Returns the new settings. */
function update(patch, userId = null) {
  const next = validate(merge(structuredClone(get()), patch || {}));
  conn().prepare(
    `INSERT INTO notification_settings (key, value, updated_at, updated_by) VALUES ('config', ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at, updated_by=excluded.updated_by`
  ).run(JSON.stringify(next), ctx.now(), userId);
  cache = null;
  return get();
}

function typeEnabled(type) {
  const s = get();
  return s.enabled && s.types[type] !== false;
}

module.exports = { TYPES, DEFAULTS, get, update, validate, typeEnabled, SettingsError, reset: () => { cache = null; } };
