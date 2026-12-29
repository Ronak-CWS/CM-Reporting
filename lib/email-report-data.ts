import type { DatabaseSync } from 'node:sqlite';
import { reportPeriodLabel, type ReportPeriod } from './email-report-options.ts';
import { blockedCallMetadata } from './blocked-call-report.js';
import { mapRow } from './report-record-row.ts';
import { cartReportCount, cartReportEntries, type CartReportEntry } from './cart-delivery-report.ts';
import type { ReportRecord } from './report-types';

export type BlockedCallSnapshot = NonNullable<ReturnType<typeof blockedCallMetadata>>;
export type EmailReportBatch = { period: ReportPeriod; blockedIds: string[]; blockedRecords?: BlockedCallSnapshot[]; photoCount: number; complaints: ReportRecord[]; cartDeliveries?: CartReportEntry[] };

export function hasReportTable(db: DatabaseSync, name: string) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name));
}

// occurred_at is stored as Edmonton wall time. A half-open interval includes the entire last day.
const withinPeriod = "r.occurred_at >= ? AND r.occurred_at < date(?, '+1 day')";

export function blockedReportSelection(db: DatabaseSync, { startDate, endDate }: ReportPeriod) {
  if (!hasReportTable(db, 'report_blockages')) return { blockedIds: [] as string[], photoCount: 0 };
  const rows = db.prepare(`SELECT r.id, (SELECT count(*) FROM report_photos p WHERE p.record_id = r.id) AS photos
    FROM report_records r JOIN report_blockages b ON b.record_id = r.id
    WHERE r.record_type = 'daily' AND ${withinPeriod} ORDER BY r.occurred_at, r.id`).all(startDate, endDate);
  return { blockedIds: rows.map(row => String(row.id)), photoCount: rows.reduce((sum, row) => sum + Number(row.photos), 0) };
}

export function emailReportCounts(db: DatabaseSync, period: ReportPeriod) {
  const { blockedIds, photoCount } = blockedReportSelection(db, period);
  const count = hasReportTable(db, 'report_records') ? db.prepare(
    `SELECT count(*) AS total FROM report_records r WHERE r.record_type = 'complaint' AND ${withinPeriod}`,
  ).get(period.startDate, period.endDate)?.total : 0;
  const cartDeliveryCount = hasReportTable(db, 'cart_deliveries') ? cartReportCount(db, period) : 0;
  return { reportCount: blockedIds.length, photoCount, complaintCount: Number(count), cartDeliveryCount };
}

function readEmailReports(db: DatabaseSync, period: ReportPeriod, formats: string[]): EmailReportBatch {
  const blocked = formats.some(format => format === 'pdf' || format === 'xlsx')
    ? blockedReportSelection(db, period) : { blockedIds: [], photoCount: 0 };
  let complaints: ReportRecord[] = [];
  if (formats.includes('complaints-xlsx') && hasReportTable(db, 'report_records')) {
    const details = hasReportTable(db, 'report_complaint_details');
    const rows = db.prepare(`SELECT r.* ${details ? ', d.category_other_reason' : ''} FROM report_records r
      ${details ? 'LEFT JOIN report_complaint_details d ON d.record_id = r.id' : ''}
      WHERE r.record_type = 'complaint' AND ${withinPeriod}
      ORDER BY r.occurred_at DESC, r.created_at DESC, r.id DESC`).all(period.startDate, period.endDate);
    complaints = rows.map(mapRow);
  }
  const blockedRecords = blocked.blockedIds.map(id => {
    const entry = blockedCallMetadata(db, id);
    if (!entry) throw new Error('Blocked-call details are unavailable.');
    return entry;
  });
  const cartDeliveries = formats.includes('cart-delivery-xlsx') && hasReportTable(db, 'cart_deliveries')
    ? cartReportEntries(db, period) : [];
  return { period, ...blocked, blockedRecords, complaints, cartDeliveries };
}

export function selectEmailReports(db: DatabaseSync, period: ReportPeriod, formats: string[]) {
  // The worker can already hold a transaction. Keep counts and editable values from the same revision.
  db.exec('SAVEPOINT email_report_selection');
  try {
    return readEmailReports(db, period, formats);
  } finally { db.exec('RELEASE email_report_selection'); }
}

// Use the selected records for delivery. Previews can still show an empty cart register.
export function emailDeliveryFormats(batch: EmailReportBatch, formats: string[]) {
  return formats.filter(format => format !== 'cart-delivery-xlsx' || (batch.cartDeliveries?.length ?? 0) > 0);
}

export function reportEmailMessage(batch: EmailReportBatch, formats: string[]) {
  const blocked = formats.some(format => format === 'pdf' || format === 'xlsx');
  const complaints = formats.includes('complaints-xlsx');
  const carts = formats.includes('cart-delivery-xlsx');
  const subjects = [blocked && 'blocked calls', complaints && 'complaints', carts && 'cart deliveries'].filter(Boolean) as string[];
  const subject = new Intl.ListFormat('en-CA', { type: 'conjunction' }).format(subjects);
  const title = subject.charAt(0).toUpperCase() + subject.slice(1);
  const period = reportPeriodLabel(batch.period);
  const date = (day: string) => new Intl.DateTimeFormat('en-US', {
    month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC',
  }).format(new Date(day + 'T12:00:00Z'));
  const { startDate, endDate } = batch.period;
  const coverage = startDate === endDate ? `on ${date(startDate)}` : `from ${date(startDate)} through ${date(endDate)}, inclusive`;
  const sections = ['Hello,', `Please find attached the ${formats.length === 1 ? 'report' : 'reports'} for collection activity recorded ${coverage}. Reporting dates follow Edmonton local time.`];
  if (blocked) {
    const fileTypes = [formats.includes('pdf') && 'PDF', formats.includes('xlsx') && 'Excel'].filter(Boolean).join(' and ');
    sections.push(`Blocked-call report (${fileTypes}) includes no set out, non compliances and placement issues.`);
  }
  if (complaints) {
    const count = batch.complaints.length;
    sections.push('Complaints register (Excel)\n' + (count
      ? `The register contains ${count} ${count === 1 ? 'complaint' : 'complaints'} and the recorded resolution details.`
      : 'No complaints were recorded during this period.'));
  }
  if (carts) {
    const count = batch.cartDeliveries?.length ?? 0;
    sections.push(`Cart delivery register (Excel)\nThe register contains ${count} cart ${count === 1 ? 'entry' : 'entries'} with the recorded action, RPC# and cart photo.`);
  }
  sections.push('Regards,\nCollective Waste Solutions');
  return { subject: `[CM Reporting] ${title} - ${period}`, text: sections.join('\n\n') };
}

export function scheduledReportEmail(batch: EmailReportBatch, formats: string[]) {
  const { subject, text } = reportEmailMessage(batch, formats);
  const count = batch.blockedIds.length + batch.complaints.length + (batch.cartDeliveries?.length ?? 0);
  return { subject: `${subject} (${count} ${count === 1 ? 'report' : 'reports'})`, text };
}
