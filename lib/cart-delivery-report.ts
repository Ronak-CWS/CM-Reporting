import { effectiveRegion } from './report-regions.ts';
import type { DatabaseSync } from 'node:sqlite';
import { cartReferenceNumber, type CartDelivery } from './cart-delivery.ts';
import { edmontonTimestamp } from './report-time.ts';
import type { ReportPeriod } from './email-report-options.ts';

export type CartReportEntry = Pick<CartDelivery, 'referenceNumber' | 'action' | 'region' | 'registeredCommunity' |
  'siteAddress' | 'rpcNumber' | 'replacedBinRpcNumber' | 'recordedAt' | 'recordedBy'> & {
    photos: { storage_key: string; content_type: string; file_name: string }[];
  };

// Cart timestamps are UTC. At 00:00 UTC Edmonton still has the offset that will
// apply at the upcoming local midnight, including on the two DST transition days.
function midnightUtc(day: number) {
  const offset = edmontonTimestamp(new Date(day)).split('T')[1].slice(8);
  const [hours, minutes, seconds = 0] = offset.slice(1).split(':').map(Number);
  const offsetMs = (hours * 3600 + minutes * 60 + seconds) * 1000;
  return new Date(day + (offset.startsWith('-') ? offsetMs : -offsetMs)).toISOString();
}

const cartPeriodWhere = ' FROM cart_deliveries WHERE recorded_at >= ? AND recorded_at < ?';
function bounds(period: ReportPeriod): [string, string] {
  return [midnightUtc(Date.parse(period.startDate)), midnightUtc(Date.parse(period.endDate) + 86_400_000)];
}

export function cartReportCount(db: DatabaseSync, period: ReportPeriod) {
  return Number(db.prepare('SELECT count(*) AS n' + cartPeriodWhere).get(...bounds(period))?.n ?? 0);
}

export function cartReportEntries(db: DatabaseSync, period: ReportPeriod): CartReportEntry[] {
  const rows = db.prepare('SELECT *' + cartPeriodWhere + ' ORDER BY recorded_at, sequence').all(...bounds(period));
  return rows.map(row => ({
    region: effectiveRegion(row.region, String(row.registered_community)),
    referenceNumber: cartReferenceNumber(Number(row.sequence)),
    action: (row.bin_action ?? row.action) as CartDelivery['action'],
    registeredCommunity: String(row.registered_community), siteAddress: String(row.site_address),
    rpcNumber: String(row.rpc_number), replacedBinRpcNumber: typeof row.replaced_bin_rpc_number === 'string' ? row.replaced_bin_rpc_number : null,
    recordedAt: String(row.recorded_at), recordedBy: String(row.recorded_by),
    photos: [{ storage_key: String(row.photo_storage_key), content_type: String(row.photo_type), file_name: String(row.photo_name) }],
  }));
}
