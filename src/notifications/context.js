'use strict';
/**
 * Shared runtime state of the notification module, filled in by init().
 * Kept in its own file so the module's parts do not depend on each other in a cycle.
 */
module.exports = {
  initialized: false,
  /** () => better-sqlite3 connection */
  db: null,
  /** App adapter: read-only access to work orders and users. See index.js. */
  adapter: null,
  /** App hooks: onEscalation(kind, wo), onSessionAlert(status, previous). */
  hooks: {},
  /** WhatsAppService instance (waha.js). */
  client: null,
  appName: 'Working Order',
  baseUrl: '',
  tz: 'Asia/Jakarta',
  /** Process the queue right after an event (off in tests, which drive it by hand). */
  autoProcess: true,
  /** Clock, replaceable in tests. Returns an ISO UTC string. */
  now: () => new Date().toISOString(),
};
