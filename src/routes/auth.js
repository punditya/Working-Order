'use strict';
const express = require('express');
const bcrypt = require('bcryptjs');
const { rateLimit } = require('express-rate-limit');
const db = require('../db');
const { requireLogin, flash } = require('../middleware');

const router = express.Router();
const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 20, standardHeaders: true, legacyHeaders: false });

const safeNext = (n) => (typeof n === 'string' && /^\/(?![/\\])/.test(n) ? n : '/');

router.get('/login', (req, res) => {
  if (req.user) return res.redirect('/');
  res.render('login', { title: 'Login', next: safeNext(req.query.next), error: null });
});

router.post('/login', loginLimiter, (req, res, next) => {
  const { username = '', password = '' } = req.body;
  const u = db.get().prepare('SELECT * FROM users WHERE username = ?').get(String(username).trim());
  if (!u || !u.active || !bcrypt.compareSync(String(password), u.password_hash)) {
    return res.status(401).render('login', { title: 'Login', next: safeNext(req.body.next), error: 'Username atau password salah' });
  }
  req.session.regenerate((err) => {
    if (err) return next(err);
    req.session.userId = u.id;
    res.redirect(safeNext(req.body.next));
  });
});

router.post('/logout', (req, res) => {
  req.session.destroy(() => res.redirect('/login'));
});

router.get('/profile', requireLogin, (req, res) => res.render('profile', { title: 'Profil' }));

router.post('/profile', requireLogin, (req, res) => {
  const { phone = '', current_password = '', new_password = '' } = req.body;
  const conn = db.get();
  conn.prepare('UPDATE users SET phone = ? WHERE id = ?').run(String(phone).trim() || null, req.user.id);
  if (new_password) {
    const u = conn.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user.id);
    if (!bcrypt.compareSync(String(current_password), u.password_hash)) {
      flash(req, 'error', 'Password lama salah');
      return res.redirect('/profile');
    }
    if (String(new_password).length < 6) {
      flash(req, 'error', 'Password baru minimal 6 karakter');
      return res.redirect('/profile');
    }
    conn.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(bcrypt.hashSync(String(new_password), 10), req.user.id);
  }
  flash(req, 'success', 'Profil disimpan');
  res.redirect('/profile');
});

module.exports = router;
