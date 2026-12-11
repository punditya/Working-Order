'use strict';
const express = require('express');
const db = require('../db');
const { requireLogin } = require('../middleware');

const router = express.Router();

router.get('/notifications', requireLogin, (req, res) => {
  const items = db.get().prepare(
    'SELECT * FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 200'
  ).all(req.user.id);
  res.render('notifications', { title: 'Notifikasi', items });
});

router.post('/notifications/read-all', requireLogin, (req, res) => {
  db.get().prepare('UPDATE notifications SET is_read = 1 WHERE user_id = ?').run(req.user.id);
  res.redirect('/notifications');
});

router.get('/notifications/:id', requireLogin, (req, res) => {
  const n = db.get().prepare('SELECT * FROM notifications WHERE id = ? AND user_id = ?').get(Number(req.params.id), req.user.id);
  if (!n) return res.redirect('/notifications');
  db.get().prepare('UPDATE notifications SET is_read = 1 WHERE id = ?').run(n.id);
  res.redirect(n.wo_id ? `/wo/${n.wo_id}` : '/notifications');
});

module.exports = router;
