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

function hotelLogos(code) {
  const royal = { src: '/static/logos/royal-alana-240.png', alt: 'The Royal Alana Yogyakarta' };
  const alana = { src: '/static/logos/alana-240.png', alt: 'The Alana Yogyakarta' };
  const c = String(code || '').toUpperCase();
  if (c.includes('ROYAL')) return [royal];
  if (c.includes('ALANA')) return [alana];
  return [royal, alana];
}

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
    cookie: { httpOnly: true, sameSite: 'lax', secure: config.cookieSecure, maxAge: 7 * 24 * 3600 * 1000 },
  }));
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
    appName: config.appName, assetVersion: assetVersion(), maxCeExtensions: config.escalation.maxCeExtensions, icon,
    STATUS_BADGE: { PENDING_HOD: 'warn', PENDING_ASSIGNMENT: 'warn', IN_PROGRESS: 'run', WAITING_VALIDATION: 'warn', COMPLETED: 'ok', REJECTED: '', CANCELLED: '' },
    // Logo hotel di topbar (seperti L&B): hotel WO ini (ACCOUNTS_HOTEL), kosong = kedua hotel.
    hotelLogos: hotelLogos(config.accounts.hotel),
    accountsUrl: require('./accounts').enabled() ? require('./accounts').accountUrl() : null,
    escapeHtml: (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]),
    initials: (name) => String(name || '?').replace(/\(.*?\)/g, '').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?',
  });
  app.use((req, res, next) => { res.locals.path = req.path; res.locals.query = req.query; next(); });

  app.use(require('./routes/auth'));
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
