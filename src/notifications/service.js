'use strict';
/**
 * NotificationService: turns work-order events and due jobs into messages.
 *
 * The module only reads work orders (through the app adapter). It never
 * changes a status, approves, or assigns. Escalation bookkeeping on the work
 * order itself (markers, history, in-app notices) is the app's job, done in
 * hooks.onEscalation.
 */
const ctx = require('./context');
const schema = require('./schema');
const settings = require('./settings');
const contacts = require('./contacts');
const templates = require('./templates');
const queue = require('./queue');
const scheduler = require('./scheduler');
const log = require('./logger');
const { addHours } = require('./clock');

const conn = () => schema.ensure(ctx.db());

const EVENTS = ['WO_SUBMITTED', 'WO_APPROVED', 'WO_REJECTED', 'WO_ASSIGNED', 'WO_TIMELINE_CHANGED', 'WO_STATUS_CHANGED', 'WO_COMPLETED'];

const A = () => ctx.adapter;
const one = (u) => (u ? [u] : []);
const hodsOf = (wo) => (wo.hod ? [wo.hod] : A().approvers(wo.department_id));

/** Write log rows for one notification type to a list of users. */
function message(type, wo, users, disc, data = {}, extra = {}) {
  if (!settings.typeEnabled(type)) {
    log.info('notification.type_disabled', { type, wo_id: wo && wo.id });
    return { queued: 0, duplicate: 0, skipped: 0, disabled: true };
  }
  const recipients = contacts.resolve(users, { excludeUserIds: [data.actor && data.actor.id] });
  if (!recipients.ok.length && !recipients.skipped.length) return { queued: 0, duplicate: 0, skipped: 0 };
  const text = templates.render(type, wo, data);
  const r = queue.enqueue({
    type, key: `${type}:${wo ? wo.id : 0}:${disc}`, text, recipients,
    woId: wo && wo.id, eventId: extra.eventId, jobId: extra.jobId,
    deadlineVersion: extra.deadlineVersion, expiresAt: extra.expiresAt,
  });
  log.info('notification.queued', { type, wo_id: wo && wo.id, ...r });
  return r;
}

function kick() {
  if (!ctx.autoProcess) return;
  setImmediate(() => queue.processQueue().catch((e) => log.error('queue.process_failed', { error: e })));
}

// ------------------------------------------------------------------ events

/**
 * Record an app event and queue its messages. Never throws: a notification
 * problem must not break the work-order action that caused it.
 * @param {string} type one of EVENTS
 * @param {object} p { woId, actorId, ... } see handlers below
 */
function emit(type, p = {}) {
  if (!ctx.initialized) return null;
  try {
    if (!EVENTS.includes(type)) throw new Error(`Event tidak dikenal: ${type}`);
    const now = ctx.now();
    const eventId = Number(conn().prepare(
      'INSERT INTO notification_events (event_type, wo_id, actor_user_id, payload, created_at) VALUES (?,?,?,?,?)'
    ).run(type, p.woId || null, p.actorId || null, JSON.stringify(p), now).lastInsertRowid);
    const wo = A().getWo(p.woId);
    if (!wo) throw new Error(`WO ${p.woId} tidak ditemukan`);
    const actor = p.actorId ? A().usersByIds([p.actorId])[0] : null;
    const data = { ...p, actor };
    const extra = { eventId };
    let r;

    switch (type) {
      case 'WO_SUBMITTED': // A
        r = message('WO_SUBMITTED', wo, A().approvers(wo.department_id), 'sub', data, extra);
        break;
      case 'WO_APPROVED': // B
        scheduler.scheduleUnassigned(wo);
        r = message('WO_APPROVED', wo, A().dispatchers(), 'appr', data, extra);
        break;
      case 'WO_REJECTED': // C
        scheduler.cancel(wo.id, [...scheduler.UNASSIGNED_JOBS, ...scheduler.DEADLINE_JOBS], 'WO ditolak');
        r = message('WO_REJECTED', wo, one(wo.requester), 'rej', data, extra);
        break;
      case 'WO_ASSIGNED': // D
        scheduler.cancel(wo.id, scheduler.UNASSIGNED_JOBS, 'WO sudah ditugaskan');
        queue.cancelPending(wo.id, ['ESCALATION_UNASSIGNED_CE', 'ESCALATION_UNASSIGNED_GM'], 'WO sudah ditugaskan');
        if (wo.phase === 'IN_PROGRESS') scheduler.scheduleDeadline(wo);
        r = message('WO_ASSIGNED', wo, A().usersByIds(p.userIds || wo.assignees.map((u) => u.id)), 'asg', data, extra);
        break;
      case 'WO_TIMELINE_CHANGED': // I
        queue.cancelPending(wo.id, ['DEADLINE_REMINDER', 'ESCALATION_OVERDUE'], 'Timeline berubah');
        scheduler.scheduleDeadline(wo);
        r = message('WO_TIMELINE_CHANGED', wo, [...wo.assignees, ...one(wo.requester), ...hodsOf(wo)],
          `v${wo.deadline_version}`, { ...data, old_due_at: p.oldDueAt, ce_extension: !!p.ceExtension, maxCeExtensions: A().maxCeExtensions }, extra);
        break;
      case 'WO_STATUS_CHANGED': { // J
        if (p.newStatus === p.oldStatus) return null; // not a real change
        const newPhase = A().phaseOf(p.newStatus);
        if (newPhase === 'CANCELLED') {
          scheduler.cancel(wo.id, [...scheduler.UNASSIGNED_JOBS, ...scheduler.DEADLINE_JOBS], 'WO dibatalkan');
          queue.cancelPending(wo.id, null, 'WO dibatalkan');
        } else if (newPhase === 'IN_PROGRESS') {
          scheduler.scheduleDeadline(wo);
        } else {
          scheduler.cancel(wo.id, scheduler.DEADLINE_JOBS, `Status berubah ke ${wo.status_label}`);
          queue.cancelPending(wo.id, ['DEADLINE_REMINDER', 'ESCALATION_OVERDUE'], `Status berubah ke ${wo.status_label}`);
        }
        const responsible = wo.assigned_by
          ? A().responsible(wo)
          : (A().phaseOf(p.oldStatus) === 'UNASSIGNED' ? A().dispatchers() : []);
        r = message('WO_STATUS_CHANGED', wo, [...one(wo.requester), ...hodsOf(wo), ...responsible], `${p.newStatus}:e${eventId}`, {
          ...data, old_status_label: A().statusLabel(p.oldStatus), new_status_label: A().statusLabel(p.newStatus),
        }, extra);
        break;
      }
      case 'WO_COMPLETED': // K
        scheduler.cancel(wo.id, [...scheduler.UNASSIGNED_JOBS, ...scheduler.DEADLINE_JOBS], 'WO selesai');
        queue.cancelPending(wo.id, ['DEADLINE_REMINDER', 'ESCALATION_OVERDUE', 'ESCALATION_UNASSIGNED_CE', 'ESCALATION_UNASSIGNED_GM'], 'WO selesai');
        r = message('WO_COMPLETED', wo, [...one(wo.requester), ...hodsOf(wo)], 'done', data, extra);
        break;
      default:
        break;
    }
    kick();
    return { eventId, ...r };
  } catch (e) {
    log.error('event.failed', { event: type, wo_id: p.woId, error: e });
    return null;
  }
}

// ------------------------------------------------------------------ jobs

async function callEscalation(kind, wo, info) {
  if (!ctx.hooks.onEscalation) return null;
  return ctx.hooks.onEscalation(kind, wo, info);
}

/** Run one scheduler job. Returns { status: 'DONE'|'SKIPPED', result }. */
async function runJob(job) {
  const s = settings.get();
  const wo = A().getWo(job.wo_id);
  if (!wo) return { status: 'SKIPPED', result: 'WO tidak ditemukan' };
  const extra = { jobId: job.id };
  const now = ctx.now();

  switch (job.job_type) {
    case scheduler.JOB.UNASSIGNED_CE: { // E
      if (wo.phase !== 'UNASSIGNED') return { status: 'SKIPPED', result: 'Sudah ditugaskan / status berubah' };
      const hours = s.unassigned_escalation_hours;
      await callEscalation('UNASSIGNED_CE', wo, { hours });
      const fresh = A().getWo(wo.id);
      message('ESCALATION_UNASSIGNED_CE', fresh, A().usersByRole(['ce']), 'esc', { hours }, extra);
      scheduler.upsert(scheduler.JOB.UNASSIGNED_GM, wo.id, addHours(now, s.gm_escalation_hours));
      return { status: 'DONE', result: 'Eskalasi ke CE' };
    }
    case scheduler.JOB.UNASSIGNED_GM: { // F
      if (wo.phase !== 'UNASSIGNED') return { status: 'SKIPPED', result: 'Sudah ditugaskan / status berubah' };
      const hours = s.unassigned_escalation_hours + s.gm_escalation_hours;
      await callEscalation('UNASSIGNED_GM', wo, { hours });
      if (!s.gm_escalation_enabled) return { status: 'DONE', result: 'Eskalasi GM di aplikasi; WhatsApp GM nonaktif' };
      message('ESCALATION_UNASSIGNED_GM', A().getWo(wo.id), A().usersByRole(['gm']), 'esc', { hours }, extra);
      return { status: 'DONE', result: 'Eskalasi ke GM' };
    }
    case scheduler.JOB.REMINDER: { // G
      if (wo.phase !== 'IN_PROGRESS') return { status: 'SKIPPED', result: `WO berstatus ${wo.status_label}` };
      if (wo.deadline_version !== job.deadline_version) return { status: 'SKIPPED', result: 'Timeline sudah berubah' };
      message('DEADLINE_REMINDER', wo, [...wo.assignees, ...A().responsible(wo)], `v${job.deadline_version}:${job.offset_minutes}`,
        { offset: job.offset_minutes }, { ...extra, deadlineVersion: job.deadline_version, expiresAt: wo.due_at });
      return { status: 'DONE', result: `Pengingat ${job.offset_minutes} menit` };
    }
    case scheduler.JOB.OVERDUE: { // H
      if (wo.phase !== 'IN_PROGRESS') return { status: 'SKIPPED', result: `Selesai/berubah sebelum pengecekan (${wo.status_label})` };
      if (wo.deadline_version !== job.deadline_version) return { status: 'SKIPPED', result: 'Timeline sudah berubah' };
      if (wo.due_at > now) {
        scheduler.upsert(scheduler.JOB.OVERDUE, wo.id, wo.due_at, { version: job.deadline_version });
        return { status: 'SKIPPED', result: 'Belum lewat tenggat — dijadwalkan ulang' };
      }
      const max = A().maxCeExtensions;
      const toGm = (wo.ce_extension_count || 0) >= max;
      await callEscalation('OVERDUE', wo, { toGm });
      const fresh = A().getWo(wo.id);
      const users = A().usersByRole(['ce']);
      if (toGm && s.gm_escalation_enabled) users.push(...A().usersByRole(['gm']));
      message('ESCALATION_OVERDUE', fresh, users, `v${job.deadline_version}`, { toGm, maxCeExtensions: max },
        { ...extra, deadlineVersion: job.deadline_version });
      return { status: 'DONE', result: toGm ? 'Lewat tenggat — eskalasi GM' : 'Lewat tenggat — eskalasi CE' };
    }
    default:
      return { status: 'SKIPPED', result: `Jenis job tidak dikenal: ${job.job_type}` };
  }
}

// ------------------------------------------------------------------ admin helpers

/** Queue a test message to one number and try to send it right away. */
async function sendTest(actor, rawPhone) {
  const phone = contacts.normalizePhone(rawPhone);
  if (!phone) throw Object.assign(new Error('Nomor WhatsApp tidak valid (contoh: 081234567890)'), { status: 400 });
  const r = queue.enqueue({
    type: 'TEST', key: `TEST:0:${Date.now()}`, text: templates.render('TEST', null, { actor }),
    recipients: { ok: [{ user: { id: actor ? actor.id : null }, phone, chatId: contacts.chatIdOf(phone) }], skipped: [] },
  });
  await queue.processQueue();
  const row = conn().prepare(`SELECT * FROM notification_log WHERE notification_type='TEST' ORDER BY notification_id DESC LIMIT 1`).get();
  return { ...r, row };
}

/** Format check plus, when WAHA is connected, whether the number has WhatsApp. */
async function validatePhone(rawPhone) {
  const phone = contacts.normalizePhone(rawPhone);
  if (!phone) return { valid: false, phone: null, reason: rawPhone ? 'Format nomor tidak valid' : 'Nomor belum diisi' };
  try {
    const r = await ctx.client.checkExists(phone);
    if (!r || !r.numberExists) return { valid: false, phone, reason: 'Nomor tidak terdaftar di WhatsApp' };
    return { valid: true, phone, chatId: r.chatId || contacts.chatIdOf(phone), dryRun: !!r.dryRun };
  } catch (e) {
    return { valid: null, phone, reason: `Tidak dapat dicek: ${e.message}` };
  }
}

// ------------------------------------------------------------------ webhook

/**
 * Handle a verified WAHA webhook envelope { event, session, payload }.
 * message.ack updates delivery status; session.status tracks connectivity.
 */
async function handleWebhook(env) {
  if (!env || typeof env !== 'object') return { handled: false, reason: 'bad body' };
  if (env.session && ctx.client && env.session !== ctx.client.session) return { handled: false, reason: 'other session' };
  const p = env.payload || {};
  switch (env.event) {
    case 'message.ack': {
      if (!p.fromMe || !p.id) return { handled: false, reason: 'not ours' };
      const ok = queue.applyAck(typeof p.id === 'string' ? p.id : p.id._serialized, Number(p.ack), p.ackName);
      return { handled: ok };
    }
    case 'session.status': {
      queue.resetSessionCache();
      const h = await queue.sessionHealth({ force: true });
      if (h.working) kick();
      log.info('webhook.session_status', { reported: p.status, checked: h.status });
      return { handled: true };
    }
    default:
      return { handled: false, reason: 'event ignored' };
  }
}

module.exports = { EVENTS, emit, runJob, sendTest, validatePhone, handleWebhook, message };
