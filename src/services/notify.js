'use strict';
/**
 * In-app notifications (the bell in the sidebar). WhatsApp messages are
 * handled by the notification module (src/notifications), driven by events.
 */
const db = require('../db');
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
 * Add an in-app notification for each user (once per user).
 * @param {Array<object>} users
 * @param {object|null} wo work order row (needs id, wo_number)
 * @param {string} text
 * @param {object} [opts] { excludeUserId }
 */
function send(users, wo, text, opts = {}) {
  const seen = new Set();
  const insert = db.get().prepare('INSERT INTO notifications (user_id, wo_id, message, created_at) VALUES (?,?,?,?)');
  for (const u of users) {
    if (!u || seen.has(u.id) || u.id === opts.excludeUserId) continue;
    seen.add(u.id);
    insert.run(u.id, wo ? wo.id : null, wo ? `[${wo.wo_number}] ${text}` : text, nowIso());
  }
}

module.exports = { send, usersByRole, usersByIds };
