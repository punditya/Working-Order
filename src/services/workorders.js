'use strict';
/**
 * Work order business rules: who may do what, and the state transitions.
 * Every action re-checks permission server-side and records history.
 */
const config = require('../config');
const db = require('../db');
const notify = require('./notify');
const notifications = require('../notifications');
const hotels = require('../hotels');
const { STATUS, DISPATCH_ROLES, VALIDATOR_ROLES, ALL_ACCESS_ROLES, APPROVER_ROLES, PRIORITY, AREA } = require('../constants');
const { nowIso, fmt, todayLocal, durationLabel } = require('../time');

class WoError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

const conn = () => db.get();

// ---------------------------------------------------------------- queries

function getById(id) {
  return conn().prepare(
    `SELECT wo.*, d.name AS department_name, d.code AS department_code,
            r.full_name AS requester_name, r.phone AS requester_phone,
            h.full_name AS hod_name, a.full_name AS assigned_by_name, c.full_name AS completed_by_name,
            v.full_name AS validated_by_name
       FROM work_orders wo
       JOIN departments d ON d.id = wo.department_id
       JOIN users r ON r.id = wo.requester_id
       LEFT JOIN users h ON h.id = wo.hod_id
       LEFT JOIN users a ON a.id = wo.assigned_by
       LEFT JOIN users c ON c.id = wo.completed_by
       LEFT JOIN users v ON v.id = wo.validated_by
      WHERE wo.id = ?`
  ).get(id);
}

function assignees(woId) {
  return conn().prepare(
    `SELECT u.id, u.full_name, u.phone FROM wo_assignees x JOIN users u ON u.id = x.user_id
      WHERE x.wo_id = ? ORDER BY u.full_name`
  ).all(woId);
}

function photos(woId) {
  return conn().prepare('SELECT * FROM wo_photos WHERE wo_id = ? ORDER BY id').all(woId);
}

function history(woId) {
  return conn().prepare(
    `SELECT h.*, u.full_name AS user_name, u.role AS user_role FROM wo_history h
       LEFT JOIN users u ON u.id = h.user_id WHERE h.wo_id = ? ORDER BY h.id`
  ).all(woId);
}

function getFull(id) {
  const wo = getById(id);
  if (!wo) return null;
  wo.assignees = assignees(id);
  const ph = photos(id);
  wo.photosBefore = ph.filter((p) => p.kind === 'before');
  wo.photosAfter = ph.filter((p) => p.kind === 'after');
  wo.history = history(id);
  wo.isOverdue = isOverdue(wo);
  return wo;
}

function isOverdue(wo, now = nowIso()) {
  return wo.status === STATUS.IN_PROGRESS && !!wo.due_at && wo.due_at <= now;
}

/** SQL fragment + params restricting work orders to what `user` may see. */
function visibilityClause(user) {
  if (ALL_ACCESS_ROLES.includes(user.role)) return { sql: '1=1', params: [] };
  return {
    sql: `(wo.department_id = ? OR wo.requester_id = ? OR EXISTS
            (SELECT 1 FROM wo_assignees x WHERE x.wo_id = wo.id AND x.user_id = ?))`,
    params: [user.department_id || -1, user.id, user.id],
  };
}

function canView(user, wo) {
  if (ALL_ACCESS_ROLES.includes(user.role)) return true;
  if (wo.department_id === user.department_id || wo.requester_id === user.id) return true;
  return (wo.assignees || assignees(wo.id)).some((a) => a.id === user.id);
}

/**
 * List visible work orders.
 * filters: { status, department_id, q, from, to (YYYY-MM-DD on created_at), mine, limit }
 */
function list(user, filters = {}) {
  const vis = visibilityClause(user);
  const where = [vis.sql];
  const params = [...vis.params];
  if (filters.status === 'OVERDUE') {
    where.push(`wo.status = 'IN_PROGRESS' AND wo.due_at <= ?`);
    params.push(nowIso());
  } else if (filters.status === 'PENDING') {
    where.push(`wo.status IN ('PENDING_HOD','PENDING_ASSIGNMENT')`);
  } else if (filters.status) {
    where.push('wo.status = ?');
    params.push(filters.status);
  }
  if (filters.done) where.push(`wo.status IN ('WAITING_VALIDATION','COMPLETED')`);
  if (filters.area) { where.push('wo.area = ?'); params.push(filters.area); }
  if (filters.hotel) { where.push('wo.hotel = ?'); params.push(filters.hotel); }
  if (filters.department_id) { where.push('wo.department_id = ?'); params.push(Number(filters.department_id)); }
  if (filters.technician_id) {
    where.push('EXISTS (SELECT 1 FROM wo_assignees x WHERE x.wo_id = wo.id AND x.user_id = ?)');
    params.push(Number(filters.technician_id));
  }
  if (filters.q) {
    where.push('(wo.wo_number LIKE ? OR wo.title LIKE ? OR wo.location LIKE ? OR wo.description LIKE ?)');
    const like = `%${filters.q}%`;
    params.push(like, like, like, like);
  }
  // Dates are entered in local time; created_at is UTC. Compare with local-day bounds.
  // Defect List memfilter tanggal pekerjaan selesai; lainnya tanggal dibuat.
  const dateCol = filters.done ? 'COALESCE(wo.work_done_at, wo.completed_at)' : 'wo.created_at';
  if (filters.from) { where.push(`${dateCol} >= ?`); params.push(localDayStartIso(filters.from)); }
  if (filters.to) { where.push(`${dateCol} < ?`); params.push(localDayStartIso(filters.to, 1)); }
  const limit = Math.min(Number(filters.limit) || 500, 5000);
  return conn().prepare(
    `SELECT wo.*, d.name AS department_name, r.full_name AS requester_name,
            (SELECT group_concat(u.full_name, ', ') FROM wo_assignees x JOIN users u ON u.id = x.user_id WHERE x.wo_id = wo.id) AS assignee_names
       FROM work_orders wo
       JOIN departments d ON d.id = wo.department_id
       JOIN users r ON r.id = wo.requester_id
      WHERE ${where.join(' AND ')}
      ORDER BY ${filters.done ? 'COALESCE(wo.work_done_at, wo.completed_at) DESC,' : ''} wo.id DESC LIMIT ${limit}`
  ).all(...params);
}

function localDayStartIso(ymd, addDays = 0) {
  const { fromLocalInput } = require('../time');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return ymd;
  const iso = fromLocalInput(`${ymd}T00:00`);
  return new Date(new Date(iso).getTime() + addDays * 86400000).toISOString();
}

// ---------------------------------------------------------------- permissions

function isAssignee(user, wo) {
  return (wo.assignees || assignees(wo.id)).some((a) => a.id === user.id);
}

function deptApprovers(departmentId) {
  const ph = APPROVER_ROLES.map(() => '?').join(',');
  let list = conn().prepare(
    `SELECT * FROM users WHERE active=1 AND department_id = ? AND role IN (${ph})`
  ).all(departmentId, ...APPROVER_ROLES);
  if (!list.length) list = notify.usersByRole(['gm']); // no HOD configured -> GM approves
  return list;
}

function canApprove(user, wo) {
  if (wo.status !== STATUS.PENDING_HOD) return false;
  if (user.role === 'admin') return true; // admin may act for any department's HOD
  return deptApprovers(wo.department_id).some((u) => u.id === user.id);
}

function canAssign(user, wo) {
  if (![STATUS.PENDING_ASSIGNMENT, STATUS.IN_PROGRESS].includes(wo.status)) return false;
  return [...DISPATCH_ROLES, 'ce', 'gm'].includes(user.role);
}

/**
 * Timeline edit rule:
 *  - ENG SPV / ACE: while the job is not yet overdue.
 *  - CE: before overdue (as dispatcher, not counted) and after overdue as an
 *        extension, max MAX_CE_EXTENSIONS times.
 *  - GM: any time while in progress (final escalation level).
 * Returns { allowed, mode: 'dispatch'|'ce_extension'|'gm', reason }.
 */
function timelinePermission(user, wo, now = nowIso()) {
  const deny = (reason) => ({ allowed: false, reason });
  if (wo.status !== STATUS.IN_PROGRESS) return deny('Work order tidak sedang dikerjakan');
  const overdue = isOverdue(wo, now) || !!wo.overdue_escalated_at;
  if (user.role === 'gm') return { allowed: true, mode: 'gm' };
  if (user.role === 'ce') {
    if (!overdue) return { allowed: true, mode: 'dispatch' };
    if (wo.ce_extension_count >= config.escalation.maxCeExtensions) {
      return deny(`Batas perpanjangan CE (${config.escalation.maxCeExtensions}x) sudah habis — sudah dieskalasi ke GM`);
    }
    return { allowed: true, mode: 'ce_extension' };
  }
  if (DISPATCH_ROLES.includes(user.role)) {
    if (overdue) return deny('Waktu pengerjaan sudah lewat — perubahan timeline sekarang oleh CE');
    return { allowed: true, mode: 'dispatch' };
  }
  return deny('Tidak berwenang');
}

function canComplete(user, wo) {
  if (wo.status !== STATUS.IN_PROGRESS) return false;
  return isAssignee(user, wo) || [...DISPATCH_ROLES, 'ce', 'gm'].includes(user.role);
}

function canCancel(user, wo) {
  if (![STATUS.PENDING_HOD, STATUS.PENDING_ASSIGNMENT].includes(wo.status)) return false;
  return wo.requester_id === user.id || canApproveDept(user, wo.department_id) || user.role === 'admin';
}

function canApproveDept(user, departmentId) {
  return APPROVER_ROLES.includes(user.role) && user.department_id === departmentId;
}

function permissions(user, wo) {
  const tl = timelinePermission(user, wo);
  return {
    approve: canApprove(user, wo),
    assign: canAssign(user, wo),
    timeline: tl.allowed,
    timelineMode: tl.mode,
    timelineReason: tl.reason,
    complete: canComplete(user, wo),
    validate: canValidate(user, wo),
    cancel: canCancel(user, wo),
  };
}

// ---------------------------------------------------------------- helpers

function addHistory(woId, userId, action, detail, oldDue = null, newDue = null) {
  conn().prepare(
    `INSERT INTO wo_history (wo_id, user_id, action, detail, old_due_at, new_due_at, created_at)
     VALUES (?,?,?,?,?,?,?)`
  ).run(woId, userId || null, action, detail || null, oldDue, newDue, nowIso());
}

function nextWoNumber() {
  const ym = todayLocal().slice(0, 7).replace('-', '');
  const prefix = `WO-${ym}-`;
  const last = conn().prepare(
    `SELECT wo_number FROM work_orders WHERE wo_number LIKE ? ORDER BY wo_number DESC LIMIT 1`
  ).get(prefix + '%');
  const n = last ? parseInt(last.wo_number.slice(prefix.length), 10) + 1 : 1;
  return prefix + String(n).padStart(4, '0');
}

function dispatchers() { return notify.usersByRole(DISPATCH_ROLES); }

function addPhotos(woId, kind, files, userId) {
  const ins = conn().prepare(
    'INSERT INTO wo_photos (wo_id, kind, filename, original_name, uploaded_by) VALUES (?,?,?,?,?)'
  );
  for (const f of files || []) ins.run(woId, kind, f.filename, f.originalname || null, userId);
}

// ---------------------------------------------------------------- actions

function create(user, data, files = []) {
  const title = String(data.title || '').trim();
  const description = String(data.description || '').trim();
  const location = String(data.location || '').trim();
  const priority = PRIORITY[data.priority] ? data.priority : 'MEDIUM';
  const area = AREA[data.area] ? data.area : null;
  const myHotels = hotels.forUser(user);
  const hotel = myHotels.length === 1 ? myHotels[0] : hotels.normalize(data.hotel);
  const requiredBy = String(data.required_by || '').trim();
  if (!title || !description || !location) throw new WoError('Judul, deskripsi, dan lokasi wajib diisi');
  if (!area) throw new WoError('Pilih area: Room, Public Area, atau Office');
  if (!hotel || !myHotels.includes(hotel)) throw new WoError('Pilih hotel');
  if (title.length > 200 || location.length > 200 || description.length > 5000) throw new WoError('Teks terlalu panjang');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(requiredBy)) throw new WoError('Tanggal dibutuhkan selesai wajib diisi');
  if (requiredBy < todayLocal()) throw new WoError('Tanggal dibutuhkan selesai tidak boleh di masa lalu');
  if (!user.department_id) throw new WoError('Akun Anda belum memiliki departemen — hubungi admin');

  const approvers = deptApprovers(user.department_id);
  const selfApprove = approvers.some((a) => a.id === user.id);
  const now = nowIso();

  const id = conn().transaction(() => {
    const info = conn().prepare(
      `INSERT INTO work_orders (wo_number, title, description, location, area, hotel, priority, department_id, requester_id,
                                status, required_by, created_at, updated_at, hod_id, hod_action_at, hod_note)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(nextWoNumber(), title, description, location, area, hotel, priority, user.department_id, user.id,
      selfApprove ? STATUS.PENDING_ASSIGNMENT : STATUS.PENDING_HOD, requiredBy, now, now,
      selfApprove ? user.id : null, selfApprove ? now : null, selfApprove ? 'Diajukan langsung oleh HOD' : null);
    const woId = Number(info.lastInsertRowid);
    addPhotos(woId, 'before', files, user.id);
    addHistory(woId, user.id, 'CREATED', `Work order dibuat. Dibutuhkan selesai: ${fmt(requiredBy, false)}`);
    if (selfApprove) addHistory(woId, user.id, 'HOD_APPROVED', 'Otomatis disetujui (pengaju adalah HOD)');
    return woId;
  })();

  const wo = getById(id);
  if (selfApprove) {
    notify.send(dispatchers(), wo, `WO baru dari ${wo.department_name} menunggu assign teknisi (butuh selesai ${fmt(requiredBy, false)})`);
    notifications.emit('WO_APPROVED', { woId: id, actorId: user.id });
  } else {
    notify.send(approvers, wo, `WO baru dari ${user.full_name} menunggu approval Anda`, { excludeUserId: user.id });
    notifications.emit('WO_SUBMITTED', { woId: id, actorId: user.id });
  }
  return wo;
}

function approve(user, woId, note) {
  const wo = getById(woId);
  if (!wo) throw new WoError('Work order tidak ditemukan', 404);
  if (!canApprove(user, wo)) throw new WoError('Anda tidak berwenang meng-approve work order ini', 403);
  const now = nowIso();
  const changed = conn().prepare(
    `UPDATE work_orders SET status=?, hod_id=?, hod_action_at=?, hod_note=?, updated_at=? WHERE id=? AND status=?`
  ).run(STATUS.PENDING_ASSIGNMENT, user.id, now, note || null, now, woId, STATUS.PENDING_HOD).changes;
  if (!changed) throw new WoError('Work order sudah diproses', 409);
  addHistory(woId, user.id, 'HOD_APPROVED', note ? `Disetujui: ${note}` : `Disetujui ${user.role === 'admin' ? 'Administrator' : 'HOD'}`);
  const fresh = getById(woId);
  notify.send(usersOf([wo.requester_id]), fresh, `Disetujui oleh ${user.full_name}, diteruskan ke Engineering`);
  notify.send(dispatchers(), fresh, `WO baru dari ${fresh.department_name} menunggu assign teknisi (butuh selesai ${fmt(fresh.required_by, false)})`);
  notifications.emit('WO_APPROVED', { woId, actorId: user.id });
  return fresh;
}

function reject(user, woId, note) {
  const wo = getById(woId);
  if (!wo) throw new WoError('Work order tidak ditemukan', 404);
  if (!canApprove(user, wo)) throw new WoError('Anda tidak berwenang menolak work order ini', 403);
  if (!note || !String(note).trim()) throw new WoError('Alasan penolakan wajib diisi');
  const now = nowIso();
  const changed = conn().prepare(
    `UPDATE work_orders SET status=?, hod_id=?, hod_action_at=?, hod_note=?, updated_at=? WHERE id=? AND status=?`
  ).run(STATUS.REJECTED, user.id, now, note, now, woId, STATUS.PENDING_HOD).changes;
  if (!changed) throw new WoError('Work order sudah diproses', 409);
  addHistory(woId, user.id, 'HOD_REJECTED', `Ditolak: ${note}`);
  const fresh = getById(woId);
  notify.send(usersOf([wo.requester_id]), fresh, `Ditolak oleh ${user.full_name}. Alasan: ${note}`);
  notifications.emit('WO_REJECTED', { woId, actorId: user.id, reason: note });
  return fresh;
}

function usersOf(ids) { return notify.usersByIds(ids); }

/** Users that can be assigned to a work order: active technicians only (SPV/ACE dispatch, they are not assignees). */
function technicians() {
  return conn().prepare(
    `SELECT u.*, (SELECT COUNT(*) FROM wo_assignees x JOIN work_orders w ON w.id = x.wo_id
                   WHERE x.user_id = u.id AND w.status = 'IN_PROGRESS') AS active_jobs
       FROM users u WHERE u.active = 1 AND u.role = 'technician' ORDER BY u.full_name`
  ).all();
}

/**
 * Assign (or re-assign) technicians. On first assignment the deadline is
 * estimated start + estimate; the estimated start defaults to now.
 * On re-assignment the timeline is left unchanged.
 */
function assign(user, woId, technicianIds, estimateHours, note, estStartIso) {
  const wo = getById(woId);
  if (!wo) throw new WoError('Work order tidak ditemukan', 404);
  if (!canAssign(user, wo)) throw new WoError('Anda tidak berwenang assign work order ini', 403);
  const ids = [...new Set((Array.isArray(technicianIds) ? technicianIds : [technicianIds]).map(Number).filter(Boolean))];
  if (!ids.length) throw new WoError('Pilih minimal 1 teknisi');
  const valid = new Set(technicians().map((t) => t.id));
  if (!ids.every((i) => valid.has(i))) throw new WoError('Teknisi tidak valid');

  const first = wo.status === STATUS.PENDING_ASSIGNMENT;
  const est = Number(estimateHours);
  if (first && !(est > 0 && est <= 24 * 365)) throw new WoError('Estimasi pengerjaan wajib diisi (> 0)');
  const now = nowIso();
  let start = now;
  if (first && estStartIso) {
    if (isNaN(new Date(estStartIso))) throw new WoError('Estimasi mulai tidak valid');
    const ms = new Date(estStartIso).getTime();
    if (ms < Date.now() - 3600000) throw new WoError('Estimasi mulai tidak boleh lebih dari 1 jam yang lalu');
    if (ms > Date.now() + 90 * 86400000) throw new WoError('Estimasi mulai maksimal 90 hari ke depan');
    start = new Date(ms).toISOString();
  }
  const before = assignees(woId);

  const applied = conn().transaction(() => {
    if (first) {
      const due = new Date(new Date(start).getTime() + est * 3600000).toISOString();
      const ok = conn().prepare(
        `UPDATE work_orders SET status=?, assigned_by=?, assigned_at=?, est_start_at=?, estimate_hours=?, due_at=?, original_due_at=?,
                deadline_version = deadline_version + 1, updated_at=? WHERE id=? AND status=?`
      ).run(STATUS.IN_PROGRESS, user.id, now, start, est, due, due, now, woId, STATUS.PENDING_ASSIGNMENT).changes;
      if (!ok) return false;
    } else {
      conn().prepare('UPDATE work_orders SET updated_at=? WHERE id=?').run(now, woId);
    }
    conn().prepare('DELETE FROM wo_assignees WHERE wo_id = ?').run(woId);
    const ins = conn().prepare('INSERT INTO wo_assignees (wo_id, user_id) VALUES (?,?)');
    for (const i of ids) ins.run(woId, i);
    return true;
  })();
  if (!applied) throw new WoError('Work order sudah di-assign', 409);

  const fresh = getFull(woId);
  const names = fresh.assignees.map((a) => a.full_name).join(', ');
  if (first) {
    addHistory(woId, user.id, 'ASSIGNED',
      `Ditugaskan ke ${names}. Mulai ${fmt(start)}, estimasi ${durationLabel(est)}${note ? '. Catatan: ' + note : ''}`, null, fresh.due_at);
    notify.send(fresh.assignees, fresh, `Anda ditugaskan oleh ${user.full_name}. Target selesai: ${fmt(fresh.due_at)}`);
    notify.send(usersOf([wo.requester_id]), fresh, `Sedang dikerjakan oleh ${names}. Estimasi selesai: ${fmt(fresh.due_at)}`);
    if (wo.unassigned_ce_escalated_at) {
      notify.send(notify.usersByRole(['ce']), fresh, `WO yang dieskalasi sudah di-assign ke ${names}`, { excludeUserId: user.id });
    }
    notifications.emit('WO_ASSIGNED', { woId, actorId: user.id, userIds: ids, note: note || null });
  } else {
    addHistory(woId, user.id, 'REASSIGNED', `Teknisi diubah menjadi ${names}${note ? '. Catatan: ' + note : ''}`);
    const beforeIds = new Set(before.map((b) => b.id));
    const added = fresh.assignees.filter((a) => !beforeIds.has(a.id));
    notify.send(added, fresh, `Anda ditugaskan oleh ${user.full_name}. Target selesai: ${fmt(fresh.due_at)}`);
    if (added.length) notifications.emit('WO_ASSIGNED', { woId, actorId: user.id, userIds: added.map((a) => a.id), note: note || null });
  }
  return fresh;
}

function updateTimeline(user, woId, newDueIso, reason) {
  const wo = getFull(woId);
  if (!wo) throw new WoError('Work order tidak ditemukan', 404);
  const perm = timelinePermission(user, wo);
  if (!perm.allowed) throw new WoError(perm.reason, 403);
  if (!newDueIso || isNaN(new Date(newDueIso))) throw new WoError('Tanggal target baru tidak valid');
  if (newDueIso <= nowIso()) throw new WoError('Target baru harus di masa depan');
  if (!reason || !String(reason).trim()) throw new WoError('Alasan perubahan timeline wajib diisi');
  if (newDueIso === wo.due_at) throw new WoError('Target baru sama dengan target saat ini');

  const now = nowIso();
  const isExt = perm.mode === 'ce_extension';
  const resetOverdue = perm.mode !== 'dispatch' ? 1 : 0;
  conn().prepare(
    `UPDATE work_orders SET due_at=?, updated_at=?,
            deadline_version = deadline_version + 1,
            timeline_change_count = timeline_change_count + 1,
            ce_extension_count = ce_extension_count + ?,
            overdue_escalated_at = CASE WHEN ? THEN NULL ELSE overdue_escalated_at END,
            overdue_escalated_to = CASE WHEN ? THEN NULL ELSE overdue_escalated_to END
      WHERE id=?`
  ).run(newDueIso, now, isExt ? 1 : 0, resetOverdue, resetOverdue, woId);

  const fresh = getFull(woId);
  const label = isExt
    ? `Perpanjangan timeline oleh CE (${fresh.ce_extension_count}/${config.escalation.maxCeExtensions})`
    : perm.mode === 'gm' ? 'Timeline diubah oleh GM' : 'Timeline diubah';
  addHistory(woId, user.id, isExt ? 'CE_EXTENSION' : 'TIMELINE_UPDATED', `${label}. Alasan: ${reason}`, wo.due_at, newDueIso);
  const msg = `${label}: ${fmt(wo.due_at)} → ${fmt(newDueIso)}. Alasan: ${reason}`;
  notify.send([...fresh.assignees, ...usersOf([wo.requester_id]), ...dispatchers()], fresh, msg, { excludeUserId: user.id });
  notifications.emit('WO_TIMELINE_CHANGED', { woId, actorId: user.id, oldDueAt: wo.due_at, reason, ceExtension: isExt });
  return fresh;
}

/** Recipients (in-app) for a finished job: requester, HOD, dispatchers, and anyone it was escalated to. */
function completionRecipients(wo) {
  const recipients = [...usersOf([wo.requester_id, wo.hod_id]), ...dispatchers()];
  const esc = new Set(wo.history.map((h) => h.action));
  if (['ESCALATED_CE', 'OVERDUE_CE', 'ESCALATED_GM', 'OVERDUE_GM'].some((a) => esc.has(a))) recipients.push(...notify.usersByRole(['ce']));
  if (['ESCALATED_GM', 'OVERDUE_GM'].some((a) => esc.has(a))) recipients.push(...notify.usersByRole(['gm']));
  return recipients;
}

/**
 * Mark the work done. A technician's "done" waits for validation by
 * Eng SPV / ACE / CE / GM; when one of those roles marks it done, it counts
 * as validated and the work order is completed at once.
 */
function complete(user, woId, note, afterFiles = []) {
  const wo = getFull(woId);
  if (!wo) throw new WoError('Work order tidak ditemukan', 404);
  if (!canComplete(user, wo)) throw new WoError('Anda tidak berwenang menyelesaikan work order ini', 403);
  if (!afterFiles.length && !wo.photosAfter.length) throw new WoError('Lampirkan minimal 1 foto sesudah pekerjaan');
  const now = nowIso();
  const selfValidated = VALIDATOR_ROLES.includes(user.role);
  const changed = conn().transaction(() => {
    const n = selfValidated
      ? conn().prepare(
        `UPDATE work_orders SET status=?, work_done_at=?, work_done_by=?, completed_at=?, completed_by=?, completion_note=?,
                validated_at=?, validated_by=?, updated_at=? WHERE id=? AND status=?`
      ).run(STATUS.COMPLETED, now, user.id, now, user.id, note || null, now, user.id, now, woId, STATUS.IN_PROGRESS).changes
      : conn().prepare(
        `UPDATE work_orders SET status=?, work_done_at=?, work_done_by=?, completion_note=?, updated_at=? WHERE id=? AND status=?`
      ).run(STATUS.WAITING_VALIDATION, now, user.id, note || null, now, woId, STATUS.IN_PROGRESS).changes;
    if (n) addPhotos(woId, 'after', afterFiles, user.id);
    return n;
  })();
  if (!changed) throw new WoError('Status work order sudah berubah', 409);
  const late = wo.due_at && now > wo.due_at;
  const fresh = getFull(woId);
  if (selfValidated) {
    addHistory(woId, user.id, 'COMPLETED', `Selesai${late ? ' (terlambat)' : ''}${note ? '. Catatan: ' + note : ''}`);
    notify.send(completionRecipients(wo), fresh, `Pekerjaan SELESAI oleh ${user.full_name}${note ? '. Catatan: ' + note : ''}`, { excludeUserId: user.id });
    notifications.emit('WO_COMPLETED', { woId, actorId: user.id });
  } else {
    addHistory(woId, user.id, 'WORK_DONE', `Pekerjaan selesai dikerjakan${late ? ' (terlambat)' : ''}, menunggu validasi${note ? '. Catatan: ' + note : ''}`);
    const validators = wo.assigned_by ? usersOf([wo.assigned_by]) : dispatchers();
    notify.send([...validators, ...dispatchers()], fresh, `Pekerjaan selesai oleh ${user.full_name} — mohon validasi`, { excludeUserId: user.id });
    notifications.emit('WO_STATUS_CHANGED', {
      woId, actorId: user.id, oldStatus: STATUS.IN_PROGRESS, newStatus: STATUS.WAITING_VALIDATION, note: note || null,
    });
  }
  return getFull(woId);
}

function canValidate(user, wo) {
  return wo.status === STATUS.WAITING_VALIDATION && VALIDATOR_ROLES.includes(user.role);
}

/**
 * Validate a job a technician marked done.
 * approve: the work order is completed (completed_at = when the work was done).
 * reject:  it goes back to In Progress; a note is required.
 */
function validate(user, woId, approveIt, note) {
  const wo = getFull(woId);
  if (!wo) throw new WoError('Work order tidak ditemukan', 404);
  if (!canValidate(user, wo)) throw new WoError('Anda tidak berwenang memvalidasi work order ini', 403);
  note = String(note || '').trim();
  const now = nowIso();
  if (approveIt) {
    const n = conn().prepare(
      `UPDATE work_orders SET status=?, completed_at=work_done_at, completed_by=work_done_by, validated_at=?, validated_by=?, updated_at=?
        WHERE id=? AND status=?`
    ).run(STATUS.COMPLETED, now, user.id, now, woId, STATUS.WAITING_VALIDATION).changes;
    if (!n) throw new WoError('Status work order sudah berubah', 409);
    const late = wo.due_at && wo.work_done_at > wo.due_at;
    addHistory(woId, user.id, 'VALIDATED', `Hasil pekerjaan divalidasi — selesai${late ? ' (terlambat)' : ''}${note ? '. Catatan: ' + note : ''}`);
    const fresh = getFull(woId);
    notify.send(completionRecipients(wo).concat(fresh.assignees), fresh, `Pekerjaan SELESAI dan divalidasi oleh ${user.full_name}`, { excludeUserId: user.id });
    notifications.emit('WO_COMPLETED', { woId, actorId: user.id, note: note || null });
    return fresh;
  }
  if (!note) throw new WoError('Catatan wajib diisi bila hasil pekerjaan dikembalikan');
  const n = conn().prepare(
    `UPDATE work_orders SET status=?, work_done_at=NULL, work_done_by=NULL, updated_at=? WHERE id=? AND status=?`
  ).run(STATUS.IN_PROGRESS, now, woId, STATUS.WAITING_VALIDATION).changes;
  if (!n) throw new WoError('Status work order sudah berubah', 409);
  addHistory(woId, user.id, 'VALIDATION_REJECTED', `Hasil pekerjaan dikembalikan: ${note}`);
  const fresh = getFull(woId);
  notify.send(fresh.assignees, fresh, `Hasil pekerjaan dikembalikan oleh ${user.full_name}: ${note}`, { excludeUserId: user.id });
  notifications.emit('WO_STATUS_CHANGED', {
    woId, actorId: user.id, oldStatus: STATUS.WAITING_VALIDATION, newStatus: STATUS.IN_PROGRESS, note,
  });
  return fresh;
}

function cancel(user, woId, reason) {
  const wo = getById(woId);
  if (!wo) throw new WoError('Work order tidak ditemukan', 404);
  if (!canCancel(user, wo)) throw new WoError('Work order ini tidak dapat dibatalkan', 403);
  const now = nowIso();
  const n = conn().prepare(`UPDATE work_orders SET status=?, updated_at=? WHERE id=? AND status=?`)
    .run(STATUS.CANCELLED, now, woId, wo.status).changes;
  if (!n) throw new WoError('Status work order sudah berubah', 409);
  addHistory(woId, user.id, 'CANCELLED', reason ? `Dibatalkan: ${reason}` : 'Dibatalkan');
  const fresh = getById(woId);
  const recipients = wo.status === STATUS.PENDING_HOD ? deptApprovers(wo.department_id) : dispatchers();
  notify.send([...recipients, ...usersOf([wo.requester_id])], fresh, `Dibatalkan oleh ${user.full_name}`, { excludeUserId: user.id });
  notifications.emit('WO_STATUS_CHANGED', {
    woId, actorId: user.id, oldStatus: wo.status, newStatus: STATUS.CANCELLED, note: reason || null,
  });
  return fresh;
}

// ---------------------------------------------------------------- escalation (called by the notification scheduler)

/**
 * Record an escalation on the work order: marker, history and in-app notices.
 * The notification module calls this from its scheduler; it sends the
 * WhatsApp messages itself. Returns false when already recorded.
 */
function recordEscalation(kind, woId, info = {}) {
  const now = nowIso();
  const c = conn();
  if (kind === 'UNASSIGNED_CE') {
    const hrs = info.hours;
    if (!c.prepare(`UPDATE work_orders SET unassigned_ce_escalated_at=? WHERE id=? AND status=? AND unassigned_ce_escalated_at IS NULL`)
      .run(now, woId, STATUS.PENDING_ASSIGNMENT).changes) return false;
    const wo = getById(woId);
    addHistory(woId, null, 'ESCALATED_CE', `Belum di-assign teknisi dalam ${hrs} jam — eskalasi ke CE`);
    notify.send(notify.usersByRole(['ce']), wo, `ESKALASI: belum di-assign teknisi lebih dari ${hrs} jam. Mohon segera assign.`);
    notify.send(dispatchers(), wo, `Pengingat: WO belum di-assign > ${hrs} jam dan sudah dieskalasi ke CE`);
    return true;
  }
  if (kind === 'UNASSIGNED_GM') {
    if (!c.prepare(`UPDATE work_orders SET unassigned_gm_escalated_at=? WHERE id=? AND status=? AND unassigned_gm_escalated_at IS NULL`)
      .run(now, woId, STATUS.PENDING_ASSIGNMENT).changes) return false;
    const wo = getById(woId);
    addHistory(woId, null, 'ESCALATED_GM', 'Masih belum di-assign setelah eskalasi CE — eskalasi ke GM');
    notify.send(notify.usersByRole(['gm']), wo, `ESKALASI GM: belum di-assign teknisi > ${info.hours} jam sejak disetujui HOD.`);
    notify.send(notify.usersByRole(['ce']), wo, 'WO belum di-assign dan sudah dieskalasi ke GM');
    return true;
  }
  if (kind === 'OVERDUE') {
    const w = getById(woId);
    if (!w || w.status !== STATUS.IN_PROGRESS || w.due_at > now) return false;
    const toGm = w.ce_extension_count >= config.escalation.maxCeExtensions;
    if (!c.prepare(`UPDATE work_orders SET overdue_escalated_at=?, overdue_escalated_to=? WHERE id=? AND overdue_escalated_at IS NULL`)
      .run(now, toGm ? 'GM' : 'CE', woId).changes) return false;
    const wo = getFull(woId);
    if (toGm) {
      addHistory(woId, null, 'OVERDUE_GM', `Lewat target (${fmt(wo.due_at)}) setelah ${w.ce_extension_count}x perpanjangan CE — eskalasi ke GM`);
      notify.send(notify.usersByRole(['gm']), wo,
        `ESKALASI GM: pekerjaan belum selesai setelah ${w.ce_extension_count}x perpanjangan timeline oleh CE. Target terakhir ${fmt(wo.due_at)}.`);
      notify.send([...notify.usersByRole(['ce']), ...dispatchers(), ...wo.assignees], wo, 'Pekerjaan lewat target dan sudah dieskalasi ke GM');
    } else {
      const left = config.escalation.maxCeExtensions - w.ce_extension_count;
      addHistory(woId, null, 'OVERDUE_CE', `Lewat target (${fmt(wo.due_at)}) — eskalasi ke CE`);
      notify.send(notify.usersByRole(['ce']), wo,
        `ESKALASI: lewat target waktu (${fmt(wo.due_at)}). Silakan update timeline bila ada kendala (sisa perpanjangan: ${left}x).`);
      notify.send([...dispatchers(), ...wo.assignees], wo, `Pekerjaan lewat target (${fmt(wo.due_at)}) dan dieskalasi ke CE`);
    }
    return true;
  }
  return false;
}

/** Work orders that need an action from this user (for the dashboard). */
function needsAction(user) {
  const rows = [];
  const open = [STATUS.PENDING_HOD, STATUS.PENDING_ASSIGNMENT, STATUS.IN_PROGRESS, STATUS.WAITING_VALIDATION];
  const all = list(user, { limit: 1000 }).filter((w) => open.includes(w.status));
  for (const w of all) {
    w.assignees = assignees(w.id);
    const p = permissions(user, w);
    let why = null;
    if (p.approve) why = 'Butuh approval Anda';
    else if (p.validate) why = 'Menunggu validasi Anda';
    else if (w.status === STATUS.PENDING_ASSIGNMENT && p.assign) {
      if (user.role === 'gm' && !w.unassigned_gm_escalated_at) continue;
      if (user.role === 'ce' && !w.unassigned_ce_escalated_at) continue;
      why = 'Belum di-assign teknisi';
    } else if (w.status === STATUS.IN_PROGRESS && isOverdue(w)) {
      if (p.timelineMode === 'ce_extension' || p.timelineMode === 'gm') why = 'Lewat target — butuh keputusan Anda';
      else if (isAssignee(user, w) || DISPATCH_ROLES.includes(user.role)) why = 'Lewat target waktu';
    } else if (w.status === STATUS.IN_PROGRESS && isAssignee(user, w)) why = 'Tugas Anda';
    if (why) rows.push({ ...w, why });
  }
  return rows;
}

module.exports = {
  WoError, getById, getFull, list, assignees, photos, history, isOverdue, canView, permissions,
  timelinePermission, deptApprovers, technicians, create, approve, reject, assign, updateTimeline,
  complete, validate, cancel, needsAction, addHistory, dispatchers, recordEscalation, canValidate, localDayStartIso,
};
