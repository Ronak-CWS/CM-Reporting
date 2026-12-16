import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { PDFDocument, rgb } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import sharp from 'sharp';
import decodeHeic from 'heic-decode';
import { privatePhotoPath } from './photo-path.ts';
import { REPORT_REGIONS } from './report-regions.ts';
import { blockedCallRegion, blockedCallReport, dailyBlockedCallReports, blockedCallDetailRows, cleanReportText } from './blocked-call-report.js';
import { asReportPeriod, reportPeriodLabel } from './email-report-options.ts';
import { reportAttachmentLimitBytes, reportSizeError } from './report-limits.js';

export const MAX_REPORT_PHOTO_BYTES = 600 * 1024;
// Start close to the available image budget so busy days do not encode every
// photo at several sizes that cannot fit. Preserve detail down to 384 pixels;
// never silently omit evidence or shrink it without a lower bound.
const IMAGE_PROFILES = [
  { size: 1600, quality: 80, minimumBudget: 300 * 1024 },
  { size: 1280, quality: 72, minimumBudget: 180 * 1024 },
  { size: 1024, quality: 60, minimumBudget: 100 * 1024 },
  { size: 800, quality: 50, minimumBudget: 60 * 1024 },
  { size: 640, quality: 45, minimumBudget: 30 * 1024 },
  { size: 512, quality: 42, minimumBudget: 18 * 1024 },
  { size: 384, quality: 38, minimumBudget: 0 },
];
const INK = rgb(0.12, 0.19, 0.22);
const GREEN = rgb(0.04, 0.35, 0.28);
const MUTED = rgb(0.38, 0.43, 0.46);
let fontBytes;

function attachmentError(cause) {
  return Object.assign(new Error('The report PDF could not be prepared with all of its photos.', { cause }), { code: 'EATTACHMENT' });
}

// Decode only the first frame of animated images; never modify stored evidence.
export async function emailPhoto(bytes, contentType, targetBytes = MAX_REPORT_PHOTO_BYTES, maxBytes = targetBytes) {
  let source = bytes;
  const options = { limitInputPixels: 100000000, animated: false };
  if (['image/heic', 'image/heif'].includes(contentType)) {
    const images = await decodeHeic.all({ buffer: bytes });
    try {
      const first = images[0];
      if (!first || first.width * first.height > options.limitInputPixels) throw attachmentError(new Error('HEIC photo has no usable frame or exceeds 100 million pixels.'));
      const decoded = await first.decode();
      source = Buffer.from(decoded.data.buffer, decoded.data.byteOffset, decoded.data.byteLength);
      options.raw = { width: decoded.width, height: decoded.height, channels: 4 };
    } finally { images.dispose(); }
  }
  const target = Math.min(targetBytes, maxBytes);
  const firstProfile = IMAGE_PROFILES.findIndex(({ minimumBudget }) => target >= minimumBudget);
  for (const { size, quality, minimumBudget } of IMAGE_PROFILES.slice(Math.max(0, firstProfile))) {
    const result = await sharp(source, options)
      .rotate().resize(size, size, { fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' }).jpeg({ quality, mozjpeg: true }).toBuffer();
    // At the smallest readable size, a detailed photo can use space saved by
    // simpler photos. The finished report and the combined email each have a hard limit.
    if (result.length <= (minimumBudget === 0 ? maxBytes : target)) return result;
  }
  throw attachmentError(reportSizeError(`The resized photo exceeds the ${maxBytes}-byte image budget within the configured report limit.`));
}

/** Resized copies only: the saved evidence files are never changed. */
export async function reportPhotoCopies(entry, directory, targetBytes = MAX_REPORT_PHOTO_BYTES, maxBytes = targetBytes) {
  const result = [];
  for (const photo of entry.photos) {
    const original = await readFile(privatePhotoPath(directory, photo.storage_key));
    if (!original.length || original.length > 10 * 1024 * 1024) throw attachmentError(new Error('Saved photo is empty or exceeds the 10 MiB upload limit.'));
    const content = await emailPhoto(original, photo.content_type, targetBytes, maxBytes);
    const { width, height } = await sharp(content).metadata();
    result.push({ ...photo, content, width, height });
  }
  return result;
}

export function reportImageBudget(entries, maxReportBytes = reportAttachmentLimitBytes(), targetReportBytes = maxReportBytes) {
  const photoCount = entries.reduce((count, entry) => count + entry.photos.length, 0);
  // Estimate space for the font and record text to choose a quality profile.
  // A tight estimate starts at the smallest profile. The finished file decides whether it fits.
  const overhead = 131072 + entries.length * 4096;
  if (maxReportBytes <= 0) throw attachmentError(reportSizeError('There is no attachment space left for the report.'));
  const imageBytes = Math.min(targetReportBytes, maxReportBytes) - overhead;
  return Math.max(1, Math.min(MAX_REPORT_PHOTO_BYTES, Math.floor(imageBytes / Math.max(1, photoCount))));
}

// Share one allowance across both regions and stop loading evidence as soon as
// its JPEG copies exceed the entire file budget. The renderer checks the finished file.
export function createReportPhotoReader(entries, directory, maxReportBytes, targetReportBytes = maxReportBytes) {
  const targetBytes = entries.length ? reportImageBudget(entries, maxReportBytes, targetReportBytes) : MAX_REPORT_PHOTO_BYTES;
  let remaining = maxReportBytes;
  return async (entry) => {
    const photos = await reportPhotoCopies(entry, directory, targetBytes, Math.min(remaining, MAX_REPORT_PHOTO_BYTES));
    for (const photo of photos) remaining -= photo.content.length;
    if (remaining < 0) throw reportSizeError('The report photos exceed the attachment size limit.');
    return photos;
  };
}

async function compactBlockedCallPdf(groups, title, context, readPhotos, maxReportBytes = reportAttachmentLimitBytes()) {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  fontBytes ||= readFile(path.join(process.cwd(), 'assets', 'fonts', 'NotoSans-Regular.woff'));
  const font = await pdf.embedFont(await fontBytes, { subset: true });
  pdf.setTitle(title);
  pdf.setAuthor('Collective Waste Solutions');
  pdf.setSubject('Blocked-call details and photo evidence');
  const margin = 32, width = 548, bottom = 46;
  const pageWidth = 612, pageHeight = 792, headerHeight = 96;
  const photoColumnWidth = 190, columnGap = 16, detailWidth = width - photoColumnWidth - columnGap;
  let page, y;
  const lineHeight = 11.5, size = 9;
  function lines(value, textSize, availableWidth) {
    const result = [];
    for (const paragraph of cleanReportText(value).split(/\r?\n/)) {
      let line = '';
      for (const char of paragraph) {
        if (line && font.widthOfTextAtSize(line + char, textSize) > availableWidth) {
          const split = line.lastIndexOf(' ');
          if (split > line.length / 2) {
            result.push(line.slice(0, split)); line = line.slice(split + 1) + char;
          } else { result.push(line); line = char; }
        } else line += char;
      }
      result.push(line);
    }
    return result;
  }
  function draw(value, x, baseline, textSize = size, color = INK) {
    if (value) page.drawText(value, { x, y: baseline, size: textSize, font, color });
  }
  function newPage(height = pageHeight, region = '') {
    page = pdf.addPage([pageWidth, height]);
    page.drawRectangle({ x: 0, y: height - 8, width: pageWidth, height: 8, color: GREEN });
    draw('COLLECTIVE WASTE SOLUTIONS', margin, height - 32, 9, GREEN);
    draw(region, pageWidth - margin - font.widthOfTextAtSize(region, 10), height - 32, 10, GREEN);
    draw(title, margin, height - 54, 18, GREEN);
    draw(context, margin, height - 72, 9, MUTED);
    page.drawLine({ start: { x: margin, y: height - 83 }, end: { x: 580, y: height - 83 }, thickness: .5, color: rgb(.8, .84, .83) });
    y = height - headerHeight;
  }
  function heading(reference) {
    const wrapped = lines(reference, 10, width - 12);
    const height = wrapped.length * 13 + 8;
    page.drawRectangle({ x: margin, y: y - height, width, height, color: rgb(.92, .96, .94) });
    wrapped.forEach((line, index) => draw(line, margin + 6, y - 14 - index * 13, 10, GREEN));
    y -= height + 5;
  }
  async function renderEntry(entry, region) {
    const reference = cleanReportText(entry.report.reference_number);
    const rows = blockedCallDetailRows(entry).map((row) => {
      const cellWidth = row.length === 2 ? (detailWidth - 14) / 2 : detailWidth;
      const cells = row.map(([label, value]) => lines(label + ': ' + value, size, cellWidth));
      return { cells, cellWidth, count: Math.max(...cells.map((cell) => cell.length)) };
    });
    const photos = await readPhotos(entry);
    const columns = photos.length === 1 ? 1 : 2;
    const photoWidth = (photoColumnWidth - (columns - 1) * 10) / columns;
    const photoHeight = columns === 1 ? 112 : 100;
    const photoRows = [];
    for (let start = 0; start < photos.length; start += columns) {
      const items = photos.slice(start, start + columns).map((photo, index) => ({
        photo, caption: lines('Photo ' + (start + index + 1) + ': ' + photo.file_name, 7.5, photoWidth),
      }));
      photoRows.push({ items, height: photoHeight + Math.max(...items.map((item) => item.caption.length)) * 9 + 5 });
    }
    const headingHeight = lines(reference, 10, width - 12).length * 13 + 13;
    const bodyHeight = Math.max(rows.reduce((sum, row) => sum + row.count * lineHeight + 2, 0),
      photoRows.reduce((sum, row) => sum + row.height, 0));
    const height = headingHeight + bodyHeight + 8;
    // Place a whole record, including every photo and caption, before drawing.
    // Exceptional notes get one taller page instead of tiny text, truncation or
    // continuation pages. Ordinary records retain US Letter pages.
    if (!page || y - height < bottom) newPage(Math.max(pageHeight, Math.ceil(headerHeight + height + bottom)), region);
    const recordTop = y;
    heading(reference);
    let detailY = y;
    let photoY = y;
    for (const row of rows) {
      for (let index = 0; index < row.count; index++) {
        row.cells.forEach((cell, column) => draw(cell[index], margin + column * (row.cellWidth + 14), detailY - 9));
        detailY -= lineHeight;
      }
      detailY -= 2;
    }
    for (const row of photoRows) {
      for (const [column, item] of row.items.entries()) {
        const image = await pdf.embedJpg(item.photo.content);
        const dimensions = image.scaleToFit(photoWidth, photoHeight);
        const x = margin + detailWidth + columnGap + column * (photoWidth + 10);
        page.drawImage(image, { x: x + (photoWidth - dimensions.width) / 2,
          y: photoY - dimensions.height, width: dimensions.width, height: dimensions.height });
        item.caption.forEach((line, index) => draw(line, x, photoY - photoHeight - 9 - index * 9, 7.5, MUTED));
      }
      photoY -= row.height;
    }
    y = recordTop - height;
  }
  // Reserve page one, then fill in the ranges after actual record and photo layout.
  const hasIndex = Boolean(groups[0]?.region);
  if (hasIndex) newPage();
  const indexPage = page;
  const ranges = [];
  for (const { region, entries } of groups) {
    page = undefined;
    const first = pdf.getPageCount() + 1;
    for (const entry of entries) await renderEntry(entry, region);
    ranges.push({ region, count: entries.length, first, last: pdf.getPageCount() });
  }

  if (indexPage) {
    page = indexPage;
    draw('Regional index', margin, pageHeight - 128, 20, GREEN);
    const tableTop = pageHeight - 153;
    page.drawRectangle({ x: margin, y: tableTop - 28, width, height: 28, color: GREEN });
    const white = rgb(1, 1, 1);
    draw('Region', margin + 12, tableTop - 18, 10, white);
    draw('Blocked calls', 340, tableTop - 18, 10, white);
    draw('Pages', 470, tableTop - 18, 10, white);
    ranges.forEach(({ region, count, first, last }, index) => {
      const top = tableTop - 28 - index * 43;
      if (index % 2 === 0) page.drawRectangle({ x: margin, y: top - 43, width, height: 43, color: rgb(.94, .97, .95) });
      draw(region, margin + 12, top - 26, 12);
      draw(String(count), 340, top - 26, 11);
      draw(count ? first === last ? String(first) : first + ' to ' + last : 'No calls', 470, top - 26, 11);
      page.drawLine({ start: { x: margin, y: top - 43 }, end: { x: margin + width, y: top - 43 }, thickness: .5, color: rgb(.80, .85, .83) });
    });
  }

  const pages = pdf.getPages();
  pages.forEach((item, index) => {
    item.drawLine({ start: { x: margin, y: 33 }, end: { x: 580, y: 33 }, thickness: .5, color: rgb(.8, .84, .83) });
    item.drawText('CM Reporting', { x: margin, y: 20, size: 8, font, color: MUTED });
    const number = (index + 1) + ' / ' + pages.length;
    item.drawText(number, { x: 580 - font.widthOfTextAtSize(number, 8), y: 20, size: 8, font, color: MUTED });
  });
  const content = Buffer.from(await pdf.save());
  if (content.length > maxReportBytes) throw attachmentError(reportSizeError(`Prepared PDF is ${content.length} bytes; the attachment limit is ${maxReportBytes} bytes.`));
  return content;
}

/** Compact individual report with all saved photos embedded. */
export async function blockedCallAttachments(database, directory, reportId, maxImageBytes = MAX_REPORT_PHOTO_BYTES) {
  try {
    const entry = blockedCallReport(database, reportId);
    if (!entry) return [];
    const content = await compactBlockedCallPdf([{ entries: [entry] }], 'Blocked-call report',
      'Times: America/Edmonton. ' + entry.photos.length + ' photos.',
      entry => reportPhotoCopies(entry, directory, maxImageBytes));
    const filename = String(entry.report.reference_number).replace(/[^a-zA-Z0-9_-]/g, '_') + '-blocked-call.pdf';
    return [{ filename, content, contentType: 'application/pdf' }];
  } catch (error) { throw attachmentError(error); }
}

/** Build one attachment for the entire selected period and its photo evidence. */
export async function dailyBlockedCallAttachments(database, directory, reportIds, day, maxReportBytes = reportAttachmentLimitBytes(), targetReportBytes = maxReportBytes) {
  try {
    const entries = dailyBlockedCallReports(database, reportIds, day);
    const photoCount = entries.reduce((count, entry) => count + entry.photos.length, 0);
    const period = asReportPeriod(day);
    const title = period.startDate === period.endDate ? 'Daily blocked-call report' : 'Blocked-call report';
    const groups = REPORT_REGIONS.map(region => ({ region, entries: entries.filter(entry => blockedCallRegion(entry) === region) }));
    const content = await compactBlockedCallPdf(groups, title,
      reportPeriodLabel(period) + '   |   America/Edmonton   |   ' + entries.length + ' calls   |   ' + photoCount + ' photos',
      createReportPhotoReader(entries, directory, maxReportBytes, targetReportBytes), maxReportBytes);
    return [{ filename: 'blocked-calls-' + reportPeriodLabel(period, '_to_') + '.pdf', content, contentType: 'application/pdf' }];
  } catch (error) { throw attachmentError(error); }
}
