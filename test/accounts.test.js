'use strict';
const test = require('node:test');
const assert = require('node:assert');
const db = require('../src/db');
const accounts = require('../src/accounts');

test('Accounts role key → WO role', () => {
  assert.equal(accounts.mapRole({ role: 'HOD' }), 'hod');
  assert.equal(accounts.mapRole({ role: 'eng-spv' }), 'eng_spv');
  assert.equal(accounts.mapRole({ role: 'Manager' }), null);
  assert.equal(accounts.mapRole(null), null);
});

test('SSO user: created by email, then updated from Accounts (role, department)', () => {
  const conn = db.useMemory();
  const id = accounts.syncUser({ email: 'Budi@Alana.test', name: 'Budi', access: { app: 'working-order', role: 'staff', department: 'FO' } });
  let u = conn.prepare('SELECT u.*, d.code FROM users u LEFT JOIN departments d ON d.id = u.department_id WHERE u.id = ?').get(id);
  assert.equal(u.email, 'budi@alana.test');
  assert.equal(u.role, 'staff');
  assert.equal(u.code, 'FO');
  // Same email (any case) → same user; role follows Accounts; no department from Accounts keeps the current one.
  const again = accounts.syncUser({ email: 'budi@alana.test', name: 'Budi', access: { app: 'working-order', role: 'hod', department: null } });
  assert.equal(again, id);
  u = conn.prepare('SELECT u.*, d.code FROM users u LEFT JOIN departments d ON d.id = u.department_id WHERE u.id = ?').get(id);
  assert.equal(u.role, 'hod');
  assert.equal(u.code, 'FO');
  // Username from the email, unique next to the local "admin".
  const id2 = accounts.syncUser({ email: 'admin@other.test', name: 'X', access: { app: 'working-order', role: 'staff' } });
  assert.notEqual(conn.prepare('SELECT username FROM users WHERE id = ?').get(id2).username, 'admin');
});

test('forHotel: role per hotel bila ACCOUNTS_HOTEL diisi', () => {
  const config = require('../src/config');
  const { forHotel } = require('../src/accounts');
  const access = {
    app: 'working-order', role: 'admin', department: 'ENG', sub_role: null, permissions: {},
    hotel_access: [
      { hotel: 'ROYAL_ALANA', role: 'technician', role_name: 'Technician', department: 'ENG', sub_role: 'TECH', permissions: {} },
      { hotel: 'ALANA_SOLO', role: 'admin', role_name: 'Admin', department: 'IT', sub_role: null, permissions: {} },
    ],
  };
  const before = config.accounts.hotel;
  try {
    config.accounts.hotel = '';
    assert.equal(forHotel(access).role, 'admin');
    config.accounts.hotel = 'ROYAL_ALANA';
    assert.equal(forHotel(access).role, 'technician');
    assert.equal(forHotel(access).sub_role, 'TECH');
    config.accounts.hotel = 'OTHER';
    assert.equal(forHotel(access), null);
    assert.equal(forHotel({ ...access, hotel_access: [] }).role, 'admin');
  } finally {
    config.accounts.hotel = before;
  }
});

test('SSO user: departemen baru dibuat dari Accounts; nomor WA & foto ikut Accounts', () => {
  const conn = db.useMemory();
  const id = accounts.syncUser({
    email: 'tek@alana.test', name: 'Teknisi', access: { app: 'working-order', role: 'technician', department: 'MEP', department_name: 'Mechanical' },
    profile: accounts.profileOf({ phone_number: '+6281234567890', phone_number_verified: true, picture: 'https://accounts.test/api/avatar/x.webp' }),
  });
  let u = conn.prepare('SELECT u.*, d.code, d.name AS dept FROM users u LEFT JOIN departments d ON d.id = u.department_id WHERE u.id = ?').get(id);
  assert.equal(u.code, 'MEP');
  assert.equal(u.dept, 'Mechanical');
  assert.equal(u.phone, '6281234567890');
  assert.ok(u.phone_validated_at);
  assert.equal(u.avatar_url, 'https://accounts.test/api/avatar/x.webp');
  // Nama departemen sudah ada dengan kode lain → kode Accounts diikuti, tidak dobel.
  accounts.syncUser({ email: 'eng@alana.test', name: 'E', access: { app: 'working-order', role: 'staff', department: 'ENGR', department_name: 'Engineering' } });
  assert.equal(conn.prepare("SELECT code FROM departments WHERE name = 'Engineering'").get().code, 'ENGR');
  // Nomor diganti (belum diverifikasi) → status validasi direset; nomor kosong di Accounts → nomor lama tetap.
  accounts.syncUser({ email: 'tek@alana.test', name: 'Teknisi', access: { app: 'working-order', role: 'technician', department: 'MEP' }, profile: accounts.profileOf({ phone_number: '+6289999999999' }) });
  u = conn.prepare('SELECT phone, phone_validated_at, avatar_url FROM users WHERE id = ?').get(id);
  assert.equal(u.phone, '6289999999999');
  assert.equal(u.phone_validated_at, null);
  assert.equal(u.avatar_url, null);
  accounts.syncUser({ email: 'tek@alana.test', name: 'Teknisi', access: { app: 'working-order', role: 'technician', department: 'MEP' }, profile: accounts.profileOf({}) });
  assert.equal(conn.prepare('SELECT phone FROM users WHERE id = ?').get(id).phone, '6289999999999');
});
