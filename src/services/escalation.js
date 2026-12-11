'use strict';
/**
 * Periodic escalation check.
 *  1. HOD-approved but not assigned within N hours           -> CE
 *  2. Still not assigned N hours after CE escalation          -> GM
 *  3. In progress and past due, CE extensions remaining       -> CE (may extend)
 *  4. In progress and past due, CE extensions used up (2x)    -> GM
 */
const config = require('../config');
const db = require('../db');
const notify = require('./notify');
const wa = require('./whatsapp');
const wos = require('./workorders');
const { nowIso, fmt } = require('../time');

function runOnce(now = nowIso()) {
  const conn = db.get();
  const hrs = config.escalation.unassignedHours;
  const cutoff = new Date(new Date(now).getTime() - hrs * 3600000).toISOString();
  const result = { unassignedCe: 0, unassignedGm: 0, overdueCe: 0, overdueGm: 0 };

  // 1. Unassigned -> CE
  for (const w of conn.prepare(
    `SELECT id FROM work_orders WHERE status='PENDING_ASSIGNMENT' AND unassigned_ce_escalated_at IS NULL AND hod_action_at <= ?`
  ).all(cutoff)) {
    const changed = conn.prepare(
      `UPDATE work_orders SET unassigned_ce_escalated_at=? WHERE id=? AND unassigned_ce_escalated_at IS NULL`
    ).run(now, w.id).changes;
    if (!changed) continue;
    const wo = wos.getById(w.id);
    wos.addHistory(w.id, null, 'ESCALATED_CE', `Belum di-assign teknisi dalam ${hrs} jam — eskalasi ke CE`);
    notify.send(notify.usersByRole(['ce']), wo, `ESKALASI: belum di-assign teknisi lebih dari ${hrs} jam. Mohon segera assign.`);
    notify.send(wos.dispatchers(), wo, `Pengingat: WO belum di-assign > ${hrs} jam dan sudah dieskalasi ke CE`);
    result.unassignedCe++;
  }

  // 2. Unassigned -> GM
  for (const w of conn.prepare(
    `SELECT id FROM work_orders WHERE status='PENDING_ASSIGNMENT' AND unassigned_gm_escalated_at IS NULL
        AND unassigned_ce_escalated_at IS NOT NULL AND unassigned_ce_escalated_at <= ?`
  ).all(cutoff)) {
    const changed = conn.prepare(
      `UPDATE work_orders SET unassigned_gm_escalated_at=? WHERE id=? AND unassigned_gm_escalated_at IS NULL`
    ).run(now, w.id).changes;
    if (!changed) continue;
    const wo = wos.getById(w.id);
    wos.addHistory(w.id, null, 'ESCALATED_GM', `Belum di-assign ${hrs} jam setelah eskalasi CE — eskalasi ke GM`);
    notify.send(notify.usersByRole(['gm']), wo, `ESKALASI GM: belum di-assign teknisi > ${hrs * 2} jam sejak disetujui HOD.`);
    notify.send(notify.usersByRole(['ce']), wo, 'WO belum di-assign dan sudah dieskalasi ke GM');
    result.unassignedGm++;
  }

  // 3/4. Overdue
  for (const w of conn.prepare(
    `SELECT id, ce_extension_count FROM work_orders WHERE status='IN_PROGRESS' AND due_at <= ? AND overdue_escalated_at IS NULL`
  ).all(now)) {
    const toGm = w.ce_extension_count >= config.escalation.maxCeExtensions;
    const changed = conn.prepare(
      `UPDATE work_orders SET overdue_escalated_at=?, overdue_escalated_to=? WHERE id=? AND overdue_escalated_at IS NULL`
    ).run(now, toGm ? 'GM' : 'CE', w.id).changes;
    if (!changed) continue;
    const wo = wos.getFull(w.id);
    if (toGm) {
      wos.addHistory(w.id, null, 'OVERDUE_GM',
        `Lewat target (${fmt(wo.due_at)}) setelah ${w.ce_extension_count}x perpanjangan CE — eskalasi ke GM`);
      notify.send(notify.usersByRole(['gm']), wo,
        `ESKALASI GM: pekerjaan belum selesai setelah ${w.ce_extension_count}x perpanjangan timeline oleh CE. Target terakhir ${fmt(wo.due_at)}.`);
      notify.send([...notify.usersByRole(['ce']), ...wos.dispatchers(), ...wo.assignees], wo,
        'Pekerjaan lewat target dan sudah dieskalasi ke GM');
      result.overdueGm++;
    } else {
      const left = config.escalation.maxCeExtensions - w.ce_extension_count;
      wos.addHistory(w.id, null, 'OVERDUE_CE', `Lewat target (${fmt(wo.due_at)}) — eskalasi ke CE`);
      notify.send(notify.usersByRole(['ce']), wo,
        `ESKALASI: lewat target waktu (${fmt(wo.due_at)}). Silakan update timeline bila ada kendala (sisa perpanjangan: ${left}x).`);
      notify.send([...wos.dispatchers(), ...wo.assignees], wo, `Pekerjaan lewat target (${fmt(wo.due_at)}) dan dieskalasi ke CE`);
      result.overdueCe++;
    }
  }
  return result;
}

let timer = null;
function start() {
  const tick = () => {
    try { runOnce(); } catch (e) { console.error('[escalation] error', e); }
    wa.processOutbox().catch((e) => console.error('[WA] outbox error', e));
  };
  tick();
  timer = setInterval(tick, config.escalation.checkIntervalSec * 1000);
  timer.unref();
}
function stop() { if (timer) clearInterval(timer); }

module.exports = { runOnce, start, stop };
