import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import { geotabClient, downloadSnapshot, BLOCKED_CALL_RULES } from '../lib/geotab-api';
import { syncGeotabBlockedCalls } from '../lib/geotab-blocked-calls';
import { photoReviewer } from '../lib/geotab-photo-review';
import { initializeNightlyStore, maintainReportRecords, blockedCallCutoffs } from '../lib/blocked-call-nightly-store';
import { EMAIL_GROUP_SQL } from '../lib/email-outbox.js';
import { runNightlyIfDue } from '../lib/blocked-call-nightly';
import { closePreviousWeeks, WEEKLY_RESOLUTION } from '../server/blocked-call-week';
import { ensureSchema, listReportRecords, readReportPhoto, updateRecordFields } from '../lib/reporting-store';
import { getLocalStorage, privatePhotoPath } from '../lib/local-storage';

const now = new Date('2026-12-09T15:00:00Z');
const times = ['2026-12-08T17:12:00.000Z', '2026-12-07T17:13:00.000Z'];
let jpg: Uint8Array<ArrayBuffer>;
let sideJpg: Uint8Array<ArrayBuffer>;
beforeAll(async () => {
  const cameraImage = async (color: string) => Uint8Array.from(await sharp({ create: { width: 12, height: 8, channels: 3, background: color } }).jpeg().toBuffer());
  [jpg, sideJpg] = await Promise.all([cameraImage('navy'), cameraImage('grey')]);
});
let directory: string;
beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'cm-geotab-test-'));
  vi.stubEnv('CM_DATA_DIR', directory);
  vi.stubEnv('CM_LOCATION_CATALOGUE_PATH', fileURLToPath(new URL('./fixtures/service-locations.json', import.meta.url)));
  for (const key of ['CM_BLOCKED_CALL_AUTO_DELETE_ENABLED', 'CM_COMPLAINT_AUTO_DELETE_ENABLED', 'CM_BLOCKED_CALL_RETENTION_DAYS', 'CM_COMPLAINT_RETENTION_DAYS', 'CM_BLOCKED_CALL_NIGHTLY_ENABLED']) vi.stubEnv(key, undefined);
  await ensureSchema();
  initializeNightlyStore(getLocalStorage().sqlite);
});
afterEach(async () => {
  getLocalStorage().close();
  delete (globalThis as { cmReportingStorage?: unknown }).cmReportingStorage;
  vi.unstubAllEnvs();
  await rm(directory, { recursive: true, force: true });
});
const json = (result: unknown) => Response.json({ result });
function geotabFixture() {
  const flags = { sideReady: false, missingButtonRule: false };
  const requests: string[] = [];
  const camera = (i: number) => ({ id: 'cam' + i, exceptionId: 'ex' + i, eventStart: times[i], deviceId: 'truck', deviceName: 'ASL-051' });
  const request: typeof fetch = async (url, init) => {
    if (String(url).startsWith('https://images.example/')) {
      expect(init?.headers).toBeUndefined();
      requests.push(String(url));
      return new Response(String(url).endsWith('/road') ? jpg : sideJpg, { headers: { 'content-type': 'image/jpeg' } });
    }
    const { method, params } = JSON.parse(String(init?.body));
    if (method === 'Authenticate') {
      expect(String(url)).toBe('https://my.geotab.com/apiv1');
      return json({ path: 'my123.geotab.com', credentials: { database: 'fleet', userName: 'service', sessionId: 'fixture' } });
    }
    expect(String(url)).toBe('https://my123.geotab.com/apiv1');
    expect(params.credentials.sessionId).toBe('fixture');
    const { search, typeName } = params;
    if (method === 'GetAddresses') return json([{
      streetNumber: '123', streetName: 'Test St', street: '123 Test St', city: 'Test community',
      formattedAddress: '123 Test St, Test community, AB T1A 1A1, Canada',
    }]);
    switch (typeName) {
      case 'Rule': return json(flags.missingButtonRule && search.name === BLOCKED_CALL_RULES[0] ? [] : [{ name: search.name, id: 'rule' + BLOCKED_CALL_RULES.indexOf(search.name) }]);
      case 'ExceptionEvent': {
        const i = Number(search.ruleSearch.id.slice(-1));
        const event = { id: 'ex' + i, activeFrom: times[i], rule: { id: search.ruleSearch.id }, device: { id: 'truck' }, driver: { id: 'user' } };
        return json([event, event, { ...event, id: 'unrelated', rule: { id: 'other' } },
          { ...event, id: 'expired', activeFrom: '2026-11-29T02:00:00Z' }]);
      }
      case 'CameraEvent':
        if (search.page === 0) return json(Array.from({ length: 100 }, (_,i) => ({ ...camera(0), id: 'wrong' + i, deviceId: 'another truck' })));
        return json([camera(0), camera(1)]);
      case 'CameraEventRecording': {
        expect(search).toMatchObject({ mediaType: ['SNAPSHOT'], source: ['road', 'auxiliary_3'], includeUnblurred: false });
        const id = search.eventId[0];
        const i = Number(id.slice(-1));
        const sources = i === 0 || flags.sideReady ? ['road','cabin','auxiliary_1','auxiliary_3'] : ['road','cabin'];
        return json([{ id, recordings: sources.map(source => ({ source, type: 'SNAPSHOT', start: times[i], url: 'https://images.example/' + id + '/' + source })) }]);
      }
      case 'User': return json([{ id: 'user', firstName: 'Example', lastName: 'Driver' }]);
      case 'LogRecord': return json([{ latitude: 53.5, longitude: -113.5, dateTime: search.fromDate }]);
      default: throw new Error('Unexpected Geotab request ' + typeName);
    }
  };
  return { flags, requests, client: geotabClient({ ...process.env, CM_GEOTAB_DATABASE: 'fleet', CM_GEOTAB_USERNAME: 'service', CM_GEOTAB_PASSWORD: 'fixture' }, request),
    download: (s: Parameters<typeof downloadSnapshot>[0], url: string) => downloadSnapshot(s, url, request) };
}
const uncertain = async () => null;

describe('Geotab blocked calls', () => {
  it.each([undefined, 'false'])('assigns Placement on import when vision enablement is %s', async enabled => {
    vi.stubEnv('CM_GEOTAB_VISION_ENABLED', enabled);
    vi.stubEnv('CM_GEOTAB_VISION_MODEL', 'qwen3.5:4b');
    const { flags, client, download } = geotabFixture();
    flags.sideReady = true;
    const modelRequest = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected model request'));
    try {
      expect(await syncGeotabBlockedCalls(now, client, download)).toMatchObject({ created: 2, placement: 2, failed: 0 });
      const records = await listReportRecords();
      expect(records).toHaveLength(2);
      for (const record of records) {
        expect(record).toMatchObject({ rootCause: 'Placement', blockage: { scope: 'pickup', reasonCode: 'placement', reasonLabel: 'Placement' } });
        expect(record.issueDescription).toContain('Reason: Placement.');
        expect(record.photos.map(photo => photo.fileName)).toEqual(['Road camera.jpg', 'Side camera - extension 3.jpg']);
      }
      expect(modelRequest).not.toHaveBeenCalled();
    } finally {
      modelRequest.mockRestore();
    }
  });

  it('imports both rules, joins exact exceptions and camera channels, retries late media, and preserves office edits', async () => {
    const { flags, requests, client, download } = geotabFixture();
    const evidence = 'A parked car is across the lift path.';
    const modelRequest = vi.fn<typeof fetch>(async () => Response.json({
      message: { content: JSON.stringify({ clear: true, scope: 'pickup', reason: 'obstruction', evidence }) },
    }));
    const review = photoReviewer('vision-fixture', modelRequest);
    expect(await syncGeotabBlockedCalls(now, client, download, review)).toEqual({ created: 1, waiting: 1, failed: 0, placement: 0 });
    expect(modelRequest).toHaveBeenCalledTimes(1);
    const [url, init] = modelRequest.mock.calls[0];
    expect(String(url)).toMatch(/^http:\/\/127\.0\.0\.1:/);
    const prompt = JSON.parse(String(init?.body));
    expect(prompt.messages).toEqual([expect.objectContaining({ images: [Buffer.from(sideJpg).toString('base64')] })]);
    const [first] = await listReportRecords();
    expect(first).toMatchObject({ siteAddress: '123 Test Street', registeredCommunity: 'Test community', status: 'Open',
      employeeName: 'Example Driver', occurredAt: '2026-12-08T11:12:00-06:00', blockage: { reasonCode: 'obstruction' } });
    expect(first.blockage?.notes).toContain('ASL-051');
    expect(first.blockage?.notes).toContain('Extension 3 side photo: ' + evidence);
    expect(first.photos.map(p => p.fileName)).toEqual(['Road camera.jpg', 'Side camera - extension 3.jpg']);
    expect((await readReportPhoto(first.id, first.photos[0].id))?.object.body).toEqual(jpg);
    expect((await readReportPhoto(first.id, first.photos[1].id))?.object.body).toEqual(sideJpg);
    const db = getLocalStorage().sqlite;
    expect(db.prepare("SELECT state FROM geotab_blocked_events WHERE exception_id='ex1'").get()?.state).toBe('waiting for auxiliary_3');
    db.prepare("UPDATE report_records SET issue_description='Office correction' WHERE id=?").run(first.id);
    flags.sideReady = true;
    expect(await syncGeotabBlockedCalls(now, client, download, uncertain)).toMatchObject({ created: 1, waiting: 0, placement: 1 });
    expect(await syncGeotabBlockedCalls(now, client, download, uncertain)).toMatchObject({ created: 0, waiting: 0 });
    const after = await listReportRecords();
    expect(after).toHaveLength(2);
    expect(after[0].issueDescription).toBe('Office correction');
    expect(after[1]).toMatchObject({ status: 'Open', region: 'Wood Buffalo', rootCause: 'Placement', blockage: { reasonLabel: 'Placement', reasonCode: 'placement' } });
    expect(after[1].issueDescription).toContain('Reason: Placement.');
    expect(after[1].blockage?.notes).not.toContain('Extension 3 side photo:');
    const dispatchEdit = await updateRecordFields(after[1].id, after[1].updatedAt, { reasonCode: 'bin_spacing' });
    expect(dispatchEdit.rootCause).toBe('Bin spacing');
    expect(dispatchEdit.issueDescription).toContain('Reason: Bin spacing.');
    expect(dispatchEdit.issueDescription).not.toContain('Reason: Placement.');
    expect(requests).toEqual(['https://images.example/cam0/road','https://images.example/cam0/auxiliary_3','https://images.example/cam1/road','https://images.example/cam1/auxiliary_3']);
  });

  it('continues importing the available rule when the other rule cannot be read', async () => {
    const fixture = geotabFixture();
    fixture.flags.sideReady = true;
    fixture.flags.missingButtonRule = true;
    expect(await syncGeotabBlockedCalls(now, fixture.client, fixture.download, uncertain)).toMatchObject({ created: 1, failed: 1 });
    expect((await listReportRecords())[0].blockage?.notes).toContain('Camera test w/ Aux trigger');
  });

  it('saves ready calls from both rules oldest first even when Geotab returns the newest first', async () => {
    const fixture = geotabFixture();
    fixture.flags.sideReady = true;
    const result = await syncGeotabBlockedCalls(now, fixture.client, fixture.download, uncertain);
    expect(result.created).toBe(2);
    const saved = getLocalStorage().sqlite.prepare(`SELECT e.exception_id FROM report_records r
      JOIN geotab_blocked_events e ON e.report_id = r.id ORDER BY r.rowid`).all();
    expect(saved.map(row => row.exception_id)).toEqual(['ex1', 'ex0']);
  });

  it('records a late Geotab call from the prior week as resolved', async () => {
    const fixture = geotabFixture();
    fixture.flags.sideReady = true;
    await syncGeotabBlockedCalls(new Date('2026-12-14T07:02:00Z'), fixture.client, fixture.download, uncertain);
    const reports = await listReportRecords();
    expect(reports).toHaveLength(2);
    for (const report of reports) expect(report).toMatchObject({ status: 'Resolved', resolutionDescription: WEEKLY_RESOLUTION });
  });

  it('leaves uncertain, invalid, and unavailable assessments to the Placement fallback', async () => {
    const sidePhoto = { fileName: 'Side camera - extension 3.jpg', contentType: 'image/jpeg', bytes: sideJpg.slice().buffer };
    for (const answer of [{ clear: false, reason: 'obstruction' }, { clear: true, reason: 'invented' }, { clear: true, reason: 'bin_spacing', evidence: 'Too close' }, { clear: true, reason: 'oops_tag', evidence: 'Paper' }, { clear: true, reason: 'obstruction', evidence: '' }]) {
      const review = photoReviewer('fixture', async () => Response.json({ message: { content: JSON.stringify({ scope: 'pickup', ...answer }) } }));
      expect(await review(sidePhoto)).toBeNull();
    }
    const empty = photoReviewer('fixture', async () => Response.json({ message: { content: JSON.stringify({ clear: true, scope: 'pickup', reason: 'bins_not_out', evidence: 'The pickup spot is visible and empty.' }) } }));
    expect(await empty(sidePhoto)).toMatchObject({ reasonCode: 'bins_not_out', reasonLabel: 'Bin not out' });
    const offline = vi.fn<typeof fetch>().mockRejectedValue(new Error('offline'));
    expect(await photoReviewer('fixture', offline)(sidePhoto)).toBeNull();
    expect(offline).toHaveBeenCalledTimes(1);
    const disabled = vi.fn<typeof fetch>();
    expect(await photoReviewer('off', disabled)(sidePhoto)).toBeNull();
    expect(disabled).not.toHaveBeenCalled();
  });
});

function seed(ref: string, day: string, category = 'Blocked call', type = 'daily') {
  const db = getLocalStorage().sqlite;
  db.prepare(`INSERT INTO report_records (id,reference_number,record_type,occurred_at,reported_at,registered_community,
    category,employee_name,issue_description,created_at,updated_at) VALUES (?,?,?,?,?,'Here',?,'Driver','Report',?,?)`)
    .run(ref, ref, type, day, day, category, day, day);
}

describe('nightly blocked-call lifecycle', () => {
  it.each([undefined, 'false'])('preserves expired tickets, evidence and pending photo cleanup when retention is %s', async flag => {
    vi.stubEnv('CM_BLOCKED_CALL_AUTO_DELETE_ENABLED', flag);
    const fixture = geotabFixture();
    await syncGeotabBlockedCalls(now, fixture.client, fixture.download, uncertain);
    const { sqlite: db } = getLocalStorage();
    const [report] = await listReportRecords();
    const key = String(db.prepare('SELECT storage_key FROM report_photos WHERE record_id=? LIMIT 1').get(report.id)?.storage_key);
    db.prepare("UPDATE report_records SET occurred_at='2026-11-27' WHERE id=?").run(report.id);
    db.prepare("UPDATE geotab_blocked_events SET source_day='2026-11-27' WHERE report_id=?").run(report.id);
    db.prepare('INSERT INTO blocked_call_photo_cleanup (storage_key,record_id) VALUES (?,?)').run(key, report.id);
    seed('older-manual', '2026-11-02');
    seed('this-week', '2026-12-07');
    expect(await maintainReportRecords(db, directory, now)).toEqual({ resolved: 2, blockedCallsDeleted: 0, complaintsDeleted: 0, deferred: 0, filesPending: 0 });
    expect(db.prepare("SELECT COUNT(*) AS n FROM report_records WHERE id IN (?, 'older-manual') AND status='Resolved'").get(report.id)?.n).toBe(2);
    expect(db.prepare("SELECT status FROM report_records WHERE id='this-week'").get()?.status).toBe('Open');
    expect(db.prepare('SELECT COUNT(*) AS n FROM report_photos WHERE record_id=?').get(report.id)?.n).toBe(2);
    expect(db.prepare('SELECT state FROM geotab_blocked_events WHERE report_id=?').get(report.id)?.state).toBe('imported');
    expect(db.prepare('SELECT record_id FROM blocked_call_photo_cleanup WHERE storage_key=?').get(key)?.record_id).toBe(report.id);
    expect((await stat(privatePhotoPath(directory, key))).isFile()).toBe(true);
  });

  it('applies the Edmonton calendar boundaries to old manual and imported calls and removes the original files', async () => {
    vi.stubEnv('CM_BLOCKED_CALL_AUTO_DELETE_ENABLED', 'true');
    const fixture = geotabFixture();
    fixture.flags.sideReady = true;
    await syncGeotabBlockedCalls(now, fixture.client, fixture.download, uncertain);
    const { sqlite: db } = getLocalStorage();
    const imported = String(db.prepare('SELECT id FROM report_records ORDER BY occurred_at LIMIT 1').get()?.id);
    const key = String(db.prepare('SELECT storage_key FROM report_photos WHERE record_id=?').get(imported)?.storage_key);
    db.prepare("UPDATE report_records SET occurred_at='2026-12-02T23:59:59-07:00' WHERE id=?").run(imported);
    seed('first-retained-day','2026-12-03T00:00:00-07:00');
    seed('sunday','2026-12-06T23:59:59-07:00');
    seed('monday','2026-12-07T00:00:00-07:00');
    seed('yesterday','2026-12-08T00:00:00-07:00');
    seed('today','2026-12-09T00:01:00-07:00');
    seed('complaint','2026-10-01','Blocked call','complaint');
    seed('other-daily','2026-10-01','Unrelated daily');
    db.prepare("UPDATE report_records SET status='In progress',resolution_description='Dispatch notes' WHERE id='sunday'").run();
    expect(await maintainReportRecords(db, directory, now)).toMatchObject({ resolved: 2, blockedCallsDeleted: 1, filesPending: 0 });
    expect(db.prepare('SELECT id FROM report_records WHERE id=?').get(imported)).toBeUndefined();
    await expect(stat(privatePhotoPath(directory,key))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(db.prepare("SELECT status,resolution_description FROM report_records WHERE id='sunday'").get())
      .toMatchObject({ status: 'Resolved', resolution_description: 'Dispatch notes' });
    for (const id of ['monday','yesterday','today','other-daily','complaint']) expect(db.prepare('SELECT status FROM report_records WHERE id=?').get(id)?.status).toBe('Open');
    expect(db.prepare("SELECT status FROM report_records WHERE id='first-retained-day'").get()?.status).toBe('Resolved');
    expect((await maintainReportRecords(db, directory, now)).blockedCallsDeleted).toBe(0);
    expect((await syncGeotabBlockedCalls(now, fixture.client, fixture.download, uncertain)).created).toBe(0);
    expect(blockedCallCutoffs(new Date('2026-03-09T05:59:59Z'))).toEqual({ retainFrom:'2026-03-02', openFrom:'2026-03-02' });
    expect(blockedCallCutoffs(new Date('2026-03-09T06:00:00Z')).openFrom).toBe('2026-03-09');
    expect(blockedCallCutoffs(new Date('2026-11-02T05:59:59Z')).openFrom).toBe('2026-10-26');
    expect(blockedCallCutoffs(new Date('2026-11-02T06:00:00Z'))).toEqual({ retainFrom:'2026-10-27', openFrom:'2026-11-02' });
    expect(blockedCallCutoffs(new Date('2027-01-01T12:00:00Z')).openFrom).toBe('2026-12-28');
  });

  it('closes once at Monday midnight independently of Geotab, and retries a failed rollover', async () => {
    const { sqlite: db } = getLocalStorage();
    seed('previous','2026-12-13T23:59:59-06:00');
    seed('new-week','2026-12-14T00:00:00-06:00');
    seed('other','2026-12-12','Blocked call','complaint');
    const monday = new Date('2026-12-14T06:00:00Z');
    expect(closePreviousWeeks(db, new Date(+monday - 1))).toBe(0);
    db.exec("CREATE TEMP TRIGGER stop_close BEFORE UPDATE ON report_records BEGIN SELECT RAISE(ABORT,'test failure'); END");
    expect(() => closePreviousWeeks(db, monday)).toThrow('test failure');
    db.exec('DROP TRIGGER stop_close');
    expect(closePreviousWeeks(db, monday)).toBe(1);
    expect(db.prepare("SELECT week_start,resolved_count FROM blocked_call_weekly_close").get())
      .toMatchObject({ week_start:'2026-12-14', resolved_count:1 });
    expect(db.prepare("SELECT status,resolution_description FROM report_records WHERE id='previous'").get())
      .toMatchObject({ status:'Resolved', resolution_description:WEEKLY_RESOLUTION });
    expect(db.prepare("SELECT count(*) AS n FROM report_records WHERE id IN ('new-week','other') AND status='Open'").get()?.n).toBe(2);
    db.exec("UPDATE report_records SET status='Open',resolved_at='',resolution_description='' WHERE id='previous'");
    expect(closePreviousWeeks(db, new Date('2026-12-17T18:00:00Z'))).toBe(0);
    expect(db.prepare("SELECT status FROM report_records WHERE id='previous'").get()?.status).toBe('Open');
  });

  it('retains originals during an active digest, then removes expired entries from mixed email batches and retries locked files', async () => {
    vi.stubEnv('CM_BLOCKED_CALL_AUTO_DELETE_ENABLED', 'true');
    const fixture = geotabFixture();
    await syncGeotabBlockedCalls(now, fixture.client, fixture.download, uncertain);
    const { sqlite: db } = getLocalStorage();
    const [record] = await listReportRecords();
    const photo = db.prepare('SELECT storage_key FROM report_photos WHERE record_id=? LIMIT 1').get(record.id)!;
    const file = privatePhotoPath(directory, String(photo.storage_key));
    db.prepare("UPDATE report_records SET occurred_at='2026-11-28' WHERE id=?").run(record.id);
    seed('keep','2026-12-08');
    seed('complaint','2026-01-01','Missed pickup','complaint');
    const batch = 'blocked-day:2026-12-08';
    db.exec(EMAIL_GROUP_SQL);
    db.exec('CREATE TABLE blocked_call_email_batches (id TEXT PRIMARY KEY, day TEXT, report_ids TEXT, report_context TEXT)');
    const context = { period:{startDate:'2026-11-28',endDate:'2026-12-08'}, photoCount:2,
      blockedRecords:[{report:{id:record.id}},{report:{id:'keep'}}],complaints:[{id:'complaint'}] };
    db.prepare('INSERT INTO blocked_call_email_batches VALUES (?,?,?,?)').run(batch, '2026-12-08', JSON.stringify([record.id,'keep']), JSON.stringify(context));
    db.prepare(`INSERT INTO report_email_outbox (id,report_id,recipient,subject,body,message_id,next_attempt_at,locked_until)
      VALUES ('mail',?,'example','digest','body','message',0,?)`).run(batch, now.getTime()+60000);
    db.prepare("INSERT INTO report_email_groups (outbox_id,formats) VALUES ('mail',?)").run(JSON.stringify(['pdf','complaints-xlsx']));
    expect(await maintainReportRecords(db,directory,now)).toMatchObject({blockedCallsDeleted:0,deferred:1});
    expect((await stat(file)).isFile()).toBe(true);
    db.prepare("UPDATE report_email_outbox SET locked_until=0 WHERE id='mail'").run();
    // A directory at the file key simulates a cleanup failure without deleting any outside file.
    await rm(file);
    await mkdir(file);
    expect(await maintainReportRecords(db,directory,now)).toMatchObject({blockedCallsDeleted:1,filesPending:1});
    const remaining = db.prepare('SELECT * FROM blocked_call_email_batches').get()!;
    expect(JSON.parse(String(remaining.report_ids))).toEqual(['keep']);
    expect(JSON.parse(String(remaining.report_context))).toMatchObject({complaints:[{id:'complaint'}],photoCount:0,blockedRecords:[{report:{id:'keep'}}]});
    expect(db.prepare("SELECT subject FROM report_email_outbox WHERE id='mail'").get()?.subject).toContain('(2 reports)');
    await rm(file,{recursive:true});
    expect(await maintainReportRecords(db,directory,now)).toMatchObject({blockedCallsDeleted:0,filesPending:0});
    expect(db.prepare('SELECT count(*) AS n FROM blocked_call_photo_cleanup').get()?.n).toBe(0);
  });

  it('runs once after the configured wall time, including after a restart, and ages records during an outage', async () => {
    vi.stubEnv('CM_BLOCKED_CALL_NIGHTLY_TIME','01:00');
    const sync = vi.fn(async () => ({ created:0, waiting:0, failed:0, placement:0 }));
    const due = new Date('2026-12-09T07:00:00Z');
    expect(await runNightlyIfDue(new Date(+due - 1), sync)).toBeUndefined();
    const results = await Promise.all([runNightlyIfDue(due,sync), runNightlyIfDue(due,sync)]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await runNightlyIfDue(now,sync)).toBeUndefined();
    expect(sync).toHaveBeenCalledOnce();
    seed('aging','2026-12-08');
    await expect(runNightlyIfDue(new Date('2026-12-14T15:00:00Z'), async () => { throw new Error('offline'); })).rejects.toThrow('offline');
    expect(getLocalStorage().sqlite.prepare("SELECT status FROM report_records WHERE id='aging'").get()?.status).toBe('Resolved');
  });
});

describe('independent blocked-call and complaint retention', () => {
  it.each([[false, false], [true, false], [false, true], [true, true]])(
    'applies each switch and its default window (blocked calls %s, complaints %s)', async (blocked, complaints) => {
      vi.stubEnv('CM_BLOCKED_CALL_AUTO_DELETE_ENABLED', String(blocked));
      vi.stubEnv('CM_COMPLAINT_AUTO_DELETE_ENABLED', String(complaints));
      const { sqlite: db } = getLocalStorage();
      seed('old-blocked', '2026-12-02T23:59:59-07:00');
      seed('keep-blocked', '2026-12-03T00:00:00-07:00');
      seed('old-complaint', '2026-11-09T23:59:59-07:00', 'Blocked call', 'complaint');
      seed('keep-complaint', '2026-11-10T00:00:00-07:00', 'Missed pickup', 'complaint');
      seed('unrelated', '2025-01-01', 'Other daily report');
      db.prepare("INSERT INTO report_complaint_details VALUES ('old-complaint','Other reason')").run();
      db.prepare(`INSERT INTO cart_deliveries (id,action,registered_community,site_address,rpc_number,recorded_at,
        recorded_by,photo_storage_key,photo_name,photo_type,photo_size,request_hash)
        VALUES ('cart','delivered','Here','Example address','123','2025-01-01','Driver','cart-photo','cart.jpg','image/jpeg',1,'fixture')`).run();

      const result = await maintainReportRecords(db, directory, now);
      expect(result).toMatchObject({ blockedCallsDeleted: Number(blocked), complaintsDeleted: Number(complaints) });
      const exists = db.prepare('SELECT 1 FROM report_records WHERE id=?');
      expect(Boolean(exists.get('old-blocked'))).toBe(!blocked);
      expect(Boolean(exists.get('old-complaint'))).toBe(!complaints);
      for (const id of ['keep-blocked', 'keep-complaint', 'unrelated']) expect(exists.get(id)).toBeDefined();
      expect(Boolean(db.prepare("SELECT 1 FROM report_complaint_details WHERE record_id='old-complaint'").get())).toBe(!complaints);
      expect(db.prepare("SELECT photo_storage_key FROM cart_deliveries WHERE id='cart'").get()?.photo_storage_key).toBe('cart-photo');
    },
  );

  it('uses configured windows overnight without Geotab and keeps the entire first Edmonton day', async () => {
    vi.stubEnv('CM_COMPLAINT_AUTO_DELETE_ENABLED', 'true');
    vi.stubEnv('CM_COMPLAINT_RETENTION_DAYS', '2');
    vi.stubEnv('CM_BLOCKED_CALL_AUTO_DELETE_ENABLED', 'true');
    vi.stubEnv('CM_BLOCKED_CALL_RETENTION_DAYS', '1');
    seed('old-call', '2026-03-08T23:59:59-06:00');
    seed('call-today', '2026-03-09T00:00:00-06:00');
    seed('old-complaint', '2026-03-07T23:59:59-07:00', 'Other', 'complaint');
    seed('complaint-yesterday', '2026-03-08T00:00:00-07:00', 'Other', 'complaint');
    const time = new Date('2026-03-09T07:05:00Z');
    const result = await runNightlyIfDue(time);
    expect(result).toMatchObject({ maintenance: { blockedCallsDeleted: 1, complaintsDeleted: 1 }, imports: null });
    expect(getLocalStorage().sqlite.prepare('SELECT id FROM report_records ORDER BY id').all().map(row => row.id))
      .toEqual(['call-today', 'complaint-yesterday']);
    expect(await runNightlyIfDue(time)).toBeUndefined();
    const cameraSync = vi.fn(async () => ({ created: 0, waiting: 0, failed: 0, placement: 0 }));
    await runNightlyIfDue(time, cameraSync);
    expect(cameraSync).toHaveBeenCalledOnce();
    expect(await runNightlyIfDue(time, cameraSync)).toBeUndefined();
    expect(blockedCallCutoffs(time).retainFrom).toBe('2026-03-09');
  });

  it.each(['0', '-7', '1.5', '', 'garbage', '99999999999999999'])('skips a misconfigured window (%j) and applies the other register', async invalid => {
    vi.stubEnv('CM_COMPLAINT_AUTO_DELETE_ENABLED', 'true');
    vi.stubEnv('CM_COMPLAINT_RETENTION_DAYS', invalid);
    vi.stubEnv('CM_BLOCKED_CALL_AUTO_DELETE_ENABLED', 'true');
    seed('old-call', '2020-01-01');
    seed('old-complaint', '2020-01-01', 'Complaint', 'complaint');
    const { sqlite: db } = getLocalStorage();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(await maintainReportRecords(db, directory, now)).toMatchObject({ complaintsDeleted: 0, blockedCallsDeleted: 1 });
      expect(error).toHaveBeenCalledWith(expect.stringContaining('CM_COMPLAINT_RETENTION_DAYS'));
      expect(db.prepare("SELECT 1 FROM report_records WHERE id='old-complaint'").get()).toBeDefined();
    } finally { error.mockRestore(); }
  });

  it('defers a complaint in an active digest, prunes it and its notification, and retries only its own queued photo', async () => {
    vi.stubEnv('CM_COMPLAINT_AUTO_DELETE_ENABLED', 'true');
    const { sqlite: db } = getLocalStorage();
    const id = randomUUID();
    const photo = randomUUID();
    const key = `reports/${id}/${photo}.jpg`;
    const file = privatePhotoPath(directory, key);
    seed(id, '2025-01-01', 'Missed pickup', 'complaint');
    db.prepare("INSERT INTO report_photos VALUES (?,?,?,'site.jpg','image/jpeg',1,0)").run(photo, id, key);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, jpg);
    const orphan = randomUUID();
    const blockedKey = `reports/${orphan}/${randomUUID()}.jpg`;
    const blockedFile = privatePhotoPath(directory, blockedKey);
    await mkdir(path.dirname(blockedFile), { recursive: true });
    await writeFile(blockedFile, jpg);
    db.prepare('INSERT INTO blocked_call_photo_cleanup VALUES (?,?)').run(blockedKey, orphan);

    db.exec(EMAIL_GROUP_SQL);
    db.exec('CREATE TABLE blocked_call_email_batches (id TEXT PRIMARY KEY, day TEXT, report_ids TEXT, report_context TEXT)');
    const batch = 'blocked-day:2026-12-08';
    const context = { period: { startDate: '2026-12-08', endDate: '2026-12-08' }, complaints: [{ id }], cartDeliveries: [{ referenceNumber: 'cart' }], photoCount: 0 };
    db.prepare("INSERT INTO blocked_call_email_batches VALUES (?,?,'[]',?)").run(batch, '2026-12-08', JSON.stringify(context));
    const message = db.prepare(`INSERT INTO report_email_outbox (id,report_id,recipient,subject,body,message_id,next_attempt_at,locked_until)
      VALUES (?,?,'fixture','subject','body',?,0,?)`);
    message.run('digest', batch, 'digest-message', now.getTime() + 60000);
    message.run('individual', id, 'record-message', 0);
    db.prepare("INSERT INTO report_email_groups (outbox_id, formats) VALUES ('digest',?)").run(JSON.stringify(['complaints-xlsx','cart-delivery-xlsx']));

    expect(await maintainReportRecords(db, directory, now)).toMatchObject({ deferred: 1, complaintsDeleted: 0 });
    expect((await stat(file)).isFile()).toBe(true);
    db.prepare("UPDATE report_email_outbox SET locked_until=0 WHERE id='digest'").run();
    // Simulate a locked original, then turn complaint deletion off before the retry.
    await rm(file);
    await mkdir(file);
    expect(await maintainReportRecords(db, directory, now)).toMatchObject({ deferred: 0, complaintsDeleted: 1, filesPending: 1 });
    expect(db.prepare("SELECT 1 FROM report_email_outbox WHERE id='individual'").get()).toBeUndefined();
    expect(db.prepare("SELECT subject FROM report_email_outbox WHERE id='digest'").get()?.subject).toContain('(1 report)');
    expect(JSON.parse(String(db.prepare('SELECT report_context FROM blocked_call_email_batches').get()?.report_context)))
      .toMatchObject({ complaints: [], cartDeliveries: context.cartDeliveries });
    expect((await stat(blockedFile)).isFile()).toBe(true);

    await rm(file, { recursive: true });
    await writeFile(file, jpg);
    vi.stubEnv('CM_COMPLAINT_AUTO_DELETE_ENABLED', 'false');
    vi.stubEnv('CM_BLOCKED_CALL_AUTO_DELETE_ENABLED', 'true');
    await maintainReportRecords(db, directory, now);
    expect((await stat(file)).isFile()).toBe(true);
    await expect(stat(blockedFile)).rejects.toMatchObject({ code: 'ENOENT' });
    vi.stubEnv('CM_COMPLAINT_AUTO_DELETE_ENABLED', 'true');
    expect(await maintainReportRecords(db, directory, now)).toMatchObject({ complaintsDeleted: 0, filesPending: 0 });
    await expect(stat(file)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(db.prepare('SELECT COUNT(*) AS n FROM complaint_photo_cleanup').get()?.n).toBe(0);
  });
});
