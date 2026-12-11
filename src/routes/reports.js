'use strict';
const express = require('express');
const db = require('../db');
const reports = require('../services/reports');
const { requireLogin, asyncH } = require('../middleware');
const { ALL_ACCESS_ROLES } = require('../constants');
const { todayLocal } = require('../time');

const router = express.Router();

/** Non-engineering users may only report on their own department. */
function scopedFilters(req) {
  const q = req.query;
  const f = { status: q.status || '', from: q.from || '', to: q.to || '', department_id: q.department_id || '' };
  if (!ALL_ACCESS_ROLES.includes(req.user.role)) f.department_id = String(req.user.department_id || -1);
  if (q.technician_id) f.technician_id = q.technician_id;
  return f;
}

function deptName(id) {
  if (!id) return null;
  const d = db.get().prepare('SELECT name FROM departments WHERE id = ?').get(Number(id));
  return d ? d.name : null;
}

router.get('/reports', requireLogin, (req, res) => {
  const filters = scopedFilters(req);
  const { rows, summary } = reports.build(req.user, filters);
  res.render('reports', {
    title: 'Laporan', filters, rows, summary,
    departments: db.get().prepare('SELECT * FROM departments ORDER BY name').all(),
    canPickDept: ALL_ACCESS_ROLES.includes(req.user.role),
    qs: new URLSearchParams(Object.entries(filters).filter(([, v]) => v)).toString(),
  });
});

router.get('/reports/export.pdf', requireLogin, (req, res) => {
  const filters = scopedFilters(req);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="laporan-wo-${todayLocal()}.pdf"`);
  reports.pdf(req.user, filters, deptName(filters.department_id), res);
});

router.get('/reports/export.xlsx', requireLogin, asyncH(async (req, res) => {
  const filters = scopedFilters(req);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="laporan-wo-${todayLocal()}.xlsx"`);
  await reports.excel(req.user, filters, deptName(filters.department_id), res);
  res.end();
}));

module.exports = router;
