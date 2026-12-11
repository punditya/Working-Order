'use strict';
/**
 * Structured JSON logger for the notification module.
 * One line per entry. Values under keys that look like secrets are masked,
 * and phone numbers are partially masked, so logs never carry the WAHA API key.
 */
const SECRET_KEY = /key|token|secret|password|authorization/i;

function maskPhone(p) {
  const s = String(p || '');
  return s.length > 6 ? `${s.slice(0, 4)}****${s.slice(-3)}` : s;
}

function clean(fields) {
  const out = {};
  for (const [k, v] of Object.entries(fields || {})) {
    if (v === undefined) continue;
    if (SECRET_KEY.test(k)) out[k] = '[redacted]';
    else if (/phone/i.test(k)) out[k] = maskPhone(v);
    else if (v instanceof Error) out[k] = v.message;
    else out[k] = v;
  }
  return out;
}

let silent = false;

function write(level, msg, fields) {
  if (silent && level !== 'error') return;
  const line = JSON.stringify({ ts: new Date().toISOString(), level, module: 'notifications', msg, ...clean(fields) });
  (level === 'error' ? console.error : console.log)(line);
}

module.exports = {
  info: (msg, f) => write('info', msg, f),
  warn: (msg, f) => write('warn', msg, f),
  error: (msg, f) => write('error', msg, f),
  debug: (msg, f) => { if (process.env.NOTIF_DEBUG === '1') write('debug', msg, f); },
  setSilent: (v) => { silent = !!v; },
  maskPhone,
};
