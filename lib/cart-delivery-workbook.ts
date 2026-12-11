import { effectiveRegion, REPORT_REGIONS, type ReportRegion } from './report-regions.ts';
import ExcelJS from 'exceljs';
import { CART_ACTION_LABELS } from './cart-delivery.ts';
import type { CartReportEntry } from './cart-delivery-report.ts';
import { reportPeriodLabel, type ReportPeriod } from './email-report-options.ts';
import { edmontonTimestamp } from './report-time.ts';
import { reportImageBudget, reportPhotoCopies } from './report-attachment.js';
import { reportSizeError } from './report-limits.js';

async function addCartSheet(workbook: ExcelJS.Workbook, region: ReportRegion, entries: CartReportEntry[], period: ReportPeriod, directory: string, imageBudget: number) {
  const sheet = workbook.addWorksheet(region, {
    views: [{ state: 'frozen', xSplit: 1, ySplit: 4, showGridLines: false }],
    pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: '1:4' },
  });
  sheet.columns = [22, 25, 20, 23, 42, 28, 28, 24, 29].map(width => ({ width }));
  sheet.mergeCells('A1:I1');
  sheet.getCell('A1').value = workbook.title;
  sheet.getCell('A1').font = { name: 'Aptos', size: 16, bold: true, color: { argb: 'FF173C50' } };
  sheet.getRow(1).height = 29;
  sheet.mergeCells('A2:I2');
  sheet.getCell('A2').value = `${reportPeriodLabel(period)}  |  ${entries.length} cart ${entries.length === 1 ? 'entry' : 'entries'}  |  Edmonton time`;
  sheet.getCell('A2').font = { name: 'Aptos', size: 11, color: { argb: 'FF536F7D' } };
  sheet.getRow(2).height = 20;
  const header = sheet.getRow(4);
  header.values = ['Reference', 'Recorded (Edmonton)', 'Action', 'Community', 'Service address', 'RPC#', 'Old bin RPC#', 'Recorded by', 'Cart photo'];
  header.height = 25;
  header.eachCell(cell => {
    cell.font = { name: 'Aptos', bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF173C50' } };
    cell.alignment = { vertical: 'middle', indent: 1 };
  });
  for (const entry of entries) {
    const time = edmontonTimestamp(new Date(entry.recordedAt)).slice(0, 19);
    const row = sheet.addRow([entry.referenceNumber, new Date(time + 'Z'), CART_ACTION_LABELS[entry.action],
      entry.registeredCommunity, entry.siteAddress, entry.rpcNumber, entry.replacedBinRpcNumber ?? null, entry.recordedBy]);
    row.height = 86;
    row.eachCell(cell => {
      cell.font = { name: 'Aptos', size: 11, color: { argb: 'FF173C50' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: row.number % 2 ? 'FFFFFFFF' : 'FFF0F7F8' } };
      cell.alignment = { vertical: 'middle', wrapText: true, indent: 1 };
    });
    row.getCell(2).numFmt = 'mmm d, yyyy h:mm AM/PM';
    row.getCell(6).numFmt = '@';
    row.getCell(7).numFmt = '@';
    const [photo] = await reportPhotoCopies(entry, directory, imageBudget);
    const scale = Math.min(185 / photo.width, 101 / photo.height);
    const image = workbook.addImage({ buffer: photo.content as unknown as ExcelJS.Buffer, extension: 'jpeg' });
    sheet.addImage(image, { tl: { col: 8.03, row: row.number - 0.95 }, ext: {
      width: photo.width * scale, height: photo.height * scale,
    }, editAs: 'oneCell' });
  }
  sheet.autoFilter = { from: 'A4', to: `I${Math.max(4, sheet.rowCount)}` };
  if (!entries.length) {
    sheet.mergeCells('A5:I5');
    sheet.getCell('A5').value = 'No cart entries were recorded during the selected period.';
    sheet.getRow(5).height = 26;
  }
  sheet.headerFooter.oddFooter = '&LCM Reporting&RPage &P of &N';
}

export async function cartDeliveryWorkbook(directory: string, entries: CartReportEntry[], period: ReportPeriod, maxBytes: number) {
  try {
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'Collective Waste Solutions';
    workbook.title = 'Cart delivery register';
    const imageBudget = entries.length ? reportImageBudget(entries, maxBytes) : 0;
    for (const region of REPORT_REGIONS) {
      const matches = entries.filter(entry => effectiveRegion(entry.region, entry.registeredCommunity) === region);
      await addCartSheet(workbook, region, matches, period, directory, imageBudget);
    }
    const content = Buffer.from(await workbook.xlsx.writeBuffer());
    if (content.length > maxBytes) throw reportSizeError('The cart delivery workbook exceeds its attachment size limit.');
    return { filename: `cart-deliveries-${reportPeriodLabel(period, '_to_')}.xlsx`, content,
      contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
  } catch (cause) {
    throw Object.assign(new Error('The cart delivery workbook could not be prepared with its photos.', { cause }), { code: 'EATTACHMENT' });
  }
}
