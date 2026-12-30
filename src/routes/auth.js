'use strict';
const express = require('express');
const bcrypt = require('bcryptjs');
const { rateLimit } = require('express-rate-limit');
const db = require('../db');
const { requireLogin, flash } = require('../middleware');
const accounts = require('../accounts');

const router = express.Router();
const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 20, standardHeaders: true, legacyHeaders: false });

const safeNext = (n) => (typeof n === 'string' && /^\/(?![/\\])/.test(n) ? n : '/');

const ERRORS = {
  AccountsDenied: 'Akun Google ini belum diberi akses ke Working Order. Hubungi Administrator.',
  OAuthCallbackError: 'Login Google dibatalkan atau gagal. Silakan coba lagi.',
  AccountsUnavailable: 'Alana Accounts tidak bisa dihubungi saat ini. Coba lagi, atau masuk dengan username & password.',
};
// Cara masuk terakhir di browser ini (google | password): label "Terakhir dipakai" seperti Alana Accounts.
const LAST_METHOD_COOKIE = 'wo_last_method';
const rememberMethod = (res, method) =>
  res.cookie(LAST_METHOD_COOKIE, method, { httpOnly: true, sameSite: 'lax', path: '/', maxAge: 365 * 24 * 60 * 60 * 1000 });
const lastMethod = (req) => {
  const m = /(?:^|;\s*)wo_last_method=(google|password)(?:;|$)/.exec(req.headers.cookie || '');
  return m ? m[1] : null;
};
const loginView = (req, extra) => ({
  title: 'Login', next: safeNext(req.query.next || req.body?.next), error: null, notice: null, errorCode: null,
  alana: accounts.enabled(), loggedOut: req.query.logout === '1', lastMethod: lastMethod(req), ...extra,
});

router.get('/login', (req, res) => {
  if (req.user) return res.redirect('/');
  const code = typeof req.query.error === 'string' ? req.query.error : null;
  const idle = req.query.reason === 'idle' ? 'Anda keluar otomatis karena tidak ada aktivitas. Silakan masuk lagi.' : null;
  res.render('login', loginView(req, { error: code ? (ERRORS[code] || 'Login gagal. Silakan coba lagi.') : null, notice: code ? null : idle, errorCode: code }));
});

// "Lanjutkan dengan Google": ke Alana Accounts (layar Pilih akun Google), lalu kembali ke callback di bawah.
// GET dari tombol Google di halaman login. POST tetap diterima untuk kompatibilitas.
const startAlana = async (req, res) => {
  if (!accounts.enabled()) return res.redirect('/login');
  try {
    rememberMethod(res, 'google');
    res.redirect(await accounts.authorizeUrl(req, safeNext(req.method === 'GET' ? req.query.next : req.body.next)));
  } catch (e) {
    console.error('[accounts] login:', e.message);
    res.redirect('/login?error=AccountsUnavailable');
  }
};
router.get('/login/alana', loginLimiter, startAlana);
router.post('/login/alana', loginLimiter, startAlana);

router.get('/api/auth/callback/alana', async (req, res, next) => {
  if (!accounts.enabled()) return res.redirect('/login');
  let result;
  try {
    result = await accounts.finish(req);
  } catch (e) {
    console.error('[accounts] callback:', e.message);
    return res.redirect('/login?error=' + encodeURIComponent(e.code || 'OAuthCallbackError'));
  }
  const { claims, next: to } = result;
  let userId;
  try {
    userId = accounts.syncUser({ email: claims.email, name: claims.name, access: claims.access, profile: accounts.profileOf(claims) });
  } catch (e) {
    return next(e);
  }
  req.session.regenerate((err) => {
    if (err) return next(err);
    req.session.userId = userId;
    req.session.accounts = { email: String(claims.email).toLowerCase(), checkedAt: Date.now() };
    res.redirect(safeNext(to));
  });
});

router.post('/login', loginLimiter, async (req, res, next) => {
  const { username = '', password = '' } = req.body;
  const name = String(username).trim();
  // Email (Google) + password khusus WO dari Accounts. Username lokal (tanpa "@") tetap dicek di bawah.
  if (name.includes('@') && accounts.enabled()) {
    const email = name.toLowerCase();
    let r = null;
    try {
      r = await accounts.passwordLogin(email, String(password));
    } catch (e) {
      console.error('[accounts] login password:', e.message);
    }
    if (r) {
      let userId;
      try {
        userId = accounts.syncUser({ email, name: r.name, access: r.access, profile: r.profile });
      } catch (e) {
        return next(e);
      }
      return req.session.regenerate((err) => {
        if (err) return next(err);
        req.session.userId = userId;
        req.session.accounts = { email, checkedAt: Date.now() };
        rememberMethod(res, 'password');
        res.redirect(safeNext(req.body.next));
      });
    }
  }
  const u = db.get().prepare('SELECT * FROM users WHERE username = ?').get(name);
  if (!u || !u.active || !bcrypt.compareSync(String(password), u.password_hash)) {
    return res.status(401).render('login', loginView(req, { error: 'Username/email atau password salah', manualOpen: true }));
  }
  req.session.regenerate((err) => {
    if (err) return next(err);
    req.session.userId = u.id;
    rememberMethod(res, 'password');
    res.redirect(safeNext(req.body.next));
  });
});

router.post('/logout', (req, res) => {
  // Masuk lewat Accounts → keluar juga dari Accounts, lalu kembali ke /login?logout=1.
  const viaAccounts = Boolean(req.session.accounts) && accounts.enabled();
  req.session.destroy(() => res.redirect(viaAccounts ? accounts.logoutUrl() : '/login?logout=1'));
});

// Profil (seperti L&B): data dari Alana Accounts, hanya-baca. Ganti password hanya untuk login lokal (cadangan Administrator).
const viaAccounts = (req) => Boolean(req.session.accounts) && accounts.enabled();
router.get('/profile', requireLogin, (req, res) => res.render('profile', {
  title: 'Profil Saya', viaAccounts: viaAccounts(req), accountsUrl: accounts.enabled() ? accounts.accountUrl() : null,
}));

router.post('/profile/password', requireLogin, (req, res) => {
  if (viaAccounts(req)) return res.redirect('/profile');
  const { current_password = '', new_password = '' } = req.body;
  const conn = db.get();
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
  flash(req, 'success', 'Password diganti');
  res.redirect('/profile');
});

// Menu akun → Clear Site Data: hapus cache HTTP browser untuk situs ini (sesi login tetap).
router.post('/clear-site-data', requireLogin, (req, res) => {
  res.set('Clear-Site-Data', '"cache"');
  res.status(204).end();
});

module.exports = router;
