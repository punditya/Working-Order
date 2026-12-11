'use strict';
/**
 * JSON API for the notification module (IT Admin only).
 * State-changing calls need the CSRF token in the X-CSRF-Token header.
 */
const express = require('express');
const db = require('../db');
const notifications = require('../notifications');
const browse = require('../notifications/browse');
const { asyncH } = require('../middleware');

const router = express.Router();
const BASE = '/api/notifications';

router.use(BASE, (req, res, next) => {
  if (!req.user) return res.status(401).json({ error: 'Belum login' });
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Khusus IT Admin' });
  if (!notifications.isInitialized) return res.status(503).json({ error: 'Modul notifikasi belum siap' });
  next();
});
router.param('id', (req, res, next, id) => (/^\d+$/.test(id) ? next() : next('route')));

router.get(`${BASE}/status`, asyncH(async (req, res) => res.json(await notifications.status())));

router.get(`${BASE}/logs`, (req, res) => res.json(browse.listLogs(req.query)));
router.get(`${BASE}/logs/:id`, (req, res) => {
  const row = browse.getLog(Number(req.params.id));
  if (!row) return res.status(404).json({ error: 'Tidak ditemukan' });
  res.json(row);
});
router.post(`${BASE}/logs/retry-failed`, (req, res) => {
  const count = notifications.retryFailed();
  notifications.processQueue().catch(() => {});
  res.json({ ok: true, count });
});
router.post(`${BASE}/logs/:id/retry`, (req, res) => {
  const ok = notifications.retry(Number(req.params.id));
  if (!ok) return res.status(409).json({ error: 'Hanya pesan FAILED/CANCELLED dengan nomor valid yang bisa dikirim ulang' });
  notifications.processQueue().catch(() => {});
  res.json({ ok: true });
});

router.get(`${BASE}/jobs`, (req, res) => res.json({ rows: browse.listJobs(req.query) }));
router.post(`${BASE}/jobs/:id/cancel`, (req, res) => {
  if (!notifications.cancelJob(Number(req.params.id))) return res.status(409).json({ error: 'Hanya job SCHEDULED yang bisa dibatalkan' });
  res.json({ ok: true });
});

router.get(`${BASE}/settings`, (req, res) => res.json({ settings: notifications.getSettings(), types: notifications.TYPES }));
router.put(`${BASE}/settings`, (req, res) => {
  try {
    res.json({ settings: notifications.updateSettings(req.body || {}, req.user.id) });
  } catch (e) {
    if (e.status === 400) return res.status(400).json({ error: e.message });
    throw e;
  }
});

router.post(`${BASE}/test`, asyncH(async (req, res) => {
  try {
    const r = await notifications.sendTest(req.user, (req.body || {}).phone);
    res.json({ ok: true, status: r.row && r.row.status, error: r.row && r.row.error_message, notification_id: r.row && r.row.notification_id });
  } catch (e) {
    if (e.status === 400) return res.status(400).json({ error: e.message });
    throw e;
  }
}));

router.post(`${BASE}/users/:id/validate-phone`, asyncH(async (req, res) => {
  const result = await validateUserPhone(Number(req.params.id));
  if (!result) return res.status(404).json({ error: 'Pengguna tidak ditemukan' });
  res.json(result);
}));

router.post(`${BASE}/run`, asyncH(async (req, res) => res.json(await notifications.runOnce())));

/** Check a user's number and store the result on the user. Returns null for an unknown user. */
async function validateUserPhone(userId) {
  const u = db.get().prepare('SELECT id, phone FROM users WHERE id=?').get(userId);
  if (!u) return null;
  const r = await notifications.validatePhone(u.phone);
  if (r.valid === true) {
    db.get().prepare('UPDATE users SET phone_validated_at=?, wa_chat_id=? WHERE id=?').run(new Date().toISOString(), r.chatId, u.id);
  } else if (r.valid === false) {
    db.get().prepare('UPDATE users SET phone_validated_at=NULL, wa_chat_id=NULL WHERE id=?').run(u.id);
  }
  return r;
}

module.exports = router;
module.exports.validateUserPhone = validateUserPhone;
