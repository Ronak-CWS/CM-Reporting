import { MAX_PHOTO_BYTES, validatePhotos } from './photo-validation.ts';

export const BLOCKED_CALL_RULES = ['Camera Button Pressed', 'Camera test w/ Aux trigger'] as const;
export const CAMERA_SOURCES = ['road', 'auxiliary_3'] as const;
export type CameraSource = typeof CAMERA_SOURCES[number];
export interface Trigger { id: string; deviceId: string; driverId?: string; occurredAt: string; rule: string }
export interface CameraEvent { id: string; exceptionId?: string; deviceId: string; deviceName?: string; driverId?: string; eventStart: string }
export interface CameraRecording { source: string; type: string; start: string; url: string }
interface Entity { id: string; name?: string; firstName?: string; lastName?: string }
interface Exception { id: string; activeFrom: string; device: Entity; driver?: Entity | string; rule: Entity }
interface Position { latitude: number; longitude: number; dateTime: string }
interface Address { city?: string; street?: string; streetName?: string; streetNumber?: string; formattedAddress?: string }
interface Credentials { database: string; userName: string; sessionId: string }

function apiOrigin(host: string) {
  const url = new URL(host.includes('://') ? host : 'https://' + host);
  if (url.protocol !== 'https:' || !url.hostname.endsWith('.geotab.com') || url.username || url.password || url.port) {
    throw new Error('Use an HTTPS MyGeotab server under geotab.com.');
  }
  return url.origin;
}

export function geotabClient(env = process.env, request = fetch) {
  const database = env.CM_GEOTAB_DATABASE?.trim();
  const userName = env.CM_GEOTAB_USERNAME?.trim();
  const password = env.CM_GEOTAB_PASSWORD;
  if (!database || !userName || !password) throw new Error('Set CM_GEOTAB_DATABASE, CM_GEOTAB_USERNAME and CM_GEOTAB_PASSWORD on the reporting server.');
  const loginOrigin = apiOrigin(env.CM_GEOTAB_SERVER?.trim() || 'my.geotab.com');
  let origin = loginOrigin;
  let credentials: Credentials | undefined;
  async function rpc<T>(host: string, method: string, params: object): Promise<T> {
    const response = await request(host + '/apiv1', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ method, params, id: 1, jsonrpc: '2.0' }),
      redirect: 'error', signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(`Geotab ${method} returned HTTP ${response.status}.`);
    const body = await response.json() as { result?: T; error?: { data?: { type?: string } } };
    if (body.error || body.result == null) {
      const code = String(body.error?.data?.type ?? 'ApiError').replace(/[^a-zA-Z0-9_.]/g, '').slice(0, 70);
      throw Object.assign(new Error(`Geotab ${method} failed (${code}).`), { code });
    }
    return body.result as T;
  }
  async function login() {
    const result = await rpc<{ path: string; credentials: Credentials }>(loginOrigin, 'Authenticate', { database, userName, password });
    if (!result.credentials?.sessionId) throw new Error('Geotab returned no session.');
    origin = result.path && result.path !== 'ThisServer' ? apiOrigin(result.path) : loginOrigin;
    credentials = result.credentials;
  }
  async function call<T>(method: string, params: object): Promise<T> {
    if (!credentials) await login();
    try { return await rpc<T>(origin, method, { ...params, credentials }); }
    catch (error) {
      if ((error as { code?: string }).code !== 'InvalidUserException') throw error;
      await login();
      return rpc<T>(origin, method, { ...params, credentials });
    }
  }
  async function get<T>(typeName: string, search: object, resultsLimit?: number) {
    const result = await call<T[]>('Get', { typeName, search, resultsLimit });
    if (!Array.isArray(result)) throw new Error(`Geotab returned an invalid ${typeName} list.`);
    return result;
  }
  // Date searches include overlapping active events. Split saturated ranges;
  // the caller deduplicates exception IDs across the resulting intervals.
  async function exceptionRange(ruleId: string, start: number, end: number): Promise<Exception[]> {
    const limit = 5000;
    const rows = await get<Exception>('ExceptionEvent', { ruleSearch: { id: ruleId },
      fromDate: new Date(start).toISOString(), toDate: new Date(end).toISOString() }, limit);
    if (rows.length < limit) return rows;
    if (start === end) throw new Error('Geotab exception results exceed the limit at a single timestamp.');
    const middle = Math.floor((start + end) / 2);
    return [...await exceptionRange(ruleId, start, middle), ...await exceptionRange(ruleId, middle + 1, end)];
  }
  const entityNames = new Map<string, string>();
  async function name(type: 'User' | 'Device', id?: string) {
    if (!id || /^(?:UnknownDriverId|NoDriverId)$/i.test(id)) return '';
    const key = type + ':' + id;
    if (!entityNames.has(key)) {
      const [entity] = await get<Entity>(type, { id });
      const label = type === 'User' ? [entity?.firstName, entity?.lastName].filter(Boolean).join(' ') : entity?.name;
      entityNames.set(key, label || '');
    }
    return entityNames.get(key)!;
  }
  return {
    database, name,
    async triggers(from: Date, to: Date, onRuleError?: (rule: string) => void) {
      const triggers = new Map<string, Trigger>();
      for (const rule of BLOCKED_CALL_RULES) {
        try {
          const rules = (await get<Entity>('Rule', { name: rule })).filter(r => r.name?.toLowerCase() === rule.toLowerCase());
          if (rules.length !== 1) throw new Error(`Expected one Geotab rule named "${rule}", found ${rules.length}. Check rule access.`);
          for (const row of await exceptionRange(rules[0].id, from.getTime(), to.getTime())) {
            if (row.rule?.id !== rules[0].id || !row.id || !row.device?.id) continue;
            const date = Date.parse(row.activeFrom);
            if (!Number.isFinite(date) || date < from.getTime() || date > to.getTime()) continue;
            triggers.set(row.id, { id: row.id, occurredAt: row.activeFrom, deviceId: row.device.id,
              driverId: typeof row.driver === 'object' ? row.driver?.id : undefined, rule });
          }
        } catch (error) {
          if (!onRuleError) throw error;
          onRuleError(rule);
        }
      }
      return [...triggers.values()];
    },
    async recordingsByException(from: Date, to: Date, needed: Map<string, string>) {
      const matches = new Map<string, CameraEvent[]>();
      const pageStarts = new Set<string>();
      if (!needed.size) return matches;
      for (let page = 0; ; page++) {
        const rows = await get<CameraEvent>('CameraEvent', { fromDate: from.toISOString(), toDate: to.toISOString(), page, size: 100 });
        if (!rows.length) break;
        if (pageStarts.has(rows[0].id)) throw new Error('Geotab repeated a camera event page.');
        pageStarts.add(rows[0].id);
        for (const event of rows) {
          if (event.id && event.exceptionId && needed.get(event.exceptionId) === event.deviceId) {
            const events = matches.get(event.exceptionId) || [];
            if (!events.some(item => item.id === event.id)) events.push(event);
            matches.set(event.exceptionId, events);
          }
        }
        if (rows.length < 100) break;
      }
      return matches;
    },
    async snapshots(event: CameraEvent) {
      const rows = await get<{ id: string; recordings?: CameraRecording[] }>('CameraEventRecording', {
        eventId: [event.id], mediaType: ['SNAPSHOT'], source: [...CAMERA_SOURCES], includeUnblurred: false,
      });
      return rows.find(item => item.id === event.id)?.recordings ?? [];
    },
    async location(trigger: Trigger) {
      const points = await get<Position>('LogRecord', { deviceSearch: { id: trigger.deviceId },
        fromDate: trigger.occurredAt, toDate: trigger.occurredAt });
      const point = points.find(p => Date.parse(p.dateTime) === Date.parse(trigger.occurredAt)
        && Number.isFinite(p.latitude) && Math.abs(p.latitude) <= 90 && Number.isFinite(p.longitude) && Math.abs(p.longitude) <= 180);
      if (!point) return null;
      const [address] = await call<Address[]>('GetAddresses', { coordinates: [{ x: point.longitude, y: point.latitude }] });
      return { point, address };
    },
  };
}

export async function downloadSnapshot(source: CameraSource, signedUrl: string, request = fetch) {
  const url = new URL(signedUrl);
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Invalid Geotab snapshot URL.');
  const response = await request(url, { signal: AbortSignal.timeout(30_000), redirect: 'error' });
  if (!response.ok || !response.body) throw new Error(`Geotab snapshot returned HTTP ${response.status}.`);
  const reader = response.body.getReader();
  const chunks: ArrayBuffer[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_PHOTO_BYTES) { await reader.cancel(); throw new Error('Geotab snapshot exceeds the photo size limit.'); }
    chunks.push(Uint8Array.from(value).buffer);
  }
  const label = source === 'road' ? 'Road camera' : 'Side camera - extension 3';
  const [photo] = await validatePhotos([new File(chunks, label, { type: 'image/jpeg' })]);
  // A truncated upload can retain its JPEG signature. Decode it before committing the original to the register.
  const { default: sharp } = await import('sharp');
  await sharp(Buffer.from(photo.bytes), { failOn: 'error', limitInputPixels: 100_000_000 }).resize(1, 1).raw().toBuffer();
  const extension = photo.contentType.split('/')[1].replace('jpeg', 'jpg');
  return { ...photo, fileName: label + '.' + extension };
}
