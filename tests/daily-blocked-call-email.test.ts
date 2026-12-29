import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEmailFixture } from './helpers/email-fixture.mjs';
import { dailyBlockedCalls, dailyEmailTime, queueDailyBlockedCalls } from '../lib/daily-blocked-call-email.js';
import { dailyBlockedCallAttachments } from '../lib/report-attachment.js';
import { deliverQueuedEmails, openEmailOutbox } from '../lib/email-outbox.js';
import { PDFDocument } from 'pdf-lib';
import ExcelJS from 'exceljs';
import { rollingReportPeriod } from '../lib/email-report-options';
import { automaticEmailSettings, saveAutomaticEmailSettings } from '../lib/report-email-settings.js';

let fixture: Awaited<ReturnType<typeof createEmailFixture>>;
beforeEach(async () => {
  fixture = await createEmailFixture(await mkdtemp(path.join(tmpdir(), 'cm-daily-email-')));
  vi.stubEnv('REPORT_EMAIL_TO', 'office@example.invalid');
  vi.stubEnv('REPORT_EMAIL_ENABLED', 'true');
  vi.stubEnv('REPORT_EMAIL_CC', '');
  vi.stubEnv('BLOCKED_CALL_EMAIL_TIME', '17:00');
});
afterEach(async () => { fixture.database.close(); await rm(fixture.directory, { recursive: true, force: true }); vi.unstubAllEnvs(); });

function anotherReport(occurredAt: string, complaint = false) {
  const id = randomUUID();
  const row = { ...fixture.database.prepare('SELECT * FROM report_records WHERE id = ?').get(fixture.id),
    id, reference_number: `TEST-${id}`, occurred_at: occurredAt, record_type: complaint ? 'complaint' : 'daily' };
  const columns = Object.keys(row);
  fixture.database.prepare(`INSERT INTO report_records (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`).run(...Object.values(row));
  if (!complaint) fixture.database.prepare(`INSERT INTO report_blockages (record_id, scope, reason_code, reason_label, request_hash)
    VALUES (?, 'pickup', 'parked_vehicle', 'Vehicle blocking access', 'test')`).run(id);
  return id;
}

describe('daily blocked-call schedule', () => {
  it('defaults to weekdays and Saturday using Alberta dates and never backfills a skipped Sunday', () => {
    const db = fixture.database;
    expect(queueDailyBlockedCalls(db, new Date('2026-12-27T05:59:59Z'))).toBe(true); // Saturday at 23:59
    expect(queueDailyBlockedCalls(db, new Date('2026-12-27T23:00:00Z'))).toBe(false);
    expect(queueDailyBlockedCalls(db, new Date('2026-12-28T05:59:59Z'))).toBe(false);
    expect(queueDailyBlockedCalls(db, new Date('2026-12-28T23:00:00Z'))).toBe(true);
    expect(db.prepare('SELECT day FROM blocked_call_email_batches ORDER BY day').all())
      .toEqual([{ day: '2026-12-26' }, { day: '2026-12-28' }]);
  });

  it('persists Sunday-only delivery through a restart and keeps it on partial updates', () => {
    const db = fixture.database;
    saveAutomaticEmailSettings(db, { enabled: false, sendDays: ['sunday'] });
    saveAutomaticEmailSettings(db, { periodDays: 7 });
    db.exec('UPDATE blocked_call_email_settings SET enabled=1');
    const other = openEmailOutbox(fixture.directory);
    try {
      expect(automaticEmailSettings(other)).toMatchObject({ sendDays: ['sunday'], periodDays: 7 });
      expect(queueDailyBlockedCalls(other, new Date('2026-12-26T23:00:00Z'))).toBe(false);
      expect(queueDailyBlockedCalls(other, new Date('2026-12-27T23:00:00Z'))).toBe(true);
      expect(queueDailyBlockedCalls(other, new Date('2026-12-28T23:00:00Z'))).toBe(false);
      expect(other.prepare('SELECT subject FROM report_email_outbox').get()?.subject).toContain('2026-12-21 to 2026-12-27');
    } finally { other.close(); }
  });

  it('pauses scheduled delivery at Sunday midnight, including retries, and resumes on Monday', async () => {
    const db = fixture.database;
    let time = Date.parse('2026-12-27T05:59:59Z');
    expect(queueDailyBlockedCalls(db, new Date(time))).toBe(true);
    const send = vi.fn().mockResolvedValue(undefined);
    const now = () => time;
    const buildAttachments = vi.fn(async () => { time = Date.parse('2026-12-27T06:00:00Z'); return []; });
    expect(await deliverQueuedEmails(db, { send, now, buildAttachments })).toEqual({ sent: 0, deferred: 0 });
    time = Date.parse('2026-12-28T05:59:59Z');
    expect(await deliverQueuedEmails(db, { send, now, buildAttachments })).toEqual({ sent: 0, deferred: 0 });
    expect(buildAttachments).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
    time = Date.parse('2026-12-28T06:00:00Z');
    expect(await deliverQueuedEmails(db, { send, now })).toEqual({ sent: 1, deferred: 0 });
    expect(send.mock.calls[0][0].subject).toContain('2026-12-26');
  });

  it('uses the new wording for a grouped report queued with the old counts even when all formats still apply', async () => {
    const db = fixture.database;
    db.exec("UPDATE report_records SET occurred_at='2026-12-28T10:00:00'");
    saveAutomaticEmailSettings(db, { enabled: false, formats: ['pdf', 'xlsx', 'complaints-xlsx'] });
    db.exec('UPDATE blocked_call_email_settings SET enabled=1');
    const due = new Date('2026-12-29T01:31:00Z');
    expect(queueDailyBlockedCalls(db, due)).toBe(true);
    db.prepare('UPDATE report_email_outbox SET body=?').run('Blocked-call report (PDF and Excel)\n341 blocked calls were recorded, with 682 photos.');
    const send = vi.fn().mockResolvedValue(undefined);
    expect(await deliverQueuedEmails(db, { send, now: () => +due })).toEqual({ sent: 1, deferred: 0 });
    const message = send.mock.calls[0][0];
    expect(message.text).toContain('on December 28, 2026');
    expect(message.text).toContain('Blocked-call report (PDF and Excel) includes no set out, non compliances and placement issues.');
    expect(message.text).not.toContain('341 blocked calls');
    expect(message.attachments).toHaveLength(3);
  });

  it('persists the off switch across processes and does not require valid SMTP to turn off', async () => {
    saveAutomaticEmailSettings(fixture.database, { enabled: false, cc: 'copy@example.invalid', formats: ['xlsx'] });
    const other = openEmailOutbox(fixture.directory);
    try {
      expect(automaticEmailSettings(other)).toEqual({ enabled: false, to: ['office@example.invalid'], cc: ['copy@example.invalid'], formats: ['xlsx'], periodDays: 1, sendDays: ['weekday', 'saturday'] });
      expect(queueDailyBlockedCalls(other, new Date('2026-11-11T00:00:00Z'))).toBe(false);
    } finally { other.close(); }
  });

  it('queues one email with both To recipients and CC, retaining selected formats for a retry', async () => {
    vi.stubEnv('REPORT_EMAIL_TO', 'one@example.invalid,two@example.invalid');
    vi.stubEnv('REPORT_EMAIL_CC', 'copy@example.invalid');
    saveAutomaticEmailSettings(fixture.database, { enabled: false, formats: ['pdf', 'xlsx', 'complaints-xlsx'] });
    // Enable the durable flag directly to isolate the scheduler from SMTP configuration validation.
    fixture.database.prepare('UPDATE blocked_call_email_settings SET enabled = 1').run();
    const due = new Date('2026-11-11T00:00:00Z');
    expect(queueDailyBlockedCalls(fixture.database, due)).toBe(true);
    expect(fixture.database.prepare('SELECT count(*) AS n FROM report_email_outbox').get()?.n).toBe(1);
    saveAutomaticEmailSettings(fixture.database, { enabled: false, cc: 'later@example.invalid', formats: ['pdf'] });
    const send = vi.fn().mockResolvedValue(undefined);
    expect(await deliverQueuedEmails(fixture.database, { send, now: () => due.getTime() })).toEqual({ sent: 0, deferred: 0 });
    fixture.database.prepare('UPDATE blocked_call_email_settings SET enabled = 1').run();
    expect(await deliverQueuedEmails(fixture.database, { send, now: () => due.getTime() })).toEqual({ sent: 1, deferred: 0 });
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0][0]).toMatchObject({ to: ['one@example.invalid', 'two@example.invalid'], cc: ['copy@example.invalid'] });
    expect(send.mock.calls[0][0].attachments.map((item: { filename: string }) => item.filename)).toEqual(['blocked-calls-2026-11-10.pdf', 'blocked-calls-2026-11-10.xlsx', 'complaints-2026-11-10.xlsx']);
  });
  it('does not queue or send when automatic delivery is off, even after the scheduled time', () => {
    vi.stubEnv('REPORT_EMAIL_ENABLED', 'false');
    expect(queueDailyBlockedCalls(fixture.database, new Date('2026-11-11T01:00:00Z'))).toBe(false);
    expect(fixture.database.prepare('SELECT count(*) AS n FROM report_email_outbox').get()?.n).toBe(0);
  });
  it('selects exactly one Edmonton day and excludes older, future and complaint records', async () => {
    anotherReport('2026-11-09T20:00:00-07:00');
    anotherReport('2026-11-11T08:00:00-07:00');
    anotherReport('2026-11-10T10:00:00-07:00', true);
    const batch = dailyBlockedCalls(fixture.database, new Date('2026-11-11T00:00:00Z'));
    expect(batch).toEqual({ day: '2026-11-10', ids: [fixture.id], photoCount: 2 });
    const [attachment] = await dailyBlockedCallAttachments(fixture.database, fixture.directory, batch.ids, batch.day);
    expect(attachment.filename).toBe('blocked-calls-2026-11-10.pdf');
    expect((await PDFDocument.load(attachment.content)).getPageCount()).toBe(2);
  });

  it('queues once at 5 PM, survives restarts, and delivers a PDF from the fixed daily record list', async () => {
    const before = new Date('2026-11-10T22:59:59Z');
    const due = new Date('2026-11-10T23:00:00Z');
    expect(queueDailyBlockedCalls(fixture.database, before)).toBe(false);
    expect(queueDailyBlockedCalls(fixture.database, due)).toBe(true);
    const other = openEmailOutbox(fixture.directory);
    try { expect(queueDailyBlockedCalls(other, due)).toBe(false); } finally { other.close(); }
    expect(fixture.database.prepare('SELECT count(*) AS n FROM report_email_outbox').get()?.n).toBe(1);
    anotherReport('2026-11-10T17:30:00-06:00');
    fixture.database.prepare('UPDATE report_records SET occurred_at = ? WHERE id = ?').run('2026-11-05T12:00', fixture.id);
    const send = vi.fn().mockResolvedValue(undefined);
    expect(await deliverQueuedEmails(fixture.database, { send, now: () => due.getTime() })).toEqual({ sent: 1, deferred: 0 });
    expect(send.mock.calls[0][0].subject).toContain('2026-11-10 (1 report)');
    expect(send.mock.calls[0][0].text).toContain('on November 10, 2026');
    expect(send.mock.calls[0][0].text).toContain('Blocked-call report (PDF) includes no set out, non compliances and placement issues.');
    expect(send.mock.calls[0][0].attachments[0].filename).toBe('blocked-calls-2026-11-10.pdf');
    expect(queueDailyBlockedCalls(fixture.database, new Date('2026-11-11T01:00:00Z'))).toBe(false);
  });

  it('moves the range daily and sends the queued complaint values through a retry', async () => {
    const db = fixture.database;
    const first = anotherReport('2026-11-04T00:00:00-07:00', true);
    anotherReport('2026-11-03T23:59:59-07:00', true);
    db.prepare('UPDATE report_records SET issue_description = ? WHERE id = ?').run('At scheduled time', first);
    saveAutomaticEmailSettings(db, { enabled: false, formats: ['complaints-xlsx'], periodDays: 7 });
    db.prepare('UPDATE blocked_call_email_settings SET enabled = 1').run();
    const firstSend = new Date('2026-11-11T00:00:00Z');
    expect(queueDailyBlockedCalls(db, firstSend)).toBe(true);
    expect(queueDailyBlockedCalls(db, firstSend)).toBe(false);
    const failed = vi.fn().mockRejectedValue(new Error('Relay unavailable'));
    expect(await deliverQueuedEmails(db, { send: failed, now: () => firstSend.getTime() })).toEqual({ sent: 0, deferred: 1 });
    db.prepare('UPDATE report_records SET occurred_at = ?, issue_description = ? WHERE id = ?').run('2026-10-01T10:00', 'Edited later', first);
    const next = anotherReport('2026-11-11T10:00:00-07:00', true);
    const reopened = openEmailOutbox(fixture.directory);
    try {
      const secondSend = new Date('2026-11-12T00:00:00Z');
      expect(automaticEmailSettings(reopened).periodDays).toBe(7);
      expect(queueDailyBlockedCalls(reopened, secondSend)).toBe(true);
      const send = vi.fn().mockResolvedValue(undefined);
      expect(await deliverQueuedEmails(reopened, { send, now: () => secondSend.getTime() })).toEqual({ sent: 2, deferred: 0 });
      expect(send.mock.calls.map(([message]) => message.attachments[0].filename)).toEqual([
        'complaints-2026-11-04_to_2026-11-10.xlsx', 'complaints-2026-11-05_to_2026-11-11.xlsx',
      ]);
      for (const [index, id] of [first, next].entries()) {
        const workbook = new ExcelJS.Workbook();
        await workbook.xlsx.load(send.mock.calls[index][0].attachments[0].content);
        const sheet = workbook.getWorksheet('Southern Alberta')!;
        expect(sheet.getCell('A6').text).toBe('TEST-' + id);
        expect(sheet.getCell('A7').text).toBe('');
        if (index === 0) expect(sheet.getCell('J6').text).toBe('At scheduled time');
      }
    } finally { reopened.close(); }
  });

  it('keeps historic single-day settings and pending messages readable after upgrade', async () => {
    const db = fixture.database;
    db.exec(`CREATE TABLE blocked_call_email_settings (id INTEGER PRIMARY KEY, enabled INTEGER, recipients TEXT, cc TEXT, formats TEXT);
      INSERT INTO blocked_call_email_settings VALUES (1, 1, NULL, NULL, '["xlsx"]');
      CREATE TABLE blocked_call_email_batches (id TEXT PRIMARY KEY, day TEXT UNIQUE, report_ids TEXT, created_at INTEGER)`);
    const day = '2026-11-10';
    const id = 'blocked-day:' + day;
    db.prepare('INSERT INTO blocked_call_email_batches VALUES (?,?,?,0)').run(id, day, JSON.stringify([fixture.id]));
    db.prepare(`INSERT INTO report_email_outbox (id,report_id,recipient,subject,body,message_id,next_attempt_at)
      VALUES ('legacy',?, 'office@example.invalid','Old batch','Old batch','legacy-test',0)`).run(id);
    expect(automaticEmailSettings(db)).toMatchObject({ formats: ['xlsx'], periodDays: 1, sendDays: ['weekday', 'saturday'] });
    const send = vi.fn().mockResolvedValue(undefined);
    expect(await deliverQueuedEmails(db, { send, now: () => Date.parse('2026-11-10T23:00:00Z') })).toEqual({ sent: 1, deferred: 0 });
    expect(send.mock.calls[0][0].attachments[0].filename).toBe('blocked-calls-2026-11-10.pdf');
    saveAutomaticEmailSettings(db, { enabled: false, periodDays: 3, sendDays: ['weekday'] });
    db.prepare('UPDATE blocked_call_email_settings SET enabled = 1').run();
    expect(queueDailyBlockedCalls(db, new Date('2026-11-12T00:00:00Z'))).toBe(true);
    expect(automaticEmailSettings(db)).toMatchObject({ formats: ['xlsx'], periodDays: 3, sendDays: ['weekday'] });
  });

  it('uses Edmonton calendar days across spring and autumn clock changes', () => {
    expect(rollingReportPeriod(3, new Date('2026-03-10T01:00:00Z'))).toEqual({ startDate: '2026-03-07', endDate: '2026-03-09' });
    expect(rollingReportPeriod(2, new Date('2026-11-02T01:00:00Z'))).toEqual({ startDate: '2026-10-31', endDate: '2026-11-01' });
    for (const invalid of [0, 1.5, -2, '7', 9e12]) expect(() => saveAutomaticEmailSettings(fixture.database, { periodDays: invalid })).toThrow();
  });

  it('keeps legacy individual blocked emails from being sent alongside the daily batch', () => {
    fixture.database.prepare(`INSERT INTO report_email_outbox (id, report_id, recipient, subject, body, message_id, next_attempt_at)
      VALUES ('old', ?, 'office@example.invalid', 'Old individual message', 'Old', '<old@example.invalid>', 0)`).run(fixture.id);
    queueDailyBlockedCalls(fixture.database, new Date('2026-11-10T18:00:00Z'));
    expect(fixture.database.prepare("SELECT superseded_at FROM report_email_outbox WHERE id = 'old'").get()?.superseded_at).toBeTypeOf('number');
  });

  it('uses the configured Alberta send minute in winter', () => {
    vi.stubEnv('BLOCKED_CALL_EMAIL_TIME', '12:20');
    const due = new Date('2026-12-11T18:20:00Z');
    expect(queueDailyBlockedCalls(fixture.database, new Date(+due - 1))).toBe(false);
    expect(queueDailyBlockedCalls(fixture.database, due)).toBe(true);
    expect(queueDailyBlockedCalls(fixture.database, due)).toBe(false);
  });

  it('creates an empty dated report without backfilling prior days and validates schedule time', async () => {
    const day = dailyBlockedCalls(fixture.database, new Date('2026-11-12T00:00:00Z'));
    expect(day.ids).toEqual([]);
    const [attachment] = await dailyBlockedCallAttachments(fixture.database, fixture.directory, [], day.day);
    expect((await PDFDocument.load(attachment.content)).getPageCount()).toBe(1);
    queueDailyBlockedCalls(fixture.database, new Date('2026-11-12T00:00:00Z'));
    expect(fixture.database.prepare('SELECT day FROM blocked_call_email_batches').all()).toEqual([{ day: '2026-11-11' }]);
    vi.stubEnv('BLOCKED_CALL_EMAIL_TIME', '25:99');
    expect(dailyEmailTime).toThrow('HH:mm');
  });
});
