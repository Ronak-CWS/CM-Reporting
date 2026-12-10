import { describe, expect, it, vi } from 'vitest';
import { geotabClient, type CameraEvent, type Trigger } from '../lib/geotab-api';
import { fortMcMurrayGeotabClient } from '../server/fort-mcmurray-geotab';

const base = () => geotabClient({
  ...process.env, CM_GEOTAB_DATABASE: 'fleet', CM_GEOTAB_USERNAME: 'test', CM_GEOTAB_PASSWORD: 'test',
}, () => { throw new Error('Unexpected network request'); });

describe('Fort McMurray camera imports', () => {
  it('keeps only the five exact ASLs when different trucks fire the same rule', async () => {
    const names = ['ASL-047', 'ASL-048', 'asl-051', 'ASL-052', 'ASL-053', 'FL-051', 'ASL-0510', 'ASL-050', ''];
    const events: Trigger[] = names.map((_, i) => ({
      id: 'event-' + i, deviceId: String(i), occurredAt: '2026-12-09T17:00:00Z', rule: 'Camera Button Pressed',
    }));
    events.push({ ...events[2], id: 'aux-event', rule: 'Camera test w/ Aux trigger' });
    const name = vi.fn(async (_type: 'Device' | 'User', id?: string) => names[Number(id)]);
    const client = fortMcMurrayGeotabClient({ ...base(), name, triggers: async () => events });
    const eligible = await client.triggers(new Date(0), new Date());
    expect(eligible.map(event => event.id)).toEqual(['event-0', 'event-1', 'event-2', 'event-3', 'event-4', 'aux-event']);
    expect(name).toHaveBeenCalledTimes(names.length);
  });

  it('covers full camera search dates without a boundary gap or duplicate recording', async () => {
    const first = new Date('2026-12-08T13:00:00Z');
    const last = new Date('2026-12-09T13:00:01Z');
    const marker: CameraEvent = { id: 'first', deviceId: 'truck', exceptionId: 'exception', eventStart: first.toISOString() };
    const ranges: number[][] = [];
    const recordingsByException = vi.fn(async (from: Date, to: Date) => {
      ranges.push([from.getTime(), to.getTime()]);
      return new Map([['exception', ranges.length === 1 ? [marker] : [marker, { ...marker, id: 'second' }]]]);
    });
    const client = fortMcMurrayGeotabClient({ ...base(), recordingsByException });
    const events = await client.recordingsByException(first, last, new Map([['exception', 'truck']]));
    expect(ranges).toEqual([[+first, +first + 86_400_000 - 1], [+first + 86_400_000, +last]]);
    expect(events.get('exception')?.map(event => event.id)).toEqual(['first', 'second']);
    await client.recordingsByException(first, last, new Map());
    expect(recordingsByException).toHaveBeenCalledTimes(2);
  });
});
