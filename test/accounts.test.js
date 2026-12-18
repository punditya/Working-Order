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
  // Same email (any case) → same user; role follows Accounts, unknown department keeps the current one.
  const again = accounts.syncUser({ email: 'budi@alana.test', name: 'Budi', access: { app: 'working-order', role: 'hod', department: 'XX' } });
  assert.equal(again, id);
  u = conn.prepare('SELECT u.*, d.code FROM users u LEFT JOIN departments d ON d.id = u.department_id WHERE u.id = ?').get(id);
  assert.equal(u.role, 'hod');
  assert.equal(u.code, 'FO');
  // Username from the email, unique next to the local "admin".
  const id2 = accounts.syncUser({ email: 'admin@other.test', name: 'X', access: { app: 'working-order', role: 'staff' } });
  assert.notEqual(conn.prepare('SELECT username FROM users WHERE id = ?').get(id2).username, 'admin');
});
