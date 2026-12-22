'use strict';
/**
 * Defect List: riwayat WO yang sudah dikerjakan, difilter per area (Room / Public Area / Office).
 * Nomor kamar dibaca dari kolom Lokasi (mis. "Kamar 512", "Room 1203A", "Kmr. 305 kamar mandi", "512").
 */
const ExcelJS = require('exceljs');
const config = require('../config');
const { fmt, nowIso } = require('../time');

const ROOM_RE = /\b(?:kamar|kmr|room|rm|unit|villa|suite)\.?\s*(?:no\.?\s*)?#?\s*(\d{3,4}[a-z]?)\b/i;
const BARE_RE = /^\s*#?(\d{3,4}[a-z]?)\b/i;

/** Nomor kamar dari teks lokasi, atau null bila bukan kamar. */
function roomOf(location) {
  const s = String(location || '');
  const m = s.match(ROOM_RE) || s.match(BARE_RE);
  return m ? m[1].toUpperCase() : null;
}

/** Lantai dari nomor kamar: 512 → 5, 1203A → 12. */
function floorOf(room) {
  const n = String(room || '').match(/^(\d+)/);
  return n && n[1].length >= 3 ? String(Number(n[1].slice(0, -2))) : null;
}

/**
 * filters: area (ROOM | PUBLIC_AREA | OFFICE | '' = semua), q, from, to (tanggal pekerjaan selesai), floor (khusus Room).
 * Hasil: { items (terbaru dulu), repeat: lokasi yang lebih dari sekali, floors }
 */
function build(user, filters) {
  const wos = require('./workorders'); // lazy: modul ini juga dipakai migrasi db
  let items = wos.list(user, { done: true, area: filters.area, q: filters.q, from: filters.from, to: filters.to, limit: 5000 })
    .map((w) => ({ ...w, room: roomOf(w.location), done_at: w.work_done_at || w.completed_at }));
  const floors = [...new Set(items.map((w) => floorOf(w.room)).filter(Boolean))].sort((a, b) => a - b);
  if (filters.floor) items = items.filter((w) => floorOf(w.room) === String(filters.floor));
  const map = new Map();
  for (const w of items) {
    const key = w.room ? `#${w.room}` : w.location.trim().toLowerCase();
    if (!map.has(key)) map.set(key, { label: w.room ? `Kamar ${w.room}` : w.location.trim(), q: w.room || w.location.trim(), count: 0 });
    map.get(key).count += 1;
  }
  const repeat = [...map.values()].filter((g) => g.count > 1).sort((a, b) => b.count - a.count).slice(0, 10);
  return { items, repeat, floors };
}

async function xlsx(user, filters, out) {
  const { AREA } = require('../constants');
  const { items } = build(user, filters);
  const wb = new ExcelJS.Workbook();
  wb.creator = config.appName;
  wb.created = new Date();
  const s = wb.addWorksheet('Defect List');
  s.addRow([`Defect List · ${filters.area ? AREA[filters.area] : 'Semua area'}`]).font = { bold: true, size: 14, color: { argb: 'FF7A1F1F' } };
  s.addRow([`Dicetak ${fmt(nowIso())} oleh ${user.full_name}`]);
  s.addRow([]);
  const head = s.addRow(['Selesai', 'Area', 'Lokasi', 'Kamar', 'Lantai', 'No. WO', 'Pekerjaan', 'Departemen', 'Teknisi', 'Catatan penyelesaian', 'Status']);
  head.font = { bold: true };
  const { STATUS_LABEL } = require('../constants');
  for (const w of items) {
    s.addRow([fmt(w.done_at), w.area ? AREA[w.area] : '', w.location, w.room || '', floorOf(w.room) || '', w.wo_number, w.title, w.department_name, w.assignee_names || '', w.completion_note || '', STATUS_LABEL[w.status] || w.status]);
  }
  [18, 12, 24, 9, 8, 16, 36, 18, 24, 40, 18].forEach((wd, i) => { s.getColumn(i + 1).width = wd; });
  s.views = [{ state: 'frozen', ySplit: 4 }];
  await wb.xlsx.write(out);
}

module.exports = { roomOf, floorOf, build, xlsx };
