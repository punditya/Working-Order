'use strict';
/**
 * Inbound WAHA webhook (message.ack, session.status).
 * Mounted before sessions and CSRF: WAHA is not a browser. Every request must
 * carry X-Webhook-Hmac, the SHA-512 HMAC (hex) of the raw body with
 * WAHA_WEBHOOK_HMAC_KEY. Without that key configured the endpoint is off.
 */
const crypto = require('crypto');
const express = require('express');
const config = require('../config');
const notifications = require('../notifications');
const log = require('../notifications/logger');
const { asyncH } = require('../middleware');

const router = express.Router();

function validSignature(raw, header, key) {
  const expected = crypto.createHmac('sha512', key).update(raw).digest('hex');
  const sent = String(header || '').trim().toLowerCase();
  return sent.length === expected.length && crypto.timingSafeEqual(Buffer.from(sent), Buffer.from(expected));
}

router.post('/webhooks/waha', express.raw({ type: () => true, limit: '256kb' }), asyncH(async (req, res) => {
  const key = config.notifications.waha.webhookHmacKey;
  if (!key) return res.status(503).json({ error: 'Webhook belum dikonfigurasi' });
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  const algo = String(req.get('x-webhook-hmac-algorithm') || 'sha512').toLowerCase();
  if (algo !== 'sha512' || !validSignature(raw, req.get('x-webhook-hmac'), key)) {
    log.warn('webhook.rejected', { reason: 'bad signature', ip: req.ip });
    return res.status(401).json({ error: 'Signature tidak valid' });
  }
  let body;
  try { body = JSON.parse(raw.toString('utf8')); } catch { return res.status(400).json({ error: 'JSON tidak valid' }); }
  if (!notifications.isInitialized) return res.status(503).json({ error: 'Modul notifikasi belum siap' });
  const r = await notifications.handleWebhook(body);
  res.json({ ok: true, handled: !!r.handled });
}));

module.exports = router;
module.exports.validSignature = validSignature;
