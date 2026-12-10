import type { DatabaseSync } from 'node:sqlite';
import { realpath, unlink } from 'node:fs/promises';
import path from 'node:path';
import { emailReportCount, hasReportTable, reportEmailMessage, type EmailReportBatch } from './email-report-data';
import { asReportPeriod, rollingReportPeriod } from './email-report-options';
import { privatePhotoPath } from './photo-path';
import { BLOCKED_RECORD, blockedCallWeekStart, closePreviousWeeks } from '../server/blocked-call-week';
export { WEEKLY_RESOLUTION as AUTO_RESOLUTION } from '../server/blocked-call-week';

export function blockedCallCutoffs(now: Date) {
  return { retainFrom: rollingReportPeriod(11, now).startDate, openFrom: blockedCallWeekStart(now) };
}

export function initializeNightlyStore(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS geotab_blocked_events (
      report_id TEXT PRIMARY KEY, exception_id TEXT NOT NULL, source_day TEXT NOT NULL,
      rule_name TEXT NOT NULL, device_id TEXT NOT NULL, state TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS blocked_call_photo_cleanup (
      storage_key TEXT PRIMARY KEY, record_id TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS blocked_call_nightly_job (
      id INTEGER PRIMARY KEY CHECK (id = 1), completed_day TEXT NOT NULL DEFAULT '',
      owner TEXT NOT NULL DEFAULT '', lease_until INTEGER NOT NULL DEFAULT 0, retry_at INTEGER NOT NULL DEFAULT 0);
    INSERT OR IGNORE INTO blocked_call_nightly_job (id) VALUES (1);
  `);
}

// Exclude active SMTP work for the duration of its lease. A scheduled retry
// then prunes the expired calls from stored digests and their original photos.
function protectInFlight(db: DatabaseSync, now: number) {
  let deferred = Number(db.prepare(`DELETE FROM expired_blocked_calls WHERE id IN (
    SELECT report_id FROM report_email_outbox WHERE sent_at IS NULL AND locked_until > ?)`).run(now).changes);
  if (hasReportTable(db, 'blocked_call_email_batches')) {
    deferred += Number(db.prepare(`DELETE FROM expired_blocked_calls WHERE id IN (
      SELECT j.value FROM blocked_call_email_batches b JOIN report_email_outbox o ON o.report_id=b.id,
      json_each(b.report_ids) j WHERE o.sent_at IS NULL AND o.locked_until > ?)`).run(now).changes);
  }
  return deferred;
}

function pruneEmailSnapshots(db: DatabaseSync, expired: Set<string>) {
  if (!expired.size || !hasReportTable(db, 'blocked_call_email_batches')) return;
  const hasContext = Boolean(db.prepare("SELECT 1 FROM pragma_table_info('blocked_call_email_batches') WHERE name='report_context'").get());
  const hasGroups = hasReportTable(db, 'report_email_groups');
  const batches = db.prepare(`SELECT b.* FROM blocked_call_email_batches b WHERE EXISTS (
    SELECT 1 FROM json_each(b.report_ids) j JOIN expired_blocked_calls e ON j.value=e.id)`).all();
  for (const row of batches) {
    const ids = (JSON.parse(String(row.report_ids)) as string[]).filter(id => !expired.has(id));
    const context: EmailReportBatch = row.report_context ? JSON.parse(String(row.report_context))
      : { period: asReportPeriod(String(row.day)), blockedIds: [], photoCount: 0, complaints: [] };
    context.blockedIds = ids;
    context.blockedRecords = context.blockedRecords?.filter(entry => !expired.has(String(entry.report.id)));
    context.photoCount = Number(db.prepare('SELECT COUNT(*) AS n FROM report_photos WHERE record_id IN (SELECT value FROM json_each(?))')
      .get(JSON.stringify(ids))?.n);
    if (hasContext) db.prepare('UPDATE blocked_call_email_batches SET report_ids=?, report_context=? WHERE id=?')
      .run(JSON.stringify(ids), JSON.stringify(context), row.id);
    else db.prepare('UPDATE blocked_call_email_batches SET report_ids=? WHERE id=?').run(JSON.stringify(ids), row.id);
    const pending = db.prepare('SELECT id FROM report_email_outbox WHERE report_id=? AND sent_at IS NULL').all(row.id);
    for (const message of pending) {
      const group = hasGroups ? db.prepare('SELECT formats FROM report_email_groups WHERE outbox_id=?').get(message.id) : null;
      const formats: string[] = group?.formats ? JSON.parse(String(group.formats)) : ['pdf'];
      const mail = reportEmailMessage(context, formats);
      const count = emailReportCount(context);
      db.prepare('UPDATE report_email_outbox SET subject=?, body=? WHERE id=?')
        .run(`${mail.subject} (${count} ${count === 1 ? 'report' : 'reports'})`, mail.text, message.id);
    }
  }
}

export async function maintainBlockedCalls(db: DatabaseSync, directory: string, now: Date) {
  if (process.env.CM_BLOCKED_CALL_AUTO_DELETE_ENABLED !== 'true') {
    return { resolved: closePreviousWeeks(db, now), deleted: 0, deferred: 0, filesPending: 0 };
  }
  const { retainFrom } = blockedCallCutoffs(now);
  let resolved = 0, deleted = 0, deferred = 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec('CREATE TEMP TABLE IF NOT EXISTS expired_blocked_calls (id TEXT PRIMARY KEY); DELETE FROM expired_blocked_calls;');
    db.prepare(`INSERT INTO expired_blocked_calls SELECT r.id FROM report_records r WHERE ${BLOCKED_RECORD} AND r.occurred_at < ?`).run(retainFrom);
    deferred = protectInFlight(db, now.getTime());
    const expired = new Set(db.prepare('SELECT id FROM expired_blocked_calls').all().map(row => String(row.id)));
    pruneEmailSnapshots(db, expired);
    db.exec(`INSERT OR IGNORE INTO blocked_call_photo_cleanup (storage_key, record_id)
      SELECT storage_key,record_id FROM report_photos WHERE record_id IN (SELECT id FROM expired_blocked_calls);`);
    if (hasReportTable(db, 'report_email_groups')) db.exec(`DELETE FROM report_email_groups WHERE outbox_id IN (
      SELECT id FROM report_email_outbox WHERE report_id IN (SELECT id FROM expired_blocked_calls))`);
    db.exec(`DELETE FROM report_email_outbox WHERE report_id IN (SELECT id FROM expired_blocked_calls);
      DELETE FROM report_photos WHERE record_id IN (SELECT id FROM expired_blocked_calls);
      DELETE FROM report_blockages WHERE record_id IN (SELECT id FROM expired_blocked_calls);`);
    deleted = Number(db.prepare('DELETE FROM report_records WHERE id IN (SELECT id FROM expired_blocked_calls)').run().changes);
    resolved = closePreviousWeeks(db, now);
    db.prepare('DELETE FROM geotab_blocked_events WHERE source_day < ?').run(retainFrom);
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }

  // Persist cleanup work in the report transaction so a crash or Windows file
  // lock cannot orphan originals. Never follow a redirected path or delete a directory.
  const root = await realpath(directory);
  const queued = db.prepare('SELECT storage_key, record_id FROM blocked_call_photo_cleanup').all();
  const shared = db.prepare(`SELECT 1 FROM report_photos WHERE storage_key=?
    UNION ALL SELECT 1 FROM cart_deliveries WHERE photo_storage_key=? LIMIT 1`);
  let filesPending = 0;
  for (const item of queued) {
    const key = String(item.storage_key);
    try {
      if (key.split('/')[1] !== item.record_id || shared.get(key, key)) throw new Error('Photo has another owner');
      const target = privatePhotoPath(root, key);
      if (path.relative(target, await realpath(target)) !== '') throw new Error('Photo path redirected');
      await unlink(target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { filesPending++; continue; }
    }
    db.prepare('DELETE FROM blocked_call_photo_cleanup WHERE storage_key=?').run(key);
  }
  return { resolved, deleted, deferred, filesPending };
}
