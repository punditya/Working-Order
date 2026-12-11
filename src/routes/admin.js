'use strict';
const express = require('express');
const bcrypt = require('bcryptjs');
const db = require('../db');
const config = require('../config');
const wa = require('../services/whatsapp');
const escalation = require('../services/escalation');
const { requireLogin, requireRole, flash, asyncH } = require('../middleware');
const { ROLES } = require('../constants');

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
  };
  if (!u.username || !u.full_name || !role) throw Object.assign(new Error('Username, nama, dan role wajib diisi'), { status: 400 });
  if (!/^[\w.-]{3,40}$/.test(u.username)) throw Object.assign(new Error('Username 3-40 karakter (huruf, angka, titik, strip, underscore)'), { status: 400 });
  if (role !== 'admin' && !u.department_id) throw Object.assign(new Error('Departemen wajib dipilih'), { status: 400 });
  if (u.phone && !wa.normalizePhone(u.phone)) throw Object.assign(new Error('Format nomor WA tidak valid (contoh: 081234567890)'), { status: 400 });
  return u;
}

router.post('/admin/users', (req, res) => {
  const u = readUserForm(req.body);
  const pw = String(req.body.password || '');
  if (pw.length < 6) throw Object.assign(new Error('Password minimal 6 karakter'), { status: 400 });
  try {
    db.get().prepare(
      'INSERT INTO users (username, password_hash, full_name, role, department_id, phone, active) VALUES (?,?,?,?,?,?,?)'
    ).run(u.username, bcrypt.hashSync(pw, 10), u.full_name, u.role, u.department_id, u.phone, u.active);
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) throw Object.assign(new Error('Username sudah dipakai'), { status: 400 });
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
  try {
    db.get().prepare(
      'UPDATE users SET username=?, full_name=?, role=?, department_id=?, phone=?, active=? WHERE id=?'
    ).run(u.username, u.full_name, u.role, u.department_id, u.phone, u.active, id);
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) throw Object.assign(new Error('Username sudah dipakai'), { status: 400 });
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

router.get('/admin/whatsapp', (req, res) => {
  const rows = db.get().prepare(
    `SELECT m.*, u.full_name FROM wa_messages m LEFT JOIN users u ON u.id = m.user_id ORDER BY m.id DESC LIMIT 200`
  ).all();
  const stats = db.get().prepare(`SELECT status, COUNT(*) c FROM wa_messages GROUP BY status`).all();
  res.render('admin/whatsapp', { title: 'Log WhatsApp', rows, stats, provider: config.wa.provider });
});

router.post('/admin/whatsapp/test', asyncH(async (req, res) => {
  try {
    await wa.sendNow(req.body.phone, `Tes notifikasi dari ${config.appName}. Jika pesan ini diterima, integrasi WhatsApp berfungsi.`);
    flash(req, 'success', `Pesan tes terkirim via ${config.wa.provider}`);
  } catch (e) {
    flash(req, 'error', `Gagal mengirim: ${e.message}`);
  }
  res.redirect('/admin/whatsapp');
}));

router.post('/admin/whatsapp/retry', (req, res) => {
  db.get().prepare(`UPDATE wa_messages SET status='pending', attempts=0 WHERE status='failed'`).run();
  wa.processOutbox().catch(() => {});
  flash(req, 'success', 'Pesan gagal dijadwalkan ulang');
  res.redirect('/admin/whatsapp');
});

router.post('/admin/escalation/run', (req, res) => {
  const r = escalation.runOnce();
  flash(req, 'success', `Cek eskalasi selesai: belum assign→CE ${r.unassignedCe}, →GM ${r.unassignedGm}; lewat target→CE ${r.overdueCe}, →GM ${r.overdueGm}`);
  res.redirect('/admin/whatsapp');
});

module.exports = router;
