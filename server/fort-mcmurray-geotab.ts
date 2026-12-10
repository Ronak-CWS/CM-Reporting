import { setTimeout as delay } from 'node:timers/promises';
import { geotabClient, type CameraEvent } from '../lib/geotab-api.ts';

export const FORT_MCMURRAY_ASLS: ReadonlySet<string> = new Set([
  'ASL-047', 'ASL-048', 'ASL-051', 'ASL-052', 'ASL-053',
]);

// MyGeotab uses HTTP 200 for some rate-limit errors. Avoid logging its response,
// which can contain account details or signed recording URLs.
const fleetRequest: typeof fetch = async (url, init) => {
  const call = JSON.parse(String(init?.body));
  if (call.method === 'Get' && call.params.typeName === 'CameraEvent') call.params.search.size = 500;
  const body = JSON.stringify(call);
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(url, { ...init, body, signal: AbortSignal.timeout(30_000) });
    if (attempt === 3) return response;
    const result = response.ok ? await response.clone().json() as {
      error?: { data?: { type?: string }; message?: string };
    } : undefined;
    const failure = result?.error;
    const limited = response.status === 429 || /overlimit|rate.?limit|too many requests|throttl/i.test(
      String(failure?.data?.type || '') + ' ' + String(failure?.message || ''));
    if (!limited) return response;
    const header = response.headers.get('retry-after');
    const seconds = Number(header);
    const retryAt = header && !Number.isFinite(seconds) ? Date.parse(header) : NaN;
    const wait = Number.isFinite(retryAt) ? retryAt - Date.now() : seconds * 1000;
    await response.body?.cancel();
    await delay(Math.max(61_000, wait || 0));
  }
};

export function fortMcMurrayGeotabClient(base = geotabClient(process.env, fleetRequest)) {
  return {
    ...base,
    async triggers(...args: Parameters<typeof base.triggers>) {
      const events = await base.triggers(...args);
      const eligible = new Set<string>();
      for (const id of new Set(events.map(event => event.deviceId))) {
        if (FORT_MCMURRAY_ASLS.has((await base.name('Device', id)).trim().toUpperCase())) eligible.add(id);
      }
      return events.filter(event => eligible.has(event.deviceId));
    },
    async recordingsByException(from: Date, to: Date, needed: Map<string, string>) {
      const matches = new Map<string, CameraEvent[]>();
      if (!needed.size) return matches;
      // Bound the size of each video search on busy fleets. Each timestamp
      // belongs to exactly one window, even at midnight.
      for (let start = from.getTime(); start <= to.getTime();) {
        const end = Math.min(start + 86_400_000 - 1, to.getTime());
        const page = await base.recordingsByException(new Date(start), new Date(end), needed);
        for (const [id, cameras] of page) {
          const prior = matches.get(id) ?? [];
          for (const camera of cameras) if (!prior.some(item => item.id === camera.id)) prior.push(camera);
          matches.set(id, prior);
        }
        start = end + 1;
      }
      return matches;
    },
  };
}
