import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cloneEmailFixtureReport, createEmailFixture } from './helpers/email-fixture.mjs';
import { PDFDocument } from 'pdf-lib';
import { privatePhotoPath } from '../lib/photo-path';
import * as reportAttachments from '../lib/report-attachment.js';
import { reportSizeError } from '../lib/report-limits.js';
import ExcelJS from 'exceljs';

const runtime = vi.hoisted(() => ({ sqlite: undefined as DatabaseSync | undefined, directory: '' }));
const smtp = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock('../lib/local-storage', async (original) => ({ ...await original<typeof import('../lib/local-storage')>(),
  getLocalStorage: () => ({ sqlite: runtime.sqlite, directory: runtime.directory }) }));
vi.mock('../lib/smtp.js', async (original) => ({ ...await original<typeof import('../lib/smtp.js')>(), sendEmail: smtp.send }));

import { GET, POST, PATCH } from '../app/api/email/blocked-calls/route';
import { GET as download } from '../app/api/email/blocked-calls/report/route';
let fixture: Awaited<ReturnType<typeof createEmailFixture>>;
const request = (method = 'POST', origin = 'https://cm.test', from = 'test-sender@example.invalid', to?: unknown) => new Request('https://cm.test/api/test', {
  method, headers: { origin, 'Content-Type': 'application/json' }, ...(method === 'POST' ? { body: JSON.stringify({ from, to }) } : {}) });

beforeEach(async () => {
  fixture = await createEmailFixture(await mkdtemp(path.join(tmpdir(), 'cm-email-test-')));
  runtime.sqlite = fixture.database;
  runtime.directory = fixture.directory;
  for (const [name, value] of Object.entries({ CM_AUTH_MODE: 'development', CM_PUBLIC_ORIGIN: 'https://cm.test',
    REPORT_EMAIL_ENABLED: 'false', REPORT_EMAIL_CC: '', REPORT_EMAIL_TEST_CC: '', REPORT_EMAIL_TO: 'automatic@example.invalid', REPORT_EMAIL_TEST_TO: 'one@example.invalid,two@example.invalid',
    SMTP_HOST: 'smtp.example.invalid', SMTP_PORT: '25', SMTP_AUTH_MODE: 'none', SMTP_SECURE: 'false',
    SMTP_REQUIRE_TLS: 'true', SMTP_IGNORE_TLS: 'false', EMAIL_FROM: 'sender@example.invalid', EMAIL_TEST_FROM_OPTIONS: 'test-sender@example.invalid,alternate@example.invalid' })) vi.stubEnv(name, value);
  smtp.send.mockReset().mockResolvedValue(undefined);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-10T18:00:00Z'));
});
afterEach(async () => { fixture.database.close(); await rm(fixture.directory, { recursive: true, force: true }); vi.unstubAllEnvs(); vi.useRealTimers(); });

describe('manual blocked-call email', () => {
  const jsonRequest = (payload: object, method = 'POST', origin = 'https://cm.test') => new Request('https://cm.test/api/test', {
    method, headers: { origin, 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  });

  it('previews an empty cart workbook and sends the selected period with its cart photo', async () => {
    const empty = await download(new Request('https://cm.test/api/test?format=cart-delivery-xlsx&day=2026-11-08'));
    expect(empty.status).toBe(200);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(Buffer.from(await empty.arrayBuffer()) as unknown as ExcelJS.Buffer);
    expect(workbook.getWorksheet('Wood Buffalo')?.getCell('A5').text).toContain('No cart entries');
    expect(smtp.send).not.toHaveBeenCalled();
    fixture.database.prepare(`INSERT INTO cart_deliveries (id,action,bin_action,registered_community,site_address,rpc_number,replaced_bin_rpc_number,recorded_at,
      recorded_by,photo_storage_key,photo_name,photo_type,photo_size,request_hash)
      VALUES ('cart','delivered','replaced','Anzac','Test address','000314','000008','2026-11-10T05:55:00.000Z','Driver',?,'cart.png','image/png',1000,'fixture')`).run(fixture.keys[0]);
    const params = { startDate: '2026-11-08', endDate: '2026-11-09' };
    const preview = await download(new Request('https://cm.test/api/test?format=cart-delivery-xlsx&' + new URLSearchParams(params)));
    expect(preview.headers.get('Content-Disposition')).toContain('cart-deliveries-2026-11-08_to_2026-11-09.xlsx');
    await workbook.xlsx.load(Buffer.from(await preview.arrayBuffer()) as unknown as ExcelJS.Buffer);
    const sheet = workbook.getWorksheet('Wood Buffalo')!;
    expect(sheet.getCell('C5').text).toBe('Bin replaced');
    expect(sheet.getCell('F5').text).toBe('000314');
    expect(sheet.getCell('G4').text).toBe('Old bin RPC#');
    expect(sheet.getCell('G5').value).toBe('000008');
    expect(sheet.getCell('I4').text).toBe('Cart photo');
    expect(sheet.getImages()).toHaveLength(1);
    expect(await (await GET(new Request('https://cm.test/api/test?day=2026-11-09'))).json()).toMatchObject({ cartDeliveryCount: 1 });
    const formats = ['pdf', 'xlsx', 'complaints-xlsx', 'cart-delivery-xlsx'];
    expect((await POST(jsonRequest({ from: 'test-sender@example.invalid', ...params, formats }))).status).toBe(200);
    const message = smtp.send.mock.calls[0][0];
    expect(message.attachments).toHaveLength(4);
    expect(message.attachments[3].filename).toBe('cart-deliveries-2026-11-08_to_2026-11-09.xlsx');
    expect(message.text).toContain('1 cart entry');
  });

  it('sends the selected past date with both photo reports in one email to To and CC', async () => {
    fixture.database.prepare("UPDATE report_records SET occurred_at = '2026-11-09T10:00:00-07:00'").run();
    expect(await (await GET(request('GET'))).json()).toMatchObject({ day: '2026-11-10', reportCount: 0 });
    expect(await (await GET(new Request('https://cm.test/api/test?day=2026-11-09'))).json()).toMatchObject({ day: '2026-11-09', reportCount: 1, photoCount: 2 });
    const response = await POST(jsonRequest({ from: 'test-sender@example.invalid', day: '2026-11-09', formats: ['pdf', 'xlsx'],
      to: 'one@example.invalid;two@example.invalid', cc: 'copy@example.invalid; ONE@example.invalid; COPY@example.invalid' }));
    expect(response.status).toBe(200);
    expect(smtp.send).toHaveBeenCalledOnce();
    const message = smtp.send.mock.calls[0][0];
    expect(message).toMatchObject({ to: ['one@example.invalid', 'two@example.invalid'], cc: ['copy@example.invalid'], subject: '[CM Reporting] Blocked calls - 2026-11-09' });
    expect(message.text).toContain('on November 9, 2026');
    expect(message.text).toContain('Blocked-call report (PDF and Excel) includes no set out, non compliances and placement issues.');
    expect(message.text).not.toContain('1 blocked call was recorded');
    expect(message.text).not.toContain('Complaints register');
    expect(message.attachments.map((item: { filename: string }) => item.filename)).toEqual(['blocked-calls-2026-11-09.pdf', 'blocked-calls-2026-11-09.xlsx']);
    expect((await PDFDocument.load(message.attachments[0].content)).getPageCount()).toBe(2);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(message.attachments[1].content);
    expect(workbook.getWorksheet('Southern Alberta')?.getImages()).toHaveLength(2);
    expect(workbook.getWorksheet('Southern Alberta')?.getCell('A3').text).toContain('2026-11-09. 1 calls. 2 photos.');
    vi.stubEnv('BLOCKED_CALL_EMAIL_TIME', '12:20');
    expect(await (await GET(request('GET'))).json()).toMatchObject({ sendAt: '12:20', automatic: { enabled: false, to: ['automatic@example.invalid'], cc: [], formats: ['pdf'] } });
  });

  it('previews and emails all three files for the inclusive Edmonton range', async () => {
    const db = fixture.database;
    await cloneEmailFixtureReport(fixture, { occurred_at: '2026-11-08T23:58:00-07:00', reference_number: 'BLOCK-FIRST' });
    const addComplaint = db.prepare(`INSERT INTO report_records (id, reference_number, record_type, occurred_at, reported_at,
      registered_community, category, employee_name, issue_description, created_at, updated_at)
      VALUES (?, ?, 'complaint', ?, '', 'Test', 'Other', 'Dispatch', 'Details', '', '')`);
    for (const [id, date] of [['before', '2026-11-07T23:59'], ['first', '2026-11-08T00:00'], ['last', '2026-11-10T23:59'], ['after', '2026-11-11T00:00']]) {
      addComplaint.run(id, 'COMPLAINT-' + id, date);
    }
    db.prepare('INSERT INTO report_complaint_details (record_id, category_other_reason) VALUES (?, ?)').run('first', 'Written reason');
    const dates = { startDate: '2026-11-08', endDate: '2026-11-10' };
    const query = new URLSearchParams(dates);
    expect(await (await GET(new Request('https://cm.test/api/test?' + query))).json()).toMatchObject({
      ...dates, reportCount: 2, photoCount: 4, complaintCount: 2,
    });
    const preview = await download(new Request('https://cm.test/api/test?' + query + '&format=complaints-xlsx'));
    expect(preview.headers.get('Content-Disposition')).toContain('complaints-2026-11-08_to_2026-11-10.xlsx');
    expect(smtp.send).not.toHaveBeenCalled();
    const response = await POST(jsonRequest({ from: 'test-sender@example.invalid', ...dates, formats: ['pdf', 'xlsx', 'complaints-xlsx'] }));
    expect(response.status).toBe(200);
    const [message] = smtp.send.mock.calls[0];
    expect(message.text).toContain('from November 8, 2026 through November 10, 2026, inclusive');
    expect(message.text).toContain('Blocked-call report (PDF and Excel) includes no set out, non compliances and placement issues.');
    expect(message.text).not.toContain('2 blocked calls were recorded');
    expect(message.text).toContain('Complaints register (Excel)\nThe register contains 2 complaints');
    expect(message.subject).toContain('Blocked calls and complaints - 2026-11-08 to 2026-11-10');
    expect(message.attachments.map((item: { filename: string }) => item.filename)).toEqual([
      'blocked-calls-2026-11-08_to_2026-11-10.pdf', 'blocked-calls-2026-11-08_to_2026-11-10.xlsx', 'complaints-2026-11-08_to_2026-11-10.xlsx',
    ]);
    expect((await PDFDocument.load(message.attachments[0].content)).getTitle()).toBe('Blocked-call report');
    const blocked = new ExcelJS.Workbook();
    await blocked.xlsx.load(message.attachments[1].content);
    const summary = blocked.getWorksheet('Southern Alberta')!;
    expect(summary.getCell('A5').text).toBe('BLOCK-FIRST');
    expect(summary.getCell('B5').numFmt).toContain('yyyy-mm-dd');
    expect(blocked.getWorksheet('Southern Alberta')?.getImages()).toHaveLength(4);
    for (const buffer of [message.attachments[2].content, Buffer.from(await preview.arrayBuffer())]) {
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(buffer);
      const sheet = workbook.getWorksheet('Southern Alberta')!;
      expect(sheet.getCell('A3').text).toContain('2026-11-08 to 2026-11-10');
      expect([sheet.getCell('A6').text, sheet.getCell('A7').text]).toEqual(['COMPLAINT-last', 'COMPLAINT-first']);
      expect(sheet.actualRowCount).toBeLessThanOrEqual(7);
      expect(sheet.getCell('J7').text).toContain('Written reason');
    }
  });

  it('skips an empty cart-only email without delaying a send of other empty reports', async () => {
    const options = { from: 'test-sender@example.invalid', day: '2026-11-08' };
    const skipped = await POST(jsonRequest({ ...options, formats: ['cart-delivery-xlsx'] }));
    expect(skipped.status).toBe(400);
    expect(await skipped.json()).toMatchObject({ error: expect.stringContaining('No email was sent') });
    expect(smtp.send).not.toHaveBeenCalled();

    const formats = ['pdf', 'xlsx', 'complaints-xlsx', 'cart-delivery-xlsx'];
    const response = await POST(jsonRequest({ ...options, formats }));
    const files = ['blocked-calls-2026-11-08.pdf', 'blocked-calls-2026-11-08.xlsx', 'complaints-2026-11-08.xlsx'];
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ attachmentFilenames: files });
    expect(smtp.send).toHaveBeenCalledOnce();
    const [message] = smtp.send.mock.calls[0];
    expect(message.subject).toBe('[CM Reporting] Blocked calls and complaints - 2026-11-08');
    expect(message.text).not.toMatch(/cart/i);
    expect(message.attachments.map((file: { filename: string }) => file.filename)).toEqual(files);
  });

  it('can send just complaints even when a blocked-call photo is unavailable', async () => {
    await rm(privatePhotoPath(fixture.directory, fixture.keys[0]));
    const response = await POST(jsonRequest({ from: 'test-sender@example.invalid', formats: ['complaints-xlsx'] }));
    expect(response.status).toBe(200);
    const [email] = smtp.send.mock.calls[0];
    expect(email.text).toContain('No complaints were recorded during this period.');
    expect(email.text).not.toContain('Blocked-call report');
    expect(email.subject).toBe('[CM Reporting] Complaints - 2026-11-10');
    expect(email.attachments.map((file: { filename: string }) => file.filename)).toEqual(['complaints-2026-11-10.xlsx']);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(email.attachments[0].content);
    expect(workbook.getWorksheet('Southern Alberta')?.getCell('A6').text).toContain('No records');
  });

  it.each([
    { startDate: '2026-11-09' }, { endDate: '2026-11-09' }, { startDate: '2026-11-10', endDate: '2026-11-08' },
    { startDate: '2026-11-10', endDate: '2026-11-11' }, { startDate: '2026-02-30', endDate: '2026-11-10' },
    { day: '2026-11-08', startDate: '2026-11-09', endDate: '2026-11-10' },
  ])('rejects invalid periods in counts, previews and sends (%#)', async dates => {
    const query = new URLSearchParams(Object.entries(dates));
    const request = new Request('https://cm.test/api/test?' + query);
    expect((await GET(request)).status).toBe(400);
    expect((await download(request)).status).toBe(400);
    expect((await POST(jsonRequest({ from: 'test-sender@example.invalid', ...dates }))).status).toBe(400);
    expect(smtp.send).not.toHaveBeenCalled();
  });

  it('supports Excel alone and clears default CC for a manual send', async () => {
    vi.stubEnv('REPORT_EMAIL_TEST_CC', 'copy@example.invalid');
    const response = await POST(jsonRequest({ from: 'test-sender@example.invalid', formats: ['xlsx'], cc: '' }));
    expect(response.status).toBe(200);
    expect(smtp.send.mock.calls[0][0].attachments.map((item: { filename: string }) => item.filename)).toEqual(['blocked-calls-2026-11-10.xlsx']);
    expect(smtp.send.mock.calls[0][0].cc).toEqual([]);
    expect(smtp.send.mock.calls[0][0].text).toContain('Blocked-call report (Excel) includes no set out, non compliances and placement issues.');
  });

  it.each([{ day: '2026-02-30' }, { day: '2026-11-11' }, { day: '' }, { day: 123 }, { formats: [] }, { formats: ['csv'] }, { formats: 'pdf' }, { cc: 'bad' }, { cc: 'a@example.invalid\r\nBcc:b@example.invalid' }])('rejects invalid dates, attachments and CC before sending (%#)', async (options) => {
    expect((await POST(jsonRequest({ from: 'test-sender@example.invalid', ...options }))).status).toBe(400);
    expect(smtp.send).not.toHaveBeenCalled();
  });

  it('validates the send days and keeps manual Sunday sends independent of the automatic schedule', async () => {
    expect(await (await GET(request('GET'))).json()).toMatchObject({ automatic: { sendDays: ['weekday', 'saturday'] } });
    for (const sendDays of [[], null, 'weekday', ['monday'], ['weekday', 'invalid']]) {
      expect((await PATCH(jsonRequest({ sendDays }, 'PATCH'))).status).toBe(400);
    }
    const saved = await PATCH(jsonRequest({ sendDays: ['saturday', 'weekday'], enabled: true }, 'PATCH'));
    expect(await saved.json()).toMatchObject({ automatic: { sendDays: ['weekday', 'saturday'], enabled: true } });
    vi.setSystemTime(new Date('2026-12-27T23:00:00Z'));
    expect((await POST(request())).status).toBe(200);
    expect(smtp.send).toHaveBeenCalledOnce();
    expect(smtp.send.mock.calls[0][0].subject).toContain('2026-12-27');
  });

  it('saves automatic settings without sending and protects changes from unauthenticated or cross-origin requests', async () => {
    const payload = { enabled: true, to: 'auto1@example.invalid,auto2@example.invalid', cc: 'copy@example.invalid', formats: ['xlsx', 'pdf'] };
    expect((await PATCH(jsonRequest(payload, 'PATCH', 'https://outside.invalid'))).status).toBe(403);
    vi.stubEnv('CM_AUTH_MODE', 'proxy');
    vi.stubEnv('CM_TRUSTED_PROXY_KEY', 'test-only-proxy-key-with-over-thirty-two-characters');
    expect((await PATCH(jsonRequest(payload, 'PATCH'))).status).toBe(401);
    vi.stubEnv('CM_AUTH_MODE', 'development');
    expect((await PATCH(jsonRequest(payload, 'PATCH'))).status).toBe(200);
    expect(await (await GET(request('GET'))).json()).toMatchObject({ automatic: { enabled: true, to: ['auto1@example.invalid', 'auto2@example.invalid'], cc: ['copy@example.invalid'], formats: ['pdf', 'xlsx'] } });
    vi.stubEnv('SMTP_HOST', '');
    expect(await (await PATCH(jsonRequest({ enabled: false }, 'PATCH'))).json()).toMatchObject({ automatic: { enabled: false } });
    expect(process.env.REPORT_EMAIL_ENABLED).toBe('false');
    expect(smtp.send).not.toHaveBeenCalled();
    expect(fixture.database.prepare('SELECT count(*) AS n FROM report_email_outbox').get()?.n).toBe(0);
  });
  it('shows approved recipients and sends the actual PDF even with automatic emails disabled', async () => {
    const settings = await GET(request('GET'));
    expect(await settings.json()).toMatchObject({ day: '2026-11-10', reportCount: 1, photoCount: 2, recipients: ['one@example.invalid', 'two@example.invalid'], senders: ['test-sender@example.invalid', 'alternate@example.invalid'], automatic: { enabled: false } });
    const response = await POST(request());
    expect(await response.json()).toMatchObject({ accepted: ['one@example.invalid', 'two@example.invalid'], failed: [] });
    expect(smtp.send).toHaveBeenCalledTimes(1);
    expect(smtp.send.mock.calls[0][1]).toEqual({ testFrom: 'test-sender@example.invalid' });
    expect(smtp.send.mock.calls[0][0].subject).toBe('[CM Reporting] Blocked calls - 2026-11-10');
    expect((await PDFDocument.load(smtp.send.mock.calls[0][0].attachments[0].content)).getPageCount()).toBe(2);
    expect(fixture.database.prepare('SELECT count(*) AS n FROM report_records').get()?.n).toBe(1);
    expect(fixture.database.prepare('SELECT count(*) AS n FROM report_email_outbox').get()?.n).toBe(0);
    expect((await POST(request())).status).toBe(429);
    expect(smtp.send).toHaveBeenCalledTimes(1);
    const secondSender = await POST(request('POST', 'https://cm.test', 'alternate@example.invalid'));
    expect((await secondSender.json()) as object).toMatchObject({ accepted: ['one@example.invalid', 'two@example.invalid'], failed: [] });
    expect(smtp.send).toHaveBeenCalledTimes(2);
    expect(smtp.send.mock.calls[1][1]).toEqual({ testFrom: 'alternate@example.invalid' });
  });

  it('returns separate accepted and failed recipients without exposing provider errors', async () => {
    smtp.send.mockResolvedValueOnce({ accepted: ['two@example.invalid'], rejected: ['one@example.invalid'] });
    const response = await POST(request());
    expect(await response.json()).toMatchObject({ accepted: ['two@example.invalid'], failed: [{ recipient: 'one@example.invalid', code: 'EENVELOPE' }] });
  });

  it('protects both routes and rejects cross-origin sends and unapproved senders', async () => {
    expect((await POST(request('POST', 'https://outside.invalid'))).status).toBe(403);
    expect(smtp.send).not.toHaveBeenCalled();
    vi.stubEnv('CM_AUTH_MODE', 'proxy');
    vi.stubEnv('CM_TRUSTED_PROXY_KEY', 'test-only-proxy-key-with-over-thirty-two-characters');
    expect((await GET(request('GET'))).status).toBe(401);
    expect((await POST(request())).status).toBe(401);
    expect((await download(request('GET'))).status).toBe(401);
    expect((await download(new Request('https://cm.test/api/test?format=xlsx'))).status).toBe(401);
    vi.stubEnv('CM_AUTH_MODE', 'development');
    expect((await POST(request('POST', 'https://cm.test', 'unapproved@example.invalid'))).status).toBe(400);
    await POST(new Request('https://cm.test/api/test', { method: 'POST', headers: { origin: 'https://cm.test', 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: 'test-sender@example.invalid', recipients: ['unapproved@example.invalid'] }) }));
    expect(smtp.send.mock.calls.map(([message]) => message.to)).toEqual([['one@example.invalid', 'two@example.invalid']]);
  });

  it('replaces default recipients only for this test and keeps the sender cooldown when recipients change', async () => {
    const response = await POST(request('POST', 'https://cm.test', 'test-sender@example.invalid', ' EDITED@example.invalid; second@example.invalid, edited@example.invalid '));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ accepted: ['edited@example.invalid', 'second@example.invalid'], failed: [] });
    expect(smtp.send.mock.calls.map(([message]) => message.to)).toEqual([['edited@example.invalid', 'second@example.invalid']]);
    expect(smtp.send.mock.calls[0][0].attachments[0].filename).toBe('blocked-calls-2026-11-10.pdf');
    expect(process.env.REPORT_EMAIL_TEST_TO).toBe('one@example.invalid,two@example.invalid');
    expect(process.env.REPORT_EMAIL_TO).toBe('automatic@example.invalid');
    expect(process.env.REPORT_EMAIL_ENABLED).toBe('false');
    expect(await (await GET(request('GET'))).json()).toMatchObject({ recipients: ['one@example.invalid', 'two@example.invalid'] });
    expect(fixture.database.prepare('SELECT count(*) AS n FROM report_email_outbox').get()?.n).toBe(0);
    expect((await POST(request('POST', 'https://cm.test', 'test-sender@example.invalid', 'different@example.invalid'))).status).toBe(429);
    expect(smtp.send).toHaveBeenCalledTimes(1);
  });

  it.each(['', '   \t  '])('uses environment recipients when the override is blank (%j)', async (to) => {
    const response = await POST(request('POST', 'https://cm.test', 'test-sender@example.invalid', to));
    expect(response.status).toBe(200);
    expect(smtp.send.mock.calls.map(([message]) => message.to)).toEqual([['one@example.invalid', 'two@example.invalid']]);
  });

  it.each([
    { to: 'not-an-email' }, { to: 'valid@example.invalid, invalid-address' },
    { to: 'valid@example.invalid\r\nBcc: extra@example.invalid' }, { to: '; , ;' },
    { to: ['valid@example.invalid'] }, { to: null }, { to: 123 },
    { to: Array.from({ length: 101 }, (_, index) => `recipient-${index}@example.invalid`).join(',') },
  ])('rejects malformed recipient overrides before sending or claiming a cooldown (%#)', async ({ to }) => {
    const response = await POST(request('POST', 'https://cm.test', 'test-sender@example.invalid', to));
    expect(response.status).toBe(400);
    expect(smtp.send).not.toHaveBeenCalled();
    expect(fixture.database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'report_email_test_sender_limits'").get()).toBeUndefined();
  });

  it('downloads the same portable report without sending email or needing SMTP credentials', async () => {
    vi.stubEnv('SMTP_HOST', '');
    const response = await download(request('GET'));
    expect(response.headers.get('Content-Type')).toBe('application/pdf');
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect((await PDFDocument.load(await response.arrayBuffer())).getPageCount()).toBe(2);
    expect(smtp.send).not.toHaveBeenCalled();
  });

  it('downloads Excel with embedded photos and keeps the schedule disabled', async () => {
    const response = await download(new Request('https://cm.test/api/test?format=xlsx'));
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Disposition')).toContain('blocked-calls-2026-11-10.xlsx');
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(Buffer.from(await response.arrayBuffer()) as unknown as ExcelJS.Buffer);
    expect(workbook.getWorksheet('Southern Alberta')?.getCell('A5').text).toBe('CM-DAY-20261110-TEST01');
    expect(workbook.getWorksheet('Southern Alberta')?.getImages()).toHaveLength(2);
    expect(smtp.send).not.toHaveBeenCalled();
    expect(process.env.REPORT_EMAIL_ENABLED).toBe('false');
    expect((await download(new Request('https://cm.test/api/test?format=csv'))).status).toBe(400);
  });

  it('does not send when the record, configuration or photo evidence is unavailable', async () => {
    expect((await POST(request('POST', 'https://cm.test', 'invalid-sender'))).status).toBe(400);
    vi.stubEnv('REPORT_EMAIL_TEST_TO', '');
    expect((await GET(request('GET'))).status).toBe(503);
    expect((await POST(request())).status).toBe(503);
    expect(smtp.send).not.toHaveBeenCalled();
  });

  it('keeps private attachment causes out of HTTP responses and does not send incomplete evidence', async () => {
    await rm(privatePhotoPath(fixture.directory, fixture.keys[0]));
    const preview = await download(request('GET'));
    expect(preview.status).toBe(503);
    const previewBody = await preview.text();
    expect(previewBody).not.toContain(fixture.directory);
    expect(previewBody).not.toContain('ENOENT');
    const email = await POST(request());
    expect(email.status).toBe(503);
    const emailBody = await email.json();
    expect(emailBody).toMatchObject({ code: 'EATTACHMENT', error: expect.not.stringContaining(fixture.directory) });
    expect(emailBody).not.toHaveProperty('cause');
    expect(smtp.send).not.toHaveBeenCalled();
  });

  it('explains size limits separately from missing or corrupt photo evidence', async () => {
    vi.stubEnv('REPORT_ATTACHMENT_MAX_MB', '12');
    const failure = Object.assign(new Error('private internal detail', { cause: reportSizeError('private byte budget') }), { code: 'EATTACHMENT' });
    const build = vi.spyOn(reportAttachments, 'dailyBlockedCallAttachments').mockRejectedValue(failure);
    try {
      const manual = await POST(request());
      const manualError = await manual.clone().text();
      expect(manualError).toContain('12 MiB attachment size limit');
      expect(manualError).toContain('same photos');
      for (const response of [manual, await download(request('GET'))]) {
        expect(response.status).toBe(503);
        const body = await response.text();
        expect(body).toContain('attachment size limit');
        expect(body).not.toContain('Check the saved photos');
        expect(body).not.toContain('private');
      }
      expect(smtp.send).not.toHaveBeenCalled();
    } finally { build.mockRestore(); }
  });

  it('can send a PDF larger than half the allowance when the selected workbook fits in the remainder', async () => {
    vi.stubEnv('REPORT_ATTACHMENT_MAX_MB', '5');
    const content = Buffer.alloc(3 * 1024 * 1024);
    const pdf = vi.spyOn(reportAttachments, 'dailyBlockedCallAttachments').mockImplementation(
      async (_db, _directory, _ids, _period, limit = 0) => {
        if (content.length > limit) throw reportSizeError('The PDF exceeds the available attachment space.');
        return [{ filename: 'blocked-calls.pdf', contentType: 'application/pdf', content }];
      });
    try {
      const response = await POST(jsonRequest({ from: 'test-sender@example.invalid', formats: ['pdf', 'xlsx'] }));
      expect(response.status).toBe(200);
      const files = smtp.send.mock.calls[0][0].attachments;
      expect(files).toHaveLength(2);
      expect(files[0].content.length + files[1].content.length).toBeLessThanOrEqual(5 * 1024 * 1024);
      const book = new ExcelJS.Workbook();
      await book.xlsx.load(files[1].content);
      expect(book.getWorksheet('Southern Alberta')?.getImages()).toHaveLength(2);
    } finally { pdf.mockRestore(); }
  });
});
