'use strict';

const ROLES = {
  staff: 'Staff',
  hod: 'Head of Department (HOD)',
  technician: 'Teknisi Engineering',
  eng_spv: 'Engineering Supervisor',
  ace: 'Assistant Chief Engineer (ACE)',
  ce: 'Chief Engineer (CE)',
  gm: 'General Manager (GM)',
  admin: 'Administrator',
};

const STATUS = {
  PENDING_HOD: 'PENDING_HOD',
  REJECTED: 'REJECTED',
  PENDING_ASSIGNMENT: 'PENDING_ASSIGNMENT',
  IN_PROGRESS: 'IN_PROGRESS',
  WAITING_VALIDATION: 'WAITING_VALIDATION',
  COMPLETED: 'COMPLETED',
  CANCELLED: 'CANCELLED',
};

const STATUS_LABEL = {
  PENDING_HOD: 'Menunggu Approval HOD',
  REJECTED: 'Ditolak HOD',
  PENDING_ASSIGNMENT: 'Menunggu Assign Teknisi',
  IN_PROGRESS: 'On Progress',
  WAITING_VALIDATION: 'Menunggu Validasi',
  COMPLETED: 'Selesai',
  CANCELLED: 'Dibatalkan',
};

/** Report grouping requested: pending / on progress / selesai. */
const STATUS_GROUP = {
  PENDING_HOD: 'Pending',
  PENDING_ASSIGNMENT: 'Pending',
  IN_PROGRESS: 'On Progress',
  WAITING_VALIDATION: 'On Progress',
  COMPLETED: 'Selesai',
  REJECTED: 'Ditolak/Batal',
  CANCELLED: 'Ditolak/Batal',
};

// Jenis area lokasi WO (filter Defect List).
const AREA = { ROOM: 'Room', PUBLIC_AREA: 'Public Area', OFFICE: 'Office' };

const PRIORITY = { LOW: 'Rendah', MEDIUM: 'Sedang', HIGH: 'Tinggi', URGENT: 'Urgent' };

/** Roles that dispatch work (assign technicians, edit timeline before overdue). */
const DISPATCH_ROLES = ['eng_spv', 'ace'];
/** Roles that validate a job a technician marked done (their own "done" counts as validated). */
const VALIDATOR_ROLES = ['eng_spv', 'ace', 'ce', 'gm'];
/** Roles that see every work order. */
const ALL_ACCESS_ROLES = ['eng_spv', 'ace', 'ce', 'gm', 'admin'];
/** Roles that may approve a department's request (when in that department). */
const APPROVER_ROLES = ['hod', 'ce', 'gm'];

module.exports = {
  ROLES, STATUS, STATUS_LABEL, STATUS_GROUP, PRIORITY, AREA, DISPATCH_ROLES, VALIDATOR_ROLES, ALL_ACCESS_ROLES, APPROVER_ROLES,
};
