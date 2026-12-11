'use strict';
const config = require('./config');
const db = require('./db');
const { createApp } = require('./app');
const { initNotifications } = require('./services/notificationAdapter');

if (config.sessionSecret === 'dev-secret-change-me') {
  console.warn('[WARN] SESSION_SECRET belum diatur di .env — jangan dipakai untuk produksi.');
}
db.get();
const app = createApp();
app.listen(config.port, () => {
  const mode = config.notifications.dryRun ? 'dry-run (pesan tidak dikirim)' : `WAHA session "${config.notifications.waha.session}"`;
  console.log(`${config.appName} berjalan di ${config.baseUrl} (port ${config.port}), WhatsApp: ${mode}`);
  initNotifications();
});
