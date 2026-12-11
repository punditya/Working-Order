'use strict';
const express = require('express');
const wos = require('../services/workorders');
const { requireLogin } = require('../middleware');
const { STATUS_GROUP } = require('../constants');

const router = express.Router();

router.get('/', requireLogin, (req, res) => {
  const all = wos.list(req.user, { limit: 5000 });
  const counts = { Pending: 0, 'On Progress': 0, Selesai: 0, overdue: 0 };
  for (const w of all) {
    if (counts[STATUS_GROUP[w.status]] !== undefined) counts[STATUS_GROUP[w.status]]++;
    if (wos.isOverdue(w)) counts.overdue++;
  }
  res.render('dashboard', {
    title: 'Dashboard',
    counts,
    actions: wos.needsAction(req.user),
    recent: all.slice(0, 10),
  });
});

module.exports = router;
