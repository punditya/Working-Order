'use strict';
const path = require('path');
require('dotenv').config();

const env = process.env;
const num = (v, d) => (v === undefined || v === '' || isNaN(Number(v)) ? d : Number(v));

const dataDir = path.resolve(env.DATA_DIR || path.join(__dirname, '..', 'data'));

module.exports = {
  port: num(env.PORT, 3000),
  baseUrl: (env.APP_BASE_URL || 'http://localhost:3000').replace(/\/+$/, ''),
  appName: env.APP_NAME || 'Working Order',
  // Logout otomatis bila tidak ada aktivitas (menit). Browser yang menghitung (public/js/app.js).
  idleMinutes: Number(env.IDLE_LOGOUT_MINUTES) > 0 ? Number(env.IDLE_LOGOUT_MINUTES) : 60,
  sessionSecret: env.SESSION_SECRET || 'dev-secret-change-me',
  tz: env.TZ_DISPLAY || 'Asia/Jakarta',
  dataDir,
  dbFile: path.join(dataDir, 'working-order.db'),
  uploadDir: path.join(dataDir, 'uploads'),
  trustProxy: env.TRUST_PROXY === '1',
  cookieSecure: env.COOKIE_SECURE === '1',
  escalation: {
    maxCeExtensions: num(env.MAX_CE_EXTENSIONS, 2),
  },
  notifications: {
    waha: {
      baseUrl: (env.WAHA_BASE_URL || '').replace(/\/+$/, ''),
      apiKey: env.WAHA_API_KEY || '',
      session: env.WAHA_SESSION || 'default',
      webhookHmacKey: env.WAHA_WEBHOOK_HMAC_KEY || '',
      timeoutMs: num(env.WAHA_TIMEOUT_MS, 15000),
    },
    /** Dry-run: messages are logged and marked sent, nothing is sent. Forced when WAHA_BASE_URL is empty. */
    dryRun: env.NOTIF_DRY_RUN === '1' || !env.WAHA_BASE_URL,
    schedulerIntervalSec: num(env.NOTIF_SCHEDULER_INTERVAL_SEC, 30),
  },
  /** Alana Accounts (SSO). Kosong = hanya login username & password. */
  accounts: {
    issuer: (env.ACCOUNTS_ISSUER || '').trim().replace(/\/+$/, ''),
    clientId: (env.ACCOUNTS_CLIENT_ID || '').trim(),
    clientSecret: (env.ACCOUNTS_CLIENT_SECRET || '').trim(),
    /** Kode hotel WO ini di Accounts (mis. ROYAL_ALANA): role mengikuti role di hotel itu. Kosong = satu role. */
    hotel: (env.ACCOUNTS_HOTEL || '').trim(),
  },
  admin: {
    username: env.ADMIN_USERNAME || 'admin',
    password: env.ADMIN_PASSWORD || 'admin123',
  },
};
