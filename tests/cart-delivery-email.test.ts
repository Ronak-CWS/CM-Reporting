import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import ExcelJS from 'exceljs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEmailFixture } from './helpers/email-fixture.mjs';
import { cartDeliveryWorkbook } from '../lib/cart-delivery-workbook';
import { cartReportCount, cartReportEntries } from '../lib/cart-delivery-report';
import { queueDailyBlockedCalls } from '../lib/daily-blocked-call-email.js';
import { deliverQueuedEmails } from '../lib/email-outbox.js';
import { saveAutomaticEmailSettings } from '../lib/report-email-settings.js';

let fixture: Awaited<ReturnType<typeof createEmailFixture>>;
beforeEach(async () => {
  fixture = await createEmailFixture(await mkdtemp(path.join(tmpdir(), 'cm-cart-mail-')));
  vi.stubEnv('REPORT_EMAIL_ENABLED', 'false');
  vi.stubEnv('REPORT_EMAIL_TO', 'cart@example.invalid');
  vi.stubEnv('REPORT_EMAIL_CC', '');
  vi.stubEnv('BLOCKED_CALL_EMAIL_TIME', '17:00');
});
afterEach(async () => { fixture.database.close(); await rm(fixture.directory, { recursive: true, force: true }); vi.unstubAllEnvs(); });
function addCart(at: string, rpc: string, action: string | null = 'recovered') {
  fixture.database.prepare(`INSERT INTO cart_deliveries (id,action,bin_action,registered_community,site_address,rpc_number,
    recorded_at,recorded_by,photo_storage_key,photo_name,photo_type,photo_size,request_hash)
    VALUES (?, 'picked_up', ?, 'Fort McMurray', '42 Example Road', ?, ?, 'Dispatch', ?, 'cart.png', 'image/png', 1000, 'fixture')`)
    .run(randomUUID(), action, rpc, at, fixture.keys[0]);
}

describe('cart delivery email attachment', () => {
  it('uses both Alberta midnight boundaries through historic clock changes and the permanent offset', () => {
    for (const [day, start, end] of [
      ['2025-11-02', '2025-11-02T06:00:00.000Z', '2025-11-03T07:00:00.000Z'],
      ['2026-03-08', '2026-03-08T07:00:00.000Z', '2026-03-09T06:00:00.000Z'],
      ['2026-11-01', '2026-11-01T06:00:00.000Z', '2026-11-02T06:00:00.000Z'],
    ]) {
      addCart(new Date(Date.parse(start) - 1).toISOString(), 'outside');
      addCart(start, 'first', null);
      addCart(new Date(Date.parse(end) - 1).toISOString(), 'last');
      addCart(end, 'outside');
      const period = { startDate: day, endDate: day };
      expect(cartReportCount(fixture.database, period)).toBe(2);
      expect(cartReportEntries(fixture.database, period).map(row => [row.rpcNumber, row.action]))
        .toEqual([['first', 'picked_up'], ['last', 'recovered']]);
    }
  });

  it('exports each cart RPC and photo to its own regional sheet', async () => {
    const period = { startDate: '2026-11-09', endDate: '2026-11-09' };
    addCart('2026-11-09T13:00:00.000Z', '000007');
    addCart('2026-11-09T14:00:00.000Z', '000008');
    fixture.database.exec("UPDATE cart_deliveries SET registered_community='Brooks' WHERE rpc_number='000008'");
    const snapshots = cartReportEntries(fixture.database, period);
    const file = await cartDeliveryWorkbook(fixture.directory, snapshots, period, 10 * 1024 * 1024);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(file.content as unknown as ExcelJS.Buffer);
    expect(book.worksheets.map(sheet => [sheet.name, sheet.getCell('F5').text, sheet.getImages().length]))
      .toEqual([['Wood Buffalo', '000007', 1], ['Southern Alberta', '000008', 1]]);
  });

  it('omits empty carts from the scheduled message and retains the saved choice for the next day', async () => {
    const db = fixture.database;
    saveAutomaticEmailSettings(db, { formats: ['pdf', 'cart-delivery-xlsx'], enabled: false });
    db.exec('UPDATE blocked_call_email_settings SET enabled=1');
    const due = new Date('2026-11-11T00:00:00Z');
    expect(queueDailyBlockedCalls(db, due)).toBe(true);
    expect(db.prepare('SELECT formats FROM report_email_groups').get()?.formats).toBe('["pdf"]');
    addCart('2026-11-11T13:00:00.000Z', '000007');
    const send = vi.fn().mockResolvedValue(undefined);
    expect((await deliverQueuedEmails(db, { send, now: () => +due })).sent).toBe(1);
    const message = send.mock.calls[0][0];
    expect(message.subject).toBe('[CM Reporting] Blocked calls - 2026-11-10 (1 report)');
    expect(message.text).toContain('Please find attached the report for');
    expect(message.text).not.toMatch(/cart/i);
    expect(message.attachments).toMatchObject([{ filename: 'blocked-calls-2026-11-10.pdf' }]);

    const tomorrow = new Date('2026-11-12T00:00:00Z');
    expect(queueDailyBlockedCalls(db, tomorrow)).toBe(true);
    expect((await deliverQueuedEmails(db, { send, now: () => +tomorrow })).sent).toBe(1);
    expect(send.mock.calls[1][0].attachments).toMatchObject([
      { filename: 'blocked-calls-2026-11-11.pdf' }, { filename: 'cart-deliveries-2026-11-11.xlsx' },
    ]);
  });

  it('skips the scheduled email when only an empty cart workbook was selected', () => {
    const db = fixture.database;
    saveAutomaticEmailSettings(db, { formats: ['cart-delivery-xlsx'], enabled: false });
    db.exec('UPDATE blocked_call_email_settings SET enabled=1');
    const due = new Date('2026-11-11T00:00:00Z');
    expect(queueDailyBlockedCalls(db, due)).toBe(false);
    addCart('2026-11-11T00:01:00.000Z', 'late');
    expect(queueDailyBlockedCalls(db, new Date(+due + 120_000))).toBe(false);
    expect(db.prepare('SELECT count(*) AS n FROM report_email_outbox').get()?.n).toBe(0);
  });

  it.each([['pdf', 'cart-delivery-xlsx'], ['cart-delivery-xlsx']])('checks older queued attachments against their saved cart entries (%#)', async (...formats) => {
    const db = fixture.database;
    const due = new Date('2026-11-11T00:00:00Z');
    saveAutomaticEmailSettings(db, { formats: ['pdf'], enabled: false });
    db.exec('UPDATE blocked_call_email_settings SET enabled=1');
    expect(queueDailyBlockedCalls(db, due)).toBe(true);
    // Simulate a message saved before empty cart attachments were excluded.
    db.prepare('UPDATE report_email_groups SET formats = ?').run(JSON.stringify(formats));
    db.exec("UPDATE report_email_outbox SET subject='Old cart subject', body='Old cart summary'");
    addCart('2026-11-11T00:01:00.000Z', 'late');
    const send = vi.fn().mockResolvedValue(undefined);
    const result = await deliverQueuedEmails(db, { send, now: () => +due + 120_000 });
    if (formats.includes('pdf')) {
      expect(result).toEqual({ sent: 1, deferred: 0 });
      const message = send.mock.calls[0][0];
      expect(message.subject).toBe('[CM Reporting] Blocked calls - 2026-11-10 (1 report)');
      expect(message.text).not.toMatch(/cart/i);
      expect(message.attachments).toMatchObject([{ filename: 'blocked-calls-2026-11-10.pdf' }]);
    } else {
      expect(result).toEqual({ sent: 0, deferred: 0 });
      expect(send).not.toHaveBeenCalled();
      expect(db.prepare('SELECT superseded_at, sent_at FROM report_email_outbox').get())
        .toMatchObject({ superseded_at: +due + 120_000, sent_at: null });
    }
  });

  it('preserves the cart details, photo and rolling dates through a scheduled retry', async () => {
    addCart('2026-11-09T13:00:00.000Z', '000007');
    const db = fixture.database;
    saveAutomaticEmailSettings(db, { formats: ['cart-delivery-xlsx'], periodDays: 2, enabled: false });
    db.exec('UPDATE blocked_call_email_settings SET enabled=1');
    const due = new Date('2026-11-11T00:00:00Z');
    expect(queueDailyBlockedCalls(db, due)).toBe(true);
    const send = vi.fn().mockRejectedValueOnce(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })).mockResolvedValue(undefined);
    expect((await deliverQueuedEmails(db, { send, now: () => +due })).deferred).toBe(1);
    db.exec("UPDATE cart_deliveries SET rpc_number='changed'");
    addCart('2026-11-10T20:00:00.000Z', 'late');
    expect((await deliverQueuedEmails(db, { send, now: () => +due + 120_000 })).sent).toBe(1);
    const message = send.mock.calls[1][0];
    expect(message.subject).toBe('[CM Reporting] Cart deliveries - 2026-11-09 to 2026-11-10 (1 report)');
    expect(message.attachments).toHaveLength(1);
    expect(message.attachments[0].filename).toBe('cart-deliveries-2026-11-09_to_2026-11-10.xlsx');
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(message.attachments[0].content);
    const sheet = workbook.getWorksheet('Wood Buffalo')!;
    expect(sheet.getCell('A5').text).toBe('CM-CART-000001');
    expect(sheet.getCell('B5').value).toEqual(new Date('2026-11-09T07:00:00Z'));
    expect(sheet.getCell('C5').text).toBe('Bin recovered');
    expect(sheet.getCell('F5').text).toBe('000007');
    expect(sheet.getCell('G5').text).toBe('');
    expect(sheet.getCell('F6').text).toBe('');
    expect(sheet.getImages()).toHaveLength(1);
  });
});
