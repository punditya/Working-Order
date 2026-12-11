'use strict';
const config = require('./config');
const db = require('./db');
const { createApp } = require('./app');
const escalation = require('./services/escalation');

if (config.sessionSecret === 'dev-secret-change-me') {
  console.warn('[WARN] SESSION_SECRET belum diatur di .env — jangan dipakai untuk produksi.');
}
db.get();
const app = createApp();
app.listen(config.port, () => {
  console.log(`${config.appName} berjalan di ${config.baseUrl} (port ${config.port}), WA provider: ${config.wa.provider}`);
  escalation.start();
});
