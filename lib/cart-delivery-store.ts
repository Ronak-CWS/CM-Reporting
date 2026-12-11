import { effectiveRegion, regionFilter, storedRegionSql, submissionRegion } from './report-regions';
import { createHash, randomUUID } from 'node:crypto';
import { appPath } from './app-path.js';
import { CART_RPC_LIMIT, cartReferenceNumber, type CartDirection, type CartDelivery } from './cart-delivery';
import { InputError } from './input-error';
import { getDatabase, getPhotoStorage } from './local-storage';
import { getLocationCatalogue } from './location-catalogue-store';
import { validatePhotos } from './photo-validation';
import { RECORD_PAGE_SIZE } from './report-filters';
import { ensureSchema } from './reporting-store';

interface CartRow {
  sequence: number;
  id: string;
  action: CartDirection;
  bin_action: 'recovered' | 'replaced' | null;
  region: string | null;
  registered_community: string;
  site_address: string;
  rpc_number: string;
  replaced_bin_rpc_number: string | null;
  recorded_at: string;
  recorded_by: string;
  photo_storage_key: string;
  photo_name: string;
  photo_type: string;
  photo_size: number;
  request_hash: string;
}

function cartRecord(row: CartRow): CartDelivery {
  return {
    id: row.id, referenceNumber: cartReferenceNumber(row.sequence),
    region: effectiveRegion(row.region, row.registered_community),
    action: row.bin_action ?? row.action, registeredCommunity: row.registered_community, siteAddress: row.site_address,
    rpcNumber: row.rpc_number, replacedBinRpcNumber: row.replaced_bin_rpc_number,
    recordedAt: row.recorded_at, recordedBy: row.recorded_by,
    photoName: row.photo_name, photoUrl: appPath(`/api/cart-deliveries/${row.id}/photo`),
  };
}

function existingCart(id: string) {
  return getDatabase().prepare('SELECT * FROM cart_deliveries WHERE id = ?').bind(id).first<CartRow>();
}

function matchingCart(row: CartRow, hash: string) {
  if (row.request_hash !== hash) throw new InputError('This submission was already saved with different details. Start a new cart entry.', 409);
  return cartRecord(row);
}

function readRpcNumber(raw: unknown, optional = false) {
  const value = typeof raw === 'string' ? raw.trim() : null;
  if (value === null || (!optional && !value) || value.length > CART_RPC_LIMIT || /[\u0000-\u001f\u007f]/u.test(value)) {
    const field = optional ? 'an old bin RPC#' : 'an RPC#';
    throw new InputError(`Enter ${field} of up to ${CART_RPC_LIMIT} printable characters.`);
  }
  return value;
}

export async function saveCartDelivery(payload: unknown, files: File[], id: string, recordedBy: string) {
  if (!/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(id)) throw new InputError('Start a new cart entry to submit a photo.');
  const body = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {};
  const action = body.action;
  const legacy = action === 'recovered' || action === 'picked_up';
  if (!legacy && action !== 'delivered' && action !== 'replaced') throw new InputError('Choose Bin delivered or Bin replaced.');
  if (typeof body.siteAddress !== 'string' || typeof body.registeredCommunity !== 'string') throw new InputError('Choose a service address from the list.');
  const rpcNumber = readRpcNumber(body.rpcNumber);
  const replacedBinRpcNumber = action === 'replaced' ? readRpcNumber(body.replacedBinRpcNumber ?? '', true) || null : null;
  const catalogue = getLocationCatalogue();
  if (!catalogue.available) throw new InputError('The service address list is not available. Please contact the office.', 503);
  const location = catalogue.resolve('pickup', body.registeredCommunity, body.siteAddress);
  if (!location) throw new InputError('Choose a service address from the list.');
  const region = submissionRegion(body.region, location.registeredCommunity);
  if (files.length !== 1) throw new InputError('Add one photo of the cart.');
  const [photo] = await validatePhotos(files);
  const details = [action, location, rpcNumber, recordedBy, photo.fileName, photo.contentType];
  // Keep receipts from before a second RPC could be supplied valid on retry.
  if (replacedBinRpcNumber) details.push(replacedBinRpcNumber);
  const hash = createHash('sha256').update(JSON.stringify(details))
    .update(new Uint8Array(photo.bytes)).digest('hex');

  await ensureSchema();
  const existing = await existingCart(id);
  if (existing) return matchingCart(existing, hash);
  if (legacy) throw new InputError('Choose Bin delivered or Bin replaced.');

  // Each in-flight attempt owns its file. Only the winning file is retained on concurrent retries.
  const key = `reports/${id}/${randomUUID()}`;
  const storage = getPhotoStorage();
  const db = getDatabase();
  let saved: CartRow | null;
  try {
    await storage.put(key, photo.bytes, { httpMetadata: { contentType: photo.contentType } });
    const [, selected] = await db.batch<CartRow>([
      db.prepare(`INSERT INTO cart_deliveries (id, action, bin_action, region, registered_community, site_address, rpc_number, replaced_bin_rpc_number,
        recorded_at, recorded_by, photo_storage_key, photo_name, photo_type, photo_size, request_hash)
        VALUES (?, 'delivered', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`)
        .bind(id, action === 'replaced' ? 'replaced' : null, region, location.registeredCommunity, location.siteAddress,
          rpcNumber, replacedBinRpcNumber, new Date().toISOString(), recordedBy, key, photo.fileName, photo.contentType, photo.bytes.byteLength, hash),
      db.prepare('SELECT * FROM cart_deliveries WHERE id = ?').bind(id),
    ]);
    saved = selected.results[0];
  } catch (error) {
    // A lost database response can follow a successful commit. Verify ownership before removing the file.
    saved = await existingCart(id);
    if (!saved) { await storage.delete([key]); throw error; }
  }
  if (saved.photo_storage_key !== key) await storage.delete([key]);
  return matchingCart(saved, hash);
}

export async function listCartDeliveries(params: URLSearchParams) {
  const search = (params.get('q') || '').trim();
  const cursor = params.get('cursor');
  if (search.length > 250 || (cursor !== null && (!/^[1-9]\d*$/.test(cursor) || !Number.isSafeInteger(Number(cursor))))) {
    throw new InputError('Check the cart search or reload the register.');
  }
  await ensureSchema();
  const db = getDatabase();
  const region = regionFilter(params);
  const conditions: string[] = [];
  const args: string[] = [];
  if (region) { conditions.push(storedRegionSql('cart_deliveries') + ' = ?'); args.push(region); }
  if (search) {
    conditions.push(`(instr(lower(site_address), lower(?)) OR instr(lower(rpc_number), lower(?))
    OR instr(lower(replaced_bin_rpc_number), lower(?)) OR instr(lower(registered_community), lower(?))
    OR instr(lower(printf('CM-CART-%06d', sequence)), lower(?)))`);
    args.push(search, search, search, search, search);
  }
  const match = conditions.length ? 'WHERE ' + conditions.join(' AND ') : '';
  const after = cursor ? `${match ? 'AND' : 'WHERE'} sequence < ?` : '';
  const [count, page] = await db.batch<CartRow & { total: number }>([
    db.prepare(`SELECT COUNT(*) AS total FROM cart_deliveries ${match}`).bind(...args),
    db.prepare(`SELECT * FROM cart_deliveries ${match} ${after} ORDER BY sequence DESC LIMIT ?`)
      .bind(...args, ...(cursor ? [Number(cursor)] : []), RECORD_PAGE_SIZE + 1),
  ]);
  const rows = page.results.slice(0, RECORD_PAGE_SIZE);
  return { records: rows.map(cartRecord), total: count.results[0].total,
    nextCursor: page.results.length > RECORD_PAGE_SIZE ? String(rows[rows.length - 1].sequence) : null };
}

export async function readCartPhoto(id: string) {
  await ensureSchema();
  const row = await existingCart(id);
  if (!row) return null;
  const image = await getPhotoStorage().get(row.photo_storage_key);
  if (!image) throw new Error('Saved cart photo unavailable.');
  return { body: image.body, fileName: row.photo_name, contentType: row.photo_type, size: row.photo_size };
}
