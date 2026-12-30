'use strict';
/**
 * Hotel Alana: kode = kode hotel di Alana Accounts. Hotel user mengikuti penempatan (Assignment) di Accounts;
 * dipakai untuk logo di topbar, pilihan hotel saat membuat WO, dan filter export.
 */
const config = require('./config');

const HOTELS = {
  ROYAL_ALANA: { name: 'The Royal Alana', logo: '/static/logos/royal-alana-240.png' },
  ALANA: { name: 'The Alana', logo: '/static/logos/alana-240.png' },
};
const CODES = Object.keys(HOTELS);

/** Kode hotel Accounts apa pun ("royal-alana", "ROYAL") → kode di HOTELS, atau null. */
function normalize(code) {
  const c = String(code || '').trim().toUpperCase().replace(/[\s-]+/g, '_');
  if (HOTELS[c]) return c;
  if (c.includes('ROYAL')) return 'ROYAL_ALANA';
  if (c.includes('ALANA')) return 'ALANA';
  return null;
}

/** Kolom users.hotels ("ROYAL_ALANA,ALANA") → daftar kode. */
function parse(csv) {
  return [...new Set(String(csv || '').split(',').map(normalize).filter(Boolean))];
}

/**
 * Hotel milik user. Tanpa data penempatan (login lokal / semua hotel): hotel WO ini (ACCOUNTS_HOTEL),
 * atau semua hotel.
 */
function forUser(user) {
  const own = parse(user && user.hotels);
  if (own.length) return own;
  const fixed = normalize(config.accounts.hotel);
  return fixed ? [fixed] : CODES;
}

/** Hotel dari klaim Accounts: access.hotels (kosong / all_hotels = semua hotel) → CSV, atau null. */
function fromAccess(access) {
  const fixed = normalize(config.accounts.hotel);
  if (fixed) return fixed; // WO khusus satu hotel
  if (!access || access.all_hotels) return null;
  const list = (Array.isArray(access.hotels) ? access.hotels : []).map(normalize).filter(Boolean);
  return list.length ? [...new Set(list)].join(',') : null;
}

const name = (code) => (HOTELS[code] ? HOTELS[code].name : code || '—');
const logos = (codes) => codes.filter((c) => HOTELS[c]).map((c) => ({ src: HOTELS[c].logo, alt: HOTELS[c].name }));

module.exports = { HOTELS, CODES, normalize, parse, forUser, fromAccess, name, logos };
