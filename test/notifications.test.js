'use strict';
/**
 * WhatsApp notification module: the 14 required scenarios, run against a mock
 * WAHA server that speaks the same HTTP API (sendText, sessions, check-exists).
 * The clock (Date only) is faked so 24-hour rules can be tested in milliseconds.
 */
const { test, before, after, mock } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');

const HMAC_KEY = 'hmac-test-key';
process.env.WAHA_WEBHOOK_HMAC_KEY = HMAC_KEY;
process.env.NOTIF_DRY_RUN = '0';

const db = require('../src/db');
const bcrypt = require('bcryptjs');

// ------------------------------------------------------------------ mock WAHA

const waha = {
  sessionStatus: 'WORKING',
  failNext: 0, // answer the next N sendText calls with HTTP 500
  failStatus: 500,
  hangNext: 0, // never answer the next N sendText calls (timeout)
  sent: [],
  headers: [],
  seq: 0,
};

const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    waha.headers.push(req.headers);
    const json = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (req.headers['x-api-key'] !== 'test-key') return json(401, { message: 'Unauthorized' });
    const url = new URL(req.url, 'http://x');
    if (req.method === 'GET' && url.pathname === '/api/sessions/default') return json(200, { name: 'default', status: waha.sessionStatus });
    if (req.method === 'GET' && url.pathname === '/api/sessions/default/me') return json(200, { id: '6281100000000@c.us', pushName: 'Hotel' });
    if (req.method === 'GET' && url.pathname === '/api/contacts/check-exists') {
      const phone = url.searchParams.get('phone');
      return json(200, { numberExists: phone !== '6289999999999', chatId: `${phone}@c.us` });
    }
    if (req.method === 'POST' && url.pathname === '/api/sendText') {
      if (waha.hangNext > 0) { waha.hangNext--; return; } // simulate WAHA hanging
      if (waha.failNext > 0) { waha.failNext--; return json(waha.failStatus, { message: 'engine error' }); }
      const b = JSON.parse(body);
      const id = `true_${b.chatId}_MSG${++waha.seq}`;
      waha.sent.push({ ...b, id });
      return json(201, { id, ack: 1, ackName: 'SERVER', fromMe: true, timestamp: 1 });
    }
    json(404, { message: 'not found' });
  });
});

// ------------------------------------------------------------------ fixtures

let conn, wos, notif, U = {};
let clock = Date.parse('2026-12-14T03:00:00Z'); // Monday 10:00 WIB
const setClock = (ms) => { clock = ms; mock.timers.setTime(clock); };
const advance = (minutes) => setClock(clock + minutes * 60000);
const run = () => notif.runOnce();

const PHONES = {
  fo_staff: '081200000001', fo_hod: '081200000002', spv: '081200000003', ace: '081200000004', ce: '081200000005',
  tech1: '081200000006', tech2: '081200000007', gm: '081200000008', hk_hod: '081200000009', hk_staff: '081200000010',
};
const intl = (u) => `62${PHONES[u].slice(1)}`;
const sentTo = (u) => waha.sent.filter((m) => m.chatId === `${intl(u)}@c.us`);
const sentSince = (n) => waha.sent.slice(n);
const texts = (msgs) => msgs.map((m) => m.text);
const logs = (where = '1=1', ...p) => conn.prepare(`SELECT * FROM notification_log WHERE ${where} ORDER BY notification_id`).all(...p);
const jobs = (woId) => conn.prepare('SELECT * FROM notification_jobs WHERE wo_id=? ORDER BY id').all(woId);
const inApp = (u) => conn.prepare('SELECT message FROM notifications WHERE user_id=?').all(U[u].id).map((r) => r.message);
const { fmt: wib } = require('../src/notifications/clock');
const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const tomorrow = () => new Date(Date.now() + 86400000).toISOString().slice(0, 10);
const newWo = (by = 'fo_staff', title = 'AC bocor') =>
  wos.create(U[by], { title, description: 'Air menetes dari unit indoor', location: 'Kamar 512', area: 'ROOM', hotel: 'ROYAL_ALANA', priority: 'HIGH', required_by: tomorrow() });

before(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  mock.timers.enable({ apis: ['Date'], now: clock });
  require('../src/notifications/logger').setSilent(true);
  conn = db.useMemory();
  wos = require('../src/services/workorders');
  const dept = (c) => conn.prepare('SELECT id FROM departments WHERE code=?').get(c).id;
  const add = (username, role, code) => {
    const id = conn.prepare('INSERT INTO users (username,password_hash,full_name,role,department_id,phone) VALUES (?,?,?,?,?,?)')
      .run(username, bcrypt.hashSync('x', 4), username, role, code ? dept(code) : null, PHONES[username]).lastInsertRowid;
    U[username] = conn.prepare('SELECT * FROM users WHERE id=?').get(id);
  };
  add('fo_staff', 'staff', 'FO'); add('fo_hod', 'hod', 'FO'); add('hk_hod', 'hod', 'HK'); add('hk_staff', 'staff', 'HK');
  add('spv', 'eng_spv', 'ENG'); add('ace', 'ace', 'ENG'); add('ce', 'ce', 'ENG');
  add('tech1', 'technician', 'ENG'); add('tech2', 'technician', 'ENG'); add('gm', 'gm', 'EO');
  U.admin = conn.prepare("SELECT * FROM users WHERE username='admin'").get(); // seeded IT admin, no phone
  notif = require('../src/services/notificationAdapter').initNotifications({
    waha: { baseUrl: `http://127.0.0.1:${server.address().port}`, apiKey: 'test-key', session: 'default', timeoutMs: 300 },
    dryRun: false, autoProcess: false, intervalSec: 0,
  });
  notif.updateSettings({ send_spacing_ms: 0, quiet_hours: { enabled: false } });
});

after(() => { mock.timers.reset(); server.close(); });

// ------------------------------------------------------------------ scenarios

let wo1; // main work order followed through its whole life

test('1. new WO -> HOD of that department only', async () => {
  wo1 = newWo();
  const r = await run();
  assert.equal(r.sent.sent, 1);
  const [m] = sentTo('fo_hod');
  assert.ok(m, 'HOD received a message');
  assert.equal(m.session, 'default');
  assert.match(m.text, /WO Baru Menunggu Persetujuan/);
  assert.match(m.text, new RegExp(wo1.wo_number));
  assert.match(m.text, /Lokasi: Kamar 512/);
  assert.match(m.text, /Dibutuhkan selesai: \d+ Des 2026/);
  assert.match(m.text, /Detail: http.*\/wo\/\d+/);
  assert.equal(sentTo('hk_hod').length, 0);
  assert.equal(sentTo('fo_staff').length, 0, 'submitter is not messaged about own submission');
  const [row] = logs('wo_id=? AND notification_type=?', wo1.id, 'WO_SUBMITTED');
  assert.equal(row.status, 'SENT');
  assert.equal(row.waha_message_id, m.id);
  assert.equal(row.attempt_count, 1);
  assert.equal(row.idempotency_key, `WO_SUBMITTED:${wo1.id}:sub:${intl('fo_hod')}`);
  assert.ok(row.event_id, 'traceable to its event');
  assert.ok(waha.headers.every((h) => h['x-api-key'] === 'test-key'), 'API key sent as X-Api-Key');
});

test('2. approval -> Eng SPV + ACE, and the 24h unassigned job is scheduled', async () => {
  wos.approve(U.fo_hod, wo1.id, 'Segera');
  await run();
  for (const u of ['spv', 'ace']) {
    const [m] = sentTo(u);
    assert.match(m.text, /WO Disetujui — Menunggu Penugasan Teknisi/);
    assert.match(m.text, /Disetujui oleh: fo_hod \(HOD\)/);
    assert.match(m.text, /Catatan HOD: Segera/);
  }
  assert.equal(sentTo('fo_hod').length, 1, 'approver (actor) gets nothing new');
  const j = jobs(wo1.id).find((x) => x.job_type === 'UNASSIGNED_CE');
  assert.equal(j.status, 'SCHEDULED');
  assert.equal(j.run_at, new Date(clock + 24 * 3600000).toISOString());
});

test('3. rejection -> submitter, with the reason', async () => {
  const w = newWo('fo_staff', 'Kursi patah');
  wos.reject(U.fo_hod, w.id, 'Sudah diganti kemarin');
  await run();
  const m = texts(sentTo('fo_staff')).find((t) => t.includes('WO Ditolak'));
  assert.ok(m);
  assert.match(m, /Alasan: Sudah diganti kemarin/);
  assert.match(m, /Ditolak oleh: fo_hod/);
});

test('5. unassigned 24h after HOD approval -> CE only, once', async () => {
  advance(23 * 60);
  await run();
  assert.equal(sentTo('ce').length, 0, 'not before 24h');
  advance(61);
  await run();
  const ce = sentTo('ce');
  assert.equal(ce.length, 1);
  assert.match(ce[0].text, /ESKALASI: WO Belum Ditugaskan/);
  assert.match(ce[0].text, /lebih dari 24 jam/);
  assert.equal(sentTo('gm').length, 0, 'GM not messaged');
  const w = wos.getFull(wo1.id);
  assert.ok(w.unassigned_ce_escalated_at, 'app recorded the escalation');
  assert.ok(w.history.some((h) => h.action === 'ESCALATED_CE'));
  assert.equal(w.status, 'PENDING_ASSIGNMENT', 'module did not change the status');
  await run();
  assert.equal(sentTo('ce').length, 1, 'no duplicate');
});

test('4. assignment -> assigned staff, with start, deadline and instructions', async () => {
  const start = new Date(clock + 30 * 60000).toISOString();
  wos.assign(U.spv, wo1.id, [U.tech1.id, U.tech2.id], 30, 'Bawa tangga 3 meter', start);
  await run();
  for (const u of ['tech1', 'tech2']) {
    const m = texts(sentTo(u)).find((t) => t.includes('Penugasan Work Order'));
    assert.ok(m, `${u} notified`);
    assert.match(m, new RegExp(`No. WO: ${wo1.wo_number}`));
    assert.match(m, /Pekerjaan: AC bocor/);
    assert.match(m, /Lokasi: Kamar 512/);
    assert.match(m, /Ditugaskan oleh: spv \(Eng SPV\)/);
    assert.match(m, new RegExp(`Estimasi mulai: ${esc(wib(start))}`));
    assert.match(m, new RegExp(`Estimasi selesai: ${esc(wib(new Date(Date.parse(start) + 30 * 3600000).toISOString()))}`));
    assert.match(m, /Instruksi tambahan: Bawa tangga 3 meter/);
  }
  const w = wos.getById(wo1.id);
  assert.equal(w.deadline_version, 1);
  assert.equal(w.original_due_at, w.due_at);
  const j = jobs(wo1.id);
  assert.equal(j.find((x) => x.job_type === 'UNASSIGNED_GM').status, 'CANCELLED', 'GM escalation stopped');
  assert.deepEqual(j.filter((x) => x.job_type === 'REMINDER' && x.status === 'SCHEDULED').map((x) => x.offset_minutes), [1440, 60]);
  assert.equal(j.filter((x) => x.job_type === 'OVERDUE' && x.status === 'SCHEDULED').length, 1);
});

test('5b. stops when assigned before 24h', async () => {
  const w = newWo('fo_staff', 'Lampu koridor');
  wos.approve(U.fo_hod, w.id);
  advance(60);
  wos.assign(U.ace, w.id, [U.tech2.id], 2);
  const unassignedMsgs = () => texts(sentTo('ce')).filter((t) => t.includes('Belum Ditugaskan') && t.includes(w.wo_number));
  advance(24 * 60);
  await run();
  assert.equal(unassignedMsgs().length, 0);
  assert.equal(jobs(w.id).find((j) => j.job_type === 'UNASSIGNED_CE').status, 'CANCELLED');
  wos.complete(U.ace, w.id, 'ok', [{ filename: 'x.jpg' }]);
});

test('6. reminders 24h and 1h before -> technicians + responsible SPV, once each', async () => {
  const due = Date.parse(wos.getById(wo1.id).due_at);
  setClock(due - 24 * 3600000 + 60000);
  await run();
  const r24 = (u) => texts(sentTo(u)).filter((t) => t.includes('Tenggat WO 24 jam Lagi'));
  for (const u of ['tech1', 'tech2', 'spv']) assert.equal(r24(u).length, 1, `${u} got the 24h reminder`);
  assert.equal(r24('ace').length, 0, 'only the responsible SPV/ACE (who assigned)');
  assert.equal(r24('fo_staff').length, 0);
  await run();
  assert.equal(r24('tech1').length, 1, 'not sent twice');

  setClock(due - 3600000 + 60000);
  await run();
  const r1 = texts(sentTo('tech1')).filter((t) => t.includes('Tenggat WO 1 jam Lagi'));
  assert.equal(r1.length, 1);
  assert.match(r1[0], new RegExp(`Tenggat: ${esc(wib(new Date(due).toISOString()))}`));
});

test('8. timeline change -> staff, submitter, HOD; old jobs replaced', async () => {
  const before = wos.getById(wo1.id);
  const newDue = new Date(Date.parse(before.due_at) + 48 * 3600000).toISOString();
  const n = waha.sent.length;
  wos.updateTimeline(U.spv, wo1.id, newDue, 'Menunggu spare part kompresor');
  await run();
  const got = sentSince(n);
  const to = (u) => got.filter((m) => m.chatId === `${intl(u)}@c.us`);
  for (const u of ['tech1', 'tech2', 'fo_staff', 'fo_hod']) {
    assert.equal(to(u).length, 1, `${u} informed`);
    assert.match(to(u)[0].text, /Perubahan Timeline WO/);
    assert.match(to(u)[0].text, new RegExp(`Tenggat lama: ${esc(wib(before.due_at))}`));
    assert.match(to(u)[0].text, new RegExp(`Tenggat baru: ${esc(wib(newDue))}`));
    assert.match(to(u)[0].text, /Alasan: Menunggu spare part kompresor/);
  }
  assert.equal(to('spv').length, 0, 'actor excluded');
  const w = wos.getById(wo1.id);
  assert.equal(w.deadline_version, 2);
  assert.equal(w.timeline_change_count, 1);
  const j = jobs(wo1.id);
  assert.equal(j.find((x) => x.job_type === 'OVERDUE' && x.deadline_version === 1).status, 'CANCELLED');
  const v2 = j.filter((x) => x.deadline_version === 2 && x.status === 'SCHEDULED');
  assert.deepEqual(v2.map((x) => x.job_type).sort(), ['OVERDUE', 'REMINDER', 'REMINDER']);
});

test('7. overdue -> CE only, once per deadline version, with history', async () => {
  const cur = wos.getById(wo1.id);
  setClock(Date.parse(cur.due_at) + 60000);
  await run();
  const overdueMsgs = () => texts(sentTo('ce')).filter((t) => t.includes('Melewati Tenggat') && t.includes(wo1.wo_number));
  const h = overdueMsgs();
  assert.equal(h.length, 1);
  assert.match(h[0], new RegExp(`Tenggat awal: ${esc(wib(cur.original_due_at))}`));
  assert.match(h[0], new RegExp(`Tenggat saat ini: ${esc(wib(cur.due_at))}`));
  assert.match(h[0], /Status: On Progress/);
  assert.match(h[0], /Jumlah perubahan timeline: 1/);
  assert.match(h[0], /Perpanjangan CE: 0\/2/);
  assert.equal(texts(sentTo('gm')).filter((t) => t.includes('Tenggat')).length, 0);
  assert.ok(wos.getById(wo1.id).overdue_escalated_at);
  await run();
  assert.equal(overdueMsgs().length, 1, 'no duplicate');

  // CE extends; missing the new deadline is a new deadline version -> a new escalation.
  wos.updateTimeline(U.ce, wo1.id, new Date(clock + 3 * 3600000).toISOString(), 'Kompresor datang besok pagi');
  setClock(clock + 3 * 3600000 + 60000);
  await run();
  assert.equal(overdueMsgs().length, 2);
});

test('9. status update -> submitter, HOD, responsible SPV; only real changes', async () => {
  const n = waha.sent.length;
  wos.complete(U.tech1, wo1.id, 'Kompresor diganti, sudah dites 1 jam', [{ filename: 'after.jpg' }]);
  await run();
  const got = sentSince(n);
  const to = (u) => got.filter((m) => m.chatId === `${intl(u)}@c.us`);
  for (const u of ['fo_staff', 'fo_hod', 'spv']) {
    assert.equal(to(u).length, 1, `${u} informed`);
    assert.match(to(u)[0].text, /Status WO Diperbarui/);
    assert.match(to(u)[0].text, /Status: On Progress → Menunggu Validasi/);
    assert.match(to(u)[0].text, /Catatan: Kompresor diganti/);
  }
  assert.equal(to('tech1').length, 0, 'actor excluded');
  assert.equal(jobs(wo1.id).filter((j) => j.status === 'SCHEDULED').length, 0, 'deadline jobs cancelled while waiting validation');
  assert.equal(notif.emit('WO_STATUS_CHANGED', { woId: wo1.id, actorId: U.spv.id, oldStatus: 'IN_PROGRESS', newStatus: 'IN_PROGRESS' }), null,
    'no message when the status did not change');
});

test('10. completed after validation -> submitter + HOD', async () => {
  const n = waha.sent.length;
  wos.validate(U.spv, wo1.id, true, 'Sudah dicek');
  await run();
  const got = sentSince(n);
  assert.deepEqual(got.map((m) => m.chatId).sort(), [`${intl('fo_staff')}@c.us`, `${intl('fo_hod')}@c.us`].sort());
  assert.match(got[0].text, /WO Selesai/);
  assert.match(got[0].text, /Dikerjakan oleh: tech1, tech2/);
  assert.match(got[0].text, /Divalidasi oleh: spv \(Eng SPV\)/);
  assert.equal(wos.getById(wo1.id).status, 'COMPLETED');
});

test('11. duplicate prevention: same event again, and two users sharing one number', async () => {
  const n = waha.sent.length;
  const r = notif.emit('WO_COMPLETED', { woId: wo1.id, actorId: U.spv.id });
  assert.equal(r.queued, 0);
  assert.equal(r.duplicate, 2);
  await run();
  assert.equal(waha.sent.length, n);

  conn.prepare('UPDATE users SET phone=? WHERE id=?').run('+62 812-0000-0003', U.ace.id); // same number as SPV
  const w = newWo();
  wos.approve(U.fo_hod, w.id);
  await run();
  assert.equal(sentSince(n).filter((m) => m.chatId === `${intl('spv')}@c.us`).length, 1, 'one message per phone per event');
  conn.prepare('UPDATE users SET phone=? WHERE id=?').run(PHONES.ace, U.ace.id);
});

test('12. failed delivery: retry with backoff, permanent errors, timeout, manual retry', async () => {
  // Server error twice, then success.
  waha.failNext = 2;
  const w = newWo('hk_staff', 'Wastafel mampet');
  await run();
  let [row] = logs('wo_id=? AND recipient_user_id=?', w.id, U.hk_hod.id);
  assert.equal(row.status, 'PENDING');
  assert.equal(row.attempt_count, 1);
  assert.match(row.error_message, /SERVER: WAHA 500/);
  assert.equal(row.next_attempt_at, new Date(clock + 60000).toISOString(), 'first backoff 1 minute');
  await run();
  assert.equal(logs('notification_id=?', row.notification_id)[0].attempt_count, 1, 'waits for the backoff');
  advance(1);
  await run();
  [row] = logs('notification_id=?', row.notification_id);
  assert.equal(row.attempt_count, 2);
  assert.equal(row.next_attempt_at, new Date(clock + 5 * 60000).toISOString(), 'second backoff 5 minutes');
  advance(5);
  await run();
  [row] = logs('notification_id=?', row.notification_id);
  assert.equal(row.status, 'SENT');
  assert.equal(row.attempt_count, 3);

  // Permanent error (HTTP 400): fails at once, no retry.
  waha.failNext = 1; waha.failStatus = 400;
  const w2 = newWo('hk_staff', 'Pintu macet');
  await run();
  [row] = logs('wo_id=? AND recipient_user_id=?', w2.id, U.hk_hod.id);
  assert.equal(row.status, 'FAILED');
  assert.equal(row.attempt_count, 1);
  waha.failStatus = 500;

  // Manual retry from the admin.
  assert.equal(notif.retry(row.notification_id), true);
  await run();
  assert.equal(logs('notification_id=?', row.notification_id)[0].status, 'SENT');

  // Timeout: delivery is uncertain, so it is not resent automatically.
  waha.hangNext = 1;
  const w3 = newWo('hk_staff', 'Exhaust bising');
  await run();
  [row] = logs('wo_id=? AND recipient_user_id=?', w3.id, U.hk_hod.id);
  assert.equal(row.status, 'FAILED');
  assert.match(row.error_message, /TIMEOUT.*cek manual/);
});

test('13. cancelled WO: pending jobs and queued messages are cancelled', async () => {
  const w = newWo('hk_staff', 'Karpet sobek');
  wos.approve(U.hk_hod, w.id);
  // Queue the approval messages but do not send yet.
  const pending = logs('wo_id=? AND status=?', w.id, 'PENDING');
  assert.ok(pending.length >= 2);
  const n = waha.sent.length;
  wos.cancel(U.hk_staff, w.id, 'Salah lokasi');
  assert.equal(jobs(w.id).find((j) => j.job_type === 'UNASSIGNED_CE').status, 'CANCELLED');
  for (const p of pending) assert.equal(logs('notification_id=?', p.notification_id)[0].status, 'CANCELLED');
  await run();
  const got = sentSince(n);
  assert.ok(got.every((m) => /Status WO Diperbarui/.test(m.text)), 'only the cancellation notice is sent');
  assert.ok(got.some((m) => m.chatId === `${intl('hk_hod')}@c.us` && /Dibatalkan/.test(m.text)));
  advance(25 * 60);
  await run();
  assert.equal(sentSince(n).filter((m) => /ESKALASI/.test(m.text) && m.text.includes(w.wo_number)).length, 0);
});

test('13b. a reminder held by quiet hours is dropped when the job is completed', async () => {
  notif.updateSettings({ quiet_hours: { enabled: true, start: '22:00', end: '06:00', types: ['DEADLINE_REMINDER'] } });
  setClock(Date.parse('2026-12-20T13:00:00Z')); // 20:00 WIB
  const w = newWo('fo_staff', 'TV mati');
  wos.approve(U.fo_hod, w.id);
  wos.assign(U.spv, w.id, [U.tech1.id], 27); // due 21 Dec 23:00 WIB -> 24h reminder at 20 Dec 23:00 WIB (quiet)
  await run();
  setClock(Date.parse('2026-12-20T16:01:00Z')); // 23:01 WIB
  await run();
  const [held] = logs('wo_id=? AND notification_type=?', w.id, 'DEADLINE_REMINDER');
  assert.equal(held.status, 'PENDING');
  assert.equal(held.next_attempt_at, '2026-12-20T23:00:00.000Z', 'held until 06:00 WIB');
  assert.match(held.error_message, /jam tenang/);
  wos.complete(U.spv, w.id, 'Selesai malam ini', [{ filename: 'tv.jpg' }]);
  assert.equal(logs('notification_id=?', held.notification_id)[0].status, 'CANCELLED');
  setClock(Date.parse('2026-12-20T23:05:00Z'));
  await run();
  assert.equal(logs('notification_id=?', held.notification_id)[0].status, 'CANCELLED', 'never sent');
  notif.updateSettings({ quiet_hours: { enabled: false } });
});

test('14. WAHA session disconnected: queue pauses, admin alerted, resumes', async () => {
  waha.sessionStatus = 'SCAN_QR_CODE';
  advance(1); // past the session-status cache
  const n = waha.sent.length;
  const w = newWo('fo_staff', 'Shower dingin');
  const r = await run();
  assert.equal(r.sent.paused, true);
  assert.equal(waha.sent.length, n);
  const [row] = logs('wo_id=?', w.id);
  assert.equal(row.status, 'PENDING');
  assert.equal(row.attempt_count, 0, 'a session outage does not use up attempts');
  assert.ok(inApp('admin').some((m) => /tidak aktif: status SCAN_QR_CODE/.test(m)), 'admin alerted in-app');
  const alerts = inApp('admin').length;
  advance(1);
  await run();
  assert.equal(inApp('admin').length, alerts, 'alerted once per state change');

  waha.sessionStatus = 'WORKING';
  advance(1);
  await run();
  assert.equal(logs('notification_id=?', row.notification_id)[0].status, 'SENT');
  assert.ok(inApp('admin').some((m) => /terhubung kembali/.test(m)));
});

test('F. GM escalation is off by default and can be switched on', async () => {
  const w = newWo('fo_staff', 'Genset');
  wos.approve(U.fo_hod, w.id);
  advance(24 * 60 + 1);
  await run(); // -> CE
  advance(24 * 60 + 1);
  await run(); // -> GM (in the app)
  assert.ok(wos.getById(w.id).unassigned_gm_escalated_at, 'escalated in the app');
  assert.equal(texts(sentTo('gm')).filter((t) => t.includes('Genset')).length, 0, 'no WhatsApp to GM by default');

  notif.updateSettings({ gm_escalation_enabled: true });
  const w2 = newWo('fo_staff', 'Lift');
  wos.approve(U.fo_hod, w2.id);
  advance(24 * 60 + 1);
  await run();
  advance(24 * 60 + 1);
  await run();
  const gm = texts(sentTo('gm')).filter((t) => t.includes('Lift'));
  assert.equal(gm.length, 1);
  assert.match(gm[0], /ESKALASI GM: WO Belum Ditugaskan/);
  notif.updateSettings({ gm_escalation_enabled: false });
});

test('settings: per-type switch and validation', async () => {
  notif.updateSettings({ types: { WO_SUBMITTED: false } });
  const n = waha.sent.length;
  const w = newWo('fo_staff', 'Kunci kamar');
  await run();
  assert.equal(waha.sent.length, n);
  assert.equal(logs('wo_id=?', w.id).length, 0);
  notif.updateSettings({ types: { WO_SUBMITTED: true } });
  assert.throws(() => notif.updateSettings({ quiet_hours: { start: '25:00' } }), /HH:MM/);
  assert.throws(() => notif.updateSettings({ reminder_offsets_minutes: [0] }), /Pengingat/);
});

test('phone validation via WAHA check-exists', async () => {
  assert.deepEqual(await notif.validatePhone(''), { valid: false, phone: null, reason: 'Nomor belum diisi' });
  assert.equal((await notif.validatePhone('021 555 1234')).valid, false);
  const ok = await notif.validatePhone('0812-0000-0001');
  assert.equal(ok.valid, true);
  assert.equal(ok.chatId, '6281200000001@c.us');
  const no = await notif.validatePhone('089999999999');
  assert.equal(no.valid, false);
  assert.match(no.reason, /tidak terdaftar/);
});

test('webhook: HMAC required; message.ack marks delivered and read', async () => {
  const { createApp } = require('../src/app');
  const app = createApp();
  const srv = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const url = `http://127.0.0.1:${srv.address().port}`;
  try {
    const row = conn.prepare(`SELECT * FROM notification_log WHERE status='SENT' ORDER BY notification_id DESC LIMIT 1`).get();
    const post = (body, sig) => fetch(`${url}/webhooks/waha`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Webhook-Hmac': sig, 'X-Webhook-Hmac-Algorithm': 'sha512' }, body,
    });
    const sign = (b) => crypto.createHmac('sha512', HMAC_KEY).update(b).digest('hex');
    const ack = (n, name) => JSON.stringify({
      id: 'evt_1', timestamp: Date.now(), session: 'default', engine: 'WEBJS', event: 'message.ack',
      payload: { id: row.waha_message_id, from: '6281100000000@c.us', to: `${row.recipient_phone}@c.us`, fromMe: true, ack: n, ackName: name },
    });

    let b = ack(2, 'DEVICE');
    assert.equal((await post(b, 'deadbeef')).status, 401, 'bad signature rejected');
    assert.equal(logs('notification_id=?', row.notification_id)[0].status, 'SENT');
    assert.equal((await post(b, sign(b))).status, 200);
    let r = logs('notification_id=?', row.notification_id)[0];
    assert.equal(r.status, 'DELIVERED');
    assert.ok(r.delivered_at);
    b = ack(3, 'READ');
    await post(b, sign(b));
    r = logs('notification_id=?', row.notification_id)[0];
    assert.ok(r.read_at);

    // GOWS: the receipt names the recipient by LID, not by the phone JID sendText returned
    const row2 = conn.prepare(`SELECT * FROM notification_log WHERE status='SENT' AND notification_id<>? ORDER BY notification_id DESC LIMIT 1`).get(row.notification_id);
    assert.ok(row2, 'a second sent message exists');
    const keyId = row2.waha_message_id.split('_')[2];
    const lidAck = JSON.stringify({
      id: 'evt_2', timestamp: Date.now(), session: 'default', engine: 'GOWS', event: 'message.ack',
      payload: { id: `true_40630424236073@lid_${keyId}`, from: '40630424236073@lid', fromMe: true, ack: 2, ackName: 'DEVICE' },
    });
    const other = JSON.stringify({
      id: 'evt_3', timestamp: Date.now(), session: 'default', engine: 'GOWS', event: 'message.ack',
      payload: { id: `false_40630424236073@lid_${keyId}`, fromMe: false, ack: 2, ackName: 'DEVICE' },
    });
    assert.equal((await (await post(other, sign(other))).json()).handled, false, 'incoming message ack ignored');
    assert.equal((await (await post(lidAck, sign(lidAck))).json()).handled, true);
    assert.equal(logs('notification_id=?', row2.notification_id)[0].status, 'DELIVERED', 'LID ack matched by message key');

    const api = await fetch(`${url}/api/notifications/status`);
    assert.equal(api.status, 401, 'admin API needs login');
  } finally {
    srv.close();
  }
});

test('the module never changes work-order status on its own', () => {
  const statuses = conn.prepare(
    `SELECT h.action FROM wo_history h WHERE h.user_id IS NULL`
  ).all().map((r) => r.action);
  assert.ok(statuses.every((a) => /^(ESCALATED_|OVERDUE_)/.test(a)), 'system entries are escalations only');
});
