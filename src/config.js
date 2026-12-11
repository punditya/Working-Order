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
  sessionSecret: env.SESSION_SECRET || 'dev-secret-change-me',
  tz: env.TZ_DISPLAY || 'Asia/Jakarta',
  dataDir,
  dbFile: path.join(dataDir, 'working-order.db'),
  uploadDir: path.join(dataDir, 'uploads'),
  trustProxy: env.TRUST_PROXY === '1',
  cookieSecure: env.COOKIE_SECURE === '1',
  escalation: {
    unassignedHours: num(env.ESCALATION_UNASSIGNED_HOURS, 24),
    maxCeExtensions: num(env.MAX_CE_EXTENSIONS, 2),
    checkIntervalSec: num(env.ESCALATION_CHECK_INTERVAL_SEC, 60),
  },
  wa: {
    provider: (env.WA_PROVIDER || 'console').toLowerCase(),
    fonnteToken: env.FONNTE_TOKEN || '',
    wablasBaseUrl: (env.WABLAS_BASE_URL || '').replace(/\/+$/, ''),
    wablasToken: env.WABLAS_TOKEN || '',
    metaToken: env.META_WA_TOKEN || '',
    metaPhoneNumberId: env.META_WA_PHONE_NUMBER_ID || '',
    metaApiVersion: env.META_WA_API_VERSION || 'v21.0',
    metaTemplateName: env.META_WA_TEMPLATE_NAME || '',
    metaTemplateLang: env.META_WA_TEMPLATE_LANG || 'id',
  },
  admin: {
    username: env.ADMIN_USERNAME || 'admin',
    password: env.ADMIN_PASSWORD || 'admin123',
  },
};
