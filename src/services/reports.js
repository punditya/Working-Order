'use strict';
/**
 * Work order reports (PDF / Excel). Includes status summary
 * (Pending / On Progress / Selesai), dates, technicians, before & after photos.
 */
const fs = require('fs');
const path = require('path');
const PDFDocument = require('pdfkit');
const ExcelJS = require('exceljs');
const config = require('../config');
const wos = require('./workorders');
const { filePath } = require('./uploads');
const { STATUS_LABEL, STATUS_GROUP, PRIORITY } = require('../constants');
const { fmt, nowIso, durationLabel } = require('../time');

const LOGO = path.join(__dirname, '..', '..', 'public', 'logos', 'alogo.png');
const BRAND = '#7a1f1f';

function build(user, filters) {
  const rows = wos.list(user, { ...filters, limit: 5000 }).map((w) => {
    const full = wos.getFull(w.id);
    return full;
  });
  const summary = { total: rows.length, Pending: 0, 'On Progress': 0, Selesai: 0, 'Ditolak/Batal': 0, overdue: 0, lateDone: 0 };
  for (const r of rows) {
    summary[STATUS_GROUP[r.status]]++;
    if (r.isOverdue) summary.overdue++;
    if (r.status === 'COMPLETED' && r.due_at && r.completed_at > r.due_at) summary.lateDone++;
  }
  return { rows, summary };
}

function targetLabel(r) {
  if (r.status === 'COMPLETED') return fmt(r.completed_at);
  if (r.due_at) return `${fmt(r.due_at)} (estimasi)`;
  return '-';
}

function photoFiles(list, max) {
  return list.map((p) => filePath(p.filename)).filter((p) => p && fs.existsSync(p)).slice(0, max);
}

function filterText(filters, deptName) {
  const parts = [];
  if (deptName) parts.push(`Departemen: ${deptName}`);
  if (filters.q) parts.push(`Cari: ${filters.q}`);
  if (filters.status) parts.push(`Status: ${STATUS_LABEL[filters.status] || { PENDING: 'Pending', OVERDUE: 'Lewat target' }[filters.status] || filters.status}`);
  if (filters.from || filters.to) parts.push(`Periode: ${filters.from ? fmt(filters.from, false) : '…'} s/d ${filters.to ? fmt(filters.to, false) : '…'}`);
  return parts.join('   |   ') || 'Semua data';
}

// ------------------------------------------------------------------- PDF

function pdf(user, filters, deptName, out) {
  const { rows, summary } = build(user, filters);
  const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 30, bufferPages: true });
  doc.pipe(out);
  const W = doc.page.width - 60;

  if (fs.existsSync(LOGO)) { doc.image(LOGO, 30, 26, { height: 40 }); doc.x = 84; doc.y = 28; }
  doc.fontSize(16).font('Helvetica-Bold').fillColor(BRAND).text(`Laporan Work Order — ${deptName || 'Semua Departemen'}`);
  doc.fontSize(9).font('Helvetica').fillColor('#555')
    .text(`${config.appName}  •  Dicetak ${fmt(nowIso())} oleh ${user.full_name}`)
    .text(filterText(filters, deptName));
  doc.x = 30;
  doc.y = Math.max(doc.y, 72);
  doc.moveDown(0.6).fillColor('#000');

  // Summary boxes
  const boxes = [
    ['Total', summary.total, BRAND], ['Pending', summary.Pending, '#b45309'],
    ['On Progress', summary['On Progress'], '#1d4ed8'], ['Selesai', summary.Selesai, '#15803d'],
    ['Lewat Target', summary.overdue, '#b91c1c'], ['Ditolak/Batal', summary['Ditolak/Batal'], '#6b7280'],
  ];
  const bw = W / boxes.length - 6;
  const by = doc.y;
  boxes.forEach(([label, val, color], i) => {
    const x = 30 + i * (bw + 6);
    doc.roundedRect(x, by, bw, 42, 4).fill(color);
    doc.fillColor('#fff').fontSize(18).font('Helvetica-Bold').text(String(val), x, by + 5, { width: bw, align: 'center' });
    doc.fontSize(8).font('Helvetica').text(label, x, by + 27, { width: bw, align: 'center' });
  });
  doc.fillColor('#000');
  doc.y = by + 54;

  // Overview table
  const cols = [
    ['No. WO', 70], ['Dept', 55], ['Pekerjaan / Lokasi', 165], ['Status', 75], ['Dibuat', 70],
    ['Dibutuhkan', 55], ['Selesai / Estimasi', 95], ['Teknisi', 110], ['Ext. CE', 45],
  ];
  const scale = W / cols.reduce((a, c) => a + c[1], 0);
  cols.forEach((c) => { c[1] *= scale; });
  const header = () => {
    const y = doc.y;
    doc.rect(30, y, W, 16).fill('#f3dddd').fillColor('#3a0f10').font('Helvetica-Bold').fontSize(8);
    let x = 30;
    for (const [h, w] of cols) { doc.text(h, x + 3, y + 4, { width: w - 6 }); x += w; }
    doc.y = y + 16;
    doc.font('Helvetica');
  };
  header();
  for (const r of rows) {
    const cells = [
      r.wo_number, r.department_code, `${r.title}\n${r.location}`,
      STATUS_LABEL[r.status] + (r.isOverdue ? ' (LEWAT TARGET)' : ''), fmt(r.created_at), fmt(r.required_by, false),
      targetLabel(r), r.assignees.map((a) => a.full_name).join(', ') || '-', String(r.ce_extension_count || 0),
    ];
    doc.fontSize(7.5);
    const h = Math.max(...cells.map((c, i) => doc.heightOfString(c, { width: cols[i][1] - 6 }))) + 6;
    if (doc.y + h > doc.page.height - 40) { doc.addPage(); header(); doc.fontSize(7.5); }
    const y = doc.y;
    let x = 30;
    cells.forEach((c, i) => {
      doc.fillColor(i === 3 && r.isOverdue ? '#b91c1c' : '#000').text(c, x + 3, y + 3, { width: cols[i][1] - 6 });
      x += cols[i][1];
    });
    doc.moveTo(30, y + h).lineTo(30 + W, y + h).strokeColor('#cbd5e1').lineWidth(0.5).stroke();
    doc.fillColor('#000');
    doc.y = y + h;
  }
  if (!rows.length) doc.fontSize(10).text('Tidak ada data.', { align: 'center' });

  // Detail pages with photos
  for (const r of rows) {
    doc.addPage();
    doc.fontSize(13).font('Helvetica-Bold').fillColor(BRAND).text(`${r.wo_number} — ${r.title}`).fillColor('#000');
    doc.fontSize(9).font('Helvetica').fillColor(r.isOverdue ? '#b91c1c' : '#000')
      .text(`Status: ${STATUS_LABEL[r.status]}${r.isOverdue ? ' (LEWAT TARGET)' : ''}`).fillColor('#000');
    const info = [
      ['Departemen', r.department_name], ['Pengaju', r.requester_name], ['Lokasi', r.location],
      ['Prioritas', PRIORITY[r.priority]], ['Dibuat', fmt(r.created_at)], ['Dibutuhkan selesai', fmt(r.required_by, false)],
      ['Approval HOD', r.hod_action_at ? `${r.hod_name || '-'} (${fmt(r.hod_action_at)})` : '-'],
      ['Di-assign', r.assigned_at ? `${r.assigned_by_name || '-'} (${fmt(r.assigned_at)})` : '-'],
      ['Teknisi', r.assignees.map((a) => a.full_name).join(', ') || '-'],
      ['Estimasi awal', durationLabel(r.estimate_hours)], ['Target / Estimasi selesai', fmt(r.due_at)],
      ['Perpanjangan CE', `${r.ce_extension_count}/${config.escalation.maxCeExtensions}`],
      ['Selesai', r.completed_at ? `${fmt(r.completed_at)} oleh ${r.completed_by_name || '-'}` : '-'],
    ];
    const top = doc.y + 4;
    info.forEach(([k, v], i) => {
      const col = i % 2, row = Math.floor(i / 2);
      const x = 30 + col * (W / 2);
      doc.font('Helvetica-Bold').text(`${k}:`, x, top + row * 13, { continued: true }).font('Helvetica').text(` ${v}`, { width: W / 2 - 10 });
    });
    doc.y = top + Math.ceil(info.length / 2) * 13 + 4;
    doc.x = 30;
    doc.font('Helvetica-Bold').text('Deskripsi:').font('Helvetica').text(r.description, { width: W });
    if (r.completion_note) doc.font('Helvetica-Bold').text('Catatan penyelesaian:').font('Helvetica').text(r.completion_note, { width: W });
    const tl = r.history.filter((h) => h.new_due_at);
    if (tl.length) {
      doc.font('Helvetica-Bold').text('Riwayat timeline:').font('Helvetica');
      for (const h of tl) doc.text(`• ${fmt(h.created_at)} — ${h.user_name || 'Sistem'}: ${h.old_due_at ? fmt(h.old_due_at) + ' -> ' : ''}${fmt(h.new_due_at)}. ${h.detail || ''}`, { width: W });
    }
    doc.moveDown(0.5);

    // Before (left) and after (right) photos side by side, up to 2 each.
    const imgH = 140, half = W / 2, imgW = half / 2 - 8;
    if (doc.y + imgH + 24 > doc.page.height - 30) doc.addPage();
    const titleY = doc.y;
    const y = titleY + 14;
    [['Foto Sebelum', photoFiles(r.photosBefore, 2), 30], ['Foto Sesudah', photoFiles(r.photosAfter, 2), 30 + half]].forEach(([title, files, x0]) => {
      doc.font('Helvetica-Bold').fontSize(10).fillColor('#000').text(title, x0, titleY);
      if (!files.length) {
        doc.font('Helvetica').fontSize(9).fillColor('#777').text('(tidak ada foto)', x0, y + 4).fillColor('#000');
        return;
      }
      files.forEach((f, i) => {
        const x = x0 + i * (imgW + 8);
        try { doc.image(f, x, y, { fit: [imgW, imgH], align: 'center', valign: 'center' }); } catch { /* skip broken */ }
        doc.rect(x, y, imgW, imgH).strokeColor('#cbd5e1').stroke();
      });
    });
    doc.x = 30;
    doc.y = y + imgH + 8;
  }

  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const bottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    doc.fontSize(7).fillColor('#777').text(`Halaman ${i + 1} / ${range.count}`, 30, doc.page.height - 20, { width: W, align: 'right' });
    doc.page.margins.bottom = bottom;
  }
  doc.end();
}

// ------------------------------------------------------------------- Excel

async function excel(user, filters, deptName, out) {
  const { rows, summary } = build(user, filters);
  const wb = new ExcelJS.Workbook();
  wb.creator = config.appName;
  wb.created = new Date();

  const s = wb.addWorksheet('Ringkasan');
  s.addRow([`Laporan Work Order — ${deptName || 'Semua Departemen'}`]).font = { bold: true, size: 14, color: { argb: 'FF7A1F1F' } };
  if (fs.existsSync(LOGO)) {
    s.addImage(wb.addImage({ filename: LOGO, extension: 'png' }), { tl: { col: 5.2, row: 0 }, ext: { width: 70, height: 60 }, editAs: 'absolute' });
  }
  s.addRow([`Dicetak ${fmt(nowIso())} oleh ${user.full_name}`]);
  s.addRow([filterText(filters, deptName)]);
  s.addRow([]);
  s.addRow(['Status', 'Jumlah']).font = { bold: true };
  for (const k of ['Pending', 'On Progress', 'Selesai', 'Ditolak/Batal']) s.addRow([k, summary[k]]);
  s.addRow(['Lewat target (on progress)', summary.overdue]);
  s.addRow(['Selesai terlambat', summary.lateDone]);
  s.addRow(['Total', summary.total]).font = { bold: true };
  s.getColumn(1).width = 34; s.getColumn(2).width = 12;

  // Per-department breakdown
  const byDept = {};
  for (const r of rows) {
    const d = (byDept[r.department_name] ||= { Pending: 0, 'On Progress': 0, Selesai: 0, 'Ditolak/Batal': 0, total: 0 });
    d[STATUS_GROUP[r.status]]++; d.total++;
  }
  s.addRow([]);
  s.addRow(['Departemen', 'Pending', 'On Progress', 'Selesai', 'Ditolak/Batal', 'Total']).font = { bold: true };
  for (const [name, d] of Object.entries(byDept)) s.addRow([name, d.Pending, d['On Progress'], d.Selesai, d['Ditolak/Batal'], d.total]);
  [3, 4, 5, 6].forEach((c) => { s.getColumn(c).width = 13; });

  const ws = wb.addWorksheet('Work Orders', { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.columns = [
    { header: 'No. WO', key: 'no', width: 17 },
    { header: 'Departemen', key: 'dept', width: 20 },
    { header: 'Judul', key: 'title', width: 30 },
    { header: 'Lokasi', key: 'loc', width: 20 },
    { header: 'Deskripsi', key: 'desc', width: 40 },
    { header: 'Prioritas', key: 'prio', width: 10 },
    { header: 'Status', key: 'status', width: 24 },
    { header: 'Kelompok', key: 'group', width: 12 },
    { header: 'Pengaju', key: 'req', width: 20 },
    { header: 'Tgl Dibuat', key: 'created', width: 19 },
    { header: 'Dibutuhkan Selesai', key: 'reqby', width: 14 },
    { header: 'Approval HOD', key: 'hod', width: 28 },
    { header: 'Tgl Assign', key: 'assigned', width: 19 },
    { header: 'Teknisi', key: 'tech', width: 28 },
    { header: 'Estimasi Awal', key: 'est', width: 13 },
    { header: 'Target / Estimasi Selesai', key: 'due', width: 19 },
    { header: 'Perpanjangan CE', key: 'ext', width: 10 },
    { header: 'Tgl Selesai', key: 'done', width: 19 },
    { header: 'Ketepatan', key: 'ontime', width: 14 },
    { header: 'Catatan Penyelesaian', key: 'note', width: 30 },
    { header: 'Foto Sebelum', key: 'imgB', width: 22 },
    { header: 'Foto Sesudah', key: 'imgA', width: 22 },
    { header: 'Link', key: 'link', width: 30 },
  ];
  ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF7A1F1F' } };
  ws.getRow(1).alignment = { vertical: 'middle', wrapText: true };
  const imgBCol = 20, imgACol = 21; // zero-based column index for images

  rows.forEach((r, idx) => {
    let ontime = '-';
    if (r.status === 'COMPLETED' && r.due_at) ontime = r.completed_at <= r.due_at ? 'Tepat waktu' : 'Terlambat';
    else if (r.isOverdue) ontime = 'Lewat target';
    const row = ws.addRow({
      no: r.wo_number, dept: r.department_name, title: r.title, loc: r.location, desc: r.description,
      prio: PRIORITY[r.priority], status: STATUS_LABEL[r.status], group: STATUS_GROUP[r.status],
      req: r.requester_name, created: fmt(r.created_at), reqby: fmt(r.required_by, false),
      hod: r.hod_action_at ? `${r.hod_name || '-'} (${fmt(r.hod_action_at)})` : '-',
      assigned: fmt(r.assigned_at), tech: r.assignees.map((a) => a.full_name).join(', ') || '-',
      est: durationLabel(r.estimate_hours), due: fmt(r.due_at), ext: r.ce_extension_count || 0,
      done: fmt(r.completed_at), ontime, note: r.completion_note || '',
      link: { text: `${config.baseUrl}/wo/${r.id}`, hyperlink: `${config.baseUrl}/wo/${r.id}` },
    });
    row.alignment = { vertical: 'top', wrapText: true };
    const before = photoFiles(r.photosBefore, 1);
    const after = photoFiles(r.photosAfter, 1);
    if (before.length || after.length) row.height = 90;
    const rowIdx = idx + 1; // zero-based row index of this data row
    [[before, imgBCol], [after, imgACol]].forEach(([files, col]) => {
      if (!files.length) return;
      const id = wb.addImage({ filename: files[0], extension: 'jpeg' });
      ws.addImage(id, { tl: { col: col + 0.05, row: rowIdx + 0.05 }, ext: { width: 150, height: 112 }, editAs: 'oneCell' });
    });
    if (r.isOverdue) row.getCell('status').font = { color: { argb: 'FFB91C1C' }, bold: true };
  });
  ws.autoFilter = { from: 'A1', to: 'W1' };

  // Timeline history sheet
  const h = wb.addWorksheet('Riwayat');
  h.columns = [
    { header: 'No. WO', key: 'no', width: 17 }, { header: 'Waktu', key: 't', width: 19 },
    { header: 'Oleh', key: 'by', width: 22 }, { header: 'Aksi', key: 'a', width: 18 },
    { header: 'Detail', key: 'd', width: 70 }, { header: 'Target Lama', key: 'o', width: 19 },
    { header: 'Target Baru', key: 'n', width: 19 },
  ];
  h.getRow(1).font = { bold: true };
  for (const r of rows) {
    for (const e of r.history) {
      h.addRow({ no: r.wo_number, t: fmt(e.created_at), by: e.user_name || 'Sistem', a: e.action, d: e.detail || '',
        o: e.old_due_at ? fmt(e.old_due_at) : '', n: e.new_due_at ? fmt(e.new_due_at) : '' });
    }
  }
  await wb.xlsx.write(out);
}

module.exports = { build, pdf, excel };
