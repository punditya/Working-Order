'use strict';
const session = require('express-session');
const db = require('./db');

/** Minimal SQLite-backed express-session store (survives restarts). */
class SqliteStore extends session.Store {
  constructor(ttlMs = 7 * 24 * 3600 * 1000) {
    super();
    this.ttlMs = ttlMs;
    setInterval(() => {
      try { db.get().prepare('DELETE FROM sessions WHERE expires < ?').run(Date.now()); } catch { /* ignore */ }
    }, 3600 * 1000).unref();
  }
  expiry(sess) {
    return sess && sess.cookie && sess.cookie.expires ? new Date(sess.cookie.expires).getTime() : Date.now() + this.ttlMs;
  }
  get(sid, cb) {
    try {
      const row = db.get().prepare('SELECT sess, expires FROM sessions WHERE sid = ?').get(sid);
      if (!row || row.expires < Date.now()) return cb(null, null);
      cb(null, JSON.parse(row.sess));
    } catch (e) { cb(e); }
  }
  set(sid, sess, cb) {
    try {
      db.get().prepare('INSERT OR REPLACE INTO sessions (sid, sess, expires) VALUES (?,?,?)')
        .run(sid, JSON.stringify(sess), this.expiry(sess));
      cb && cb(null);
    } catch (e) { cb && cb(e); }
  }
  destroy(sid, cb) {
    try { db.get().prepare('DELETE FROM sessions WHERE sid = ?').run(sid); cb && cb(null); } catch (e) { cb && cb(e); }
  }
  touch(sid, sess, cb) {
    try {
      db.get().prepare('UPDATE sessions SET expires = ? WHERE sid = ?').run(this.expiry(sess), sid);
      cb && cb(null);
    } catch (e) { cb && cb(e); }
  }
}

module.exports = SqliteStore;
