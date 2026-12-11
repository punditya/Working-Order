'use strict';
/**
 * WhatsApp gateway. Messages are written to the `wa_messages` outbox first and
 * sent by `processOutbox()` (called right after queueing and periodically by the
 * scheduler), so a temporary gateway failure is retried instead of lost.
 *
 * Providers: console (log only), fonnte, wablas, meta (WhatsApp Cloud API).
 */
const config = require('../config');
const db = require('../db');
const { nowIso } = require('../time');

const MAX_ATTEMPTS = 5;

/** 0812-3456-789 / +62812... / 62812... -> 62812... */
function normalizePhone(raw) {
  if (!raw) return null;
  let p = String(raw).replace(/[^\d+]/g, '');
  if (p.startsWith('+')) p = p.slice(1);
  if (p.startsWith('0')) p = '62' + p.slice(1);
  if (p.startsWith('8')) p = '62' + p;
  return /^\d{9,15}$/.test(p) ? p : null;
}

async function postJson(url, body, headers) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { ok: res.ok, status: res.status, text, json };
}

const providers = {
  async console(phone, message) {
    console.log(`[WA:console] -> ${phone}\n${message}\n`);
  },

  async fonnte(phone, message) {
    if (!config.wa.fonnteToken) throw new Error('FONNTE_TOKEN belum diisi');
    const form = new URLSearchParams({ target: phone, message, countryCode: '62' });
    const res = await fetch('https://api.fonnte.com/send', {
      method: 'POST',
      headers: { Authorization: config.wa.fonnteToken },
      body: form,
      signal: AbortSignal.timeout(15000),
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* ignore */ }
    if (!res.ok || !json || json.status === false) {
      throw new Error(`Fonnte gagal (${res.status}): ${(json && json.reason) || text.slice(0, 200)}`);
    }
  },

  async wablas(phone, message) {
    if (!config.wa.wablasToken || !config.wa.wablasBaseUrl) throw new Error('WABLAS_TOKEN / WABLAS_BASE_URL belum diisi');
    const r = await postJson(`${config.wa.wablasBaseUrl}/api/send-message`, { phone, message }, {
      Authorization: config.wa.wablasToken,
    });
    if (!r.ok || (r.json && r.json.status === false)) {
      throw new Error(`Wablas gagal (${r.status}): ${(r.json && r.json.message) || r.text.slice(0, 200)}`);
    }
  },

  async meta(phone, message) {
    const { metaToken, metaPhoneNumberId, metaApiVersion, metaTemplateName, metaTemplateLang } = config.wa;
    if (!metaToken || !metaPhoneNumberId) throw new Error('META_WA_TOKEN / META_WA_PHONE_NUMBER_ID belum diisi');
    const url = `https://graph.facebook.com/${metaApiVersion}/${metaPhoneNumberId}/messages`;
    const body = metaTemplateName
      ? {
          messaging_product: 'whatsapp', to: phone, type: 'template',
          template: {
            name: metaTemplateName, language: { code: metaTemplateLang },
            // Template parameters may not contain newlines/tabs or 4+ consecutive spaces.
            components: [{ type: 'body', parameters: [{ type: 'text', text: message.replace(/\s*\n+\s*/g, ' | ').replace(/\s{4,}/g, ' ').slice(0, 1000) }] }],
          },
        }
      : { messaging_product: 'whatsapp', to: phone, type: 'text', text: { body: message, preview_url: true } };
    const r = await postJson(url, body, { Authorization: `Bearer ${metaToken}` });
    if (!r.ok) {
      throw new Error(`Meta WA gagal (${r.status}): ${(r.json && r.json.error && r.json.error.message) || r.text.slice(0, 200)}`);
    }
  },
};

function queue(userId, phone, message) {
  const normalized = normalizePhone(phone);
  const status = normalized ? 'pending' : 'skipped';
  db.get().prepare(
    `INSERT INTO wa_messages (user_id, phone, message, status, provider, last_error, created_at)
     VALUES (?,?,?,?,?,?,?)`
  ).run(userId || null, normalized || phone || null, message, status, config.wa.provider,
    normalized ? null : 'Nomor WA kosong / tidak valid', nowIso());
}

let running = false;
async function processOutbox() {
  if (running) return;
  running = true;
  try {
    const send = providers[config.wa.provider];
    const conn = db.get();
    const rows = conn.prepare(
      `SELECT * FROM wa_messages WHERE status='pending' AND attempts < ? ORDER BY id LIMIT 50`
    ).all(MAX_ATTEMPTS);
    for (const m of rows) {
      try {
        if (!send) throw new Error(`WA_PROVIDER tidak dikenal: ${config.wa.provider}`);
        await send(m.phone, m.message);
        conn.prepare(`UPDATE wa_messages SET status='sent', attempts=attempts+1, sent_at=?, last_error=NULL, provider=? WHERE id=?`)
          .run(nowIso(), config.wa.provider, m.id);
      } catch (err) {
        const attempts = m.attempts + 1;
        conn.prepare(`UPDATE wa_messages SET attempts=?, last_error=?, status=?, provider=? WHERE id=?`)
          .run(attempts, String(err.message || err).slice(0, 500), attempts >= MAX_ATTEMPTS ? 'failed' : 'pending', config.wa.provider, m.id);
      }
    }
  } finally {
    running = false;
  }
}

/** Send immediately (used by the admin "test WA" button). */
async function sendNow(phone, message) {
  const normalized = normalizePhone(phone);
  if (!normalized) throw new Error('Nomor WA tidak valid');
  const send = providers[config.wa.provider];
  if (!send) throw new Error(`WA_PROVIDER tidak dikenal: ${config.wa.provider}`);
  await send(normalized, message);
}

module.exports = { normalizePhone, queue, processOutbox, sendNow };
