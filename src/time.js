'use strict';
const config = require('./config');

const nowIso = () => new Date().toISOString();

function fmt(iso, withTime = true) {
  if (!iso) return '-';
  const d = new Date(iso.length === 10 ? iso + 'T00:00:00+07:00' : iso);
  if (isNaN(d)) return '-';
  const opts = { timeZone: config.tz, day: '2-digit', month: 'short', year: 'numeric' };
  if (withTime && iso.length !== 10) Object.assign(opts, { hour: '2-digit', minute: '2-digit', hour12: false });
  return new Intl.DateTimeFormat('id-ID', opts).format(d);
}

/** ISO -> value for <input type="datetime-local"> in display timezone. */
function toLocalInput(iso) {
  if (!iso) return '';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: config.tz, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(new Date(iso));
  const p = Object.fromEntries(parts.map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour === '24' ? '00' : p.hour}:${p.minute}`;
}

/** Offset in minutes of the display timezone at a given instant. */
function tzOffsetMinutes(date) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: config.tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(date);
  const p = Object.fromEntries(parts.map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((asUtc - date.getTime()) / 60000);
}

/** "YYYY-MM-DDTHH:mm" in display timezone -> ISO UTC string (or null if invalid). */
function fromLocalInput(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value || '');
  if (!m) return null;
  const guess = Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5]);
  const off = tzOffsetMinutes(new Date(guess));
  return new Date(guess - off * 60000).toISOString();
}

/** Today's date (YYYY-MM-DD) in display timezone. */
function todayLocal() {
  return toLocalInput(nowIso()).slice(0, 10);
}

function hoursBetween(aIso, bIso) {
  return (new Date(bIso) - new Date(aIso)) / 3600000;
}

function durationLabel(hours) {
  if (hours == null) return '-';
  const h = Math.round(hours * 10) / 10;
  if (h >= 24 && h % 24 === 0) return `${h / 24} hari`;
  if (h >= 24) return `${Math.floor(h / 24)} hari ${Math.round((h % 24) * 10) / 10} jam`;
  return `${h} jam`;
}

module.exports = { nowIso, fmt, toLocalInput, fromLocalInput, todayLocal, hoursBetween, durationLabel };
