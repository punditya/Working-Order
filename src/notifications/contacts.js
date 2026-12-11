'use strict';
/**
 * UserContactService: turns app users into WhatsApp recipients.
 * Only users with a valid phone number receive messages; the rest are
 * reported back so the log can show why they were skipped.
 */

/**
 * Normalize a phone number to international digits (Indonesia default).
 *   0812-3456-7890 / +62 812 3456 7890 / 812 3456 7890 -> 6281234567890
 * Returns null when the number is not plausible.
 */
function normalizePhone(raw) {
  if (raw === null || raw === undefined) return null;
  let s = String(raw).trim();
  if (!s) return null;
  if (/[a-z]/i.test(s)) return null;
  s = s.replace(/[\s\-().]/g, '');
  if (s.startsWith('+')) s = s.slice(1);
  else if (s.startsWith('00')) s = s.slice(2);
  if (!/^\d+$/.test(s)) return null;
  if (s.startsWith('0')) s = '62' + s.slice(1);
  else if (s.startsWith('8')) s = '62' + s;
  if (s.startsWith('62')) {
    // Indonesian mobile numbers: 62 8xx, 9–12 digits after the country code.
    return /^628\d{8,11}$/.test(s) ? s : null;
  }
  return /^[1-9]\d{9,14}$/.test(s) ? s : null;
}

const chatIdOf = (phone) => `${phone}@c.us`;

/**
 * Resolve users to recipients, one per phone number.
 * @param {Array<{id, full_name, phone}>} users
 * @param {{excludeUserIds?: number[]}} opts
 * @returns {{ok: Array<{user, phone, chatId}>, skipped: Array<{user, reason}>}}
 */
function resolve(users, { excludeUserIds = [] } = {}) {
  const exclude = new Set(excludeUserIds.filter(Boolean));
  const seenUsers = new Set();
  const seenPhones = new Set();
  const ok = [];
  const skipped = [];
  for (const u of users || []) {
    if (!u || !u.id || seenUsers.has(u.id) || exclude.has(u.id)) continue;
    seenUsers.add(u.id);
    if (u.active === 0) { skipped.push({ user: u, reason: 'Pengguna nonaktif' }); continue; }
    const phone = normalizePhone(u.phone);
    if (!phone) {
      skipped.push({ user: u, reason: u.phone ? 'Nomor WhatsApp tidak valid' : 'Nomor WhatsApp belum diisi' });
      continue;
    }
    if (seenPhones.has(phone)) continue; // same number for two users: one message is enough
    seenPhones.add(phone);
    ok.push({ user: u, phone, chatId: chatIdOf(phone) });
  }
  return { ok, skipped };
}

module.exports = { normalizePhone, chatIdOf, resolve };
