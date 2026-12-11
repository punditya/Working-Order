'use strict';
const config = require('../config');
const db = require('../db');
const wa = require('./whatsapp');
const { nowIso } = require('../time');

/** Active users holding any of the given roles. */
function usersByRole(roles) {
  const ph = roles.map(() => '?').join(',');
  return db.get().prepare(`SELECT * FROM users WHERE active=1 AND role IN (${ph})`).all(...roles);
}

function usersByIds(ids) {
  const uniq = [...new Set(ids.filter(Boolean))];
  if (!uniq.length) return [];
  const ph = uniq.map(() => '?').join(',');
  return db.get().prepare(`SELECT * FROM users WHERE active=1 AND id IN (${ph})`).all(...uniq);
}

/**
 * Notify a list of users about a work order: in-app notification + WhatsApp.
 * @param {Array<object>} users
 * @param {object} wo work order row (needs id, wo_number, title)
 * @param {string} text  event text (first line of the WA message)
 * @param {object} [opts] { excludeUserId }
 */
function send(users, wo, text, opts = {}) {
  const seen = new Set();
  const conn = db.get();
  const insert = conn.prepare('INSERT INTO notifications (user_id, wo_id, message, created_at) VALUES (?,?,?,?)');
  const link = wo ? `${config.baseUrl}/wo/${wo.id}` : config.baseUrl;
  for (const u of users) {
    if (!u || seen.has(u.id) || u.id === opts.excludeUserId) continue;
    seen.add(u.id);
    const inApp = wo ? `[${wo.wo_number}] ${text}` : text;
    insert.run(u.id, wo ? wo.id : null, inApp, nowIso());
    const lines = [`*${config.appName}*`, inApp];
    if (wo) {
      lines.push(`Judul: ${wo.title}`);
      if (wo.location) lines.push(`Lokasi: ${wo.location}`);
    }
    lines.push(`Detail: ${link}`);
    wa.queue(u.id, u.phone, lines.join('\n'));
  }
  // Fire-and-forget; failures stay in the outbox for retry.
  setImmediate(() => wa.processOutbox().catch((e) => console.error('[WA] outbox error', e)));
}

module.exports = { send, usersByRole, usersByIds };
