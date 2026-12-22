'use strict';
const fs = require('fs');
const express = require('express');
const db = require('../db');
const wos = require('../services/workorders');
const { upload, saveImages, filePath, MAX_FILES } = require('../services/uploads');
const { requireLogin, verifyCsrf, flash, asyncH } = require('../middleware');
const { fromLocalInput, todayLocal } = require('../time');
const { STATUS_GROUP, ALL_ACCESS_ROLES } = require('../constants');
const { reportFilters } = require('./reports');

const router = express.Router();
router.param('id', (req, res, next, id) => (/^\d+$/.test(id) ? next() : next('route')));

function departments() {
  return db.get().prepare('SELECT * FROM departments ORDER BY name').all();
}

function loadVisible(req, res) {
  const wo = wos.getFull(Number(req.params.id));
  if (!wo || !wos.canView(req.user, wo)) {
    res.status(404).render('error', { title: 'Tidak ditemukan', message: 'Work order tidak ditemukan.' });
    return null;
  }
  return wo;
}

// Work Orders + Laporan dalam satu halaman: filter, ringkasan, daftar, dan export PDF/Excel (routes/reports.js).
router.get('/wo', requireLogin, (req, res) => {
  const filters = reportFilters(req);
  const items = wos.list(req.user, { ...filters, limit: 5000 });
  const summary = { total: items.length, Pending: 0, 'On Progress': 0, Selesai: 0, 'Ditolak/Batal': 0, overdue: 0, lateDone: 0 };
  for (const w of items) {
    if (summary[STATUS_GROUP[w.status]] !== undefined) summary[STATUS_GROUP[w.status]]++;
    if (wos.isOverdue(w)) summary.overdue++;
    if (w.status === 'COMPLETED' && w.due_at && w.completed_at > w.due_at) summary.lateDone++;
  }
  res.render('wo/list', {
    title: 'Work Orders', items, summary, filters, departments: departments(),
    canPickDept: ALL_ACCESS_ROLES.includes(req.user.role),
    qs: new URLSearchParams(Object.entries(filters).filter(([, v]) => v)).toString(),
  });
});

router.get('/wo/new', requireLogin, (req, res) => {
  res.render('wo/new', { title: 'Buat Work Order', today: todayLocal(), maxFiles: MAX_FILES, form: {} });
});

router.post('/wo/new', requireLogin, upload.array('photos', MAX_FILES), verifyCsrf, asyncH(async (req, res) => {
  try {
    const files = await saveImages(req.files);
    const wo = wos.create(req.user, req.body, files);
    flash(req, 'success', `Work order ${wo.wo_number} berhasil dibuat` +
      (wo.status === 'PENDING_HOD' ? ' dan dikirim ke HOD untuk approval.' : ' dan diteruskan ke Engineering.'));
    res.redirect(303, `/wo/${wo.id}`);
  } catch (e) {
    if (!e.status || e.status >= 500) throw e;
    res.status(e.status).render('wo/new', { title: 'Buat Work Order', today: todayLocal(), maxFiles: MAX_FILES, form: req.body, error: e.message });
  }
}));

router.get('/wo/:id', requireLogin, (req, res, next) => {
  if (!/^\d+$/.test(req.params.id)) return next(); // mis. /wo/export
  const wo = loadVisible(req, res);
  if (!wo) return;
  const perms = wos.permissions(req.user, wo);
  res.render('wo/detail', {
    title: wo.wo_number, wo, perms,
    technicians: perms.assign ? wos.technicians() : [],
    maxFiles: MAX_FILES,
  });
});

/** Wrap an action: load, run, flash, redirect back to the detail page. */
function action(fn, successMsg) {
  return asyncH(async (req, res) => {
    const id = Number(req.params.id);
    const wo = wos.getFull(id);
    if (!wo || !wos.canView(req.user, wo)) return res.status(404).render('error', { title: 'Tidak ditemukan', message: 'Work order tidak ditemukan.' });
    try {
      await fn(req, id);
      flash(req, 'success', successMsg);
    } catch (e) {
      if (!e.status || e.status >= 500) throw e;
      flash(req, 'error', e.message);
    }
    res.redirect(303, `/wo/${id}`);
  });
}

router.post('/wo/:id/approve', requireLogin, action((req, id) => wos.approve(req.user, id, (req.body.note || '').trim()), 'Work order disetujui dan diteruskan ke Engineering'));
router.post('/wo/:id/reject', requireLogin, action((req, id) => wos.reject(req.user, id, (req.body.note || '').trim()), 'Work order ditolak'));
router.post('/wo/:id/cancel', requireLogin, action((req, id) => wos.cancel(req.user, id, (req.body.reason || '').trim()), 'Work order dibatalkan'));

router.post('/wo/:id/assign', requireLogin, action((req, id) => {
  const unit = req.body.estimate_unit === 'days' ? 24 : 1;
  const est = req.body.estimate_value ? Number(req.body.estimate_value) * unit : null;
  const techs = req.body.technicians || [];
  let start = null;
  if (req.body.est_start) {
    start = fromLocalInput(req.body.est_start);
    if (!start) throw new wos.WoError('Estimasi mulai tidak valid');
  }
  return wos.assign(req.user, id, techs, est, (req.body.note || '').trim(), start);
}, 'Teknisi berhasil di-assign'));

router.post('/wo/:id/timeline', requireLogin, action((req, id) => {
  const due = fromLocalInput(req.body.due_at);
  return wos.updateTimeline(req.user, id, due, (req.body.reason || '').trim());
}, 'Timeline diperbarui'));

router.post('/wo/:id/complete', requireLogin, upload.array('photos', MAX_FILES), verifyCsrf, action(async (req, id) => {
  const wo = wos.getFull(id);
  if (!wos.permissions(req.user, wo).complete) throw new wos.WoError('Anda tidak berwenang menyelesaikan work order ini', 403);
  const files = await saveImages(req.files);
  return wos.complete(req.user, id, (req.body.note || '').trim(), files);
}, 'Pekerjaan ditandai selesai'));

router.post('/wo/:id/validate', requireLogin, action((req, id) =>
  wos.validate(req.user, id, req.body.decision === 'approve', (req.body.note || '').trim()), 'Validasi disimpan'));

router.get('/photos/:id', requireLogin, (req, res) => {
  const p = db.get().prepare('SELECT * FROM wo_photos WHERE id = ?').get(Number(req.params.id));
  if (!p) return res.sendStatus(404);
  const wo = wos.getById(p.wo_id);
  if (!wo || !wos.canView(req.user, wo)) return res.sendStatus(404);
  const fp = filePath(p.filename);
  if (!fp || !fs.existsSync(fp)) return res.sendStatus(404);
  res.set('Cache-Control', 'private, max-age=86400');
  res.type('jpeg').sendFile(fp);
});

module.exports = router;
