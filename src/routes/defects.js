'use strict';
const express = require('express');
const defects = require('../services/defects');
const { requireLogin, asyncH } = require('../middleware');
const { AREA } = require('../constants');
const { todayLocal } = require('../time');

const router = express.Router();

/** Default area Room; "ALL" = semua area. */
function defectFilters(req) {
  const q = req.query;
  const tab = q.area === 'ALL' ? 'ALL' : (AREA[q.area] ? q.area : 'ROOM');
  const ymd = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v || '') ? v : '');
  return {
    tab,
    area: tab === 'ALL' ? '' : tab,
    q: String(q.q || '').trim().slice(0, 100),
    from: ymd(q.from),
    to: ymd(q.to),
    floor: /^\d{1,3}$/.test(q.floor || '') ? q.floor : '',
  };
}

function qsOf(f, extra = {}) {
  const o = { area: f.tab, q: f.q, from: f.from, to: f.to, floor: f.floor, ...extra };
  return new URLSearchParams(Object.entries(o).filter(([, v]) => v)).toString();
}

router.get('/defects', requireLogin, (req, res) => {
  const filters = defectFilters(req);
  res.render('defects', { title: 'Defect List', filters, qsOf, ...defects.build(req.user, filters) });
});

router.get('/defects/export.xlsx', requireLogin, asyncH(async (req, res) => {
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="defect-list-${todayLocal()}.xlsx"`);
  await defects.xlsx(req.user, defectFilters(req), res);
  res.end();
}));

module.exports = router;
