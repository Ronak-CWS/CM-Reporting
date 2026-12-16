import { dailyBlockedCallAttachments } from './report-attachment.js';
import { dailyBlockedCallWorkbook } from './blocked-call-workbook.ts';
import { cartDeliveryWorkbook } from './cart-delivery-workbook.ts';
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
  const blockedFormats = selected.filter(format => format === 'pdf' || format === 'xlsx');
  let cartFile;
  if (selected.includes('cart-delivery-xlsx')) {
    const carts = batch.cartDeliveries ?? [];
    // Allow for the headers of every selected file, then share the image budget
    // by photo count so a small cart register leaves room for busy collection days.
    const base = Math.min(256 * 1024, remaining / (blockedFormats.length + 1));
    const photos = carts.length + blockedFormats.length * batch.photoCount;
    const budget = blockedFormats.length ? Math.floor(base +
      (remaining - base * (blockedFormats.length + 1)) * carts.length / Math.max(1, photos)) : remaining;
    cartFile = await cartDeliveryWorkbook(directory, carts, period, remaining, budget);
    remaining -= cartFile.content.length;
  }
  const attachments = [];
  const targetPerFile = Math.floor(remaining / Math.max(1, blockedFormats.length));
  for (const format of blockedFormats) {
    const build = format === 'pdf' ? dailyBlockedCallAttachments : dailyBlockedCallWorkbook;
    const [file] = await build(database, directory, blockedRecords, period, remaining, targetPerFile);
    attachments.push(file);
    remaining -= file.content.length;
  }
  if (complaintFile) attachments.push(complaintFile);
  if (cartFile) attachments.push(cartFile);
  if (attachments.reduce((sum, item) => sum + item.content.length, 0) > limit) {
    throw reportSizeError('The selected report attachments exceed the total email size limit.');
  }
  return attachments;
}
