'use strict';
/**
 * WhatsAppService: a small client for the WAHA HTTP API.
 *
 * Endpoints used (checked against the WAHA source, devlikeapro/waha):
 *   POST /api/sendText                          { session, chatId, text, linkPreview }
 *   GET  /api/sessions/{session}                -> { name, status }
 *   GET  /api/sessions/{session}/me             -> { id, pushName }
 *   GET  /api/contacts/check-exists?session=&phone= -> { numberExists, chatId }
 * Authentication: header X-Api-Key.
 *
 * Dry-run mode (no WAHA_BASE_URL, or NOTIF_DRY_RUN=1): nothing leaves the
 * server; sendText answers with a fake id so the rest of the pipeline runs.
 */
const crypto = require('crypto');
const log = require('./logger');

class WahaError extends Error {
  /**
   * @param {string} code NOT_CONFIGURED | TIMEOUT | NETWORK | AUTH | SESSION | BAD_REQUEST | RATE_LIMIT | SERVER
   */
  constructor(code, message, { retryable = false, httpStatus = null } = {}) {
    super(message);
    this.code = code;
    this.retryable = retryable;
    this.httpStatus = httpStatus;
  }
}

const SESSION_STATUS = ['STOPPED', 'STARTING', 'SCAN_QR_CODE', 'PASSKEY_REQUIRED', 'PASSKEY_CONFIRMATION_REQUIRED', 'WORKING', 'FAILED'];

function createClient({ baseUrl = '', apiKey = '', session = 'default', timeoutMs = 15000, dryRun = false, fetchImpl } = {}) {
  const base = String(baseUrl || '').replace(/\/+$/, '');
  const isDryRun = dryRun || !base;
  const doFetch = fetchImpl || globalThis.fetch;

  async function request(method, path, body) {
    if (!base) throw new WahaError('NOT_CONFIGURED', 'WAHA_BASE_URL belum diatur');
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    const headers = { Accept: 'application/json' };
    if (apiKey) headers['X-Api-Key'] = apiKey;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    let res;
    try {
      res = await doFetch(base + path, {
        method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: ac.signal,
      });
    } catch (e) {
      if (e.name === 'AbortError') throw new WahaError('TIMEOUT', `WAHA tidak merespons dalam ${timeoutMs} ms`);
      throw new WahaError('NETWORK', `Tidak dapat terhubung ke WAHA: ${e.cause ? e.cause.code || e.cause.message : e.message}`, { retryable: true });
    } finally {
      clearTimeout(timer);
    }
    const text = await res.text().catch(() => '');
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    if (res.ok) return json;

    const detail = (json && (json.message || json.error)) || text || res.statusText;
    const msg = `WAHA ${res.status}: ${String(typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 300)}`;
    if (res.status === 401 || res.status === 403) throw new WahaError('AUTH', msg, { httpStatus: res.status });
    if (res.status === 404) throw new WahaError('SESSION', msg, { httpStatus: res.status });
    if (res.status === 429) throw new WahaError('RATE_LIMIT', msg, { retryable: true, httpStatus: res.status });
    if (res.status >= 500) throw new WahaError('SERVER', msg, { retryable: true, httpStatus: res.status });
    throw new WahaError('BAD_REQUEST', msg, { httpStatus: res.status });
  }

  const enc = encodeURIComponent;

  return {
    isDryRun,
    session,
    baseUrl: base,

    /** Send a text message. chatId like "6281234567890@c.us". Returns { id }. */
    async sendText(chatId, text) {
      if (isDryRun) {
        const id = `dryrun_${crypto.randomUUID()}`;
        log.info('waha.dry_run.send', { chatId_phone: chatId.split('@')[0], length: text.length, id });
        return { id, dryRun: true };
      }
      const msg = await request('POST', '/api/sendText', { session, chatId, text, linkPreview: false });
      const id = msg && (typeof msg.id === 'string' ? msg.id : msg.id && msg.id._serialized);
      return { id: id || null, ack: msg && msg.ack, raw: msg };
    },

    /** Session status, e.g. { name, status: 'WORKING' }. */
    async getSession() {
      if (isDryRun) return { name: session, status: 'WORKING', dryRun: true };
      return request('GET', `/api/sessions/${enc(session)}`);
    },

    /** The account the session is logged in as, e.g. { id, pushName }. */
    async getMe() {
      if (isDryRun) return { id: null, pushName: 'Dry-run', dryRun: true };
      return request('GET', `/api/sessions/${enc(session)}/me`);
    },

    /** Whether a phone number is registered on WhatsApp: { numberExists, chatId }. */
    async checkExists(phone) {
      if (isDryRun) return { numberExists: true, chatId: `${phone}@c.us`, dryRun: true };
      return request('GET', `/api/contacts/check-exists?session=${enc(session)}&phone=${enc(phone)}`);
    },
  };
}

module.exports = { createClient, WahaError, SESSION_STATUS };
