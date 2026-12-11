'use strict';
/**
 * NotificationScheduler: time-based jobs, stored in notification_jobs and run
 * server-side (no client clock involved).
 *
 *   UNASSIGNED_CE  approval + N h, still unassigned         -> E (and app escalation)
 *   UNASSIGNED_GM  CE escalation + N h, still unassigned    -> F when enabled (and app escalation)
 *   REMINDER       deadline - offset, per deadline version  -> G
 *   OVERDUE        deadline, per deadline version           -> H (and app escalation)
 *
 * Each job has a unique key; scheduling the same key again only moves its
 * time, and never revives a job that already ran (DONE).
 */
const ctx = require('./context');
const schema = require('./schema');
const settings = require('./settings');
const log = require('./logger');
const { addHours, addMinutes } = require('./clock');

const conn = () => schema.ensure(ctx.db());

const JOB = { UNASSIGNED_CE: 'UNASSIGNED_CE', UNASSIGNED_GM: 'UNASSIGNED_GM', REMINDER: 'REMINDER', OVERDUE: 'OVERDUE' };
const DEADLINE_JOBS = [JOB.REMINDER, JOB.OVERDUE];
const UNASSIGNED_JOBS = [JOB.UNASSIGNED_CE, JOB.UNASSIGNED_GM];

function key(type, woId, version, offset) {
  if (type === JOB.REMINDER) return `REMINDER:${woId}:v${version}:${offset}`;
  if (type === JOB.OVERDUE) return `OVERDUE:${woId}:v${version}`;
  return `${type}:${woId}`;
}

/** Create or move a job. `status` 'DONE' records a job that already happened elsewhere. */
function upsert(type, woId, runAt, { version = null, offset = null, status = 'SCHEDULED' } = {}) {
  const now = ctx.now();
  conn().prepare(
    `INSERT INTO notification_jobs (job_type, wo_id, run_at, deadline_version, offset_minutes, status, idempotency_key, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?)
     ON CONFLICT(idempotency_key) DO UPDATE SET run_at=excluded.run_at, status=excluded.status, updated_at=excluded.updated_at,
       last_error=NULL, attempts=0
     WHERE notification_jobs.status IN ('SCHEDULED','CANCELLED','SKIPPED')`
  ).run(type, woId, runAt, version, offset, status, key(type, woId, version, offset), now, now);
}

/** Cancel scheduled jobs of a work order. `filter(job)` narrows which ones. */
function cancel(woId, types, reason, filter) {
  const ph = types.map(() => '?').join(',');
  const jobs = conn().prepare(
    `SELECT * FROM notification_jobs WHERE wo_id=? AND status='SCHEDULED' AND job_type IN (${ph})`
  ).all(woId, ...types).filter((j) => !filter || filter(j));
  const upd = conn().prepare(`UPDATE notification_jobs SET status='CANCELLED', result=?, updated_at=? WHERE id=? AND status='SCHEDULED'`);
  for (const j of jobs) upd.run(reason, ctx.now(), j.id);
  if (jobs.length) log.info('scheduler.jobs_cancelled', { wo_id: woId, count: jobs.length, reason });
  return jobs.length;
}

/** Jobs for a work order that waits for a technician. */
function scheduleUnassigned(wo) {
  const s = settings.get();
  if (!wo.hod_action_at) return;
  if (wo.unassigned_ce_escalated_at) {
    upsert(JOB.UNASSIGNED_CE, wo.id, wo.unassigned_ce_escalated_at, { status: 'DONE' });
    if (wo.unassigned_gm_escalated_at) upsert(JOB.UNASSIGNED_GM, wo.id, wo.unassigned_gm_escalated_at, { status: 'DONE' });
    else upsert(JOB.UNASSIGNED_GM, wo.id, addHours(wo.unassigned_ce_escalated_at, s.gm_escalation_hours));
    return;
  }
  upsert(JOB.UNASSIGNED_CE, wo.id, addHours(wo.hod_action_at, s.unassigned_escalation_hours));
}

/**
 * Jobs for the current deadline of a work order in progress. Jobs of older
 * deadline versions are cancelled; reminders already in the past are not created.
 */
function scheduleDeadline(wo) {
  const v = wo.deadline_version || 0;
  cancel(wo.id, DEADLINE_JOBS, 'Timeline berubah', (j) => j.deadline_version !== v);
  if (!wo.due_at) return;
  const s = settings.get();
  const now = ctx.now();
  const offsets = s.reminder_offsets_minutes;
  cancel(wo.id, [JOB.REMINDER], 'Pengaturan pengingat berubah', (j) => !offsets.includes(j.offset_minutes));
  for (const off of offsets) {
    const at = addMinutes(wo.due_at, -off);
    if (at > now) upsert(JOB.REMINDER, wo.id, at, { version: v, offset: off });
  }
  if (wo.overdue_escalated_at) { // the app clears this marker whenever the deadline moves
    upsert(JOB.OVERDUE, wo.id, wo.overdue_escalated_at, { version: v, status: 'DONE' });
  } else {
    upsert(JOB.OVERDUE, wo.id, wo.due_at > now ? wo.due_at : now, { version: v });
  }
}

/** Rebuild the jobs of every active work order (start-up, settings change). */
function resyncAll() {
  if (!ctx.adapter || !ctx.adapter.activeWorkOrderIds) return 0;
  let n = 0;
  for (const id of ctx.adapter.activeWorkOrderIds()) {
    const wo = ctx.adapter.getWo(id);
    if (!wo) continue;
    if (wo.phase === 'UNASSIGNED') scheduleUnassigned(wo);
    else if (wo.phase === 'IN_PROGRESS') scheduleDeadline(wo);
    n++;
  }
  return n;
}

/** Put RUNNING jobs left by a crash back. */
function recover() {
  return conn().prepare(`UPDATE notification_jobs SET status='SCHEDULED', updated_at=? WHERE status='RUNNING'`).run(ctx.now()).changes;
}

/**
 * Run every due job once. `runJob(job)` (from service.js) returns
 * { status: 'DONE'|'SKIPPED', result }.
 */
async function tick(runJob, now = ctx.now()) {
  const due = conn().prepare(
    `SELECT * FROM notification_jobs WHERE status='SCHEDULED' AND run_at <= ? ORDER BY run_at, id LIMIT 200`
  ).all(now);
  const out = { done: 0, skipped: 0, errors: 0 };
  for (const job of due) {
    const claimed = conn().prepare(
      `UPDATE notification_jobs SET status='RUNNING', updated_at=? WHERE id=? AND status='SCHEDULED'`
    ).run(ctx.now(), job.id).changes;
    if (!claimed) continue;
    try {
      const r = await runJob(job);
      conn().prepare(`UPDATE notification_jobs SET status=?, result=?, executed_at=?, updated_at=? WHERE id=?`)
        .run(r.status, r.result || null, ctx.now(), ctx.now(), job.id);
      if (r.status === 'DONE') out.done++; else out.skipped++;
      log.info('scheduler.job_ran', { job_id: job.id, job_type: job.job_type, wo_id: job.wo_id, status: r.status, result: r.result });
    } catch (e) {
      out.errors++;
      const attempts = job.attempts + 1;
      const giveUp = attempts >= 5;
      conn().prepare(`UPDATE notification_jobs SET status=?, attempts=?, last_error=?, run_at=?, updated_at=? WHERE id=?`)
        .run(giveUp ? 'FAILED' : 'SCHEDULED', attempts, String(e.message).slice(0, 500), addMinutes(ctx.now(), 5), ctx.now(), job.id);
      log.error('scheduler.job_error', { job_id: job.id, job_type: job.job_type, wo_id: job.wo_id, attempts, error: e });
    }
  }
  return out;
}

function cancelJob(id) {
  return conn().prepare(`UPDATE notification_jobs SET status='CANCELLED', result='Dibatalkan admin', updated_at=? WHERE id=? AND status='SCHEDULED'`)
    .run(ctx.now(), id).changes > 0;
}

module.exports = {
  JOB, DEADLINE_JOBS, UNASSIGNED_JOBS, upsert, cancel, cancelJob, scheduleUnassigned, scheduleDeadline,
  resyncAll, recover, tick,
};
