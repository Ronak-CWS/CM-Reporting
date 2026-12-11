import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { barcodeRpcValue, type CartDelivery } from '../lib/cart-delivery';
import { printedRpcValues, readCartPrint } from '../lib/cart-rpc-ocr';
import type { Worker } from 'tesseract.js';
import { createLocalStorage } from '../lib/local-storage';
import { backupStorage, verifyBackup } from '../scripts/storage-maintenance.mjs';

const runtime = vi.hoisted(() => ({ storage: undefined as ReturnType<typeof createLocalStorage> | undefined }));
vi.mock('../lib/local-storage', async original => ({
  ...await original<typeof import('../lib/local-storage')>(),
  getDatabase: () => runtime.storage!.database,
  getPhotoStorage: () => runtime.storage!.photos,
}));
vi.mock('../lib/location-catalogue-store', async () => {
  const { createLocationCatalogue } = await import('../lib/location-catalogue');
  const locations = (await import('./fixtures/service-locations.json')).default;
  return { getLocationCatalogue: () => createLocationCatalogue(locations) };
});
vi.mock('../lib/request-access', async original => ({
  ...await original<typeof import('../lib/request-access')>(), driverAccessResponse: () => null,
}));
import { GET } from '../app/api/cart-deliveries/route';
import { POST } from '../app/api/driver/cart-deliveries/route';
import { GET as getPhoto } from '../app/api/cart-deliveries/[id]/photo/route';
import { GET as getReports } from '../app/api/records/route';

const origin = 'https://cm.test';
const base = origin + '/api/cart-deliveries';
const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jH0sAAAAASUVORK5CYII=', 'base64');
const cart = { registeredCommunity: 'Test community', siteAddress: '123 Test Street', action: 'replaced',
  rpcNumber: 'RPC00001234', replacedBinRpcNumber: '000089' };
const proof = () => new File([bytes], 'cart.png', { type: 'image/png' });
let root: string;
let directory: string;
beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'cm-cart-test-'));
  directory = path.join(root, 'live');
  runtime.storage = createLocalStorage(directory);
  runtime.storage.sqlite.exec(await readFile(new URL('../drizzle/0003_cart_deliveries.sql', import.meta.url), 'utf8'));
});
afterAll(async () => { runtime.storage?.close(); if (root) await rm(root, { recursive: true, force: true }); });

function submit(id: string, changes = {}, files = [proof()]) {
  const form = new FormData();
  form.set('report', JSON.stringify({ ...cart, ...changes }));
  form.set('submissionId', id);
  for (const file of files) form.append('photos', file);
  return POST(new Request(origin + '/api/driver/cart-deliveries', { method: 'POST', body: form }));
}

async function list(query = ''): Promise<{ records: CartDelivery[]; total: number; nextCursor: string | null }> {
  return (await GET(new Request(base + query))).json();
}

describe('cart labels', () => {
  it('keeps barcode leading zeros and ignores unrelated sticker contents', () => {
    expect(barcodeRpcValue('000019')).toBe('000019');
    expect(barcodeRpcValue('rpc000019')).toBe('RPC000019');
    for (const label of ['https://example.invalid', '587-555-0000', 'Recycling', '']) expect(barcodeRpcValue(label)).toBe('');
  });
  it('uses one OCR pass on legible or absent text and rechecks uncertain digits before autofilling', async () => {
    const frame = { width: 960, height: 200 } as HTMLCanvasElement;
    const context = { drawImage: vi.fn(), getImageData: () => ({ data: new Uint8ClampedArray(4) }), putImageData: vi.fn() };
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => context }) });
    const recognize = vi.fn();
    const reader = { setParameters: vi.fn(), recognize } as unknown as Worker;
    const observation = (text: string, confidence: number) => ({ data: { text,
      tsv: `5\t1\t1\t1\t1\t1\t0\t0\t120\t20\t${confidence}\t${text}` } });
    const read = () => readCartPrint(frame, reader, 0, () => false);
    try {
      recognize.mockResolvedValueOnce(observation('RPC000019', 94));
      expect(await read()).toBe('RPC000019');
      expect(recognize).toHaveBeenCalledTimes(1);
      recognize.mockResolvedValueOnce(observation('Collective Waste', 99));
      expect(await read()).toBe('');
      expect(recognize).toHaveBeenCalledTimes(2);
      recognize.mockResolvedValueOnce(observation('RPC000019', 60)).mockResolvedValueOnce(observation('RPC000019', 72));
      expect(await read()).toBe('RPC000019');
      expect(recognize).toHaveBeenCalledTimes(4);
      recognize.mockResolvedValueOnce(observation('RPC000019', 64)).mockResolvedValueOnce(observation('RPC000018', 70));
      expect(await read()).toBe('');
      recognize.mockResolvedValueOnce(observation('RPC000019\nRPC000020', 99));
      expect(await read()).toBe('');
      expect(recognize).toHaveBeenCalledTimes(7);
    } finally { vi.unstubAllGlobals(); }
  });

  it('accepts printed RPC identifiers amidst other print without guessing unclear digits', () => {
    expect(printedRpcValues('QR RPC 00 117890\n587-555-0000\nRPC00117890')).toEqual(['RPC00117890']);
    expect(printedRpcValues('COLLECTIVE\n587-555-0000')).toEqual([]);
    expect(printedRpcValues('BERPC11732697 |')).toEqual(['RPC11732697']);
    expect(printedRpcValues('RPC1I7870')).toEqual([]);
    expect(printedRpcValues('RPC1173-2697')).toEqual([]);
    expect(printedRpcValues('RPC00123456 587-555-0123')).toEqual(['RPC00123456']);
    expect(printedRpcValues('RPC001234\nRPC009876')).toEqual(['RPC001234', 'RPC009876']);
  });
});

describe('cart movement register and evidence', () => {
  it('validates the address, action, RPC and one real image before writing', async () => {
    for (const change of [{ siteAddress: 'Unlisted' }, { registeredCommunity: 'Second community' }, { action: 'unknown' }, { action: 'recovered' }, { action: 'picked_up' },
      { region: 'Wood Buffalo' }, { region: '' }, { region: 'Unknown' }, { rpcNumber: '' }, { rpcNumber: 123 }, { rpcNumber: 'a'.repeat(251) },
      { replacedBinRpcNumber: 89 }, { replacedBinRpcNumber: 'a'.repeat(251) }, { replacedBinRpcNumber: '00\n89' }]) {
      expect((await submit(randomUUID(), change)).status).toBe(400);
    }
    for (const files of [[], [proof(), proof()], [new File(['plain text content'], 'cart.png', { type: 'image/png' })]]) {
      expect((await submit(randomUUID(), {}, files)).status).toBe(400);
    }
    expect((await submit('invalid')).status).toBe(400);
    expect((await list()).records).toEqual([]);
  });

  it('keeps one receipt and one photo across simultaneous saves, retries and conflicts', async () => {
    const id = randomUUID();
    const replies = await Promise.all([submit(id), submit(id)]);
    expect(replies.map(result => result.status)).toEqual([201, 201]);
    const receipt = await replies[0].json() as { receipt: { id: string; referenceNumber: string } };
    expect(await replies[1].json()).toEqual(receipt);
    expect(await (await submit(id, { region: 'Southern Alberta' })).json()).toEqual(receipt);
    expect((await list('?region=Southern+Alberta')).records[0]).toMatchObject({ id, region: 'Southern Alberta' });
    expect((await list('?region=Wood+Buffalo')).total).toBe(0);
    expect((await submit(id, { action: 'recovered' })).status).toBe(409);
    expect((await submit(id, { replacedBinRpcNumber: '000090' })).status).toBe(409);
    expect(await readdir(path.join(directory, 'photos', 'reports', id))).toHaveLength(1);
    const result = await list('?q=rpc00001234');
    expect(result).toMatchObject({ total: 1, nextCursor: null, records: [{ ...cart, id, recordedBy: 'Driver' }] });
    expect((await list('?q=000089')).records.map(row => row.id)).toEqual([id]);
    expect((await submit(randomUUID(), { action: 'delivered', rpcNumber: '000002', registeredCommunity: 'Second community', siteAddress: '789 Other Road' })).status).toBe(201);
    expect((await list('?q=OTHER%20road')).records[0]).toMatchObject({ action: 'delivered', rpcNumber: '000002', replacedBinRpcNumber: null });
    expect((await list('?q=000089')).total).toBe(1);
    expect((await list('?q=' + receipt.receipt.referenceNumber)).records[0].id).toBe(id);
    expect((await list('?cursor=2')).records.map(row => row.id)).toEqual([id]);
    expect((await GET(new Request(base + '?cursor=no'))).status).toBe(400);
    const reports = await (await getReports(new Request(origin + '/api/records'))).json() as { records: unknown[] };
    expect(reports.records).toEqual([]);

    const dest = path.join(root, 'backup');
    const fixture = fileURLToPath(new URL('./fixtures/service-locations.json', import.meta.url));
    await backupStorage(directory, dest, fixture);
    expect(await verifyBackup(dest)).toEqual({ reports: 2, photos: 2 });
    runtime.storage!.close();
    runtime.storage = createLocalStorage(dest);
    const stored = (await list('?q=rpc00001234')).records[0];
    const photo = await getPhoto(new Request(origin + stored.photoUrl), { params: Promise.resolve({ id }) });
    expect(photo.headers.get('cache-control')).toBe('private, no-store');
    expect(photo.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await photo.arrayBuffer())).toEqual(bytes);
    runtime.storage.sqlite.prepare('UPDATE cart_deliveries SET bin_action = NULL WHERE id = ?').run(id);
    expect((await list('?q=rpc00001234')).records[0].action).toBe('delivered');
  });

  it('keeps a missing old RPC blank and retries submissions saved before the new field', async () => {
    const id = randomUUID();
    const rpcNumber = '000072';
    const payload = { rpcNumber, replacedBinRpcNumber: undefined };
    const first = await submit(id, payload);
    expect(first.status).toBe(201);
    const receipt = await first.json();
    expect(await (await submit(id, { rpcNumber, replacedBinRpcNumber: '  ' })).json()).toEqual(receipt);
    expect((await list('?q=000072')).records[0].replacedBinRpcNumber).toBeNull();
    const location = { registeredCommunity: cart.registeredCommunity, siteAddress: cart.siteAddress };
    const oldHash = createHash('sha256').update(JSON.stringify(['replaced', location, rpcNumber, 'Driver', 'cart.png', 'image/png'])).update(bytes).digest('hex');
    const db = runtime.storage!.sqlite;
    expect(db.prepare('SELECT request_hash FROM cart_deliveries WHERE id = ?').get(id)?.request_hash).toBe(oldHash);
    const recoveryHash = createHash('sha256').update(JSON.stringify(['recovered', location, rpcNumber, 'Driver', 'cart.png', 'image/png'])).update(bytes).digest('hex');
    db.prepare("UPDATE cart_deliveries SET action='picked_up', bin_action='recovered', request_hash=? WHERE id=?").run(recoveryHash, id);
    expect(await (await submit(id, { ...payload, action: 'recovered' })).json()).toEqual(receipt);
    expect((await list('?q=000072')).records[0].action).toBe('recovered');
  });
});
