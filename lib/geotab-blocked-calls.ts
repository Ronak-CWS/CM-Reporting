import { createHash } from 'node:crypto';
import { BLOCKED_CALL_SERVICE, describeBlockage } from './blocked-call-options';
import { AUTO_RESOLUTION, blockedCallCutoffs, initializeNightlyStore } from './blocked-call-nightly-store';
import { CAMERA_SOURCES, downloadSnapshot, geotabClient, type CameraRecording, type Trigger } from './geotab-api';
import { photoReviewer, type PhotoAssessment } from './geotab-photo-review';
import { getLocalStorage } from './local-storage';
import { getLocationCatalogue } from './location-catalogue-store';
import { createReportRecord, ensureSchema } from './reporting-store';
import { edmontonTimestamp } from './report-time';
import type { CreateReportRecordInput } from './report-types';

type Client = ReturnType<typeof geotabClient>;
type Location = Awaited<ReturnType<Client['location']>>;

// A stable UUID keeps the existing record/photo transaction idempotent, even
// if a process dies after commit and before updating its import ledger.
function reportId(database: string, exceptionId: string) {
  const bytes = createHash('sha256').update(JSON.stringify(['cm-geotab', database.toLowerCase(), exceptionId])).digest();
  bytes[6] = (bytes[6] & 15) | 128;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = bytes.subarray(0,16).toString('hex');
  return [hex.slice(0,8), hex.slice(8,12), hex.slice(12,16), hex.slice(16,20), hex.slice(20)].join('-');
}

function makeReport(trigger: Trigger, vehicle: string, driver: string, location: Location,
  assessment: PhotoAssessment | null, now: Date, weekStart: string): CreateReportRecordInput {
  const scope = assessment?.scope || 'pickup';
  const address = location?.address;
  const street = address?.streetName || address?.street || '';
  const house = [address?.streetNumber, street].filter(Boolean).join(' ');
  const community = address?.city || '';
  const catalogue = getLocationCatalogue();
  const approved = community && (scope === 'street' ? street : house)
    ? catalogue.resolve(scope, community, scope === 'street' ? street : house) : null;
  const gps = location ? [location.point.latitude.toFixed(6), location.point.longitude.toFixed(6)].join(', ') : '';
  const siteAddress = approved?.siteAddress || (scope === 'street' ? street : '') || address?.formattedAddress || house || gps;
  const notes = [
    `Truck ${vehicle}. Geotab trigger: ${trigger.rule}. Event ID: ${trigger.id}.`,
    gps && `Event GPS: ${gps}.`, !approved && 'The service address was unverified at import.',
    assessment && 'Extension 3 side photo: ' + assessment.evidence,
  ].filter(Boolean).join(' ');
  const blockage = { scope, reasonCode: assessment?.reasonCode ?? 'placement', reasonLabel: assessment?.reasonLabel ?? 'Placement',
    notes, streetFrom: '', streetTo: '', vehiclePlates: '' };
  const occurredAt = edmontonTimestamp(new Date(trigger.occurredAt));
  const resolved = occurredAt.slice(0,10) < weekStart;
  return {
    recordType: 'daily', occurredAt, region: 'Wood Buffalo', registeredCommunity: approved?.registeredCommunity || community, siteAddress,
    category: 'Blocked call', categoryOtherReason: '', serviceType: BLOCKED_CALL_SERVICE, routeNumber: '',
    employeeName: driver || 'Geotab', employeeTitle: 'Geotab camera import', priority: 'Normal',
    contactMedium: '', customerName: '', customerAddress: '', customerContactInformation: '',
    issueDescription: describeBlockage(siteAddress, blockage),
    rootCause: blockage.reasonLabel, correctiveAction: '', assignedTo: '', resolutionDueAt: '',
    status: resolved ? 'Resolved' : 'Open', resolvedAt: resolved ? edmontonTimestamp(now) : '',
    resolutionDescription: resolved ? AUTO_RESOLUTION : '',
    blockage,
  };
}

export async function syncGeotabBlockedCalls(
  now: Date,
  client = geotabClient(),
  download = downloadSnapshot,
  reviewSidePhoto = process.env.CM_GEOTAB_VISION_ENABLED?.trim().toLowerCase() === 'true' ? photoReviewer() : undefined,
) {
  await ensureSchema();
  const { sqlite: db } = getLocalStorage();
  initializeNightlyStore(db);
  const { retainFrom, openFrom } = blockedCallCutoffs(now);
  // Starting at UTC midnight also covers Edmonton midnight across both DST offsets.
  // Enforce the exact local-day boundary before registering any trigger.
  const from = new Date(retainFrom + 'T00:00:00Z');
  const add = db.prepare(`INSERT OR IGNORE INTO geotab_blocked_events
    (report_id, exception_id, source_day, rule_name, device_id, state) VALUES (?, ?, ?, ?, ?, 'waiting for camera event')`);
  const state = db.prepare('SELECT state FROM geotab_blocked_events WHERE report_id=?');
  const saved = db.prepare('SELECT 1 FROM report_records WHERE id=?');
  const mark = db.prepare("UPDATE geotab_blocked_events SET state=? WHERE report_id=? AND state<>'imported'");
  const pending: { trigger: Trigger; id: string }[] = [];
  const counts = { created: 0, waiting: 0, failed: 0, placement: 0 };
  const triggers = await client.triggers(from, now, rule => {
    console.error('Could not read Geotab blocked-call rule: ' + rule);
    counts.failed++;
  });
  for (const trigger of triggers) {
    const day = edmontonTimestamp(new Date(trigger.occurredAt)).slice(0,10);
    if (day < retainFrom) continue;
    const id = reportId(client.database, trigger.id);
    add.run(id, trigger.id, day, trigger.rule, trigger.deviceId);
    if (state.get(id)?.state === 'imported') continue;
    if (saved.get(id)) { mark.run('imported', id); continue; }
    pending.push({ trigger, id });
  }
  pending.sort((a, b) => Date.parse(a.trigger.occurredAt) - Date.parse(b.trigger.occurredAt)
    || a.trigger.id.localeCompare(b.trigger.id));
  const cameras = await client.recordingsByException(from, now, new Map(pending.map(({trigger}) => [trigger.id, trigger.deviceId])));
  for (const { trigger, id } of pending) {
    let step = 'retrieving camera recordings';
    try {
      const events = cameras.get(trigger.id) || [];
      const frames: CameraRecording[] = [];
      for (const event of events) frames.push(...await client.snapshots(event));
      const time = Date.parse(trigger.occurredAt);
      const ordered = frames.filter(f => f.type === 'SNAPSHOT' && f.url && Number.isFinite(Date.parse(f.start)))
        .sort((a,b) => Math.abs(Date.parse(a.start) - time) - Math.abs(Date.parse(b.start) - time));
      const [road, side] = CAMERA_SOURCES.map(source => ordered.find(f => f.source === source));
      if (!road || !side || road.url === side.url) {
        const missing = CAMERA_SOURCES.filter((_,i) => ![road, side][i]);
        const detail = !events.length ? 'camera event' : missing.join(' and ') || 'distinct camera views';
        mark.run('waiting for ' + detail, id);
        counts.waiting++;
        continue;
      }
      step = 'downloading snapshots';
      const [roadPhoto, sidePhoto] = await Promise.all([download('road', road.url), download('auxiliary_3', side.url)]);
      step = 'looking up event location and driver';
      const vehicle = events.find(event => event.deviceName)?.deviceName || await client.name('Device', trigger.deviceId) || trigger.deviceId;
      const driver = await client.name('User', trigger.driverId || events[0]?.driverId);
      const location = await client.location(trigger);
      let assessment: PhotoAssessment | null = null;
      if (reviewSidePhoto) {
        step = 'reviewing extension 3 side photo';
        assessment = await reviewSidePhoto(sidePhoto);
      }
      step = 'saving the report';
      await createReportRecord(makeReport(trigger, vehicle, driver, location, assessment, now, openFrom), [roadPhoto, sidePhoto], id);
      mark.run('imported', id);
      counts.created++;
      if (!assessment) counts.placement++;
    } catch {
      if (saved.get(id)) { mark.run('imported', id); continue; }
      mark.run('retry: ' + step, id);
      counts.failed++;
    }
  }
  return counts;
}
