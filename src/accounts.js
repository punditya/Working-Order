'use strict';
/**
 * Login lewat Alana Accounts (accounts.alanayogya.id), SSO pusat web Alana.
 * Accounts menampilkan layar "Pilih akun" Google dan menentukan siapa yang boleh
 * masuk WO beserta role-nya (Accounts → Manajemen User → akses "Working Order").
 * Login username & password lokal tetap tersedia (cadangan Administrator).
 *
 * .env: ACCOUNTS_ISSUER, ACCOUNTS_CLIENT_ID, ACCOUNTS_CLIENT_SECRET.
 * Redirect URI di Accounts: {APP_BASE_URL}/api/auth/callback/alana
 */
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const config = require('./config');
const db = require('./db');
const { ROLES } = require('./constants');

const RECHECK_MS = 5 * 60 * 1000;
const RETRY_AFTER_ERROR_MS = 60 * 1000;

function enabled() {
  return Boolean(config.accounts.issuer && config.accounts.clientId && config.accounts.clientSecret);
}

const redirectUri = () => `${config.baseUrl}/api/auth/callback/alana`;
const b64url = (buf) => buf.toString('base64url');
const basicAuth = () =>
  'Basic ' + Buffer.from(`${encodeURIComponent(config.accounts.clientId)}:${encodeURIComponent(config.accounts.clientSecret)}`).toString('base64');

let discovery = null;
async function endpoints() {
  if (discovery && Date.now() - discovery.at < 3600 * 1000) return discovery.doc;
  const res = await fetch(`${config.accounts.issuer}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`discovery HTTP ${res.status}`);
  discovery = { at: Date.now(), doc: await res.json() };
  return discovery.doc;
}

/** Accounts role key → WO role (staff, hod, technician, eng_spv, ace, ce, gm, admin). Null = no access. */
function mapRole(access) {
  const key = String(access && access.role ? access.role : '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  return ROLES[key] ? key : null;
}

function isAccess(a) {
  return Boolean(a && typeof a.app === 'string' && typeof a.role === 'string');
}

/**
 * Accounts can give a different role per hotel (access.hotel_access). When ACCOUNTS_HOTEL names this
 * WO's hotel (e.g. ROYAL_ALANA), the role/department for that hotel are used, and people without
 * that hotel get no access. Without ACCOUNTS_HOTEL (or older Accounts) the one role is used as before.
 */
function forHotel(access) {
  if (!isAccess(access)) return null;
  const hotel = config.accounts.hotel;
  const list = Array.isArray(access.hotel_access) ? access.hotel_access : [];
  if (!hotel || list.length === 0) {
    // Satu role Accounts di semua hotel → aturan role (Admin → Role Accounts) tetap berlaku.
    const roles = [...new Set(list.map((x) => x && x.user_role).filter(Boolean))];
    return withRule(roles.length === 1 ? { ...access, user_role: roles[0] } : access);
  }
  const h = list.find((x) => x && String(x.hotel).toUpperCase() === hotel.toUpperCase());
  if (!h) return null;
  return withRule({ ...access, role: h.role, role_name: h.role_name, user_role: h.user_role, department: h.department || access.department, sub_role: h.sub_role, permissions: h.permissions || access.permissions });
}

/** Aturan per role Accounts (master Roles): { MANAGER: 'hod', SUPERVISOR: 'eng_spv', ... }. */
function roleRules() {
  try {
    const row = db.get().prepare("SELECT value FROM app_settings WHERE key = 'accounts_roles'").get();
    const v = row ? JSON.parse(row.value) : {};
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}

function saveRoleRules(rules, userId) {
  const clean = {};
  for (const [k, v] of Object.entries(rules || {})) if (/^[A-Za-z0-9_-]{1,40}$/.test(k) && ROLES[v]) clean[k] = v;
  db.get().prepare(
    `INSERT INTO app_settings (key, value, updated_at, updated_by) VALUES ('accounts_roles', ?, datetime('now'), ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`
  ).run(JSON.stringify({ ...roleRules(), ...clean }), userId || null);
}

/** Role WO menurut aturan role Accounts (bila Administrator mengaturnya), selain itu role dari Accounts. */
function withRule(access) {
  const rule = access.user_role ? roleRules()[access.user_role] : null;
  return rule && ROLES[rule] ? { ...access, role: rule } : access;
}

/** Master Roles Accounts (GET /api/v1/roles) untuk halaman Admin → Role Accounts. Throws bila Accounts tidak terjangkau. */
async function fetchRoles() {
  const res = await fetch(`${config.accounts.issuer}/api/v1/roles`, { headers: { Authorization: basicAuth() }, signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body = await res.json();
  return (Array.isArray(body.roles) ? body.roles : [])
    .filter((r) => r && typeof r.key === 'string' && typeof r.name === 'string')
    .map((r) => ({ key: r.key, name: r.name, isActive: r.is_active !== false, defaultRole: mapRole({ role: r.default_role }) }));
}

/** Step 1: URL to Accounts (PKCE + state + nonce kept in the session). */
async function authorizeUrl(req, next) {
  const ep = await endpoints();
  const verifier = b64url(crypto.randomBytes(32));
  const state = b64url(crypto.randomBytes(16));
  const nonce = b64url(crypto.randomBytes(16));
  req.session.alana = { verifier, state, nonce, next, at: Date.now() };
  const url = new URL(ep.authorization_endpoint);
  url.search = new URLSearchParams({
    response_type: 'code',
    client_id: config.accounts.clientId,
    redirect_uri: redirectUri(),
    scope: 'openid email profile',
    state,
    nonce,
    code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    prompt: 'select_account',
  }).toString();
  return url.toString();
}

function decodeJwtPayload(jwt) {
  const part = String(jwt || '').split('.')[1];
  if (!part) throw new Error('id_token kosong');
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
}

/**
 * Step 2: exchange the code. The id_token comes straight from Accounts' token
 * endpoint over TLS with client authentication (OIDC Core 3.1.3.7: TLS server
 * validation may replace the signature check); iss, aud, exp and nonce are checked.
 */
async function finish(req) {
  const pending = req.session.alana;
  delete req.session.alana;
  if (!pending || !req.query.state || req.query.state !== pending.state || Date.now() - pending.at > 10 * 60 * 1000) {
    throw Object.assign(new Error('state tidak cocok'), { code: 'OAuthCallbackError' });
  }
  if (req.query.error) throw Object.assign(new Error(String(req.query.error)), { code: req.query.error === 'access_denied' ? 'AccountsDenied' : 'OAuthCallbackError' });
  const ep = await endpoints();
  const res = await fetch(ep.token_endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: basicAuth() },
    body: new URLSearchParams({ grant_type: 'authorization_code', code: String(req.query.code || ''), redirect_uri: redirectUri(), code_verifier: pending.verifier }),
    signal: AbortSignal.timeout(10000),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.id_token) throw Object.assign(new Error(`token: ${body.error || res.status}`), { code: body.error === 'invalid_grant' ? 'AccountsDenied' : 'OAuthCallbackError' });
  const c = decodeJwtPayload(body.id_token);
  c.access = forHotel(c.access);
  const issuerOk = String(c.iss || '').replace(/\/+$/, '') === config.accounts.issuer;
  const aud = Array.isArray(c.aud) ? c.aud : [c.aud];
  if (!issuerOk || !aud.includes(config.accounts.clientId) || !(c.exp * 1000 > Date.now()) || c.nonce !== pending.nonce) {
    throw Object.assign(new Error('id_token tidak valid'), { code: 'OAuthCallbackError' });
  }
  if (!c.email || !isAccess(c.access) || c.access.app !== config.accounts.clientId || !mapRole(c.access)) {
    throw Object.assign(new Error('tidak punya akses WO'), { code: 'AccountsDenied' });
  }
  return { next: pending.next, claims: c };
}

/** Department in WO with the same code as the Accounts department (e.g. FO, HK). */
function departmentId(code) {
  if (!code) return null;
  const d = db.get().prepare('SELECT id FROM departments WHERE code = ? COLLATE NOCASE').get(String(code));
  return d ? d.id : null;
}

function uniqueUsername(email) {
  const base = String(email).split('@')[0].replace(/[^\w.-]/g, '').slice(0, 30) || 'user';
  const taken = db.get().prepare('SELECT 1 FROM users WHERE username = ?');
  let name = base.length >= 3 ? base : `${base}_wo`;
  for (let i = 2; taken.get(name); i++) name = `${base}${i}`;
  return name;
}

/**
 * The WO user for an Accounts login: matched by email (Admin → Pengguna → Email).
 * Not found = created. Role (and department, when Accounts' code exists in WO)
 * follow Accounts; other WO data (No. WhatsApp, etc.) stays as set here.
 */
function syncUser({ email, name, access }) {
  const conn = db.get();
  const role = mapRole(access);
  const dept = departmentId(access.department);
  const mail = String(email).trim().toLowerCase();
  const u = conn.prepare('SELECT * FROM users WHERE email = ? COLLATE NOCASE').get(mail);
  if (u) {
    conn.prepare('UPDATE users SET role = ?, department_id = COALESCE(?, department_id), active = 1 WHERE id = ?').run(role, dept, u.id);
    return u.id;
  }
  const r = conn.prepare(
    'INSERT INTO users (username, password_hash, full_name, role, department_id, email, active) VALUES (?,?,?,?,?,?,1)'
  ).run(uniqueUsername(mail), bcrypt.hashSync(crypto.randomBytes(24).toString('hex'), 10), name || mail, role, dept, mail);
  return Number(r.lastInsertRowid);
}

/** Current access according to Accounts (null role = no longer allowed). Throws if Accounts cannot be reached. */
async function checkAccess(email) {
  const res = await fetch(`${config.accounts.issuer}/api/v1/access`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: basicAuth() },
    body: JSON.stringify({ email }),
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body = await res.json();
  const access = body.allowed === true ? forHotel(body.access) : null;
  return access && mapRole(access) ? { access, name: body.user && body.user.name } : null;
}

/**
 * Email + password through Accounts (POST /api/v1/login): username = Google email, password = the
 * Working Order password an Administrator set in Accounts. Only people ticked for WO in Accounts get in.
 * Returns { access, name } or null (wrong password / no access). Throws if Accounts cannot be reached.
 */
async function passwordLogin(email, password) {
  const res = await fetch(`${config.accounts.issuer}/api/v1/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: basicAuth() },
    body: JSON.stringify({ email, password }),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body = await res.json();
  const access = body.allowed === true && isAccess(body.access) && body.access.app === config.accounts.clientId ? forHotel(body.access) : null;
  return access && mapRole(access) ? { access, name: body.user && body.user.name } : null;
}

/**
 * Middleware: for sessions that came from Accounts, re-check access every 5
 * minutes. Removed / disabled in Accounts → signed out here. If Accounts cannot
 * be reached the session continues (retry after 1 minute).
 */
function recheck(req, res, next) {
  const s = req.session && req.session.accounts;
  if (!req.user || !s || !enabled() || Date.now() - (s.checkedAt || 0) < RECHECK_MS) return next();
  checkAccess(s.email).then((r) => {
    if (!r) {
      return req.session.destroy(() => res.redirect('/login?error=AccountsDenied'));
    }
    syncUser({ email: s.email, name: r.name, access: r.access });
    s.checkedAt = Date.now();
    next();
  }).catch((e) => {
    console.error('[accounts] cek akses gagal:', e.message);
    s.checkedAt = Date.now() - RECHECK_MS + RETRY_AFTER_ERROR_MS;
    next();
  });
}

/** Sign out of Accounts too, then back to this app's login page. */
function logoutUrl() {
  const url = new URL('/oauth/logout', config.accounts.issuer);
  url.searchParams.set('client_id', config.accounts.clientId);
  url.searchParams.set('post_logout_redirect_uri', `${config.baseUrl}/login?logout=1`);
  return url.toString();
}

module.exports = { enabled, authorizeUrl, finish, syncUser, recheck, logoutUrl, mapRole, passwordLogin, forHotel, roleRules, saveRoleRules, fetchRoles };
