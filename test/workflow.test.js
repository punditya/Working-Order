'use strict';
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const { PassThrough } = require('node:stream');

process.env.WA_PROVIDER = 'console';
const config = require('../src/config');
const db = require('../src/db');
const bcrypt = require('bcryptjs');

let conn, wos, escalation, reports, U = {};
const origLog = console.log;

before(() => {
  console.log = () => {}; // silence console WA provider
  conn = db.useMemory();
  wos = require('../src/services/workorders');
  escalation = require('../src/services/escalation');
  reports = require('../src/services/reports');
  const dept = (c) => conn.prepare('SELECT id FROM departments WHERE code=?').get(c).id;
  const add = (username, role, code, phone = '081234567890') => {
    const id = conn.prepare('INSERT INTO users (username,password_hash,full_name,role,department_id,phone) VALUES (?,?,?,?,?,?)')
      .run(username, bcrypt.hashSync('x', 4), username, role, dept(code), phone).lastInsertRowid;
    U[username] = conn.prepare('SELECT * FROM users WHERE id=?').get(id);
  };
  add('fo_staff', 'staff', 'FO'); add('fo_hod', 'hod', 'FO'); add('hk_hod', 'hod', 'HK'); add('hk_staff', 'staff', 'HK');
  add('spv', 'eng_spv', 'ENG'); add('ace', 'ace', 'ENG'); add('ce', 'ce', 'ENG');
  add('tech1', 'technician', 'ENG'); add('tech2', 'technician', 'ENG', null); add('gm', 'gm', 'EO');
});

const tomorrow = () => new Date(Date.now() + 86400000).toISOString().slice(0, 10);
const notifs = (u) => conn.prepare('SELECT message FROM notifications WHERE user_id=?').all(U[u].id).map((r) => r.message);
const setPast = (id, col, hours) =>
  conn.prepare(`UPDATE work_orders SET ${col} = ? WHERE id = ?`).run(new Date(Date.now() - hours * 3600000).toISOString(), id);

let woId;

test('staff submits -> pending HOD, HOD notified via app + WA', () => {
  assert.throws(() => wos.create(U.fo_staff, { title: 'x', description: 'y', location: 'z', required_by: '2000-01-01' }), /masa lalu/);
  const wo = wos.create(U.fo_staff, { title: 'AC bocor', description: 'Menetes', location: 'Kamar 512', priority: 'HIGH', required_by: tomorrow() },
    [{ filename: 'a.jpg', originalname: 'a.jpg' }]);
  woId = wo.id;
  assert.equal(wo.status, 'PENDING_HOD');
  assert.match(wo.wo_number, /^WO-\d{6}-0001$/);
  assert.ok(notifs('fo_hod').some((m) => m.includes('menunggu approval')));
  assert.equal(notifs('hk_hod').length, 0);
  const wa = conn.prepare(`SELECT * FROM wa_messages WHERE user_id=?`).get(U.fo_hod.id);
  assert.equal(wa.phone, '6281234567890');
});

test('only own HOD can approve; approval forwards to SPV & ACE', () => {
  assert.throws(() => wos.approve(U.hk_hod, woId), /tidak berwenang/);
  assert.throws(() => wos.approve(U.fo_staff, woId), /tidak berwenang/);
  const wo = wos.approve(U.fo_hod, woId, 'ok');
  assert.equal(wo.status, 'PENDING_ASSIGNMENT');
  assert.ok(notifs('spv').some((m) => m.includes('menunggu assign')));
  assert.ok(notifs('ace').some((m) => m.includes('menunggu assign')));
});

test('visibility: other department staff cannot see', () => {
  const wo = wos.getFull(woId);
  assert.equal(wos.canView(U.hk_staff, wo), false);
  assert.equal(wos.canView(U.fo_staff, wo), true);
  assert.equal(wos.canView(U.spv, wo), true);
  assert.equal(wos.list(U.hk_staff).length, 0);
});

test('unassigned 24h -> CE, another 24h -> GM', () => {
  assert.deepEqual(escalation.runOnce(), { unassignedCe: 0, unassignedGm: 0, overdueCe: 0, overdueGm: 0 });
  setPast(woId, 'hod_action_at', 25);
  assert.equal(escalation.runOnce().unassignedCe, 1);
  assert.equal(escalation.runOnce().unassignedCe, 0, 'not escalated twice');
  assert.ok(notifs('ce').some((m) => m.includes('ESKALASI')));
  setPast(woId, 'unassigned_ce_escalated_at', 25);
  assert.equal(escalation.runOnce().unassignedGm, 1);
  assert.ok(notifs('gm').some((m) => m.includes('ESKALASI GM')));
});

test('assign: technicians cannot, SPV can, estimate sets due date', () => {
  assert.throws(() => wos.assign(U.tech1, woId, [U.tech1.id], 2), /tidak berwenang/);
  assert.throws(() => wos.assign(U.spv, woId, [], 2), /minimal 1/);
  assert.throws(() => wos.assign(U.spv, woId, [U.fo_staff.id], 2), /tidak valid/);
  assert.throws(() => wos.assign(U.spv, woId, [U.tech1.id], 0), /Estimasi/);
  const wo = wos.assign(U.spv, woId, [U.tech1.id, U.tech2.id], 2);
  assert.equal(wo.status, 'IN_PROGRESS');
  const hrs = (new Date(wo.due_at) - new Date(wo.assigned_at)) / 3600000;
  assert.ok(Math.abs(hrs - 2) < 0.01);
  assert.ok(notifs('tech1').some((m) => m.includes('ditugaskan')));
  assert.ok(notifs('fo_staff').some((m) => m.includes('Sedang dikerjakan')));
  const skipped = conn.prepare(`SELECT status FROM wa_messages WHERE user_id=? ORDER BY id DESC`).get(U.tech2.id);
  assert.equal(skipped.status, 'skipped', 'no phone -> skipped, not crashing');
});

test('SPV/ACE can edit timeline before overdue; CE edit then is not counted', () => {
  const due = new Date(Date.now() + 5 * 3600000).toISOString();
  let wo = wos.updateTimeline(U.ace, woId, due, 'Spare part menunggu');
  assert.equal(wo.due_at, due);
  wo = wos.updateTimeline(U.ce, woId, due, 'koreksi');
  assert.equal(wo.ce_extension_count, 0);
  assert.throws(() => wos.updateTimeline(U.tech1, woId, due, 'x'), /Tidak berwenang/);
  assert.throws(() => wos.updateTimeline(U.spv, woId, new Date(Date.now() - 1000).toISOString(), 'x'), /masa depan/);
  assert.throws(() => wos.updateTimeline(U.spv, woId, due, ''), /Alasan/);
});

test('overdue -> CE; CE extends max 2x; then -> GM', () => {
  const future = () => new Date(Date.now() + 3600000).toISOString();
  for (let i = 1; i <= config.escalation.maxCeExtensions; i++) {
    setPast(woId, 'due_at', 1);
    assert.equal(escalation.runOnce().overdueCe, 1, `overdue #${i} goes to CE`);
    assert.throws(() => wos.updateTimeline(U.spv, woId, future(), 'x'), /oleh CE/);
    const wo = wos.updateTimeline(U.ce, woId, future(), `kendala ${i}`);
    assert.equal(wo.ce_extension_count, i);
    assert.equal(wo.overdue_escalated_at, null);
  }
  setPast(woId, 'due_at', 1);
  const r = escalation.runOnce();
  assert.equal(r.overdueGm, 1);
  assert.equal(r.overdueCe, 0);
  assert.ok(notifs('gm').some((m) => m.includes('perpanjangan timeline oleh CE')));
  assert.throws(() => wos.updateTimeline(U.ce, woId, future(), 'lagi'), /Batas perpanjangan/);
  const wo = wos.updateTimeline(U.gm, woId, future(), 'GM memberi waktu');
  assert.equal(wo.ce_extension_count, 2);
  assert.equal(wos.getById(woId).overdue_escalated_to, null);
});

test('complete requires after photo; assignee can complete', () => {
  assert.throws(() => wos.complete(U.fo_staff, woId, 'x', [{ filename: 'b.jpg' }]), /tidak berwenang/);
  assert.throws(() => wos.complete(U.tech1, woId, 'beres', []), /foto sesudah/);
  const wo = wos.complete(U.tech1, woId, 'Ganti kapasitor', [{ filename: 'b.jpg', originalname: 'b.jpg' }]);
  assert.equal(wo.status, 'COMPLETED');
  assert.equal(wo.photosAfter.length, 1);
  assert.ok(notifs('fo_staff').some((m) => m.includes('SELESAI')));
  assert.ok(notifs('gm').some((m) => m.includes('SELESAI')), 'GM informed since it was escalated');
});

test('HOD submission is auto-approved; reject needs reason; cancel', () => {
  const a = wos.create(U.hk_hod, { title: 'Lampu', description: 'mati', location: 'Lt 3', required_by: tomorrow() });
  assert.equal(a.status, 'PENDING_ASSIGNMENT');
  const b = wos.create(U.hk_staff, { title: 'Kran', description: 'bocor', location: 'Pantry', required_by: tomorrow() });
  assert.throws(() => wos.reject(U.hk_hod, b.id, ''), /Alasan/);
  assert.equal(wos.reject(U.hk_hod, b.id, 'duplikat').status, 'REJECTED');
  const c = wos.create(U.hk_staff, { title: 'Pintu', description: 'macet', location: 'Linen', required_by: tomorrow() });
  assert.throws(() => wos.cancel(U.fo_staff, c.id), /tidak dapat/);
  assert.equal(wos.cancel(U.hk_staff, c.id, 'salah input').status, 'CANCELLED');
});

test('reports: summary counts and PDF/Excel generation', async () => {
  const { summary } = reports.build(U.gm, {});
  assert.equal(summary.total, 4);
  assert.equal(summary.Selesai, 1);
  assert.equal(summary.Pending, 1);
  assert.equal(summary['Ditolak/Batal'], 2);
  const hk = reports.build(U.hk_hod, {});
  assert.equal(hk.summary.total, 3, 'HOD only sees own dept');

  const collect = (fn, autoEnd) => new Promise((resolve, reject) => {
    const s = new PassThrough(); const chunks = [];
    s.on('data', (c) => chunks.push(c)); s.on('end', () => resolve(Buffer.concat(chunks))); s.on('error', reject);
    Promise.resolve(fn(s)).then(() => { if (autoEnd) s.end(); }, reject);
  });
  const pdf = await collect((s) => reports.pdf(U.gm, {}, null, s));
  assert.equal(pdf.subarray(0, 4).toString(), '%PDF');
  const xlsx = await collect((s) => reports.excel(U.gm, {}, null, s), true);
  assert.equal(xlsx.subarray(0, 2).toString(), 'PK');
});

test('phone normalization', () => {
  const { normalizePhone } = require('../src/services/whatsapp');
  assert.equal(normalizePhone('0812-3456-7890'), '6281234567890');
  assert.equal(normalizePhone('+62 812 3456 7890'), '6281234567890');
  assert.equal(normalizePhone('abc'), null);
  console.log = origLog;
});
