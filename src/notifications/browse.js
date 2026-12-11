'use strict';
/** Read-only queries over the notification log and jobs, for admin pages and the API. */
const ctx = require('./context');
const schema = require('./schema');

const conn = () => schema.ensure(ctx.db());

const LOG_STATUS = ['PENDING', 'SENDING', 'SENT', 'DELIVERED', 'FAILED', 'SKIPPED', 'CANCELLED'];
const JOB_STATUS = ['SCHEDULED', 'RUNNING', 'DONE', 'SKIPPED', 'CANCELLED', 'FAILED'];

/** filters: { status, type, wo_id, q (phone or text), page, per_page } */
function listLogs(filters = {}) {
  const where = [];
  const params = [];
  if (LOG_STATUS.includes(filters.status)) { where.push('l.status = ?'); params.push(filters.status); }
  if (filters.type && /^[A-Z_]{3,40}$/.test(filters.type)) { where.push('l.notification_type = ?'); params.push(filters.type); }
  if (filters.wo_id && /^\d+$/.test(String(filters.wo_id))) { where.push('l.wo_id = ?'); params.push(Number(filters.wo_id)); }
  if (filters.q) {
    where.push('(l.recipient_phone LIKE ? OR l.message_content LIKE ?)');
    params.push(`%${filters.q}%`, `%${filters.q}%`);
  }
  const perPage = Math.min(Math.max(Number(filters.per_page) || 50, 1), 200);
  const page = Math.max(Number(filters.page) || 1, 1);
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = conn().prepare(`SELECT COUNT(*) c FROM notification_log l ${w}`).get(...params).c;
  const rows = conn().prepare(
    `SELECT l.*, u.full_name AS recipient_name, wo.wo_number
       FROM notification_log l
       LEFT JOIN users u ON u.id = l.recipient_user_id
       LEFT JOIN work_orders wo ON wo.id = l.wo_id
       ${w} ORDER BY l.notification_id DESC LIMIT ? OFFSET ?`
  ).all(...params, perPage, (page - 1) * perPage);
  return { rows, total, page, per_page: perPage };
}

function getLog(id) {
  return conn().prepare(
    `SELECT l.*, u.full_name AS recipient_name, wo.wo_number, e.event_type, e.payload AS event_payload
       FROM notification_log l
       LEFT JOIN users u ON u.id = l.recipient_user_id
       LEFT JOIN work_orders wo ON wo.id = l.wo_id
       LEFT JOIN notification_events e ON e.id = l.event_id
      WHERE l.notification_id = ?`
  ).get(id);
}

function listJobs(filters = {}) {
  const where = [];
  const params = [];
  if (JOB_STATUS.includes(filters.status)) { where.push('j.status = ?'); params.push(filters.status); }
  if (filters.wo_id && /^\d+$/.test(String(filters.wo_id))) { where.push('j.wo_id = ?'); params.push(Number(filters.wo_id)); }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const order = filters.status === 'SCHEDULED' ? 'j.run_at ASC' : 'j.id DESC';
  return conn().prepare(
    `SELECT j.*, wo.wo_number FROM notification_jobs j LEFT JOIN work_orders wo ON wo.id = j.wo_id
      ${w} ORDER BY ${order} LIMIT ?`
  ).all(...params, Math.min(Number(filters.limit) || 100, 500));
}

module.exports = { listLogs, getLog, listJobs, LOG_STATUS, JOB_STATUS };
