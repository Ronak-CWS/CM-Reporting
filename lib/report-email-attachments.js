import { dailyBlockedCallAttachments } from './report-attachment.js';
import { dailyBlockedCallWorkbook } from './blocked-call-workbook.ts';
import { reportWorkbook } from './report-workbook.ts';
import { reportPeriodLabel } from './email-report-options.ts';
import { emailReportFormats } from './report-email-settings.js';
import { reportAttachmentLimitBytes, reportSizeError } from './report-limits.js';

/** @param {import('node:sqlite').DatabaseSync} database @param {string} directory
 * @param {import('./email-report-data.ts').EmailReportBatch} batch @param {string[]} formats */
export async function emailReportAttachments(database, directory, batch, formats) {
  const selected = emailReportFormats(formats);
  const { period, complaints } = batch;
  const blockedRecords = batch.blockedRecords ?? batch.blockedIds;
  const limit = reportAttachmentLimitBytes();
  let remaining = limit;
  let complaintFile;
  if (selected.includes('complaints-xlsx')) {
    const content = Buffer.from(await reportWorkbook('complaints', complaints, period.startDate, period.endDate));
    complaintFile = { filename: `complaints-${reportPeriodLabel(period, '_to_')}.xlsx`, content,
      contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
    remaining -= content.length;
    if (remaining < 0) throw reportSizeError('The complaints workbook exceeds the total email size limit.');
  }
  const blockedFormats = selected.filter(format => format !== 'complaints-xlsx');
  const attachments = [];
  for (const format of blockedFormats) {
    const build = format === 'pdf' ? dailyBlockedCallAttachments : dailyBlockedCallWorkbook;
    attachments.push(...await build(database, directory, blockedRecords, period, Math.floor(remaining / blockedFormats.length)));
  }
  if (complaintFile) attachments.push(complaintFile);
  if (attachments.reduce((sum, item) => sum + item.content.length, 0) > limit) {
    throw reportSizeError('The selected report attachments exceed the total email size limit.');
  }
  return attachments;
}
