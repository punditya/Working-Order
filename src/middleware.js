'use strict';
const crypto = require('crypto');
const db = require('./db');
const hotels = require('./hotels');

/** Load the logged-in user (fresh from DB so role/active changes apply at once). */
function loadUser(req, res, next) {
  res.locals.user = null;
  if (req.session && req.session.userId) {
    const u = db.get().prepare(
      `SELECT u.id, u.username, u.full_name, u.role, u.department_id, u.phone, u.phone_validated_at, u.email, u.avatar_url, u.hotels, u.active, d.name AS department_name
         FROM users u LEFT JOIN departments d ON d.id = u.department_id WHERE u.id = ?`
    ).get(req.session.userId);
    if (u && u.active) {
      req.user = u;
      res.locals.user = u;
      res.locals.hotelLogos = hotels.logos(hotels.forUser(u));
      res.locals.unreadCount = db.get().prepare('SELECT COUNT(*) c FROM notifications WHERE user_id=? AND is_read=0').get(u.id).c;
    } else {
      req.session.userId = null;
    }
  }
  next();
}

function requireLogin(req, res, next) {
  if (!req.user) return res.redirect('/login?next=' + encodeURIComponent(req.originalUrl));
  next();
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).render('error', { title: 'Akses ditolak', message: 'Anda tidak memiliki akses ke halaman ini.' });
    }
    next();
  };
}

/** Synchronizer-token CSRF protection. Token in session, sent as form field `_csrf`. */
function csrf(req, res, next) {
  if (!req.session.csrf) req.session.csrf = crypto.randomBytes(24).toString('hex');
  res.locals.csrfToken = req.session.csrf;
  next();
}

function verifyCsrf(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const sent = (req.body && req.body._csrf) || req.get('x-csrf-token') || '';
  const expected = req.session.csrf || '';
  const ok = sent.length === expected.length && expected.length > 0 &&
    crypto.timingSafeEqual(Buffer.from(sent), Buffer.from(expected));
  if (!ok && req.path.startsWith('/api/')) return res.status(403).json({ error: 'Token CSRF tidak valid' });
  if (!ok) return res.status(403).render('error', { title: 'Sesi kedaluwarsa', message: 'Token keamanan tidak valid. Muat ulang halaman lalu coba lagi.' });
  next();
}

function flash(req, type, message) {
  req.session.flash = { type, message };
}

function flashLocals(req, res, next) {
  res.locals.flash = req.session.flash || null;
  delete req.session.flash;
  next();
}

const asyncH = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

module.exports = { loadUser, requireLogin, requireRole, csrf, verifyCsrf, flash, flashLocals, asyncH };
