'use strict';
const fs = require('fs');
const path = require('path');
const express = require('express');
const session = require('express-session');
const helmet = require('helmet');
const config = require('./config');
const SqliteStore = require('./sessionStore');
const { loadUser, csrf, verifyCsrf, flashLocals } = require('./middleware');
const constants = require('./constants');
const time = require('./time');
const { icon } = require('./icons');

/** Routes that accept multipart uploads; they verify CSRF after parsing. */
const MULTIPART_ROUTES = [/^\/wo\/new$/, /^\/wo\/\d+\/complete$/];

/** Umur sesi di server: sedikit lebih lama dari hitungan browser (browser memberi kabar tiap 1 menit). */
const IDLE_MS = config.idleMinutes * 60000 + Math.min(120000, config.idleMinutes * 20000);

function createApp() {
  const app = express();
  if (config.trustProxy) app.set('trust proxy', 1);
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, 'views'));
  app.disable('x-powered-by');

  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"], imgSrc: ["'self'", 'data:', 'blob:', ...(config.accounts.issuer ? [config.accounts.issuer] : [])], scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        // Login / logout lewat Alana Accounts: form diteruskan (redirect) ke alamat Accounts.
        formAction: ["'self'", ...(config.accounts.issuer ? [config.accounts.issuer] : [])], frameAncestors: ["'none'"],
        upgradeInsecureRequests: config.cookieSecure ? [] : null,
      },
    },
  }));
  app.use('/static', express.static(path.join(__dirname, '..', 'public'), { maxAge: '1d' }));
  // WAHA webhook: raw body + HMAC check, no session or CSRF (not a browser).
  app.use(require('./routes/webhooks'));
  app.use(express.urlencoded({ extended: false, limit: '1mb' }));
  app.use(express.json({ limit: '100kb' }));
  app.use(session({
    store: new SqliteStore(),
    secret: config.sessionSecret,
    name: 'wo.sid',
    resave: false,
    saveUninitialized: false,
    rolling: true,
    cookie: { httpOnly: true, sameSite: 'lax', secure: config.cookieSecure, maxAge: IDLE_MS },
  }));
  // Sesi yang dibuat sebelum ada logout otomatis masih menyimpan umur 7 hari.
  app.use((req, res, next) => {
    if (req.session.cookie.originalMaxAge > IDLE_MS) req.session.cookie.maxAge = IDLE_MS;
    next();
  });
  app.use(loadUser, require('./accounts').recheck, csrf, flashLocals);
  app.use((req, res, next) => {
    if (req.is('multipart/form-data')) {
      if (req.method === 'POST' && MULTIPART_ROUTES.some((r) => r.test(req.path))) return next();
      return res.status(400).send('Upload tidak diizinkan di sini');
    }
    verifyCsrf(req, res, next);
  });

  // Versi aset (waktu ubah file terbaru) untuk ?v= di link CSS/JS: setelah update, browser langsung ambil yang baru.
  function assetVersion() {
    const pub = path.join(__dirname, '..', 'public');
    try {
      return Math.floor(Math.max(...['css/style.css', 'js/app.js', 'js/theme.js'].map((f) => fs.statSync(path.join(pub, f)).mtimeMs))).toString(36);
    } catch { return String(Date.now()); }
  }
  Object.assign(app.locals, constants, time, {
    appName: config.appName, idleMinutes: config.idleMinutes, assetVersion: assetVersion(), maxCeExtensions: config.escalation.maxCeExtensions, icon,
    STATUS_BADGE: { PENDING_HOD: 'warn', PENDING_ASSIGNMENT: 'warn', IN_PROGRESS: 'run', WAITING_VALIDATION: 'warn', COMPLETED: 'ok', REJECTED: '', CANCELLED: '' },
    // Logo hotel di topbar (seperti L&B): hotel penempatan user di Accounts (lihat middleware).
    hotelLogos: require('./hotels').logos(require('./hotels').CODES),
    HOTELS: require('./hotels').HOTELS,
    hotelsOf: require('./hotels').forUser,
    accountsUrl: require('./accounts').enabled() ? require('./accounts').accountUrl() : null,
    escapeHtml: (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]),
    initials: (name) => String(name || '?').replace(/\(.*?\)/g, '').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?',
  });
  app.use((req, res, next) => { res.locals.path = req.path; res.locals.query = req.query; next(); });

  app.use(require('./routes/auth'));
  // Versi yang berjalan (publik): browser memunculkan "Update baru tersedia" bila berubah.
  app.get('/api/version', (req, res) => { res.set('Cache-Control', 'no-store').json({ version: require('./version').VERSION }); });
  app.use(require('./routes/dashboard'));
  app.use(require('./routes/workorders'));
  app.use(require('./routes/reports'));
  app.use(require('./routes/defects'));
  app.use(require('./routes/notifications'));
  app.use(require('./routes/admin'));
  app.use(require('./routes/notificationsApi'));

  app.use('/api', (req, res) => res.status(404).json({ error: 'Tidak ditemukan' }));
  app.use((req, res) => res.status(404).render('error', { title: 'Tidak ditemukan', message: 'Halaman tidak ditemukan.' }));
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    const status = err.status || (err.code && String(err.code).startsWith('LIMIT_') ? 400 : 500);
    if (status >= 500) console.error(err);
    const message = status >= 500 ? 'Terjadi kesalahan pada server.' : err.message;
    if (req.path.startsWith('/api/')) return res.status(status).json({ error: message });
    if (status < 500 && req.method === 'POST' && req.get('referer') && req.session) {
      req.session.flash = { type: 'error', message };
      return res.redirect(303, safeBack(req));
    }
    res.status(status).render('error', { title: 'Error', message });
  });
  return app;
}

/** Redirect back only to a same-origin path. */
function safeBack(req) {
  try {
    const ref = new URL(req.get('referer'));
    if (ref.host === req.get('host')) return ref.pathname + ref.search;
  } catch { /* ignore */ }
  return '/';
}

module.exports = { createApp };
