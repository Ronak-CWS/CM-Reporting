import { effectiveRegion } from './report-regions.ts';
import { asReportPeriod } from './email-report-options.ts';

export function blockedCallRegion({ report }) {
  return effectiveRegion(report.region, String(report.registered_community ?? ''), String(report.employee_title ?? ''));
}

/** Shared saved values for the PDF and photo-inclusive Excel report. */
export function blockedCallMetadata(database, id) {
  const report = database.prepare('SELECT * FROM report_records WHERE id = ?').get(id);
  if (!report) throw new Error('Report not found.');
  const blockage = database.prepare('SELECT * FROM report_blockages WHERE record_id = ?').get(id);
  return report.record_type === 'daily' && blockage ? { report, blockage } : null;
}

export function blockedCallReport(database, selection) {
  // New email batches carry the saved values from scheduling time. Older batches and direct downloads use the ID.
  const metadata = typeof selection === 'string' ? blockedCallMetadata(database, selection) : selection;
  if (!metadata) return null;
  const { report, blockage } = metadata;
  const photos = database.prepare('SELECT * FROM report_photos WHERE record_id = ? ORDER BY position, id').all(report.id);
  if (!photos.length || photos.length > 6) throw new Error('Report evidence is incomplete.');
  return { report, blockage, photos };
}

export function dailyBlockedCallReports(database, ids, day) {
  const { startDate, endDate } = asReportPeriod(day);
  if (![startDate, endDate].every(date => /^\d{4}-\d{2}-\d{2}$/.test(date)) || startDate > endDate) throw new Error('Invalid report dates.');
  return [...new Set(ids)].map((id) => {
    const entry = blockedCallReport(database, id);
    const occurred = entry?.report.occurred_at.slice(0, 10);
    if (!entry || !occurred || occurred < startDate || occurred > endDate) throw new Error('Report is outside the requested dates.');
    return entry;
  });
}

export function cleanReportText(value) {
  return String(value ?? '').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').replace(/\t/g, '    ');
}

/** Rows contain one full-width field or two side-by-side fields. */
export function blockedCallDetailRows({ report, blockage }) {
  const joined = (values, separator = ' / ') => values.filter(Boolean).join(separator);
  return [
    [['Location', report.site_address || report.customer_address]],
    [['Community', report.registered_community], ['Route / service', joined([report.route_number, report.service_type])]],
    [['Occurred', report.occurred_at.replace('T', ' ')], ['Reported by', report.employee_name]],
    [['Status / priority', joined([report.status, report.priority])],
      ['Blockage', `${blockage.scope === 'street' ? 'Street' : 'Pickup'} - ${blockage.reason_label}`]],
    [['Street section', joined([blockage.street_from, blockage.street_to], ' to ')], ['Vehicle plates', blockage.vehicle_plates]],
    [['Description', report.issue_description]],
    [['Root cause', report.root_cause !== blockage.reason_label ? report.root_cause : '']],
    [['Notes', blockage.notes !== report.issue_description ? blockage.notes : '']],
    [['Corrective action', report.corrective_action]],
    [['Assigned to', report.assigned_to]],
    [['Resolution', report.resolution_description]],
    [['Resolution due', report.resolution_due_at], ['Resolved at', report.resolved_at]],
  ].map((row) => row.filter(([, value]) => Boolean(value)).map(([label, value]) => [label, cleanReportText(value)]))
    .filter((row) => row.length);
}
