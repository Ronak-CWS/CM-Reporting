import { randomUUID } from 'node:crypto';
import { initializeNightlyStore, maintainReportRecords } from './blocked-call-nightly-store';
import { syncGeotabBlockedCalls } from './geotab-blocked-calls';
import { fortMcMurrayGeotabClient } from '../server/fort-mcmurray-geotab';
import { getLocalStorage } from './local-storage';
import { ensureSchema } from './reporting-store';
import { edmontonTimestamp } from './report-time';

const minute = 60_000;

const syncFleet = (now: Date) => syncGeotabBlockedCalls(now, fortMcMurrayGeotabClient());

export async function runNightlyIfDue(now = new Date(), sync: typeof syncFleet | null =
  process.env.CM_BLOCKED_CALL_NIGHTLY_ENABLED === 'true' ? syncFleet : null) {
  const time = process.env.CM_BLOCKED_CALL_NIGHTLY_TIME?.trim() || '01:00';
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error('CM_BLOCKED_CALL_NIGHTLY_TIME must use HH:mm.');
  const local = edmontonTimestamp(now);
  if (local.slice(11, 16) < time) return;
  await ensureSchema();
  const { sqlite: db, directory } = getLocalStorage();
  initializeNightlyStore(db);
  const owner = randomUUID();
  const day = local.slice(0, 10);
  const job = sync ? 'blocked_call_nightly_job' : 'report_retention_nightly_job';
  const claimed = db.prepare(`UPDATE ${job} SET owner=?, lease_until=?
    WHERE id=1 AND completed_day < ? AND lease_until <= ? AND retry_at <= ?`)
    .run(owner, now.getTime() + 10 * minute, day, now.getTime(), now.getTime());
  if (!claimed.changes) return;
  const heartbeat = setInterval(() => {
    try { db.prepare(`UPDATE ${job} SET lease_until=? WHERE owner=?`).run(Date.now() + 10 * minute, owner); }
    catch { console.error('Could not renew the blocked-call job lease.'); }
  }, minute);
  heartbeat.unref();
  let completed = false;
  try {
    const maintenance = await maintainReportRecords(db, directory, now);
    const imports = sync ? await sync(now) : null;
    completed = !imports?.failed && !maintenance.deferred && !maintenance.filesPending;
    console.info(`Nightly reporting maintenance ${day}: ${maintenance.resolved} blocked calls resolved, ${maintenance.blockedCallsDeleted} blocked calls deleted, ${maintenance.complaintsDeleted} complaints deleted, ${maintenance.deferred} records deferred, ${maintenance.filesPending} photo removals pending.`);
    if (imports) console.info(`Geotab: ${imports.created} imported, ${imports.dispatchReview} need dispatch review, ${imports.waiting} waiting for camera evidence, ${imports.failed} awaiting retry.`);
    return { maintenance, imports };
  } finally {
    clearInterval(heartbeat);
    const delay = completed ? 0 : Math.max(now.getTime(), Date.now()) + 30 * minute;
    db.prepare(`UPDATE ${job} SET completed_day=CASE WHEN ?=1 THEN ? ELSE completed_day END,
      owner='', lease_until=0, retry_at=? WHERE owner=?`).run(Number(completed), day, delay, owner);
  }
}

export function startBlockedCallNightly(enableGeotab: boolean) {
  if (!enableGeotab && process.env.CM_BLOCKED_CALL_AUTO_DELETE_ENABLED !== 'true' && process.env.CM_COMPLAINT_AUTO_DELETE_ENABLED !== 'true') return;
  const tick = async () => {
    try { await runNightlyIfDue(new Date(), enableGeotab ? syncFleet : null); }
    catch (error) {
      // No session IDs, signed media URLs or driver data are written to the service log.
      const detail = error instanceof Error && /^(Geotab (?:Get|Authenticate)|Expected one Geotab rule|Set CM_GEOTAB_|CM_BLOCKED_CALL_NIGHTLY_TIME)/.test(error.message)
        ? ' ' + error.message : '';
      console.error('Nightly reporting maintenance will retry.' + detail);
    } finally { setTimeout(tick, minute).unref(); }
  };
  setTimeout(tick, 0).unref();
}
