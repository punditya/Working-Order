'use strict';
const express = require('express');
const db = require('../db');
const notifications = require('../notifications');
const browse = require('../notifications/browse');
const { requireLogin, requireRole, flash, asyncH } = require('../middleware');

const router = express.Router();
router.use('/admin', requireLogin, requireRole('admin'));
router.param('id', (req, res, next, id) => (/^\d+$/.test(id) ? next() : next('route')));

// Pengguna, departemen, dan role dikelola di Alana Accounts (User Managements). Alamat lama diarahkan ke WAHA.
router.get(['/admin/users', '/admin/users/:id', '/admin/departments', '/admin/roles'], (req, res) => res.redirect('/admin/notifications'));

router.get('/admin/whatsapp', (req, res) => res.redirect(301, '/admin/notifications'));

router.get('/admin/notifications', asyncH(async (req, res) => {
  const tab = ['log', 'jobs', 'settings'].includes(req.query.tab) ? req.query.tab : 'log';
  const filters = { status: req.query.status || '', type: req.query.type || '', q: (req.query.q || '').trim(), page: req.query.page || 1 };
  res.render('admin/notifications', {
    title: 'WAHA',
    tab,
    filters,
    status: await notifications.status(),
    settings: notifications.getSettings(),
    types: notifications.TYPES,
    logs: tab === 'log' ? browse.listLogs(filters) : null,
    jobs: tab === 'jobs' ? browse.listJobs({ status: req.query.status || 'SCHEDULED' }) : null,
    jobStatus: req.query.status || 'SCHEDULED',
    LOG_STATUS: browse.LOG_STATUS,
    JOB_STATUS: browse.JOB_STATUS,
  });
}));

router.post('/admin/notifications/test', asyncH(async (req, res) => {
  try {
    const r = await notifications.sendTest(req.user, req.body.phone);
    const st = r.row && r.row.status;
    if (st === 'SENT') flash(req, 'success', notifications.isDryRun ? 'Mode dry-run: pesan tes dicatat sebagai terkirim (tidak benar-benar dikirim).' : 'Pesan tes terkirim.');
    else flash(req, 'error', `Pesan tes berstatus ${st || '-'}${r.row && r.row.error_message ? ': ' + r.row.error_message : ''}`);
  } catch (e) {
    if (e.status !== 400) throw e;
    flash(req, 'error', e.message);
  }
  res.redirect('/admin/notifications');
}));

router.post('/admin/notifications/retry-failed', (req, res) => {
  const n = notifications.retryFailed();
  notifications.processQueue().catch(() => {});
  flash(req, 'success', `${n} pesan gagal dijadwalkan ulang`);
  res.redirect('/admin/notifications');
});

router.post('/admin/notifications/logs/:id/retry', (req, res) => {
  if (notifications.retry(Number(req.params.id))) {
    notifications.processQueue().catch(() => {});
    flash(req, 'success', 'Pesan dijadwalkan ulang');
  } else {
    flash(req, 'error', 'Pesan ini tidak bisa dikirim ulang');
  }
  res.redirect('/admin/notifications');
});

router.post('/admin/notifications/jobs/:id/cancel', (req, res) => {
  const ok = notifications.cancelJob(Number(req.params.id));
  flash(req, ok ? 'success' : 'error', ok ? 'Job dibatalkan' : 'Hanya job terjadwal yang bisa dibatalkan');
  res.redirect('/admin/notifications?tab=jobs');
});

router.post('/admin/notifications/run', asyncH(async (req, res) => {
  const r = await notifications.runOnce();
  flash(req, 'success', `Scheduler dijalankan: ${r.jobs.done} job selesai, ${r.jobs.skipped} dilewati; ${r.sent.sent} pesan terkirim, ${r.sent.failed} gagal${r.sent.paused ? ' (antrean ditahan: sesi WhatsApp tidak aktif)' : ''}`);
  res.redirect('/admin/notifications');
}));

const csv = (v) => String(v || '').split(/[\s,;]+/).filter(Boolean).map(Number);
const on = (v) => v === '1' || v === 'on';

router.post('/admin/notifications/settings', (req, res) => {
  const b = req.body;
  const types = Object.keys(notifications.TYPES);
  try {
    notifications.updateSettings({
      enabled: on(b.enabled),
      types: Object.fromEntries(types.map((t) => [t, on(b[`type_${t}`])])),
      reminder_offsets_minutes: csv(b.reminder_offsets_minutes),
      unassigned_escalation_hours: b.unassigned_escalation_hours,
      gm_escalation_enabled: on(b.gm_escalation_enabled),
      gm_escalation_hours: b.gm_escalation_hours,
      quiet_hours: { enabled: on(b.quiet_enabled), start: b.quiet_start, end: b.quiet_end, types: types.filter((t) => on(b[`quiet_${t}`])) },
      retry: { max_attempts: b.retry_max_attempts, backoff_minutes: csv(b.retry_backoff_minutes) },
      send_spacing_ms: b.send_spacing_ms,
      sender_name: b.sender_name,
    }, req.user.id);
    flash(req, 'success', 'Pengaturan notifikasi disimpan');
  } catch (e) {
    if (e.status !== 400) throw e;
    flash(req, 'error', e.message);
  }
  res.redirect('/admin/notifications?tab=settings');
});

module.exports = router;
