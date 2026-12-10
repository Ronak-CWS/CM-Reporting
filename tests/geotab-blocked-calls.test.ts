import { mkdir, mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import { geotabClient, downloadSnapshot, BLOCKED_CALL_RULES } from '../lib/geotab-api';
import { syncGeotabBlockedCalls } from '../lib/geotab-blocked-calls';
import { photoReviewer } from '../lib/geotab-photo-review';
import { initializeNightlyStore, maintainBlockedCalls, blockedCallCutoffs } from '../lib/blocked-call-nightly-store';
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
    if (method === 'GetAddresses') return json([{ streetNumber: '123', streetName: 'Test Street', city: 'Test community' }]);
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
  it('imports both rules, joins exact exceptions and camera channels, retries late media, and preserves office edits', async () => {
    const { flags, requests, client, download } = geotabFixture();
    const clear = photoReviewer('vision-fixture', async (url, init) => {
      expect(String(url)).toMatch(/^http:\/\/127\.0\.0\.1:/);
      const prompt = JSON.parse(String(init?.body));
      expect(prompt.messages[0].images).toEqual([Buffer.from(jpg).toString('base64'), Buffer.from(sideJpg).toString('base64')]);
      return Response.json({ message: { content: JSON.stringify({ clear: true, scope: 'pickup', reason: 'obstruction', evidence: 'A parked car is across the lift path.' }) } });
    });
    expect(await syncGeotabBlockedCalls(now, client, download, clear)).toEqual({ created: 1, waiting: 1, failed: 0, dispatchReview: 0 });
    const [first] = await listReportRecords();
    expect(first).toMatchObject({ siteAddress: '123 Test Street', registeredCommunity: 'Test community', status: 'Open',
      employeeName: 'Example Driver', occurredAt: '2026-12-08T10:12:00-07:00', blockage: { reasonCode: 'obstruction' } });
    expect(first.blockage?.notes).toContain('ASL-051');
    expect(first.photos.map(p => p.fileName)).toEqual(['Road camera.jpg', 'Side camera - extension 3.jpg']);
    expect((await readReportPhoto(first.id, first.photos[0].id))?.object.body).toEqual(jpg);
    expect((await readReportPhoto(first.id, first.photos[1].id))?.object.body).toEqual(sideJpg);
    const db = getLocalStorage().sqlite;
    expect(db.prepare("SELECT state FROM geotab_blocked_events WHERE exception_id='ex1'").get()?.state).toBe('waiting for auxiliary_3');
    db.prepare("UPDATE report_records SET issue_description='Office correction' WHERE id=?").run(first.id);
    flags.sideReady = true;
    expect(await syncGeotabBlockedCalls(now, client, download, uncertain)).toMatchObject({ created: 1, waiting: 0, dispatchReview: 1 });
    expect(await syncGeotabBlockedCalls(now, client, download, uncertain)).toMatchObject({ created: 0, waiting: 0 });
    const after = await listReportRecords();
    expect(after).toHaveLength(2);
    expect(after[0].issueDescription).toBe('Office correction');
    expect(after[1]).toMatchObject({ status: 'Open', blockage: { reasonLabel: 'Dispatch review needed', reasonCode: '' } });
    const dispatchEdit = await updateRecordFields(after[1].id, after[1].updatedAt, { reasonCode: 'bin_spacing' });
    expect(dispatchEdit.rootCause).toBe('Bin spacing');
    expect(dispatchEdit.issueDescription).toContain('Reason: Bin spacing.');
    expect(dispatchEdit.issueDescription).not.toContain('Dispatch review needed');
    expect(requests).toEqual(['https://images.example/cam0/road','https://images.example/cam0/auxiliary_3','https://images.example/cam1/road','https://images.example/cam1/auxiliary_3']);
  });

  it('continues importing the available rule when the other rule cannot be read', async () => {
    const fixture = geotabFixture();
    fixture.flags.sideReady = true;
    fixture.flags.missingButtonRule = true;
    expect(await syncGeotabBlockedCalls(now, fixture.client, fixture.download, uncertain)).toMatchObject({ created: 1, failed: 1 });
    expect((await listReportRecords())[0].blockage?.notes).toContain('Camera test w/ Aux trigger');
  });

  it('records a late Geotab call from the prior week as resolved', async () => {
    const fixture = geotabFixture();
    fixture.flags.sideReady = true;
    await syncGeotabBlockedCalls(new Date('2026-12-14T07:02:00Z'), fixture.client, fixture.download, uncertain);
    const reports = await listReportRecords();
    expect(reports).toHaveLength(2);
    for (const report of reports) expect(report).toMatchObject({ status: 'Resolved', resolutionDescription: WEEKLY_RESOLUTION });
  });

  it('uses dispatch review for uncertain, invalid, or unavailable model results', async () => {
    const photos = ['road','side'].map(fileName => ({ fileName, contentType: 'image/jpeg', bytes: jpg.slice().buffer }));
    for (const answer of [{ clear: false, reason: 'obstruction' }, { clear: true, reason: 'invented' }, { clear: true, reason: 'obstruction', evidence: '' }]) {
      const review = photoReviewer('fixture', async () => Response.json({ message: { content: JSON.stringify({ scope: 'pickup', ...answer }) } }));
      expect(await review(photos)).toBeNull();
    }
    expect(await photoReviewer('fixture', async () => { throw new Error('offline'); })(photos)).toBeNull();
    expect(await photoReviewer('off', async () => { throw new Error('must not be called'); })(photos)).toBeNull();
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
    expect(await maintainBlockedCalls(db, directory, now)).toEqual({ resolved: 2, deleted: 0, deferred: 0, filesPending: 0 });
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
    db.prepare("UPDATE report_records SET occurred_at='2026-11-28T23:59:59-07:00' WHERE id=?").run(imported);
    seed('exactly-ten','2026-11-29T00:00:00-07:00');
    seed('sunday','2026-12-06T23:59:59-07:00');
    seed('monday','2026-12-07T00:00:00-07:00');
    seed('yesterday','2026-12-08T00:00:00-07:00');
    seed('today','2026-12-09T00:01:00-07:00');
    seed('complaint','2026-10-01','Blocked call','complaint');
    seed('other-daily','2026-10-01','Unrelated daily');
    db.prepare("UPDATE report_records SET status='In progress',resolution_description='Dispatch notes' WHERE id='sunday'").run();
    expect(await maintainBlockedCalls(db, directory, now)).toMatchObject({ resolved: 2, deleted: 1, filesPending: 0 });
    expect(db.prepare('SELECT id FROM report_records WHERE id=?').get(imported)).toBeUndefined();
    await expect(stat(privatePhotoPath(directory,key))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(db.prepare("SELECT status,resolution_description FROM report_records WHERE id='sunday'").get())
      .toMatchObject({ status: 'Resolved', resolution_description: 'Dispatch notes' });
    for (const id of ['monday','yesterday','today','other-daily','complaint']) expect(db.prepare('SELECT status FROM report_records WHERE id=?').get(id)?.status).toBe('Open');
    expect(db.prepare("SELECT status FROM report_records WHERE id='exactly-ten'").get()?.status).toBe('Resolved');
    expect((await maintainBlockedCalls(db, directory, now)).deleted).toBe(0);
    expect((await syncGeotabBlockedCalls(now, fixture.client, fixture.download, uncertain)).created).toBe(0);
    expect(blockedCallCutoffs(new Date('2026-03-09T05:59:59Z'))).toEqual({ retainFrom:'2026-02-26', openFrom:'2026-03-02' });
    expect(blockedCallCutoffs(new Date('2026-03-09T06:00:00Z')).openFrom).toBe('2026-03-09');
    expect(blockedCallCutoffs(new Date('2026-11-02T06:59:59Z')).openFrom).toBe('2026-10-26');
    expect(blockedCallCutoffs(new Date('2026-11-02T07:00:00Z'))).toEqual({ retainFrom:'2026-10-23', openFrom:'2026-11-02' });
    expect(blockedCallCutoffs(new Date('2027-01-01T12:00:00Z')).openFrom).toBe('2026-12-28');
  });

  it('closes once at Monday midnight independently of Geotab, and retries a failed rollover', async () => {
    const { sqlite: db } = getLocalStorage();
    seed('previous','2026-12-13T23:59:59-07:00');
    seed('new-week','2026-12-14T00:00:00-07:00');
    seed('other','2026-12-12','Blocked call','complaint');
    const monday = new Date('2026-12-14T07:00:00Z');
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
    expect(await maintainBlockedCalls(db,directory,now)).toMatchObject({deleted:0,deferred:1});
    expect((await stat(file)).isFile()).toBe(true);
    db.prepare("UPDATE report_email_outbox SET locked_until=0 WHERE id='mail'").run();
    // A directory at the file key simulates a cleanup failure without deleting any outside file.
    await rm(file);
    await mkdir(file);
    expect(await maintainBlockedCalls(db,directory,now)).toMatchObject({deleted:1,filesPending:1});
    const remaining = db.prepare('SELECT * FROM blocked_call_email_batches').get()!;
    expect(JSON.parse(String(remaining.report_ids))).toEqual(['keep']);
    expect(JSON.parse(String(remaining.report_context))).toMatchObject({complaints:[{id:'complaint'}],photoCount:0,blockedRecords:[{report:{id:'keep'}}]});
    expect(db.prepare("SELECT subject FROM report_email_outbox WHERE id='mail'").get()?.subject).toContain('(2 reports)');
    await rm(file,{recursive:true});
    expect(await maintainBlockedCalls(db,directory,now)).toMatchObject({deleted:0,filesPending:0});
    expect(db.prepare('SELECT count(*) AS n FROM blocked_call_photo_cleanup').get()?.n).toBe(0);
  });

  it('runs once after the configured wall time, including after a restart, and ages records during an outage', async () => {
    vi.stubEnv('CM_BLOCKED_CALL_NIGHTLY_TIME','01:00');
    const sync = vi.fn(async () => ({ created:0, waiting:0, failed:0, dispatchReview:0 }));
    expect(await runNightlyIfDue(new Date('2026-12-09T07:59:00Z'), sync)).toBeUndefined();
    const results = await Promise.all([runNightlyIfDue(now,sync), runNightlyIfDue(now,sync)]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await runNightlyIfDue(now,sync)).toBeUndefined();
    expect(sync).toHaveBeenCalledOnce();
    seed('aging','2026-12-08');
    await expect(runNightlyIfDue(new Date('2026-12-14T15:00:00Z'), async () => { throw new Error('offline'); })).rejects.toThrow('offline');
    expect(getLocalStorage().sqlite.prepare("SELECT status FROM report_records WHERE id='aging'").get()?.status).toBe('Resolved');
  });
});
