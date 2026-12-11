'use strict';
/** Time helpers in the hotel's timezone (Asia/Jakarta, WIB, UTC+7, no DST). */
const ctx = require('./context');

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
const ZONE_LABEL = { 'Asia/Jakarta': 'WIB', 'Asia/Makassar': 'WITA', 'Asia/Jayapura': 'WIT' };

function parts(iso) {
  const d = new Date(iso);
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: ctx.tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).formatToParts(d).map((x) => [x.type, x.value]));
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour, min: +p.minute };
}

/** "11 Des 2026 14.30 WIB"; date only ("YYYY-MM-DD") -> "11 Des 2026". */
function fmt(iso) {
  if (!iso) return '-';
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) {
    const [y, m, d] = iso.split('-').map(Number);
    return `${d} ${MONTHS[m - 1]} ${y}`;
  }
  if (isNaN(new Date(iso))) return '-';
  const p = parts(iso);
  const hh = String(p.h).padStart(2, '0');
  const mm = String(p.min).padStart(2, '0');
  return `${p.d} ${MONTHS[p.m - 1]} ${p.y} ${hh}.${mm} ${ZONE_LABEL[ctx.tz] || ctx.tz}`;
}

const toMin = (hhmm) => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };

/** Whether `iso` falls inside the quiet window [start, end) local time; handles windows over midnight. */
function inQuiet(iso, start, end) {
  const p = parts(iso);
  const cur = p.h * 60 + p.min;
  const s = toMin(start); const e = toMin(end);
  if (s === e) return false;
  return s < e ? cur >= s && cur < e : cur >= s || cur < e;
}

/** The next instant (ISO) at which the quiet window ends, from `iso`. */
function quietEnd(iso, end) {
  const p = parts(iso);
  const cur = p.h * 60 + p.min;
  let diff = toMin(end) - cur;
  if (diff <= 0) diff += 1440;
  const t = new Date(iso);
  t.setUTCSeconds(0, 0);
  return new Date(t.getTime() + diff * 60000).toISOString();
}

const addMinutes = (iso, m) => new Date(new Date(iso).getTime() + m * 60000).toISOString();
const addHours = (iso, h) => addMinutes(iso, h * 60);

/** 1440 -> "24 jam", 60 -> "1 jam", 30 -> "30 menit", 2880 -> "2 hari". */
function durationLabel(minutes) {
  if (minutes % 1440 === 0 && minutes > 1440) return `${minutes / 1440} hari`;
  if (minutes % 60 === 0) return `${minutes / 60} jam`;
  if (minutes > 60) return `${Math.floor(minutes / 60)} jam ${minutes % 60} menit`;
  return `${minutes} menit`;
}

module.exports = { fmt, inQuiet, quietEnd, addMinutes, addHours, durationLabel };
