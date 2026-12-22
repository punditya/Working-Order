'use strict';
const express = require('express');
const db = require('../db');
const reports = require('../services/reports');
const { requireLogin, asyncH } = require('../middleware');
const { ALL_ACCESS_ROLES, AREA } = require('../constants');
const hotels = require('../hotels');
const { todayLocal } = require('../time');

const router = express.Router();

/**
 * Filter Work Orders / export. Selain Engineering & manajemen, hanya departemen sendiri.
 * done=1: Defect List (WO yang sudah dikerjakan; tanggal = tanggal selesai).
 */
function reportFilters(req) {
  const q = req.query;
  const ymd = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v || '') ? v : '');
  const f = {
    q: String(q.q || '').trim().slice(0, 100), status: typeof q.status === 'string' ? q.status : '',
    from: ymd(q.from), to: ymd(q.to), department_id: /^\d+$/.test(q.department_id || '') ? q.department_id : '',
    hotel: hotels.normalize(q.hotel) || '', area: AREA[q.area] ? q.area : '', done: q.done === '1',
  };
  if (!ALL_ACCESS_ROLES.includes(req.user.role)) f.department_id = String(req.user.department_id || -1);
  if (q.technician_id) f.technician_id = q.technician_id;
  return f;
}

function deptName(id) {
  if (!id) return null;
  const d = db.get().prepare('SELECT name FROM departments WHERE id = ?').get(Number(id));
  return d ? d.name : null;
}

// Laporan sudah digabung ke Work Orders: alamat lama diarahkan.
router.get('/reports', requireLogin, (req, res) => {
  const qs = new URLSearchParams(Object.entries(req.query).filter(([, v]) => typeof v === 'string' && v)).toString();
  res.redirect(301, '/wo' + (qs ? '?' + qs : ''));
});

function sendPdf(req, res, filters) {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${filters.done ? 'defect-list' : 'laporan-wo'}-${todayLocal()}.pdf"`);
  reports.pdf(req.user, filters, deptName(filters.department_id), res);
}

async function sendXlsx(req, res, filters) {
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${filters.done ? 'defect-list' : 'laporan-wo'}-${todayLocal()}.xlsx"`);
  await reports.excel(req.user, filters, deptName(filters.department_id), res);
  res.end();
}

// Satu tombol Export (dialog): ?format=pdf|xlsx + filter tanggal, hotel, departemen, area.
router.get('/wo/export', requireLogin, asyncH(async (req, res) => {
  const filters = reportFilters(req);
  if (filters.from && filters.to && filters.from > filters.to) return res.status(400).send('Tanggal "dari" harus sebelum atau sama dengan "sampai".');
  if (req.query.format === 'pdf') return sendPdf(req, res, filters);
  return sendXlsx(req, res, filters);
}));

// Alamat lama tetap jalan.
router.get(['/wo/export.pdf', '/reports/export.pdf'], requireLogin, (req, res) => sendPdf(req, res, reportFilters(req)));
router.get(['/wo/export.xlsx', '/reports/export.xlsx', '/defects/export.xlsx'], requireLogin, asyncH(async (req, res) => {
  const filters = reportFilters(req);
  if (req.path.startsWith('/defects')) filters.done = true;
  await sendXlsx(req, res, filters);
}));

module.exports = router;
module.exports.reportFilters = reportFilters;
