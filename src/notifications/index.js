'use strict';
/**
 * WhatsApp notification module (WAHA).
 *
 *   const notifications = require('./notifications');
 *   notifications.init({ db, adapter, hooks, waha, dryRun, ... });
 *   notifications.emit('WO_APPROVED', { woId, actorId });
 *
 * adapter (read-only view of the app):
 *   getWo(id)                -> normalized work order (see services/notificationAdapter.js)
 *   usersByIds(ids), usersByRole(roles), approvers(departmentId), dispatchers(), responsible(wo)
 *   activeWorkOrderIds(), statusLabel(code), phaseOf(code), maxCeExtensions
 * hooks (app side effects; the module itself never changes a work order):
 *   onEscalation(kind, wo, info)   kind: UNASSIGNED_CE | UNASSIGNED_GM | OVERDUE
 *   onSessionAlert(status, previousStatus, error)
 */
const ctx = require('./context');
const schema = require('./schema');
const settings = require('./settings');
const queue = require('./queue');
const scheduler = require('./scheduler');
const service = require('./service');
const contacts = require('./contacts');
const log = require('./logger');
const { createClient } = require('./waha');

let timer = null;
let ticking = null;
let lastRun = null;

function init(opts) {
  ctx.db = opts.db;
  ctx.adapter = opts.adapter;
  ctx.hooks = opts.hooks || {};
  ctx.appName = opts.appName || ctx.appName;
  ctx.baseUrl = opts.baseUrl || '';
  ctx.tz = opts.tz || ctx.tz;
  ctx.autoProcess = opts.autoProcess !== false;
  if (opts.now) ctx.now = opts.now;
  const w = opts.waha || {};
  ctx.client = opts.client || createClient({
    baseUrl: w.baseUrl, apiKey: w.apiKey, session: w.session, timeoutMs: w.timeoutMs,
    dryRun: opts.dryRun, fetchImpl: opts.fetchImpl,
  });
  schema.ensure(ctx.db());
  settings.reset();
  queue.resetSessionCache();
  ctx.initialized = true;

  queue.recover();
  scheduler.recover();
  const n = scheduler.resyncAll();
  log.info('notifications.init', {
    mode: ctx.client.isDryRun ? 'dry-run' : 'live', waha_host: hostOf(ctx.client.baseUrl), session: ctx.client.session, active_wo: n,
  });
  if (opts.intervalSec) start(opts.intervalSec);
  return module.exports;
}

const hostOf = (u) => { try { return u ? new URL(u).host : null; } catch { return null; } };

/** Run due jobs, then send what is queued. Overlapping calls share one run. */
function runOnce() {
  if (ticking) return ticking;
  ticking = (async () => {
    try {
      const jobs = await scheduler.tick(service.runJob);
      const sent = await queue.processQueue();
      lastRun = { at: ctx.now(), jobs, sent };
      return lastRun;
    } finally {
      ticking = null;
    }
  })();
  return ticking;
}

function start(intervalSec) {
  stop();
  const loop = () => runOnce().catch((e) => log.error('notifications.loop_failed', { error: e }));
  loop();
  timer = setInterval(loop, intervalSec * 1000);
  timer.unref();
}

function stop() {
  if (timer) clearInterval(timer);
  timer = null;
}

/** Overview for the admin page (no secrets). */
async function status() {
  const health = await queue.sessionHealth({ force: true });
  let me = null;
  if (health.working && !ctx.client.isDryRun) {
    try { me = await ctx.client.getMe(); } catch { me = null; }
  }
  const db = schema.ensure(ctx.db());
  const counts = Object.fromEntries(db.prepare('SELECT status, COUNT(*) c FROM notification_log GROUP BY status').all().map((r) => [r.status, r.c]));
  const jobs = Object.fromEntries(db.prepare('SELECT status, COUNT(*) c FROM notification_jobs GROUP BY status').all().map((r) => [r.status, r.c]));
  return {
    mode: ctx.client.isDryRun ? 'dry-run' : 'live',
    waha_host: hostOf(ctx.client.baseUrl),
    session: ctx.client.session,
    session_status: health.status,
    session_error: health.error || null,
    me: me ? { id: me.id, pushName: me.pushName } : null,
    counts,
    jobs,
    last_run: lastRun,
  };
}

/** Apply settings and rebuild jobs so new intervals take effect. */
function updateSettings(patch, userId) {
  const s = settings.update(patch, userId);
  scheduler.resyncAll();
  return s;
}

module.exports = {
  init, start, stop, runOnce, status,
  emit: service.emit,
  sendTest: service.sendTest,
  validatePhone: service.validatePhone,
  handleWebhook: service.handleWebhook,
  processQueue: queue.processQueue,
  retry: queue.retry,
  retryFailed: queue.retryFailed,
  cancelJob: scheduler.cancelJob,
  getSettings: settings.get,
  updateSettings,
  normalizePhone: contacts.normalizePhone,
  TYPES: settings.TYPES,
  get isInitialized() { return ctx.initialized; },
  get isDryRun() { return !!(ctx.client && ctx.client.isDryRun); },
  _ctx: ctx,
};
