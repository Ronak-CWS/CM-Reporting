import { effectiveRegion, REPORT_REGIONS, type ReportRegion } from './report-regions.ts';
import ExcelJS from 'exceljs';
import { blockedCallDetailRows, cleanReportText, dailyBlockedCallReports } from './blocked-call-report.js';
import { reportImageBudget, reportPhotoCopies } from './report-attachment.js';
import { reportAttachmentLimitBytes, reportSizeError } from './report-limits.js';
import { asReportPeriod, reportPeriodLabel, type ReportPeriod } from './email-report-options.ts';
import type { BlockedCallSnapshot } from './email-report-data.ts';
import type { DatabaseSync } from 'node:sqlite';

const GREEN = 'FF0A5947';
const INK = 'FF203139';
const PALE = 'FFEBF4EF';
// OOXML 1 is US Letter; ExcelJS omits Letter from its TypeScript enum.
const LETTER = 1 as ExcelJS.PaperSize;

function wrap(value: string, width: number) {
  const result: string[] = [];
  for (const paragraph of cleanReportText(value).split(/\r?\n/)) {
    let remaining = paragraph;
    while (remaining.length > width) {
      const space = remaining.lastIndexOf(' ', width);
      const end = space > width / 2 ? space : width;
      result.push(remaining.slice(0, end));
      remaining = remaining.slice(end + (remaining[end] === ' ' ? 1 : 0));
    }
    result.push(remaining);
  }
  return result;
}

async function addBlockedSheet(workbook: ExcelJS.Workbook, region: ReportRegion, entries: ReturnType<typeof dailyBlockedCallReports>,
  period: ReportPeriod, directory: string, imageBudget: number) {
  const multiDay = period.startDate !== period.endDate;
  const sheet = workbook.addWorksheet(region, {
    properties: { tabColor: { argb: GREEN } },
    views: [{ state: 'frozen', xSplit: 1, ySplit: 4, showGridLines: false }],
    pageSetup: { paperSize: LETTER, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0,
      printTitlesRow: '1:3', margins: { left: .35, right: .35, top: .35, bottom: .35, header: .15, footer: .15 } },
  });
  sheet.columns = [25, multiDay ? 22 : 12, 19, 27, 23, 17, 15, 10, 8, 8, 8, 8].map(width => ({ width }));
  sheet.getRow(1).height = 7;
  sheet.getRow(2).height = 23;
  sheet.getCell('A2').value = multiDay ? 'Blocked-call report' : 'Daily blocked-call report';
  sheet.getCell('A2').font = { name: 'Arial', size: 15, bold: true, color: { argb: GREEN } };
  const photoCount = entries.reduce((total, entry) => total + entry.photos.length, 0);
  sheet.getCell('A3').value = `${reportPeriodLabel(period)}. ${entries.length} calls. ${photoCount} photos. Times: America/Edmonton.`;
  sheet.getCell('A3').font = { name: 'Arial', size: 10, color: { argb: INK } };
  sheet.getRow(3).height = 20;
  sheet.headerFooter.oddFooter = '&LCM Reporting&RPage &P of &N';
  const header = sheet.getRow(4);
  header.values = ['Reference', multiDay ? 'Date and time' : 'Time', 'Community', 'Location', 'Reason', 'Reported by', 'Status / priority', 'Photos'];
  header.height = 28;
  header.eachCell((cell) => {
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: GREEN } };
    cell.font = { name: 'Arial', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.alignment = { wrapText: true, vertical: 'middle', horizontal: 'center' };
  });
  let detailRow = 6 + entries.length;
  let pageHeight = 0;
  const usableHeight = 660;
  function band(reference: string, continued = false) {
    const row = sheet.getRow(detailRow);
    sheet.mergeCells(detailRow, 1, detailRow, 12);
    row.getCell(1).value = reference + (continued ? ' (continued)' : '');
    row.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: PALE } };
    row.getCell(1).font = { name: 'Arial', size: 10, bold: true, color: { argb: GREEN } };
    row.getCell(1).alignment = { vertical: 'middle' };
    row.height = 21;
    detailRow++; pageHeight += 21;
  }
  function nextPage(reference: string) {
    sheet.getRow(detailRow - 1).addPageBreak();
    pageHeight = 0;
    band(reference, true);
  }
  for (const [index, entry] of entries.entries()) {
    const { report, blockage } = entry;
    const fields = blockedCallDetailRows(entry).flatMap((fields) => {
      const lines = fields.map(([label, value]) => wrap(`${label}: ${value}`, fields.length === 2 ? 55 : 112));
      const count = Math.max(...lines.map((lines) => lines.length));
      const rows = [];
      // Split exceptionally long notes into readable rows; Excel caps row height.
      for (let start = 0; start < count; start += 24) {
        const values = lines.map((lines) => lines.slice(start, start + 24).join('\n'));
        rows.push({ values, height: Math.min(24, count - start) * 12.5 + 3 });
      }
      return rows;
    });
    const photos = await reportPhotoCopies(entry, directory, imageBudget);
    const columns = photos.length <= 2 ? 2 : 3;
    const imageHeight = columns === 2 ? 130 : 104;
    const imageRows = [];
    for (let start = 0; start < photos.length; start += columns) {
      const items = photos.slice(start, start + columns).map((photo, offset) => ({
        photo, caption: wrap(`Photo ${start + offset + 1}: ${photo.file_name}`, columns === 2 ? 55 : 35),
      }));
      imageRows.push({ items, captionHeight: Math.max(...items.map((item) => item.caption.length)) * 11 + 3 });
    }
    const height = 21 + fields.reduce((sum, row) => sum + row.height, 0) +
      imageRows.reduce((sum, row) => sum + imageHeight + row.captionHeight, 0) + 8;
    if (pageHeight && pageHeight + Math.min(height, usableHeight) > usableHeight) {
      sheet.getRow(detailRow - 1).addPageBreak(); pageHeight = 0;
    }
    const anchorRow = detailRow;
    band(cleanReportText(report.reference_number));
    for (const field of fields) {
      if (pageHeight + field.height > usableHeight) nextPage(report.reference_number);
      sheet.getRow(detailRow).height = field.height;
      field.values.forEach((value, column) => {
        const span = 12 / field.values.length;
        const first = column * span + 1;
        sheet.mergeCells(detailRow, first, detailRow, first + span - 1);
        const cell = sheet.getCell(detailRow, first);
        cell.value = value;
        cell.font = { name: 'Arial', size: 10, color: { argb: INK } };
        cell.alignment = { wrapText: true, vertical: 'top' };
      });
      detailRow++; pageHeight += field.height;
    }
    for (const imageRow of imageRows) {
      if (pageHeight + imageHeight + imageRow.captionHeight > usableHeight) nextPage(report.reference_number);
      sheet.getRow(detailRow).height = imageHeight;
      sheet.getRow(detailRow + 1).height = imageRow.captionHeight;
      for (const [column, item] of imageRow.items.entries()) {
        const span = 12 / columns;
        const availableWidth = Array.from({ length: span }, (_, offset) =>
          (sheet.getColumn(column * span + offset + 1).width ?? 8) * 7 + 5).reduce((sum, width) => sum + width, 0) - 10;
        const scale = Math.min(availableWidth / item.photo.width, imageHeight * 4 / 3 / item.photo.height);
        const width = item.photo.width * scale;
        const heightPx = item.photo.height * scale;
        const imageId = workbook.addImage({ buffer: item.photo.content as unknown as ExcelJS.Buffer, extension: 'jpeg' });
        sheet.addImage(imageId, { tl: { col: column * span + 0.04, row: detailRow - 1 },
          ext: { width, height: heightPx }, editAs: 'oneCell' });
        sheet.mergeCells(detailRow + 1, column * span + 1, detailRow + 1, (column + 1) * span);
        const cell = sheet.getCell(detailRow + 1, column * span + 1);
        cell.value = item.caption.join('\n');
        cell.font = { name: 'Arial', size: 9, color: { argb: 'FF616F75' } };
        cell.alignment = { wrapText: true, vertical: 'top' };
      }
      detailRow += 2; pageHeight += imageHeight + imageRow.captionHeight;
    }
    sheet.getRow(detailRow++).height = 8;
    pageHeight += 8;
    const row = sheet.getRow(5 + index);
    row.values = [
      { text: cleanReportText(report.reference_number), hyperlink: `#'${region}'!A${anchorRow}` },
      new Date(`${report.occurred_at.slice(0, 19)}Z`), report.registered_community,
      report.site_address || report.customer_address, blockage.reason_label, report.employee_name,
      `${report.status} / ${report.priority}`, photos.length,
    ];
    row.height = 30;
    row.eachCell((cell, column) => {
      cell.font = { name: 'Arial', size: 10, color: { argb: column === 1 ? GREEN : INK }, underline: column === 1 };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: index % 2 ? 'FFF4F7F5' : 'FFFFFFFF' } };
      cell.alignment = { wrapText: true, vertical: 'middle', horizontal: column === 8 ? 'right' : 'left' };
    });
    row.getCell(2).numFmt = multiDay ? 'yyyy-mm-dd hh:mm' : 'hh:mm';
    // Summary cells must remain fully readable for unusually long addresses.
    const longest = [report.reference_number, '', report.registered_community, report.site_address || report.customer_address,
      blockage.reason_label, report.employee_name, `${report.status} / ${report.priority}`, '']
      .reduce((lines, value, column) => Math.max(lines, wrap(String(value || ''), Math.max(8, (sheet.getColumn(column + 1).width || 12) - 4)).length), 1);
    row.height = Math.max(30, Math.min(409, longest * 12.5 + 5));
  }
  if (!entries.length) {
    sheet.getCell('A5').value = 'No blocked calls recorded for the selected dates.';
  } else {
    sheet.getRow(entries.length + 4).addPageBreak();
  }
  sheet.autoFilter = { from: 'A4', to: `H${Math.max(4, entries.length + 4)}` };
  sheet.pageSetup.printArea = `A1:L${Math.max(4, detailRow - 1)}`;
}

/** Photo-inclusive daily workbook; existing register exports remain available. */
export async function dailyBlockedCallWorkbook(database: DatabaseSync, directory: string, records: string[] | BlockedCallSnapshot[], day: string | ReportPeriod, maxReportBytes = reportAttachmentLimitBytes()) {
  try {
    const period = asReportPeriod(day);
    const multiDay = period.startDate !== period.endDate;
    const title = multiDay ? 'Blocked-call report' : 'Daily blocked-call report';
    const label = reportPeriodLabel(period);
    const entries = dailyBlockedCallReports(database, records, period);
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'Collective Waste Solutions';
    workbook.title = `${title} - ${label}`;
    const imageBudget = reportImageBudget(entries, maxReportBytes);
    for (const region of REPORT_REGIONS) {
      const matches = entries.filter(({ report }) => effectiveRegion(report.region, String(report.registered_community), String(report.employee_title)) === region);
      await addBlockedSheet(workbook, region, matches, period, directory, imageBudget);
    }
    const content = Buffer.from(await workbook.xlsx.writeBuffer());
    if (content.length > maxReportBytes) throw reportSizeError(`Prepared Excel report is ${content.length} bytes; the attachment limit is ${maxReportBytes} bytes.`);
    return [{ filename: `blocked-calls-${reportPeriodLabel(period, '_to_')}.xlsx`, content,
      contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }];
  } catch (error) {
    throw Object.assign(new Error('The Excel report could not be prepared with all of its photos.', { cause: error }), { code: 'EATTACHMENT' });
  }
}
