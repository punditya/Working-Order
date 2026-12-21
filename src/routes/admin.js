'use strict';
const express = require('express');
const bcrypt = require('bcryptjs');
const db = require('../db');
const notifications = require('../notifications');
const browse = require('../notifications/browse');
const { validateUserPhone } = require('./notificationsApi');
const { requireLogin, requireRole, flash, asyncH } = require('../middleware');
const { ROLES } = require('../constants');
const accounts = require('../accounts');

const router = express.Router();
router.use('/admin', requireLogin, requireRole('admin'));
router.param('id', (req, res, next, id) => (/^\d+$/.test(id) ? next() : next('route')));

const departments = () => db.get().prepare('SELECT * FROM departments ORDER BY name').all();

router.get('/admin/users', (req, res) => {
  const users = db.get().prepare(
    `SELECT u.*, d.name AS department_name FROM users u LEFT JOIN departments d ON d.id = u.department_id
      ORDER BY u.active DESC, d.name, u.full_name`
  ).all();
  res.render('admin/users', { title: 'Pengguna', users, departments: departments() });
});

function readUserForm(body) {
  const role = ROLES[body.role] ? body.role : null;
  const u = {
    username: String(body.username || '').trim(),
    full_name: String(body.full_name || '').trim(),
    role,
    department_id: body.department_id ? Number(body.department_id) : null,
    phone: String(body.phone || '').trim() || null,
    active: body.active === '0' ? 0 : 1,
    email: String(body.email || '').trim().toLowerCase() || null,
  };
  if (!u.username || !u.full_name || !role) throw Object.assign(new Error('Username, nama, dan role wajib diisi'), { status: 400 });
  if (!/^[\w.-]{3,40}$/.test(u.username)) throw Object.assign(new Error('Username 3-40 karakter (huruf, angka, titik, strip, underscore)'), { status: 400 });
  if (role !== 'admin' && !u.department_id) throw Object.assign(new Error('Departemen wajib dipilih'), { status: 400 });
  if (u.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(u.email)) throw Object.assign(new Error('Format email tidak valid'), { status: 400 });
  if (u.phone && !notifications.normalizePhone(u.phone)) throw Object.assign(new Error('Format nomor WA tidak valid (contoh: 081234567890)'), { status: 400 });
  return u;
}

router.post('/admin/users', (req, res) => {
  const u = readUserForm(req.body);
  const pw = String(req.body.password || '');
  if (pw.length < 6) throw Object.assign(new Error('Password minimal 6 karakter'), { status: 400 });
  try {
    db.get().prepare(
      'INSERT INTO users (username, password_hash, full_name, role, department_id, phone, active, email) VALUES (?,?,?,?,?,?,?,?)'
    ).run(u.username, bcrypt.hashSync(pw, 10), u.full_name, u.role, u.department_id, u.phone, u.active, u.email);
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) throw Object.assign(new Error(String(e.message).includes('email') ? 'Email sudah dipakai pengguna lain' : 'Username sudah dipakai'), { status: 400 });
    throw e;
  }
  flash(req, 'success', `Pengguna ${u.username} ditambahkan`);
  res.redirect('/admin/users');
});

router.get('/admin/users/:id', (req, res) => {
  const u = db.get().prepare('SELECT * FROM users WHERE id = ?').get(Number(req.params.id));
  if (!u) return res.redirect('/admin/users');
  res.render('admin/user-edit', { title: 'Edit Pengguna', u, departments: departments() });
});

router.post('/admin/users/:id', (req, res) => {
  const id = Number(req.params.id);
  const u = readUserForm(req.body);
  if (id === req.user.id && (u.role !== 'admin' || !u.active)) {
    throw Object.assign(new Error('Tidak dapat menurunkan role / menonaktifkan akun sendiri'), { status: 400 });
  }
  const old = db.get().prepare('SELECT phone FROM users WHERE id=?').get(id);
  if (!old) return res.redirect('/admin/users');
  try {
    db.get().prepare(
      'UPDATE users SET username=?, full_name=?, role=?, department_id=?, phone=?, active=?, email=? WHERE id=?'
    ).run(u.username, u.full_name, u.role, u.department_id, u.phone, u.active, u.email, id);
    if (old.phone !== u.phone) db.get().prepare('UPDATE users SET phone_validated_at=NULL, wa_chat_id=NULL WHERE id=?').run(id);
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) throw Object.assign(new Error(String(e.message).includes('email') ? 'Email sudah dipakai pengguna lain' : 'Username sudah dipakai'), { status: 400 });
    throw e;
  }
  const pw = String(req.body.password || '');
  if (pw) {
    if (pw.length < 6) throw Object.assign(new Error('Password minimal 6 karakter'), { status: 400 });
    db.get().prepare('UPDATE users SET password_hash=? WHERE id=?').run(bcrypt.hashSync(pw, 10), id);
  }
  if (!u.active) db.get().prepare(`DELETE FROM sessions WHERE json_extract(sess, '$.userId') = ?`).run(id);
  flash(req, 'success', 'Pengguna disimpan');
  res.redirect('/admin/users');
});

router.get('/admin/departments', (req, res) => {
  const rows = db.get().prepare(
    `SELECT d.*, (SELECT COUNT(*) FROM users u WHERE u.department_id = d.id AND u.active=1) AS user_count,
            (SELECT group_concat(u.full_name, ', ') FROM users u WHERE u.department_id = d.id AND u.active=1 AND u.role IN ('hod','ce','gm')) AS approvers
       FROM departments d ORDER BY d.name`
  ).all();
  res.render('admin/departments', { title: 'Departemen', rows });
});

router.post('/admin/departments', (req, res) => {
  const name = String(req.body.name || '').trim();
  const code = String(req.body.code || '').trim().toUpperCase();
  if (!name || !/^[A-Z0-9]{2,8}$/.test(code)) throw Object.assign(new Error('Nama wajib diisi, kode 2-8 huruf/angka'), { status: 400 });
  try {
    if (req.body.id) {
      db.get().prepare('UPDATE departments SET name=?, code=? WHERE id=?').run(name, code, Number(req.body.id));
    } else {
      db.get().prepare('INSERT INTO departments (name, code) VALUES (?,?)').run(name, code);
    }
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) throw Object.assign(new Error('Nama / kode departemen sudah ada'), { status: 400 });
    throw e;
  }
  flash(req, 'success', 'Departemen disimpan');
  res.redirect('/admin/departments');
});

// ---------------------------------------------------------------- WhatsApp notifications (WAHA)

router.post('/admin/users/:id/validate-phone', asyncH(async (req, res) => {
  const r = await validateUserPhone(Number(req.params.id));
  if (!r) return res.redirect('/admin/users');
  if (r.valid === true) flash(req, 'success', `Nomor ${r.phone} valid${r.dryRun ? ' (format saja — mode dry-run, WAHA belum terhubung)' : ' dan terdaftar di WhatsApp'}`);
  else flash(req, 'error', r.reason);
  res.redirect(`/admin/users/${req.params.id}`);
}));

// Role dari Alana Accounts (master Roles): role baru otomatis muncul; Administrator memilih role WO-nya.
router.get('/admin/roles', asyncH(async (req, res) => {
  let roles = [];
  let error = null;
  if (accounts.enabled()) {
    try {
      roles = await accounts.fetchRoles();
    } catch (e) {
      error = 'Daftar role Alana Accounts tidak bisa dimuat. Muat ulang halaman.';
    }
  }
  const rules = accounts.roleRules();
  res.render('admin/roles', {
    title: 'Role Accounts',
    enabledAccounts: accounts.enabled(),
    error,
    ROLES,
    rows: roles.map((r) => ({ ...r, role: ROLES[rules[r.key]] ? rules[r.key] : r.defaultRole || 'staff' })),
  });
}));

router.post('/admin/roles', (req, res) => {
  const keys = [].concat(req.body.key || []).map(String);
  accounts.saveRoleRules(Object.fromEntries(keys.map((k) => [k, String(req.body[`role_${k}`] || '')])), req.user.id);
  flash(req, 'success', 'Role Accounts disimpan. Berlaku saat login atau cek ulang (maks. 5 menit).');
  res.redirect('/admin/roles');
});

router.get('/admin/whatsapp', (req, res) => res.redirect(301, '/admin/notifications'));

router.get('/admin/notifications', asyncH(async (req, res) => {
  const tab = ['log', 'jobs', 'settings'].includes(req.query.tab) ? req.query.tab : 'log';
  const filters = { status: req.query.status || '', type: req.query.type || '', q: (req.query.q || '').trim(), page: req.query.page || 1 };
  res.render('admin/notifications', {
    title: 'Notifikasi WhatsApp',
    tab,
    filters,
    status: await notifications.status(),
    settings: notifications.getSettings(),
    types: notifications.TYPES,
    logs: tab === 'log' ? browse.listLogs(filters) : null,
    jobs: tab === 'jobs' ? browse.listJobs({ status: req.query.status || 'SCHEDULED' }) : null,
    jobStatus: req.query.status || 'SCHEDULED',
    LOG_STATUS: browse.LOG_STATUS,
    JOB_STATUS: browse.JOB_STATUS,
  });
}));

router.post('/admin/notifications/test', asyncH(async (req, res) => {
  try {
    const r = await notifications.sendTest(req.user, req.body.phone);
    const st = r.row && r.row.status;
    if (st === 'SENT') flash(req, 'success', notifications.isDryRun ? 'Mode dry-run: pesan tes dicatat sebagai terkirim (tidak benar-benar dikirim).' : 'Pesan tes terkirim.');
    else flash(req, 'error', `Pesan tes berstatus ${st || '-'}${r.row && r.row.error_message ? ': ' + r.row.error_message : ''}`);
  } catch (e) {
    if (e.status !== 400) throw e;
    flash(req, 'error', e.message);
  }
  res.redirect('/admin/notifications');
}));

router.post('/admin/notifications/retry-failed', (req, res) => {
  const n = notifications.retryFailed();
  notifications.processQueue().catch(() => {});
  flash(req, 'success', `${n} pesan gagal dijadwalkan ulang`);
  res.redirect('/admin/notifications');
});

router.post('/admin/notifications/logs/:id/retry', (req, res) => {
  if (notifications.retry(Number(req.params.id))) {
    notifications.processQueue().catch(() => {});
    flash(req, 'success', 'Pesan dijadwalkan ulang');
  } else {
    flash(req, 'error', 'Pesan ini tidak bisa dikirim ulang');
  }
  res.redirect('/admin/notifications');
});

router.post('/admin/notifications/jobs/:id/cancel', (req, res) => {
  const ok = notifications.cancelJob(Number(req.params.id));
  flash(req, ok ? 'success' : 'error', ok ? 'Job dibatalkan' : 'Hanya job terjadwal yang bisa dibatalkan');
  res.redirect('/admin/notifications?tab=jobs');
});

router.post('/admin/notifications/run', asyncH(async (req, res) => {
  const r = await notifications.runOnce();
  flash(req, 'success', `Scheduler dijalankan: ${r.jobs.done} job selesai, ${r.jobs.skipped} dilewati; ${r.sent.sent} pesan terkirim, ${r.sent.failed} gagal${r.sent.paused ? ' (antrean ditahan: sesi WhatsApp tidak aktif)' : ''}`);
  res.redirect('/admin/notifications');
}));

const csv = (v) => String(v || '').split(/[\s,;]+/).filter(Boolean).map(Number);
const on = (v) => v === '1' || v === 'on';

router.post('/admin/notifications/settings', (req, res) => {
  const b = req.body;
  const types = Object.keys(notifications.TYPES);
  try {
    notifications.updateSettings({
      enabled: on(b.enabled),
      types: Object.fromEntries(types.map((t) => [t, on(b[`type_${t}`])])),
      reminder_offsets_minutes: csv(b.reminder_offsets_minutes),
      unassigned_escalation_hours: b.unassigned_escalation_hours,
      gm_escalation_enabled: on(b.gm_escalation_enabled),
      gm_escalation_hours: b.gm_escalation_hours,
      quiet_hours: { enabled: on(b.quiet_enabled), start: b.quiet_start, end: b.quiet_end, types: types.filter((t) => on(b[`quiet_${t}`])) },
      retry: { max_attempts: b.retry_max_attempts, backoff_minutes: csv(b.retry_backoff_minutes) },
      send_spacing_ms: b.send_spacing_ms,
      sender_name: b.sender_name,
    }, req.user.id);
    flash(req, 'success', 'Pengaturan notifikasi disimpan');
  } catch (e) {
    if (e.status !== 400) throw e;
    flash(req, 'error', e.message);
  }
  res.redirect('/admin/notifications?tab=settings');
});

module.exports = router;
