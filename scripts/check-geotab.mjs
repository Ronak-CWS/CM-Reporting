import nextEnv from '@next/env';
import { parseArgs } from 'node:util';
import { BLOCKED_CALL_RULES, CAMERA_SOURCES, downloadSnapshot } from '../lib/geotab-api.ts';
import { fortMcMurrayGeotabClient } from '../server/fort-mcmurray-geotab.ts';
import { selectedReportDay } from '../lib/email-report-options.ts';
import { edmontonDateKey } from '../lib/report-time.ts';

// Reads the two Geotab rules and verifies real image bytes in memory.
nextEnv.loadEnvConfig(process.cwd(), process.env.NODE_ENV === 'development');
try {
  const { values } = parseArgs({ options: { date: { type: 'string' }, asset: { type: 'string' } } });
  const day = selectedReportDay(values.date);
  const from = new Date(day + 'T00:00:00Z');
  const to = new Date(Math.min(Date.now(), from.getTime() + 32 * 3600_000));
  const client = fortMcMurrayGeotabClient();
  const triggers = (await client.triggers(from, to)).filter(t => edmontonDateKey(new Date(t.occurredAt)) === day);
  const cameras = await client.recordingsByException(from, to, new Map(triggers.map(t => [t.id, t.deviceId])));
  let verified = 0;
  for (const rule of BLOCKED_CALL_RULES) {
    let matches = 0, pairs = 0;
    for (const trigger of triggers.filter(t => t.rule === rule)) {
      const events = cameras.get(trigger.id) || [];
      if (values.asset) {
        const truck = events[0]?.deviceName || await client.name('Device', trigger.deviceId);
        if (truck.toLowerCase() !== values.asset.trim().toLowerCase()) continue;
      }
      matches++;
      if (pairs) continue;
      const frames = [];
      for (const event of events) frames.push(...await client.snapshots(event));
      const [road, side] = CAMERA_SOURCES.map(source => frames.find(f => f.source === source && f.type === 'SNAPSHOT' && f.url));
      if (!road || !side || road.url === side.url) continue;
      await downloadSnapshot('road', road.url);
      await downloadSnapshot('auxiliary_3', side.url);
      pairs++;
      verified++;
    }
    console.log(`${day} | ${rule} | ${matches} trigger(s) | ${pairs ? 'road and extension 3 verified' : 'no complete pair verified'}`);
  }
  if (verified < BLOCKED_CALL_RULES.length) process.exitCode = 2;
} catch (error) {
  console.error('Geotab check failed. ' + (/^(Geotab |Set CM_GEOTAB_|Expected one Geotab rule|Choose a valid report date)/.test(error.message) ? error.message : 'Check the server connection and camera access.'));
  process.exitCode = 1;
}
