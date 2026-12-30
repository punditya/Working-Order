'use strict';
/**
 * NotificationQueue + NotificationLog.
 *
 * Every message is one row in notification_log, written before any sending
 * (status PENDING). A worker sends the rows asynchronously through WAHA,
 * one at a time with a short gap, and records the result on the same row.
 *
 * Statuses: PENDING -> SENDING -> SENT -> DELIVERED (from WAHA ack webhooks)
 *           FAILED (gave up), SKIPPED (no valid number), CANCELLED (no longer relevant)
 *
 * The idempotency key (type:wo:event:phone) is UNIQUE, so the same event can
 * never put a second message for the same phone in the log.
 */
const ctx = require('./context');
const schema = require('./schema');
const settings = require('./settings');
const log = require('./logger');
const { inQuiet, quietEnd, addMinutes } = require('./clock');

const conn = () => schema.ensure(ctx.db());

const STATUS = {
  PENDING: 'PENDING', SENDING: 'SENDING', SENT: 'SENT', DELIVERED: 'DELIVERED',
  FAILED: 'FAILED', SKIPPED: 'SKIPPED', CANCELLED: 'CANCELLED',
};

const SESSION_TTL_MS = 30000;
let sessionCache = null;
let running = null;
let again = false;

// ------------------------------------------------------------------ enqueue

/**
 * Write log rows for one event.
 * @param {object} m
 * @param {string} m.type notification type
 * @param {string} m.key event discriminator, e.g. "WO_ASSIGNED:12:assign"
 * @param {string} m.text message text (same for every recipient)
 * @param {{ok, skipped}} m.recipients from contacts.resolve()
 * @param {number} [m.woId] [m.eventId] [m.jobId] [m.deadlineVersion]
 * @param {string} [m.expiresAt] do not send after this instant
 * @returns {{queued:number, duplicate:number, skipped:number}}
 */
function enqueue(m) {
  const now = ctx.now();
  const ins = conn().prepare(
    `INSERT OR IGNORE INTO notification_log
       (event_id, job_id, wo_id, recipient_user_id, recipient_phone, notification_type, message_content, status,
        error_message, idempotency_key, deadline_version, next_attempt_at, expires_at, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
  );
  const res = { queued: 0, duplicate: 0, skipped: 0 };
  conn().transaction(() => {
    for (const r of m.recipients.ok) {
      const info = ins.run(m.eventId || null, m.jobId || null, m.woId || null, r.user.id, r.phone, m.type, m.text,
        STATUS.PENDING, null, `${m.key}:${r.phone}`, m.deadlineVersion ?? null, now, m.expiresAt || null, now, now);
      if (info.changes) res.queued++; else res.duplicate++;
    }
    for (const s of m.recipients.skipped) {
      const info = ins.run(m.eventId || null, m.jobId || null, m.woId || null, s.user.id, s.user.phone || null, m.type, m.text,
        STATUS.SKIPPED, s.reason, `${m.key}:user${s.user.id}`, m.deadlineVersion ?? null, null, null, now, now);
      if (info.changes) res.skipped++;
    }
  })();
  if (res.duplicate) log.info('queue.duplicate_ignored', { type: m.type, key: m.key, count: res.duplicate });
  return res;
}

// ------------------------------------------------------------------ session health

async function sessionHealth({ force = false } = {}) {
  if (!force && sessionCache && Date.now() - sessionCache.at < SESSION_TTL_MS) return sessionCache.value;
  let value;
  try {
    const s = await ctx.client.getSession();
    value = { status: s && s.status ? s.status : 'UNKNOWN', working: !!s && s.status === 'WORKING', dryRun: !!(s && s.dryRun) };
  } catch (e) {
    value = { status: e.code === 'AUTH' ? 'AUTH_ERROR' : e.code === 'SESSION' ? 'NOT_FOUND' : 'UNREACHABLE', working: false, error: e.message };
  }
  sessionCache = { at: Date.now(), value };
  await recordSessionStatus(value.status, value.error);
  return value;
}

function getState(key) {
  const r = conn().prepare('SELECT value FROM notification_state WHERE key=?').get(key);
  return r ? r.value : null;
}
function setState(key, value) {
  conn().prepare(
    `INSERT INTO notification_state (key, value, updated_at) VALUES (?,?,?)
     ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`
  ).run(key, value, ctx.now());
}

/** Store the session status and tell the app once per change. */
async function recordSessionStatus(status, error) {
  const prev = getState('session_status');
  if (prev === status) return;
  setState('session_status', status);
  if (status === 'WORKING') {
    log.info('waha.session.working', { previous: prev });
  } else {
    log.warn('waha.session.not_working', { status, previous: prev, error });
  }
  // The first observation after start-up is only an alert when the session is down.
  if (prev === null && status === 'WORKING') return;
  try {
    if (ctx.hooks.onSessionAlert) await ctx.hooks.onSessionAlert(status, prev, error);
  } catch (e) {
    log.error('hook.onSessionAlert.failed', { error: e });
  }
}

// ------------------------------------------------------------------ validity

/** Why a pending row should no longer be sent, or null when it still should. */
function staleReason(row, now) {
  if (row.expires_at && row.expires_at <= now) return 'Kedaluwarsa (waktu pengingat sudah lewat)';
  if (!row.wo_id || !ctx.adapter) return null;
  const wo = ctx.adapter.getWo(row.wo_id);
  if (!wo) return 'Work order tidak ditemukan';
  switch (row.notification_type) {
    case 'DEADLINE_REMINDER':
    case 'ESCALATION_OVERDUE':
      if (wo.phase !== 'IN_PROGRESS') return `WO sudah berstatus ${wo.status_label}`;
      if (row.deadline_version !== null && row.deadline_version !== wo.deadline_version) return 'Timeline sudah berubah';
      return null;
    case 'ESCALATION_UNASSIGNED_CE':
    case 'ESCALATION_UNASSIGNED_GM':
      return wo.phase === 'UNASSIGNED' ? null : 'WO sudah ditugaskan / berubah status';
    default:
      return wo.phase === 'CANCELLED' && row.notification_type !== 'WO_STATUS_CHANGED' ? 'WO dibatalkan' : null;
  }
}

// ------------------------------------------------------------------ worker

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Send what is due. Safe to call often: only one run at a time; a call during
 * a run schedules one more pass. Returns counts for this pass.
 */
function processQueue(opts = {}) {
  if (running) { again = true; return running; }
  running = (async () => {
    let total = { sent: 0, failed: 0, retry: 0, cancelled: 0, held: 0, paused: false };
    try {
      do {
        again = false;
        const r = await runPass(opts);
        for (const k of ['sent', 'failed', 'retry', 'cancelled', 'held']) total[k] += r[k];
        total.paused = r.paused;
      } while (again && !total.paused);
    } finally {
      running = null;
    }
    return total;
  })();
  return running;
}

async function runPass({ limit = 50 } = {}) {
  const res = { sent: 0, failed: 0, retry: 0, cancelled: 0, held: 0, paused: false };
  const s = settings.get();
  const now = ctx.now();
  const rows = conn().prepare(
    `SELECT * FROM notification_log WHERE status='PENDING' AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
      ORDER BY next_attempt_at, notification_id LIMIT ?`
  ).all(now, limit);
  if (!rows.length) return res;

  if (!s.enabled) {
    log.debug('queue.disabled', { pending: rows.length });
    return res;
  }

  const health = await sessionHealth();
  if (!health.working) {
    res.paused = true;
    log.warn('queue.paused', { status: health.status, pending: rows.length });
    return res;
  }

  let first = true;
  for (const row of rows) {
    const t = ctx.now();
    const stale = staleReason(row, t);
    if (stale) {
      update(row.notification_id, { status: STATUS.CANCELLED, error_message: stale });
      res.cancelled++;
      continue;
    }
    if (!settings.typeEnabled(row.notification_type)) {
      update(row.notification_id, { status: STATUS.CANCELLED, error_message: 'Jenis notifikasi dinonaktifkan' });
      res.cancelled++;
      continue;
    }
    const q = s.quiet_hours;
    if (q.enabled && q.types.includes(row.notification_type) && inQuiet(t, q.start, q.end)) {
      update(row.notification_id, { next_attempt_at: quietEnd(t, q.end), error_message: 'Ditahan: jam tenang' });
      res.held++;
      continue;
    }

    // Claim the row so a second worker (or a crash restart) cannot send it twice.
    const claimed = conn().prepare(
      `UPDATE notification_log SET status='SENDING', updated_at=? WHERE notification_id=? AND status='PENDING'`
    ).run(t, row.notification_id).changes;
    if (!claimed) continue;

    if (!first && s.send_spacing_ms) await sleep(s.send_spacing_ms);
    first = false;

    const attempt = row.attempt_count + 1;
    try {
      const out = await ctx.client.sendText(`${row.recipient_phone}@c.us`, row.message_content);
      update(row.notification_id, {
        status: STATUS.SENT, waha_message_id: out.id, attempt_count: attempt, sent_at: ctx.now(),
        error_message: null, next_attempt_at: null,
      });
      res.sent++;
      log.info('message.sent', {
        notification_id: row.notification_id, type: row.notification_type, wo_id: row.wo_id,
        phone: row.recipient_phone, waha_message_id: out.id, attempt, dry_run: !!out.dryRun,
      });
    } catch (e) {
      const outcome = onSendError(row, attempt, e, s);
      res[outcome]++;
      if (e.code === 'SESSION' || e.code === 'AUTH') {
        sessionCache = null;
        await sessionHealth({ force: true });
        res.paused = true;
        break;
      }
    }
  }
  return res;
}

/** Decide between retry and failure. Returns 'retry' or 'failed'. */
function onSendError(row, attempt, e, s) {
  const max = s.retry.max_attempts;
  const base = { attempt_count: attempt, error_message: `${e.code || 'ERROR'}: ${e.message}` };
  const fields = { notification_id: row.notification_id, type: row.notification_type, wo_id: row.wo_id, phone: row.recipient_phone, attempt, code: e.code, error: e.message };

  // A session problem is not the message's fault: put it back without using up an attempt.
  if (e.code === 'SESSION' || e.code === 'AUTH') {
    update(row.notification_id, { ...base, attempt_count: row.attempt_count, status: STATUS.PENDING, next_attempt_at: ctx.now() });
    log.warn('message.deferred_session', fields);
    return 'retry';
  }
  // A timeout may still have delivered the message; resending could duplicate it.
  if (e.code === 'TIMEOUT') {
    update(row.notification_id, { ...base, status: STATUS.FAILED, error_message: `TIMEOUT: ${e.message}. Status pengiriman tidak pasti — cek manual sebelum kirim ulang.` });
    log.error('message.failed_timeout', fields);
    return 'failed';
  }
  if (e.retryable && attempt < max) {
    const backoff = s.retry.backoff_minutes[Math.min(attempt - 1, s.retry.backoff_minutes.length - 1)];
    update(row.notification_id, { ...base, status: STATUS.PENDING, next_attempt_at: addMinutes(ctx.now(), backoff) });
    log.warn('message.retry_scheduled', { ...fields, backoff_minutes: backoff });
    return 'retry';
  }
  update(row.notification_id, { ...base, status: STATUS.FAILED });
  log.error('message.failed', fields);
  return 'failed';
}

const COLS = new Set(['status', 'waha_message_id', 'attempt_count', 'error_message', 'next_attempt_at', 'sent_at', 'delivered_at', 'read_at']);
function update(id, fields) {
  const keys = Object.keys(fields).filter((k) => COLS.has(k));
  const sets = keys.map((k) => `${k}=?`).join(', ');
  conn().prepare(`UPDATE notification_log SET ${sets}, updated_at=? WHERE notification_id=?`)
    .run(...keys.map((k) => fields[k]), ctx.now(), id);
}

/** Put SENDING rows left by a crash back in the queue. */
function recover() {
  const n = conn().prepare(
    `UPDATE notification_log SET status='PENDING', updated_at=?, error_message='Dipulihkan setelah restart' WHERE status='SENDING'`
  ).run(ctx.now()).changes;
  if (n) log.warn('queue.recovered_sending_rows', { count: n });
  return n;
}

// ------------------------------------------------------------------ admin actions

/** Send a FAILED (or CANCELLED) message again. */
function retry(id) {
  const n = conn().prepare(
    `UPDATE notification_log SET status='PENDING', next_attempt_at=?, updated_at=? WHERE notification_id=? AND status IN ('FAILED','CANCELLED')
       AND recipient_phone IS NOT NULL`
  ).run(ctx.now(), ctx.now(), id).changes;
  return n > 0;
}

function retryFailed() {
  return conn().prepare(
    `UPDATE notification_log SET status='PENDING', next_attempt_at=?, updated_at=? WHERE status='FAILED' AND recipient_phone IS NOT NULL`
  ).run(ctx.now(), ctx.now()).changes;
}

/** Cancel pending rows for a work order, optionally only some types. */
function cancelPending(woId, types, reason) {
  const where = types && types.length ? `AND notification_type IN (${types.map(() => '?').join(',')})` : '';
  return conn().prepare(
    `UPDATE notification_log SET status='CANCELLED', error_message=?, updated_at=? WHERE wo_id=? AND status='PENDING' ${where}`
  ).run(reason, ctx.now(), woId, ...(types || [])).changes;
}

/** WAHA message.ack: 1 server, 2 device, 3 read, 4 played, -1 error. */
/**
 * WhatsApp message key ID from a WAHA serialized id "{fromMe}_{chatId}_{keyId}[_{participant}]".
 * The chat part is not stable: WhatsApp may report receipts with the recipient's LID
 * ("…@lid") while sendText returned the phone JID ("…@c.us"), so acks are matched on fromMe + keyId.
 */
function messageKeyOf(wahaId) {
  const parts = String(wahaId || '').split('_');
  if (parts.length < 3 || !parts[2]) return null;
  return { fromMe: parts[0], keyId: parts[2] };
}

function findByWahaId(wahaId) {
  const db = conn();
  const exact = db.prepare('SELECT * FROM notification_log WHERE waha_message_id=?').get(wahaId);
  if (exact) return exact;
  const key = messageKeyOf(wahaId);
  if (!key) return null;
  const esc = (s) => s.replace(/[\\%_]/g, (c) => `\\${c}`);
  const candidates = db.prepare(
    "SELECT * FROM notification_log WHERE waha_message_id LIKE ? ESCAPE '\\' ORDER BY notification_id DESC LIMIT 5",
  ).all(`${esc(key.fromMe)}\\_%\\_${esc(key.keyId)}`);
  return candidates.find((r) => {
    const k = messageKeyOf(r.waha_message_id);
    return k && k.fromMe === key.fromMe && k.keyId === key.keyId;
  }) || null;
}

function applyAck(wahaId, ack, ackName) {
  const row = findByWahaId(wahaId);
  if (!row) {
    log.debug('message.ack_unmatched', { waha_message_id: wahaId });
    return false;
  }
  const now = ctx.now();
  if (ack === -1) {
    update(row.notification_id, { status: STATUS.FAILED, error_message: `WhatsApp melaporkan gagal kirim (${ackName || 'ERROR'})` });
    log.error('message.ack_error', { notification_id: row.notification_id, waha_message_id: wahaId });
  } else if (ack >= 2) {
    const f = { status: STATUS.DELIVERED, delivered_at: row.delivered_at || now };
    if (ack >= 3) f.read_at = row.read_at || now;
    update(row.notification_id, f);
  }
  return true;
}

module.exports = {
  STATUS, enqueue, processQueue, sessionHealth, recover, retry, retryFailed, cancelPending, applyAck,
  getState, setState,
  resetSessionCache: () => { sessionCache = null; },
};
