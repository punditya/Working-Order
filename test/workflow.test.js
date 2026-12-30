'use strict';
const { test, before, after, mock } = require('node:test');
const assert = require('node:assert/strict');
const { PassThrough } = require('node:stream');

process.env.WAHA_BASE_URL = '';
process.env.NOTIF_DRY_RUN = '1';
const config = require('../src/config');
const db = require('../src/db');
const bcrypt = require('bcryptjs');

let conn, wos, notif, reports, U = {};
// Fixed clock: Monday 14 Dec 2026, 10:00 WIB. Only Date is faked; timers stay real.
let clock = Date.parse('2026-12-14T03:00:00Z');
const advanceHours = (h) => { clock += h * 3600000; mock.timers.setTime(clock); };
const run = () => notif.runOnce();

before(() => {
  mock.timers.enable({ apis: ['Date'], now: clock });
  require('../src/notifications/logger').setSilent(true);
  conn = db.useMemory();
  wos = require('../src/services/workorders');
  reports = require('../src/services/reports');
  notif = require('../src/services/notificationAdapter').initNotifications({ autoProcess: false, intervalSec: 0 });
  notif.updateSettings({ send_spacing_ms: 0, quiet_hours: { enabled: false } });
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

after(() => mock.timers.reset());

const tomorrow = () => new Date(Date.now() + 86400000).toISOString().slice(0, 10);
const notifs = (u) => conn.prepare('SELECT message FROM notifications WHERE user_id=?').all(U[u].id).map((r) => r.message);

let woId;

test('staff submits -> pending HOD, HOD notified via app + WA', async () => {
  assert.throws(() => wos.create(U.fo_staff, { title: 'x', description: 'y', location: 'z', area: 'ROOM', hotel: 'ROYAL_ALANA', required_by: '2000-01-01' }), /masa lalu/);
  assert.throws(() => wos.create(U.fo_staff, { title: 'x', description: 'y', location: 'z', required_by: tomorrow() }), /area/);
  assert.throws(() => wos.create(U.fo_staff, { title: 'x', description: 'y', location: 'z', area: 'ROOM', required_by: tomorrow() }), /hotel/);
  const wo = wos.create(U.fo_staff, { title: 'AC bocor', description: 'Menetes', location: 'Kamar 512', area: 'ROOM', hotel: 'ROYAL_ALANA', priority: 'HIGH', required_by: tomorrow() },
    [{ filename: 'a.jpg', originalname: 'a.jpg' }]);
  woId = wo.id;
  assert.equal(wo.status, 'PENDING_HOD');
  assert.match(wo.wo_number, /^WO-\d{6}-0001$/);
  assert.ok(notifs('fo_hod').some((m) => m.includes('menunggu approval')));
  assert.equal(notifs('hk_hod').length, 0);
  const wa = conn.prepare(`SELECT * FROM notification_log WHERE recipient_user_id=?`).get(U.fo_hod.id);
  assert.equal(wa.recipient_phone, '6281234567890');
  assert.equal(wa.notification_type, 'WO_SUBMITTED');
  await run();
  const sent = conn.prepare(`SELECT * FROM notification_log WHERE notification_id=?`).get(wa.notification_id);
  assert.equal(sent.status, 'SENT', 'dry-run marks as sent');
  assert.match(sent.waha_message_id, /^dryrun_/);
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

test('unassigned 24h -> CE, another 24h -> GM', async () => {
  const hist = (a) => wos.getFull(woId).history.filter((h) => h.action === a).length;
  assert.equal((await run()).jobs.done, 0);
  advanceHours(25);
  await run();
  assert.equal(hist('ESCALATED_CE'), 1);
  await run();
  assert.equal(hist('ESCALATED_CE'), 1, 'not escalated twice');
  assert.ok(notifs('ce').some((m) => m.includes('ESKALASI')));
  advanceHours(25);
  await run();
  assert.equal(hist('ESCALATED_GM'), 1);
  assert.ok(notifs('gm').some((m) => m.includes('ESKALASI GM')));
});

test('assign: technicians cannot, SPV can, estimate sets due date', () => {
  assert.throws(() => wos.assign(U.tech1, woId, [U.tech1.id], 2), /tidak berwenang/);
  assert.throws(() => wos.assign(U.spv, woId, [], 2), /minimal 1/);
  assert.throws(() => wos.assign(U.spv, woId, [U.fo_staff.id], 2), /tidak valid/);
  assert.throws(() => wos.assign(U.spv, woId, [U.ace.id], 2), /tidak valid/, 'ACE is not assignable');
  assert.throws(() => wos.assign(U.ace, woId, [U.spv.id], 2), /tidak valid/, 'SPV is not assignable');
  assert.deepEqual(wos.technicians().map((t) => t.role).filter((r) => r !== 'technician'), [], 'only technicians listed');
  assert.throws(() => wos.assign(U.spv, woId, [U.tech1.id], 0), /Estimasi/);
  const wo = wos.assign(U.spv, woId, [U.tech1.id, U.tech2.id], 2);
  assert.equal(wo.status, 'IN_PROGRESS');
  const hrs = (new Date(wo.due_at) - new Date(wo.assigned_at)) / 3600000;
  assert.ok(Math.abs(hrs - 2) < 0.01);
  assert.ok(notifs('tech1').some((m) => m.includes('ditugaskan')));
  assert.ok(notifs('fo_staff').some((m) => m.includes('Sedang dikerjakan')));
  const skipped = conn.prepare(`SELECT status, error_message FROM notification_log WHERE recipient_user_id=? ORDER BY notification_id DESC`).get(U.tech2.id);
  assert.equal(skipped.status, 'SKIPPED', 'no phone -> skipped, not crashing');
  assert.match(skipped.error_message, /belum diisi/);
});

test('SPV/ACE can edit timeline before overdue; CE edit then is not counted', () => {
  const due = new Date(Date.now() + 5 * 3600000).toISOString();
  let wo = wos.updateTimeline(U.ace, woId, due, 'Spare part menunggu');
  assert.equal(wo.due_at, due);
  assert.throws(() => wos.updateTimeline(U.ce, woId, due, 'sama'), /sama dengan/);
  wo = wos.updateTimeline(U.ce, woId, new Date(Date.now() + 6 * 3600000).toISOString(), 'koreksi');
  assert.equal(wo.ce_extension_count, 0);
  assert.throws(() => wos.updateTimeline(U.tech1, woId, due, 'x'), /Tidak berwenang/);
  assert.throws(() => wos.updateTimeline(U.spv, woId, new Date(Date.now() - 1000).toISOString(), 'x'), /masa depan/);
  assert.throws(() => wos.updateTimeline(U.spv, woId, due, ''), /Alasan/);
});

test('overdue -> CE; CE extends max 2x; then -> GM', async () => {
  const future = () => new Date(Date.now() + 3600000).toISOString();
  const hist = (a) => wos.getFull(woId).history.filter((h) => h.action === a).length;
  const passDue = async () => { advanceHours((new Date(wos.getById(woId).due_at) - Date.now()) / 3600000 + 0.1); await run(); };
  for (let i = 1; i <= config.escalation.maxCeExtensions; i++) {
    await passDue();
    assert.equal(hist('OVERDUE_CE'), i, `overdue #${i} goes to CE`);
    assert.throws(() => wos.updateTimeline(U.spv, woId, future(), 'x'), /oleh CE/);
    const wo = wos.updateTimeline(U.ce, woId, future(), `kendala ${i}`);
    assert.equal(wo.ce_extension_count, i);
    assert.equal(wo.overdue_escalated_at, null);
  }
  await passDue();
  assert.equal(hist('OVERDUE_GM'), 1);
  assert.equal(hist('OVERDUE_CE'), config.escalation.maxCeExtensions);
  assert.ok(notifs('gm').some((m) => m.includes('perpanjangan timeline oleh CE')));
  assert.throws(() => wos.updateTimeline(U.ce, woId, future(), 'lagi'), /Batas perpanjangan/);
  const wo = wos.updateTimeline(U.gm, woId, future(), 'GM memberi waktu');
  assert.equal(wo.ce_extension_count, 2);
  assert.equal(wos.getById(woId).overdue_escalated_to, null);
});

test('complete requires after photo; technician done waits for validation', () => {
  assert.throws(() => wos.complete(U.fo_staff, woId, 'x', [{ filename: 'b.jpg' }]), /tidak berwenang/);
  assert.throws(() => wos.complete(U.tech1, woId, 'beres', []), /foto sesudah/);
  let wo = wos.complete(U.tech1, woId, 'Ganti kapasitor', [{ filename: 'b.jpg', originalname: 'b.jpg' }]);
  assert.equal(wo.status, 'WAITING_VALIDATION');
  assert.equal(wo.completed_at, null);
  assert.equal(wo.photosAfter.length, 1);
  assert.throws(() => wos.validate(U.tech1, woId, true), /tidak berwenang/);
  assert.throws(() => wos.validate(U.spv, woId, false, ''), /Catatan wajib/);
  wo = wos.validate(U.spv, woId, false, 'Masih menetes');
  assert.equal(wo.status, 'IN_PROGRESS');
  wo = wos.complete(U.tech1, woId, 'Ganti kapasitor & selang', []);
  assert.equal(wo.status, 'WAITING_VALIDATION');
  wo = wos.validate(U.spv, woId, true, 'OK');
  assert.equal(wo.status, 'COMPLETED');
  assert.equal(wo.completed_at, wo.work_done_at, 'completion time is when the work was done');
  assert.equal(wo.validated_by, U.spv.id);
  assert.ok(notifs('fo_staff').some((m) => m.includes('SELESAI')));
  assert.ok(notifs('gm').some((m) => m.includes('SELESAI')), 'GM informed since it was escalated');
});

test('HOD submission is auto-approved; reject needs reason; cancel', () => {
  const a = wos.create(U.hk_hod, { title: 'Lampu', description: 'mati', location: 'Lt 3', area: 'PUBLIC_AREA', hotel: 'ROYAL_ALANA', required_by: tomorrow() });
  assert.equal(a.status, 'PENDING_ASSIGNMENT');
  const b = wos.create(U.hk_staff, { title: 'Kran', description: 'bocor', location: 'Pantry', area: 'PUBLIC_AREA', hotel: 'ROYAL_ALANA', required_by: tomorrow() });
  assert.throws(() => wos.reject(U.hk_hod, b.id, ''), /Alasan/);
  assert.equal(wos.reject(U.hk_hod, b.id, 'duplikat').status, 'REJECTED');
  const admin = conn.prepare(`SELECT * FROM users WHERE role='admin' LIMIT 1`).get();
  const d = wos.create(U.hk_staff, { title: 'Wastafel', description: 'mampet', location: 'Lobby', area: 'PUBLIC_AREA', hotel: 'ROYAL_ALANA', required_by: tomorrow() });
  assert.equal(wos.permissions(admin, d).approve, true, 'admin can approve any department');
  const ad = wos.approve(admin, d.id);
  assert.equal(ad.status, 'PENDING_ASSIGNMENT');
  assert.equal(ad.hod_id, admin.id);
  assert.ok(conn.prepare(`SELECT 1 FROM wo_history WHERE wo_id=? AND detail='Disetujui Administrator'`).get(d.id));
  assert.equal(wos.permissions(admin, ad).approve, false, 'only while pending HOD');
  const e = wos.create(U.hk_staff, { title: 'Jendela', description: 'retak', location: 'Lt 2', area: 'PUBLIC_AREA', hotel: 'ROYAL_ALANA', required_by: tomorrow() });
  assert.equal(wos.reject(admin, e.id, 'bukan Engineering').status, 'REJECTED');
  const c = wos.create(U.hk_staff, { title: 'Pintu', description: 'macet', location: 'Linen', area: 'PUBLIC_AREA', hotel: 'ROYAL_ALANA', required_by: tomorrow() });
  assert.throws(() => wos.cancel(U.fo_staff, c.id), /tidak dapat/);
  assert.equal(wos.cancel(U.hk_staff, c.id, 'salah input').status, 'CANCELLED');
});

test('reports: summary counts and PDF/Excel generation', async () => {
  const { summary } = reports.build(U.gm, {});
  assert.equal(summary.total, 6);
  assert.equal(summary.Selesai, 1);
  assert.equal(summary.Pending, 2);
  assert.equal(summary['Ditolak/Batal'], 3);
  const hk = reports.build(U.hk_hod, {});
  assert.equal(hk.summary.total, 5, 'HOD only sees own dept');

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
  const { normalizePhone } = notif;
  assert.equal(normalizePhone('0812-3456-7890'), '6281234567890');
  assert.equal(normalizePhone('+62 812 3456 7890'), '6281234567890');
  assert.equal(normalizePhone('812 3456 7890'), '6281234567890');
  assert.equal(normalizePhone('021-555-1234'), null, 'landline is not a WhatsApp mobile number');
  assert.equal(normalizePhone('abc'), null);
  assert.equal(normalizePhone('+1 234'), null, 'too short');
  assert.equal(normalizePhone('+44 7911 123456'), '447911123456');
});

test('Defect List: hanya WO yang sudah dikerjakan, filter area', () => {
  const r = wos.create(U.hk_staff, { title: 'Shower', description: 'bocor', location: 'Kamar 301', area: 'ROOM', hotel: 'ROYAL_ALANA', required_by: tomorrow() });
  const p = wos.create(U.hk_staff, { title: 'Lampu', description: 'mati', location: 'Lobby', area: 'PUBLIC_AREA', hotel: 'ROYAL_ALANA', required_by: tomorrow() });
  db.get().prepare("UPDATE work_orders SET status = 'COMPLETED', completed_at = ? WHERE id IN (?, ?)").run(new Date().toISOString(), r.id, p.id);
  const rooms = wos.list(U.gm, { done: true, area: 'ROOM', hotel: 'ROYAL_ALANA' }).map((w) => w.id);
  assert.ok(rooms.includes(r.id));
  assert.ok(!rooms.includes(p.id));
  const open = wos.create(U.hk_staff, { title: 'AC', description: 'panas', location: 'Kamar 302', area: 'ROOM', hotel: 'ROYAL_ALANA', required_by: tomorrow() });
  assert.ok(!wos.list(U.gm, { done: true, area: 'ROOM', hotel: 'ROYAL_ALANA' }).some((w) => w.id === open.id));
});

test('hotel: dari penempatan Accounts; satu hotel otomatis; filter hotel', () => {
  const hotels = require('../src/hotels');
  assert.equal(hotels.fromAccess({ hotels: ['royal_alana'] }), 'ROYAL_ALANA');
  assert.equal(hotels.fromAccess({ all_hotels: true, hotels: [] }), null);
  assert.deepEqual(hotels.forUser({ hotels: null }), ['ROYAL_ALANA', 'ALANA']);
  const one = { ...U.hk_staff, hotels: 'ALANA' };
  const w = wos.create(one, { title: 'TV', description: 'mati', location: 'Kamar 210', area: 'ROOM', hotel: 'ROYAL_ALANA', required_by: tomorrow() });
  assert.equal(db.get().prepare('SELECT hotel FROM work_orders WHERE id = ?').get(w.id).hotel, 'ALANA');
  assert.ok(wos.list(U.gm, { hotel: 'ALANA' }).some((x) => x.id === w.id));
  assert.ok(!wos.list(U.gm, { hotel: 'ROYAL_ALANA' }).some((x) => x.id === w.id));
});
