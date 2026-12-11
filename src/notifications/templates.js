'use strict';
/**
 * NotificationTemplate: WhatsApp message texts in Bahasa Indonesia.
 * Each builder takes a normalized work order (see index.js, adapter.getWo)
 * plus event data and returns plain text using WhatsApp formatting (*bold*, _italic_).
 */
const ctx = require('./context');
const settings = require('./settings');
const { fmt, durationLabel } = require('./clock');

const line = (label, value) => (value === null || value === undefined || value === '' ? null : `${label}: ${value}`);
const names = (users) => (users || []).map((u) => u.full_name).join(', ') || '-';
// Role in brackets, unless the name already carries one, e.g. "Agus (Eng. Supervisor)".
const who = (u) => (u ? `${u.full_name}${u.role_label && !/\(.*\)/.test(u.full_name) ? ` (${u.role_label})` : ''}` : '-');
const clip = (s, n = 500) => { const t = String(s || '').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

function frame(title, wo, lines, closing) {
  const sender = settings.get().sender_name || ctx.appName;
  const out = [`*${title}*`, ''];
  for (const l of lines) if (l) out.push(l);
  if (closing) out.push('', closing);
  if (wo && wo.link) out.push('', `Detail: ${wo.link}`);
  out.push('', `_Pesan otomatis dari ${sender}. Mohon tidak membalas pesan ini._`);
  return out.join('\n');
}

const head = (wo) => [line('No. WO', wo.wo_number), line('Pekerjaan', clip(wo.title, 200)), line('Lokasi', wo.location)];

const T = {
  // A
  WO_SUBMITTED: (wo) => frame('WO Baru Menunggu Persetujuan', wo, [
    ...head(wo),
    line('Departemen', wo.department_name),
    line('Diajukan oleh', who(wo.requester)),
    line('Prioritas', wo.priority_label),
    line('Dibutuhkan selesai', fmt(wo.required_by)),
    line('Deskripsi', clip(wo.description, 300)),
  ], 'Mohon tinjau dan setujui atau tolak melalui aplikasi.'),

  // B
  WO_APPROVED: (wo) => frame('WO Disetujui — Menunggu Penugasan Teknisi', wo, [
    ...head(wo),
    line('Departemen', wo.department_name),
    line('Diajukan oleh', who(wo.requester)),
    line('Disetujui oleh', who(wo.hod)),
    line('Prioritas', wo.priority_label),
    line('Dibutuhkan selesai', fmt(wo.required_by)),
    line('Catatan HOD', wo.hod_note && clip(wo.hod_note, 300)),
  ], 'Mohon segera tugaskan teknisi.'),

  // C
  WO_REJECTED: (wo, d) => frame('WO Ditolak', wo, [
    ...head(wo),
    line('Ditolak oleh', who(d.actor || wo.hod)),
    line('Alasan', clip(d.reason || wo.hod_note, 500)),
  ]),

  // D
  WO_ASSIGNED: (wo, d) => frame('Penugasan Work Order', wo, [
    ...head(wo),
    line('Prioritas', wo.priority_label),
    line('Ditugaskan oleh', who(d.actor || wo.assigned_by)),
    line('Tim', names(wo.assignees)),
    line('Estimasi mulai', fmt(wo.est_start_at || wo.assigned_at)),
    line('Estimasi selesai', fmt(wo.due_at)),
    line('Instruksi tambahan', d.note ? clip(d.note, 500) : '-'),
  ], 'Mohon kerjakan sesuai jadwal dan perbarui progres melalui aplikasi.'),

  // E
  ESCALATION_UNASSIGNED_CE: (wo, d) => frame('ESKALASI: WO Belum Ditugaskan', wo, [
    ...head(wo),
    line('Departemen', wo.department_name),
    line('Prioritas', wo.priority_label),
    line('Disetujui HOD', fmt(wo.hod_action_at)),
    line('Lama menunggu', `lebih dari ${d.hours} jam`),
  ], `Belum ada teknisi yang ditugaskan lebih dari ${d.hours} jam sejak disetujui HOD. Mohon tindak lanjut.`),

  // F
  ESCALATION_UNASSIGNED_GM: (wo, d) => frame('ESKALASI GM: WO Belum Ditugaskan', wo, [
    ...head(wo),
    line('Departemen', wo.department_name),
    line('Prioritas', wo.priority_label),
    line('Disetujui HOD', fmt(wo.hod_action_at)),
    line('Eskalasi ke CE', fmt(wo.unassigned_ce_escalated_at)),
    line('Lama menunggu', `lebih dari ${d.hours} jam`),
  ], 'WO ini masih belum ditugaskan setelah eskalasi ke Chief Engineer.'),

  // G
  DEADLINE_REMINDER: (wo, d) => frame(`Pengingat: Tenggat WO ${durationLabel(d.offset)} Lagi`, wo, [
    ...head(wo),
    line('Tim', names(wo.assignees)),
    line('Status', wo.status_label),
    line('Tenggat', fmt(wo.due_at)),
  ], 'Jika ada kendala, segera koordinasikan dengan Eng SPV / ACE.'),

  // H
  ESCALATION_OVERDUE: (wo, d) => frame('ESKALASI: WO Melewati Tenggat', wo, [
    ...head(wo),
    line('Tim', names(wo.assignees)),
    line('Status', wo.status_label),
    line('Tenggat awal', fmt(wo.original_due_at || wo.due_at)),
    line('Tenggat saat ini', fmt(wo.due_at)),
    line('Jumlah perubahan timeline', String(wo.timeline_change_count || 0)),
    line('Perpanjangan CE', `${wo.ce_extension_count || 0}/${d.maxCeExtensions}`),
  ], d.toGm
    ? `Batas perpanjangan CE (${d.maxCeExtensions}x) sudah habis. WO dieskalasi ke GM.`
    : 'Pekerjaan belum selesai. Mohon tindak lanjut atau perpanjang timeline bila ada kendala.'),

  // I
  WO_TIMELINE_CHANGED: (wo, d) => frame('Perubahan Timeline WO', wo, [
    ...head(wo),
    line('Tenggat lama', fmt(d.old_due_at)),
    line('Tenggat baru', fmt(wo.due_at)),
    line('Diubah oleh', who(d.actor)),
    d.ce_extension ? line('Perpanjangan CE', `${wo.ce_extension_count}/${d.maxCeExtensions}`) : null,
    line('Alasan', clip(d.reason, 500)),
  ]),

  // J
  WO_STATUS_CHANGED: (wo, d) => frame('Status WO Diperbarui', wo, [
    ...head(wo),
    line('Status', `${d.old_status_label} → ${d.new_status_label}`),
    line('Diubah oleh', who(d.actor)),
    line('Catatan', d.note ? clip(d.note, 500) : '-'),
  ]),

  // K
  WO_COMPLETED: (wo, d) => frame('WO Selesai', wo, [
    ...head(wo),
    line('Dikerjakan oleh', names(wo.assignees)),
    line('Selesai dikerjakan', fmt(wo.work_done_at || wo.completed_at)),
    line('Divalidasi oleh', who(d.actor)),
    line('Catatan', wo.completion_note ? clip(wo.completion_note, 500) : null),
  ], 'Terima kasih. Silakan cek hasil pekerjaan dan foto sesudah di aplikasi.'),

  ADMIN_ALERT: (_wo, d) => frame('Peringatan Sistem Notifikasi', null, [clip(d.text, 1000)]),

  TEST: (_wo, d) => frame('Tes Notifikasi WhatsApp', null, [
    `Pesan tes dikirim oleh ${d.actor ? d.actor.full_name : 'admin'}.`,
    'Jika pesan ini diterima, integrasi WhatsApp berfungsi.',
  ]),
};

function render(type, wo, data = {}) {
  const fn = T[type];
  if (!fn) throw new Error(`Template tidak dikenal: ${type}`);
  return fn(wo, data);
}

module.exports = { render, TYPES: Object.keys(T) };
