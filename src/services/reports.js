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
const hotels = require('../hotels');
const { STATUS_LABEL, STATUS_GROUP, PRIORITY, AREA } = require('../constants');
const { fmt, nowIso, durationLabel, toLocalInput } = require('../time');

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
  if (filters.hotel) parts.push(`Hotel: ${hotels.name(filters.hotel)}`);
  if (deptName) parts.push(`Departemen: ${deptName}`);
  if (filters.area) parts.push(`Area: ${AREA[filters.area] || filters.area}`);
  if (filters.q) parts.push(`Cari: ${filters.q}`);
  if (filters.status) parts.push(`Status: ${STATUS_LABEL[filters.status] || { PENDING: 'Pending', OVERDUE: 'Lewat target' }[filters.status] || filters.status}`);
  if (filters.from || filters.to) parts.push(`${filters.done ? 'Selesai' : 'Dibuat'}: ${filters.from ? fmt(filters.from, false) : '…'} s/d ${filters.to ? fmt(filters.to, false) : '…'}`);
  return parts.join('   |   ') || 'Semua data';
}

// ------------------------------------------------------------------- PDF

function pdf(user, filters, deptName, out) {
  const { rows, summary } = build(user, filters);
  const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 30, bufferPages: true });
  doc.pipe(out);
  const W = doc.page.width - 60;

  if (fs.existsSync(LOGO)) { doc.image(LOGO, 30, 26, { height: 40 }); doc.x = 84; doc.y = 28; }
  doc.fontSize(16).font('Helvetica-Bold').fillColor(BRAND).text(`${filters.done ? 'Defect List' : 'Laporan Work Order'} — ${deptName || 'Semua Departemen'}`);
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
      ['Hotel', r.hotel ? hotels.name(r.hotel) : '-'], ['Area', r.area ? AREA[r.area] : '-'],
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

const XL = {
  brand: 'FF7A1F1F', brandSoft: 'FFF7EDED', head: 'FF3A0F10', line: 'FFD9DEE5', zebra: 'FFF8FAFC', muted: 'FF64748B',
  ok: 'FF15803D', okBg: 'FFECFDF3', bad: 'FFB91C1C', badBg: 'FFFEF2F2', warn: 'FFB45309', warnBg: 'FFFFF7ED', run: 'FF1D4ED8', runBg: 'FFEFF6FF',
};
const GROUP_TONE = { Pending: ['warn', 'warnBg'], 'On Progress': ['run', 'runBg'], Selesai: ['ok', 'okBg'], 'Ditolak/Batal': ['muted', 'zebra'] };
const thin = { style: 'thin', color: { argb: XL.line } };
const BOX = { top: thin, left: thin, bottom: thin, right: thin };
const DT = 'dd mmm yyyy hh:mm';
const D = 'dd mmm yyyy';

/** ISO (UTC) → Date dengan jam lokal (Excel tidak punya zona waktu). Tanggal saja "YYYY-MM-DD" tetap tanggalnya. */
function xDate(iso) {
  if (!iso) return null;
  const v = iso.length === 10 ? `${iso}T00:00` : toLocalInput(iso);
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(v);
  return m ? new Date(Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5])) : null;
}

/** Judul laporan di atas sheet: baris 1 judul (blok warna), 2 keterangan cetak, 3 filter. */
function sheetTitle(ws, lastCol, title, sub, filter) {
  const span = (r) => ws.mergeCells(r, 1, r, lastCol);
  ws.getRow(1).height = 30;
  span(1); span(2); span(3);
  const t = ws.getCell(1, 1);
  t.value = title;
  t.font = { bold: true, size: 15, color: { argb: 'FFFFFFFF' } };
  t.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: XL.brand } };
  t.alignment = { vertical: 'middle', indent: 1 };
  ws.getCell(2, 1).value = sub;
  ws.getCell(2, 1).font = { size: 9, color: { argb: XL.muted } };
  ws.getCell(3, 1).value = filter;
  ws.getCell(3, 1).font = { size: 9, italic: true, color: { argb: XL.muted } };
  [2, 3].forEach((r) => { ws.getCell(r, 1).alignment = { indent: 1 }; });
}

/** Header tabel (baris r) + lebar kolom. cols: [[judul, lebar, opsi]] */
function tableHead(ws, r, cols) {
  const row = ws.getRow(r);
  row.height = 22;
  cols.forEach(([h, w], i) => {
    const c = row.getCell(i + 1);
    c.value = h;
    c.font = { bold: true, size: 10, color: { argb: 'FFFFFFFF' } };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: XL.head } };
    c.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    c.border = BOX;
    if (w) ws.getColumn(i + 1).width = w;
  });
}

function styleBody(row, cols, zebra) {
  cols.forEach(([, , o = {}], i) => {
    const c = row.getCell(i + 1);
    c.border = BOX;
    c.font = { size: 10, ...(c.font || {}) };
    c.alignment = { vertical: 'top', wrapText: true, horizontal: o.align || 'left' };
    if (o.fmt) c.numFmt = o.fmt;
    if (zebra && !c.fill) c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: XL.zebra } };
  });
}

function tone(cell, key) {
  const [fg, bg] = GROUP_TONE[key] || [];
  if (!fg) return;
  cell.font = { size: 10, bold: true, color: { argb: XL[fg] } };
  cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: XL[bg] } };
}

function pageSetup(ws, headRow) {
  ws.pageSetup = { orientation: 'landscape', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0, margins: { left: 0.3, right: 0.3, top: 0.4, bottom: 0.4, header: 0.2, footer: 0.2 } };
  ws.pageSetup.printTitlesRow = `${headRow}:${headRow}`;
  ws.headerFooter.oddFooter = '&L&8&K64748BWorking Order&R&8&K64748BHalaman &P / &N';
}

async function excel(user, filters, deptName, out) {
  const { rows, summary } = build(user, filters);
  const wb = new ExcelJS.Workbook();
  wb.creator = config.appName;
  wb.created = new Date();
  const title = `${filters.done ? 'Defect List' : 'Laporan Work Order'} — ${deptName || 'Semua Departemen'}`;
  const sub = `${config.appName} · Dicetak ${fmt(nowIso())} oleh ${user.full_name}`;
  const filter = `Filter: ${filterText(filters, deptName)}`;

  // ---- Ringkasan
  const s = wb.addWorksheet('Ringkasan', { views: [{ showGridLines: false }], properties: { tabColor: { argb: XL.brand } } });
  const sumCols = [['Status', 34], ['Jumlah', 12, { align: 'center' }], ['', 13], ['', 13], ['', 13], ['', 13]];
  sheetTitle(s, 6, title, sub, filter);
  tableHead(s, 5, sumCols.slice(0, 2));
  const lines = [['Pending', summary.Pending], ['On Progress', summary['On Progress']], ['Selesai', summary.Selesai], ['Ditolak/Batal', summary['Ditolak/Batal']],
    ['Lewat target (on progress)', summary.overdue], ['Selesai terlambat', summary.lateDone]];
  lines.forEach(([k, v], i) => {
    const row = s.addRow([k, v]);
    styleBody(row, sumCols.slice(0, 2), i % 2 === 1);
    if (GROUP_TONE[k]) tone(row.getCell(1), k);
    if ((k.startsWith('Lewat') || k.startsWith('Selesai terlambat')) && v) row.getCell(2).font = { size: 10, bold: true, color: { argb: XL.bad } };
  });
  const total = s.addRow(['Total', summary.total]);
  styleBody(total, sumCols.slice(0, 2));
  total.eachCell((c) => { c.font = { bold: true, size: 10 }; c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: XL.brandSoft } }; });

  const byDept = {};
  for (const r of rows) {
    const d = (byDept[r.department_name] ||= { Pending: 0, 'On Progress': 0, Selesai: 0, 'Ditolak/Batal': 0, total: 0 });
    d[STATUS_GROUP[r.status]]++; d.total++;
  }
  s.addRow([]);
  const deptCols = [['Departemen'], ['Pending', 0, { align: 'center' }], ['On Progress', 0, { align: 'center' }], ['Selesai', 0, { align: 'center' }], ['Ditolak/Batal', 0, { align: 'center' }], ['Total', 0, { align: 'center' }]];
  const dHead = s.rowCount + 1;
  tableHead(s, dHead, deptCols);
  Object.entries(byDept).sort((a, b) => b[1].total - a[1].total).forEach(([name, d], i) => {
    const row = s.addRow([name, d.Pending, d['On Progress'], d.Selesai, d['Ditolak/Batal'], d.total]);
    styleBody(row, deptCols, i % 2 === 1);
    row.getCell(6).font = { bold: true, size: 10 };
  });
  if (!rows.length) s.addRow(['Tidak ada data.']);
  if (fs.existsSync(LOGO)) {
    s.addImage(wb.addImage({ filename: LOGO, extension: 'png' }), { tl: { col: 5.35, row: 0.1 }, ext: { width: 34, height: 34 }, editAs: 'absolute' });
  }
  pageSetup(s, 5);

  // ---- Work Orders (satu baris per WO)
  const ws = wb.addWorksheet('Work Orders', { properties: { tabColor: { argb: XL.head } } });
  const cols = [
    ['No. WO', 17], ['Hotel', 15], ['Area', 12], ['Lokasi', 20], ['Departemen', 18], ['Pekerjaan', 30], ['Deskripsi', 38],
    ['Prioritas', 10, { align: 'center' }], ['Status', 20], ['Pengaju', 20], ['Dibuat', 17, { fmt: DT }], ['Dibutuhkan', 13, { fmt: D }],
    ['Teknisi', 24], ['Target', 17, { fmt: DT }], ['Selesai', 17, { fmt: DT }], ['Ketepatan', 13, { align: 'center' }],
    ['Catatan Penyelesaian', 32], ['Approval HOD', 24], ['Perpanjangan CE', 11, { align: 'center' }], ['Foto Sebelum', 22], ['Foto Sesudah', 22], ['Link', 14],
  ];
  const HEAD = 5;
  sheetTitle(ws, cols.length, title, sub, filter);
  tableHead(ws, HEAD, cols);
  ws.views = [{ state: 'frozen', xSplit: 1, ySplit: HEAD, showGridLines: false }];
  const imgBCol = 19, imgACol = 20; // kolom foto (0-based)

  rows.forEach((r, idx) => {
    let ontime = '-';
    if (r.status === 'COMPLETED' && r.due_at) ontime = r.completed_at <= r.due_at ? 'Tepat waktu' : 'Terlambat';
    else if (r.isOverdue) ontime = 'Lewat target';
    const row = ws.addRow([
      r.wo_number, r.hotel ? hotels.name(r.hotel) : '-', r.area ? AREA[r.area] : '-', r.location, r.department_name, r.title, r.description,
      PRIORITY[r.priority], STATUS_LABEL[r.status], r.requester_name, xDate(r.created_at), xDate(r.required_by),
      r.assignees.map((a) => a.full_name).join(', ') || '-', xDate(r.due_at), xDate(r.completed_at), ontime,
      r.completion_note || '', r.hod_action_at ? `${r.hod_name || '-'} (${fmt(r.hod_action_at)})` : '-', r.ce_extension_count || 0, '', '',
      { text: 'Buka', hyperlink: `${config.baseUrl}/wo/${r.id}` },
    ]);
    styleBody(row, cols, idx % 2 === 1);
    row.getCell(1).font = { bold: true, size: 10 };
    tone(row.getCell(9), STATUS_GROUP[r.status]);
    if (r.isOverdue) row.getCell(9).font = { size: 10, bold: true, color: { argb: XL.bad } };
    const on = row.getCell(16);
    if (ontime === 'Tepat waktu') on.font = { size: 10, color: { argb: XL.ok } };
    else if (ontime !== '-') on.font = { size: 10, bold: true, color: { argb: XL.bad } };
    row.getCell(22).font = { size: 10, underline: true, color: { argb: 'FF2563EB' } };
    const before = photoFiles(r.photosBefore, 1);
    const after = photoFiles(r.photosAfter, 1);
    if (before.length || after.length) row.height = 92;
    const rowIdx = HEAD + idx; // 0-based index baris data ini
    [[before, imgBCol], [after, imgACol]].forEach(([files, col]) => {
      if (!files.length) return;
      const id = wb.addImage({ filename: files[0], extension: 'jpeg' });
      ws.addImage(id, { tl: { col: col + 0.05, row: rowIdx + 0.05 }, ext: { width: 150, height: 112 }, editAs: 'oneCell' });
    });
  });
  if (!rows.length) { ws.mergeCells(HEAD + 1, 1, HEAD + 1, cols.length); ws.getCell(HEAD + 1, 1).value = 'Tidak ada data.'; }
  ws.autoFilter = { from: { row: HEAD, column: 1 }, to: { row: HEAD, column: cols.length } };
  pageSetup(ws, HEAD);

  // ---- Riwayat
  const h = wb.addWorksheet('Riwayat');
  const hCols = [['No. WO', 17], ['Waktu', 17, { fmt: DT }], ['Oleh', 22], ['Aksi', 20], ['Detail', 60], ['Target Lama', 17, { fmt: DT }], ['Target Baru', 17, { fmt: DT }]];
  sheetTitle(h, hCols.length, `Riwayat — ${title}`, sub, filter);
  tableHead(h, HEAD, hCols);
  h.views = [{ state: 'frozen', ySplit: HEAD, showGridLines: false }];
  let n = 0;
  for (const r of rows) {
    for (const e of r.history) {
      const row = h.addRow([r.wo_number, xDate(e.created_at), e.user_name || 'Sistem', e.action, e.detail || '', xDate(e.old_due_at), xDate(e.new_due_at)]);
      styleBody(row, hCols, n++ % 2 === 1);
    }
  }
  if (n) h.autoFilter = { from: { row: HEAD, column: 1 }, to: { row: HEAD, column: hCols.length } };
  pageSetup(h, HEAD);
  await wb.xlsx.write(out);
}

module.exports = { build, pdf, excel };
