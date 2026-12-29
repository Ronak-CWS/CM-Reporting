import { createHash, randomUUID } from 'node:crypto';
import { edmontonTimestamp } from './report-time.ts';
import { asReportPeriod, isEmailSendDay, rollingReportPeriod } from './email-report-options.ts';
import { blockedReportSelection, emailDeliveryFormats, hasReportTable, scheduledReportEmail, selectEmailReports } from './email-report-data.ts';
import { automaticEmailSettings, automaticEmailsEnabled, emailRecipientLists } from './report-email-settings.js';
import { EMAIL_GROUP_SQL } from './email-outbox.js';

export function dailyEmailTime() {
  const time = process.env.BLOCKED_CALL_EMAIL_TIME?.trim() || '17:00';
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error('BLOCKED_CALL_EMAIL_TIME must use HH:mm (America/Edmonton).');
  return time;
}

// The diagnostic CLI still checks the blocked-call report for one calendar day.
export function dailyBlockedCalls(database, now = new Date()) {
  const day = edmontonTimestamp(now).slice(0, 10);
  const { blockedIds, photoCount } = blockedReportSelection(database, asReportPeriod(day));
  return { day, ids: blockedIds, photoCount };
}

export function queueDailyBlockedCalls(database, now = new Date()) {
  if (!automaticEmailsEnabled(database, now) || !hasReportTable(database, 'report_records')) return false;
  const local = edmontonTimestamp(now);
  const time = dailyEmailTime();
  if (hasReportTable(database, 'report_blockages')) {
    database.prepare(`UPDATE report_email_outbox SET superseded_at = ? WHERE sent_at IS NULL AND superseded_at IS NULL
      AND report_id IN (SELECT record_id FROM report_blockages)`).run(now.getTime());
  }
  if (local.slice(11, 16) < time) return false;
  const day = local.slice(0, 10);
  const id = `blocked-day:${day}`; // The key identifies the send day, regardless of the covered dates.
  database.exec(`CREATE TABLE IF NOT EXISTS blocked_call_email_batches (
    id TEXT PRIMARY KEY, day TEXT NOT NULL UNIQUE, report_ids TEXT NOT NULL, created_at INTEGER NOT NULL, report_context TEXT)`);
  const queued = database.prepare('SELECT 1 FROM blocked_call_email_batches WHERE day = ?');
  if (queued.get(day)) return false;
  database.exec(EMAIL_GROUP_SQL);
  database.exec('BEGIN IMMEDIATE');
  try {
    const settings = automaticEmailSettings(database);
    if (queued.get(day) || !settings.enabled || !isEmailSendDay(settings.sendDays, day)) { database.exec('COMMIT'); return false; }
    const { to, cc } = emailRecipientLists(settings.to, settings.cc);
    const period = rollingReportPeriod(settings.periodDays, now);
    const batch = selectEmailReports(database, period, settings.formats);
    const formats = emailDeliveryFormats(batch, settings.formats);
    if (!database.prepare("SELECT 1 FROM pragma_table_info('blocked_call_email_batches') WHERE name = 'report_context'").get()) {
      database.exec('ALTER TABLE blocked_call_email_batches ADD COLUMN report_context TEXT');
    }
    // Keep editable report values and the date window stable through delivery and retries.
    database.prepare('INSERT INTO blocked_call_email_batches (id, day, report_ids, created_at, report_context) VALUES (?, ?, ?, ?, ?)')
      .run(id, day, JSON.stringify(batch.blockedIds), now.getTime(), JSON.stringify({ period, blockedRecords: batch.blockedRecords,
        complaints: batch.complaints, cartDeliveries: batch.cartDeliveries, photoCount: batch.photoCount }));
    // Keep the scheduled day's snapshot even if the only selection was an empty cart register.
    if (!formats.length) { database.exec('COMMIT'); return false; }
    const message = scheduledReportEmail(batch, formats);
    const token = createHash('sha256').update(id).digest('hex');
    const outboxId = randomUUID();
    database.prepare(`INSERT INTO report_email_outbox (id, report_id, recipient, subject, body, message_id, next_attempt_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(outboxId, id, to.join(','), message.subject,
      message.text, `<cm-daily-${token}@collectivewaste.ca>`, now.getTime());
    database.prepare('INSERT INTO report_email_groups (outbox_id, cc, formats) VALUES (?, ?, ?)')
      .run(outboxId, JSON.stringify(cc), JSON.stringify(formats));
    database.exec('COMMIT'); return true;
  } catch (error) { database.exec('ROLLBACK'); throw error; }
}
