'use strict';
/**
 * Connects the WhatsApp notification module (src/notifications) to this app.
 * The adapter gives the module a read-only view of work orders and users;
 * the hooks let the app record escalations and alert admins in-app.
 */
const config = require('../config');
const db = require('../db');
const notify = require('./notify');
const { STATUS, STATUS_LABEL, PRIORITY, ROLES, DISPATCH_ROLES } = require('../constants');

const ROLE_SHORT = {
  staff: 'Staff', hod: 'HOD', technician: 'Teknisi', eng_spv: 'Eng SPV', ace: 'ACE', ce: 'CE', gm: 'GM', admin: 'Administrator',
};

const PHASE = {
  [STATUS.PENDING_HOD]: 'PENDING_APPROVAL',
  [STATUS.PENDING_ASSIGNMENT]: 'UNASSIGNED',
  [STATUS.IN_PROGRESS]: 'IN_PROGRESS',
  [STATUS.WAITING_VALIDATION]: 'WAITING_VALIDATION',
  [STATUS.COMPLETED]: 'COMPLETED',
  [STATUS.REJECTED]: 'REJECTED',
  [STATUS.CANCELLED]: 'CANCELLED',
};

const wos = () => require('./workorders'); // lazy: workorders requires the notification module

const withLabel = (u) => (u ? { ...u, role_label: ROLE_SHORT[u.role] || ROLES[u.role] || u.role } : null);
const userById = (id) => (id ? withLabel(db.get().prepare('SELECT * FROM users WHERE id=?').get(id)) : null);

/** Normalized work order for the notification module. */
function getWo(id) {
  const wo = wos().getFull(Number(id));
  if (!wo) return null;
  const ids = wo.assignees.map((a) => a.id);
  return {
    id: wo.id,
    wo_number: wo.wo_number,
    title: wo.title,
    description: wo.description,
    location: wo.location,
    priority: wo.priority,
    priority_label: PRIORITY[wo.priority] || wo.priority,
    department_id: wo.department_id,
    department_name: wo.department_name,
    status: wo.status,
    status_label: STATUS_LABEL[wo.status] || wo.status,
    phase: PHASE[wo.status] || wo.status,
    requester: userById(wo.requester_id),
    hod: userById(wo.hod_id),
    hod_note: wo.hod_note,
    hod_action_at: wo.hod_action_at,
    required_by: wo.required_by,
    assigned_by: userById(wo.assigned_by),
    assigned_at: wo.assigned_at,
    est_start_at: wo.est_start_at,
    due_at: wo.due_at,
    original_due_at: wo.original_due_at,
    deadline_version: wo.deadline_version || 0,
    timeline_change_count: wo.timeline_change_count || 0,
    ce_extension_count: wo.ce_extension_count || 0,
    unassigned_ce_escalated_at: wo.unassigned_ce_escalated_at,
    unassigned_gm_escalated_at: wo.unassigned_gm_escalated_at,
    overdue_escalated_at: wo.overdue_escalated_at,
    work_done_at: wo.work_done_at,
    completed_at: wo.completed_at,
    completion_note: wo.completion_note,
    assignees: ids.length ? notify.usersByIds(ids).map(withLabel) : [],
    link: `${config.baseUrl}/wo/${wo.id}`,
  };
}

const adapter = {
  getWo,
  usersByIds: (ids) => notify.usersByIds(ids).map(withLabel),
  usersByRole: (roles) => notify.usersByRole(roles).map(withLabel),
  /** HOD(s) of a department; GM when the department has none. */
  approvers: (departmentId) => wos().deptApprovers(departmentId).map(withLabel),
  dispatchers: () => notify.usersByRole(DISPATCH_ROLES).map(withLabel),
  /** The Eng SPV / ACE responsible for a job: whoever assigned it, else every dispatcher. */
  responsible(wo) {
    if (wo.assigned_by && DISPATCH_ROLES.includes(wo.assigned_by.role) && wo.assigned_by.active) return [wo.assigned_by];
    return adapter.dispatchers();
  },
  activeWorkOrderIds: () => db.get().prepare(
    `SELECT id FROM work_orders WHERE status IN (?, ?)`
  ).all(STATUS.PENDING_ASSIGNMENT, STATUS.IN_PROGRESS).map((r) => r.id),
  statusLabel: (code) => STATUS_LABEL[code] || code,
  phaseOf: (code) => PHASE[code] || code,
  maxCeExtensions: config.escalation.maxCeExtensions,
};

const hooks = {
  /** Escalation bookkeeping on the work order (marker, history, in-app notices). */
  onEscalation(kind, wo, info) {
    return wos().recordEscalation(kind, wo.id, info);
  },
  /** WAHA session changed state: tell admins in-app. */
  onSessionAlert(status, previous, error) {
    const admins = notify.usersByRole(['admin']);
    const text = status === 'WORKING'
      ? `WhatsApp (WAHA) terhubung kembali (sebelumnya: ${previous || '-'}). Antrean pesan dilanjutkan.`
      : `WhatsApp (WAHA) tidak aktif: status ${status}${error ? ` — ${error}` : ''}. Pesan ditahan di antrean sampai sesi kembali WORKING.`;
    notify.send(admins, null, text);
  },
};

/** Start the notification module for this app. */
function initNotifications(overrides = {}) {
  const n = config.notifications;
  return require('../notifications').init({
    db: () => db.get(),
    adapter,
    hooks,
    appName: config.appName,
    baseUrl: config.baseUrl,
    tz: config.tz,
    waha: n.waha,
    dryRun: n.dryRun,
    intervalSec: n.schedulerIntervalSec,
    ...overrides,
  });
}

module.exports = { adapter, hooks, getWo, initNotifications };
