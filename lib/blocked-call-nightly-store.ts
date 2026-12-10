import type { DatabaseSync } from 'node:sqlite';
import { realpath, unlink } from 'node:fs/promises';
import path from 'node:path';
import { emailReportCount, hasReportTable, reportEmailMessage, type EmailReportBatch } from './email-report-data';
import { asReportPeriod, rollingReportPeriod } from './email-report-options';
import { privatePhotoPath } from './photo-path';
import { BLOCKED_RECORD, blockedCallWeekStart, closePreviousWeeks } from '../server/blocked-call-week';
export { WEEKLY_RESOLUTION as AUTO_RESOLUTION } from '../server/blocked-call-week';

function retentionStart(kind: 'BLOCKED_CALL' | 'COMPLAINT', now: Date) {
  if (process.env[`CM_${kind}_AUTO_DELETE_ENABLED`] !== 'true') return null;
  const name = `CM_${kind}_RETENTION_DAYS`;
  const value = process.env[name]?.trim() ?? (kind === 'BLOCKED_CALL' ? '7' : '30');
  try {
    const days = /^\d+$/.test(value) ? Number(value) : NaN;
    return rollingReportPeriod(days, now).startDate;
  } catch {
    console.error(`Skipping ${kind.toLowerCase()} deletion. ${name} must be a positive whole number of supported calendar days.`);
    return null;
  }
}

export function blockedCallCutoffs(now: Date) {
  // Preserve the existing camera catch-up window while deletion is off.
  return { retainFrom: retentionStart('BLOCKED_CALL', now) ?? rollingReportPeriod(11, now).startDate, openFrom: blockedCallWeekStart(now) };
}

export function initializeNightlyStore(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS geotab_blocked_events (
      report_id TEXT PRIMARY KEY, exception_id TEXT NOT NULL, source_day TEXT NOT NULL,
      rule_name TEXT NOT NULL, device_id TEXT NOT NULL, state TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS blocked_call_photo_cleanup (
      storage_key TEXT PRIMARY KEY, record_id TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS complaint_photo_cleanup (
      storage_key TEXT PRIMARY KEY, record_id TEXT NOT NULL);
  `);
  // Retention-only runs must not consume the camera import's date or retry lease.
  for (const job of ['blocked_call_nightly_job', 'report_retention_nightly_job']) db.exec(`
    CREATE TABLE IF NOT EXISTS ${job} (
      id INTEGER PRIMARY KEY CHECK (id = 1), completed_day TEXT NOT NULL DEFAULT '',
      owner TEXT NOT NULL DEFAULT '', lease_until INTEGER NOT NULL DEFAULT 0, retry_at INTEGER NOT NULL DEFAULT 0);
    INSERT OR IGNORE INTO ${job} (id) VALUES (1);
  `);
}

// Preserve queued attachments while an SMTP worker holds a delivery lease.
function protectAndPruneEmail(db: DatabaseSync, now: Date) {
  let deferred = Number(db.prepare('DELETE FROM expired_reports WHERE id IN (SELECT report_id FROM report_email_outbox WHERE sent_at IS NULL AND locked_until > ?)')
    .run(now.getTime()).changes);
  if (!db.prepare('SELECT 1 FROM expired_reports LIMIT 1').get() || !hasReportTable(db, 'blocked_call_email_batches')) return deferred;
  const hasContext = Boolean(db.prepare("SELECT 1 FROM pragma_table_info('blocked_call_email_batches') WHERE name='report_context'").get());
  const members = [
    'SELECT b.id AS batch_id, j.value AS record_id FROM blocked_call_email_batches b, json_each(b.report_ids) j',
  ];
  if (hasContext) members.push("SELECT b.id, json_extract(j.value, '$.id') FROM blocked_call_email_batches b, json_each(b.report_context, '$.complaints') j");
  const batchMembers = members.join(' UNION ALL ');
  deferred += Number(db.prepare(`DELETE FROM expired_reports WHERE id IN (
    SELECT m.record_id FROM (${batchMembers}) m JOIN report_email_outbox o ON o.report_id=m.batch_id
    WHERE o.sent_at IS NULL AND o.locked_until > ?)`).run(now.getTime()).changes);
  const expired = new Set(db.prepare('SELECT id FROM expired_reports').all().map(row => String(row.id)));
  if (!expired.size) return deferred;
  const hasGroups = hasReportTable(db, 'report_email_groups');
  const batches = db.prepare(`SELECT * FROM blocked_call_email_batches WHERE id IN (
    SELECT m.batch_id FROM (${batchMembers}) m JOIN expired_reports e ON e.id=m.record_id)`).all();
  for (const row of batches) {
    const ids = (JSON.parse(String(row.report_ids)) as string[]).filter(id => !expired.has(id));
    const context: EmailReportBatch = row.report_context ? JSON.parse(String(row.report_context))
      : { period: asReportPeriod(String(row.day)), blockedIds: [], photoCount: 0, complaints: [] };
    context.blockedIds = ids;
    context.blockedRecords = context.blockedRecords?.filter(entry => !expired.has(String(entry.report.id)));
    context.complaints = (context.complaints ?? []).filter(complaint => !expired.has(complaint.id));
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
  return deferred;
}

type PhotoQueue = 'blocked_call_photo_cleanup' | 'complaint_photo_cleanup';

async function removeQueuedPhotos(db: DatabaseSync, directory: string, queue: PhotoQueue) {
  const queued = db.prepare(`SELECT storage_key, record_id FROM ${queue}`).all();
  if (!queued.length) return 0;
  const root = await realpath(directory);
  const shared = db.prepare(`SELECT 1 FROM report_photos WHERE storage_key=?
    UNION ALL SELECT 1 FROM cart_deliveries WHERE photo_storage_key=? LIMIT 1`);
  const done = db.prepare(`DELETE FROM ${queue} WHERE storage_key=?`);
  let pending = 0;
  for (const item of queued) {
    const key = String(item.storage_key);
    try {
      if (key.split('/')[1] !== item.record_id || shared.get(key, key)) throw new Error('Photo has another owner');
      const target = privatePhotoPath(root, key);
      if (path.relative(target, await realpath(target)) !== '') throw new Error('Photo path redirected');
      await unlink(target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { pending++; continue; }
    }
    done.run(key);
  }
  return pending;
}

export async function maintainReportRecords(db: DatabaseSync, directory: string, now: Date) {
  const blockedFrom = retentionStart('BLOCKED_CALL', now);
  const complaintsFrom = retentionStart('COMPLAINT', now);
  const result = { resolved: 0, blockedCallsDeleted: 0, complaintsDeleted: 0, deferred: 0, filesPending: 0 };
  if (!blockedFrom && !complaintsFrom) {
    result.resolved = closePreviousWeeks(db, now);
    return result;
  }

  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec('CREATE TEMP TABLE IF NOT EXISTS expired_reports (id TEXT PRIMARY KEY, kind TEXT NOT NULL); DELETE FROM expired_reports;');
    if (blockedFrom) {
      db.prepare(`INSERT INTO expired_reports SELECT r.id, 'blocked' FROM report_records r WHERE ${BLOCKED_RECORD} AND r.occurred_at < ?`).run(blockedFrom);
    }
    if (complaintsFrom) {
      db.prepare(`INSERT INTO expired_reports SELECT id, 'complaint' FROM report_records WHERE record_type='complaint'
        AND date(substr(occurred_at,1,10))=substr(occurred_at,1,10) AND occurred_at < ?`).run(complaintsFrom);
    }
    result.deferred = protectAndPruneEmail(db, now);
    // Keep pending file removals separate so switching a category off also pauses its retries.
    db.exec(`INSERT OR IGNORE INTO blocked_call_photo_cleanup (storage_key,record_id)
        SELECT storage_key,record_id FROM report_photos p JOIN expired_reports e ON e.id=p.record_id WHERE e.kind='blocked';
      INSERT OR IGNORE INTO complaint_photo_cleanup (storage_key,record_id)
        SELECT storage_key,record_id FROM report_photos p JOIN expired_reports e ON e.id=p.record_id WHERE e.kind='complaint';`);
    if (hasReportTable(db, 'report_email_groups')) db.exec(`DELETE FROM report_email_groups WHERE outbox_id IN (
      SELECT id FROM report_email_outbox WHERE report_id IN (SELECT id FROM expired_reports))`);
    db.exec(`DELETE FROM report_email_outbox WHERE report_id IN (SELECT id FROM expired_reports);
      DELETE FROM report_photos WHERE record_id IN (SELECT id FROM expired_reports);
      DELETE FROM report_blockages WHERE record_id IN (SELECT id FROM expired_reports);
      DELETE FROM report_complaint_details WHERE record_id IN (SELECT id FROM expired_reports);`);
    const remove = db.prepare('DELETE FROM report_records WHERE id IN (SELECT id FROM expired_reports WHERE kind=?)');
    result.blockedCallsDeleted = Number(remove.run('blocked').changes);
    result.complaintsDeleted = Number(remove.run('complaint').changes);
    if (blockedFrom) db.prepare(`DELETE FROM geotab_blocked_events WHERE source_day < ?
      AND NOT EXISTS (SELECT 1 FROM report_records WHERE id=geotab_blocked_events.report_id)`).run(blockedFrom);
    result.resolved = closePreviousWeeks(db, now);
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }

  if (blockedFrom) result.filesPending += await removeQueuedPhotos(db, directory, 'blocked_call_photo_cleanup');
  if (complaintsFrom) result.filesPending += await removeQueuedPhotos(db, directory, 'complaint_photo_cleanup');
  return result;
}
