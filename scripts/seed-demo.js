'use strict';
/** Create demo users (password: demo123) for trying out the workflow. */
const bcrypt = require('bcryptjs');
const db = require('../src/db').get();

const dept = (code) => db.prepare('SELECT id FROM departments WHERE code = ?').get(code).id;
const hash = bcrypt.hashSync('demo123', 10);
const users = [
  ['fo.staff', 'Rina (FO Staff)', 'staff', 'FO'],
  ['fo.hod', 'Budi (FO Manager)', 'hod', 'FO'],
  ['hk.staff', 'Sari (HK Attendant)', 'staff', 'HK'],
  ['hk.hod', 'Dewi (Exec. Housekeeper)', 'hod', 'HK'],
  ['eng.spv', 'Agus (Eng. Supervisor)', 'eng_spv', 'ENG'],
  ['eng.ace', 'Hendra (ACE)', 'ace', 'ENG'],
  ['eng.ce', 'Wahyu (Chief Engineer)', 'ce', 'ENG'],
  ['tech.andi', 'Andi (Teknisi)', 'technician', 'ENG'],
  ['tech.joko', 'Joko (Teknisi)', 'technician', 'ENG'],
  ['gm', 'Bapak GM', 'gm', 'EO'],
];
const ins = db.prepare(
  'INSERT OR IGNORE INTO users (username, password_hash, full_name, role, department_id, phone) VALUES (?,?,?,?,?,?)'
);
for (const [u, n, r, d] of users) ins.run(u, hash, n, r, dept(d), null);
console.log('Demo users dibuat (password: demo123):');
for (const [u, n, r] of users) console.log(`  ${u.padEnd(10)} ${r.padEnd(10)} ${n}`);
