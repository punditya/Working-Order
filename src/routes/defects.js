'use strict';
const express = require('express');
const defects = require('../services/defects');
const { requireLogin } = require('../middleware');
const db = require('../db');
const { AREA, ALL_ACCESS_ROLES } = require('../constants');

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
  const canPickDept = ALL_ACCESS_ROLES.includes(req.user.role);
  const departments = canPickDept ? db.get().prepare('SELECT id, name FROM departments ORDER BY name').all() : [];
  res.render('defects', { title: 'Defect List', filters, qsOf, canPickDept, departments, ...defects.build(req.user, filters) });
});

module.exports = router;
