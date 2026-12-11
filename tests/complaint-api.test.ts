import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLocalStorage } from '../lib/local-storage';
import type { ReportRecord } from '../lib/report-types';

const { runtime } = vi.hoisted(() => ({ runtime: {
  storage: undefined as ReturnType<typeof createLocalStorage> | undefined, catalogueAvailable: true,
} }));
vi.mock('../lib/local-storage', async (original) => ({
  ...await original<typeof import('../lib/local-storage')>(),
  getDatabase: () => runtime.storage!.database,
  getPhotoStorage: () => runtime.storage!.photos,
}));
vi.mock('../lib/location-catalogue-store', async () => {
  const { createLocationCatalogue } = await import('../lib/location-catalogue');
  const locations = (await import('./fixtures/service-locations.json')).default;
  return { getLocationCatalogue: () => createLocationCatalogue(runtime.catalogueAvailable ? [...locations, { community: 'Fort McMurray', address: '123 Test Street', street: 'Test Street' }] : []) };
});
import { GET, POST, PATCH } from '../app/api/records/route';
import { GET as exportRecords } from '../app/api/export/route';

const complaint = {
  recordType: 'complaint', occurredAt: '2026-10-04T14:00', registeredCommunity: 'Test community',
  category: 'Service quality', employeeName: 'Test Staff', employeeTitle: 'Dispatcher', contactMedium: 'Phone call',
  customerName: 'Test Customer', customerAddress: '456 Example Avenue', customerContactInformation: 'customer@example.invalid',
  issueDescription: 'Details of the service complaint.', status: 'Open', priority: 'Normal',
};
function submit(patch: Record<string, unknown> = {}) {
  return POST(new Request('https://cm.test/api/records', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...complaint, ...patch }),
  }));
}
let directory: string;
beforeAll(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'cm-complaint-test-'));
  runtime.storage = createLocalStorage(directory);
  // Start from the original schema, with a real pre-upgrade complaint in it.
  runtime.storage.sqlite.exec(await readFile(new URL('../drizzle/0000_tricky_whizzer.sql', import.meta.url), 'utf8'));
  runtime.storage.sqlite.prepare(`INSERT INTO report_records
    (id, reference_number, record_type, occurred_at, reported_at, registered_community, category,
     employee_name, issue_description, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run('legacy-complaint', 'CM-CMP-LEGACY', 'complaint', complaint.occurredAt, complaint.occurredAt,
      complaint.registeredCommunity, 'Other', complaint.employeeName, 'Existing complaint details', complaint.occurredAt, '');
});
beforeEach(() => { runtime.catalogueAvailable = true; });
afterAll(async () => {
  runtime.storage?.close();
  vi.unstubAllEnvs();
  // Remove only the exact temporary directory created by this suite.
  if (directory) await rm(directory, { recursive: true, force: true });
});

describe('complaint Other explanations', () => {
  it.each([undefined, '', '   ', 123])('requires a written explanation for Other (%s)', async (categoryOtherReason) => {
    const response = await submit({ category: 'Other', categoryOtherReason });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'Explain the reason for choosing Other.' });
  });
  it('rejects an oversized explanation and an unlisted category', async () => {
    expect((await submit({ category: 'Other', categoryOtherReason: 'x'.repeat(501) })).status).toBe(400);
    expect((await submit({ category: 'other', categoryOtherReason: 'Example' })).status).toBe(400);
  });
  it('discards a stale Other explanation when a listed category is selected', async () => {
    const response = await submit({ categoryOtherReason: 'No longer applicable' });
    expect(response.status).toBe(201);
    const { record } = await response.json() as { record: ReportRecord };
    expect(record.categoryOtherReason).toBe('');
    expect(record.customerContactInformation).toBe(complaint.customerContactInformation);
  });
  it('preserves old complaints when the additional storage is created automatically', async () => {
    const { records } = await (await GET(new Request('https://cm.test/api/records'))).json() as { records: ReportRecord[] };
    expect(records.find(record => record.id === 'legacy-complaint')).toMatchObject({
      category: 'Other', categoryOtherReason: '', issueDescription: 'Existing complaint details',
    });
  });
  it('saves the explanation through restart and resolution updates and includes it in exports and queued mail', async () => {
    vi.stubEnv('REPORT_EMAIL_ENABLED', 'true');
    vi.stubEnv('REPORT_EMAIL_TO', 'office@example.invalid');
    vi.stubEnv('CM_PUBLIC_ORIGIN', 'https://cm.test');
    const reason = 'Request for a community information session';
    const response = await submit({ category: 'Other', categoryOtherReason: `  ${reason}  ` });
    expect(response.status).toBe(201);
    const { record } = await response.json() as { record: ReportRecord };
    expect(record.categoryOtherReason).toBe(reason);
    runtime.storage!.close();
    runtime.storage = createLocalStorage(directory);
    const { records } = await (await GET(new Request('https://cm.test/api/records'))).json() as { records: ReportRecord[] };
    expect(records.find(item => item.id === record.id)?.categoryOtherReason).toBe(reason);
    const updated = await PATCH(new Request('https://cm.test/api/records', {
      method: 'PATCH', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: record.id, status: 'Resolved', resolutionDescription: 'Information provided.' }),
    }));
    expect(updated.status).toBe(200);
    expect((await updated.json() as { record: ReportRecord }).record.categoryOtherReason).toBe(reason);
    for (const type of ['complaints', 'daily']) {
      const csv = await (await exportRecords(new Request(`https://cm.test/api/export?type=${type}`))).text();
      expect(csv).toContain(`Other category reason: ${reason}\n\n${complaint.issueDescription}`);
      if (type === 'complaints') expect(csv.split('\r\n')[0].split('\",\"')).toHaveLength(13);
    }
    expect(await runtime.storage.database.prepare('SELECT body FROM report_email_outbox WHERE report_id = ?').bind(record.id).first())
      .toHaveProperty('body', expect.stringContaining(`Other category reason: ${reason}`));
  });
});

async function savedRecord(response: Response): Promise<ReportRecord> {
  return (await response.json() as { record: ReportRecord }).record;
}

function editComplaint(record: ReportRecord, changes: Record<string, unknown>) {
  return PATCH(new Request('https://cm.test/api/records', {
    method: 'PATCH', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: record.id, expectedUpdatedAt: record.updatedAt, changes }),
  }));
}

describe('editing a logged complaint', () => {
  it('persists corrections on the original record and includes them in the register and export', async () => {
    const { record } = await (await submit()).json() as { record: ReportRecord };
    const changes = {
      occurredAt: '2026-10-03T08:45', registeredCommunity: 'test COMMUNITY', contactMedium: 'Email',
      priority: 'High', category: 'Other', categoryOtherReason: 'Updated category explanation',
      employeeName: 'New Employee', employeeTitle: 'Supervisor', customerName: '', customerAddress: '18 Updated Road',
      customerContactInformation: '', issueDescription: 'Corrected missed pickup details', assignedTo: 'Dispatch',
      status: 'Resolved', resolutionDescription: 'Pickup completed', resolvedAt: '2026-10-04T11:20',
    };
    const saved = await editComplaint(record, changes);
    expect(saved.status).toBe(200);
    const { record: updated } = await saved.json() as { record: ReportRecord };
    expect(updated).toMatchObject({ ...changes, registeredCommunity: 'Test community', id: record.id,
      referenceNumber: record.referenceNumber, createdAt: record.createdAt, reportedAt: record.reportedAt });
    expect(updated.updatedAt).not.toBe(record.updatedAt);
    runtime.storage!.close();
    runtime.storage = createLocalStorage(directory);
    const list = await (await GET(new Request('https://cm.test/api/records?type=complaint'))).json() as { records: ReportRecord[] };
    expect(list.records.filter(item => item.id === record.id)).toEqual([updated]);
    const csv = await (await exportRecords(new Request('https://cm.test/api/export?type=complaints'))).text();
    expect(csv).toContain('18 Updated Road');
    expect(csv).toContain('Updated category explanation');

    const reopened = await editComplaint(updated, { status: 'Open', category: 'Service quality' });
    expect(await savedRecord(reopened)).toMatchObject({ status: 'Open', resolvedAt: '', categoryOtherReason: '', customerAddress: '18 Updated Road' });
  });

  it('rejects invalid edits without saving any part of a change', async () => {
    const { record } = await (await submit()).json() as { record: ReportRecord };
    for (const invalid of [
      { customerAddress: '  ' }, { status: 'Resolved' }, { category: 'Other' }, { registeredCommunity: 'Unknown' },
      { occurredAt: '2026-02-30T10:00' }, { priority: 'Critical' }, { id: 'different-id' }, { customerName: null },
    ]) {
      expect((await editComplaint(record, { assignedTo: 'Pending validation', ...invalid })).status).toBe(400);
    }
    const response = await editComplaint(record, { customerName: 'Confirmed' });
    expect(response.status).toBe(200);
    expect(await savedRecord(response)).toMatchObject({ customerName: 'Confirmed', assignedTo: '', status: 'Open' });
  });

  it('keeps the winning edit and its Other explanation when two people save the same version', async () => {
    const { record } = await (await submit()).json() as { record: ReportRecord };
    const responses = await Promise.all(['First explanation', 'Second explanation'].map(categoryOtherReason =>
      editComplaint(record, { category: 'Other', categoryOtherReason })));
    expect(responses.map(response => response.status).sort()).toEqual([200, 409]);
    const winner = await savedRecord(responses.find(response => response.ok)!);
    const list = await (await GET(new Request('https://cm.test/api/records'))).json() as { records: ReportRecord[] };
    expect(list.records.find(item => item.id === record.id)).toEqual(winner);
  });

  it('edits old complaints with missing fields even if the catalogue is offline and creates their Other detail on first edit', async () => {
    const { records } = await (await GET(new Request('https://cm.test/api/records'))).json() as { records: ReportRecord[] };
    const legacy = records.find(item => item.id === 'legacy-complaint')!;
    runtime.catalogueAvailable = false;
    const response = await editComplaint(legacy, { employeeName: 'Updated employee' });
    expect(response.status).toBe(200);
    const { record } = await response.json() as { record: ReportRecord };
    expect(record.categoryOtherReason).toBe('');
    const reason = await editComplaint(record, { categoryOtherReason: 'Archived complaint' });
    expect(reason.status).toBe(200);
    expect((await savedRecord(reason)).categoryOtherReason).toBe('Archived complaint');
  });
});

describe('complaint communities', () => {
  it.each([undefined, '', '   '])('accepts an unnamed customer (%s) but still requires an address', async (customerName) => {
    const response = await submit({ customerName, customerContactInformation: '' });
    expect(response.status).toBe(201);
    const { record } = await response.json() as { record: ReportRecord };
    expect(record.customerName).toBe('');
    expect(record.customerAddress).toBe('456 Example Avenue');
    const missingAddress = await submit({ customerName, customerAddress: '   ' });
    expect(missingAddress.status).toBe(400);
    expect(await missingAddress.json()).toEqual({ error: 'Customer address is required.' });
  });
  it.each(['Tes', 'Made-up community'])('rejects unlisted community %s on direct API submission', async (registeredCommunity) => {
    const response = await submit({ registeredCommunity });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'Choose a registered community from the service list.' });
  });
  it('derives the region from an unlisted address with a registered community and rejects ambiguous input', async () => {
    for (const address of ['19 Outside Road, Test community', '19 Outside Road, Test community, AB T1A 1A1, Canada']) {
      const response = await submit({ registeredCommunity: '', customerAddress: address });
      expect(response.status).toBe(201);
      const { record } = await response.json() as { record: ReportRecord };
      expect(record).toMatchObject({ customerAddress: address, registeredCommunity: 'Test community', region: 'Southern Alberta' });
    }
    for (const address of ['19 Outside Road', '19 Outside Road, Unknown town', '19 Outside Road, Unit 3']) {
      expect((await submit({ registeredCommunity: '', customerAddress: address })).status).toBe(400);
    }
  });
  it('corrects the saved region when a new full address identifies another registered community', async () => {
    const { record } = await (await submit()).json() as { record: ReportRecord };
    const response = await PATCH(new Request('https://cm.test/api/records', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: record.id, expectedUpdatedAt: record.updatedAt, changes: { customerAddress: '17 New Road, Fort McMurray' } }),
    }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ record: { region: 'Wood Buffalo', registeredCommunity: 'Fort McMurray' } });
  });
  it('saves and reloads a complaint with the catalogue spelling and no contact information', async () => {
    const response = await submit({ registeredCommunity: '  test COMMUNITY  ', customerContactInformation: undefined });
    expect(response.status).toBe(201);
    const { record } = await response.json() as { record: ReportRecord };
    expect(record).toMatchObject({ registeredCommunity: 'Test community', customerContactInformation: '' });
    const listed = await (await GET(new Request('https://cm.test/api/records'))).json() as { records: ReportRecord[] };
    expect(listed.records.find(item => item.id === record.id)).toMatchObject({ registeredCommunity: 'Test community', customerContactInformation: '' });
  });
  it('fails closed if the community catalogue is unavailable', async () => {
    runtime.catalogueAvailable = false;
    const response = await submit();
    expect(response.status).toBe(503);
    expect((await response.json() as { error: string }).error).toContain('community list is not available');
  });
});
