import { COMPLAINT_FIELDS, type ComplaintField, type ComplaintFieldName } from './complaint-options';
import { BLOCKED_CALL_REASON_OPTIONS } from './blocked-call-reasons';
import type { BlockageDetails, ReportRecord } from './report-types';

export const BLOCKED_CALL_FIELDS = {
  occurredAt: { label: 'Date and time of blockage', kind: 'datetime-local', required: true },
  registeredCommunity: COMPLAINT_FIELDS.registeredCommunity,
  siteAddress: { label: 'Site address', kind: 'address', required: true, maxLength: 500 },
  scope: { label: 'Blockage', options: ['pickup', 'street'], required: true },
  reasonCode: { label: 'Blocked-call reason', options: BLOCKED_CALL_REASON_OPTIONS.map(reason => reason.code), required: true },
  oopsTagReason: { label: 'OOPs tag details', maxLength: 500 },
  streetFrom: { label: 'Street section from', maxLength: 250 },
  streetTo: { label: 'Street section to', maxLength: 250 },
  vehiclePlates: { label: 'Vehicle plates', maxLength: 500 },
  notes: { label: 'Driver notes', kind: 'textarea', maxLength: 1500 },
  category: { label: 'Category', required: true, maxLength: 250 },
  routeNumber: { ...COMPLAINT_FIELDS.routeNumber, maxLength: 80 },
  serviceType: { ...COMPLAINT_FIELDS.serviceType, maxLength: 250 },
  employeeName: { label: 'Logged by', required: true, maxLength: 250 },
  employeeTitle: { label: 'Employee title', maxLength: 250 },
  priority: COMPLAINT_FIELDS.priority,
  issueDescription: { label: 'Blocked-call description', kind: 'textarea', required: true },
  rootCause: COMPLAINT_FIELDS.rootCause,
  status: COMPLAINT_FIELDS.status,
  assignedTo: COMPLAINT_FIELDS.assignedTo,
  correctiveAction: COMPLAINT_FIELDS.correctiveAction,
  resolutionDescription: COMPLAINT_FIELDS.resolutionDescription,
  resolutionDueAt: COMPLAINT_FIELDS.resolutionDueAt,
  resolvedAt: COMPLAINT_FIELDS.resolvedAt,
} satisfies Record<string, ComplaintField>;

export type BlockedFieldName = keyof typeof BLOCKED_CALL_FIELDS;
export type RecordFieldName = BlockedFieldName | ComplaintFieldName;
export type RecordChanges = Partial<Record<RecordFieldName, string>>;

export function storedFieldValue(record: ReportRecord, name: RecordFieldName) {
  const blockage = record.blockage;
  if (name === 'oopsTagReason') return blockage?.reasonCode === 'oops_tag' ? blockage.reasonLabel.replace(/^OOPs(?:\s*:\s*)?/i, '') : '';
  if (name === 'scope' || name === 'reasonCode' || name === 'vehiclePlates' || name === 'notes' || name === 'streetFrom' || name === 'streetTo') return blockage?.[name] ?? '';
  return record[name] || '';
}

export function blockedOptionLabel(name: RecordFieldName, value: string, blockage: BlockageDetails | null) {
  if (name === 'scope') return value === 'street' ? 'Street block' : 'Pickup location';
  if (name === 'reasonCode') return BLOCKED_CALL_REASON_OPTIONS.find(reason => reason.code === value)?.label || blockage?.reasonLabel || value;
  return value;
}
