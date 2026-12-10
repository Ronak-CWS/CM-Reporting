import type { ReportRecord } from './report-types';
import { PRIORITIES, STATUSES } from './report-filters';

export const CONTACT_MEDIA = ['Phone call', 'Email', 'Live chat', 'Web form', 'In person', 'Other'];

export const COMPLAINT_CATEGORIES = [
  'Missed collection',
  'Container issue',
  'Property damage',
  'Service quality',
  'Contamination or tag',
  'Driver conduct',
  'Other',
];

export const COMPLAINT_OTHER_REASON_LIMIT = 500;

export interface ComplaintField {
  label: string;
  kind?: 'datetime-local' | 'community' | 'address' | 'select' | 'textarea';
  options?: string[];
  required?: boolean;
  maxLength?: number;
}

export const COMPLAINT_FIELDS = {
  occurredAt: { label: 'Date and time of inquiry or complaint', kind: 'datetime-local', required: true },
  registeredCommunity: { label: 'Registered community', kind: 'community', required: true },
  contactMedium: { label: 'Contact medium', kind: 'select', options: CONTACT_MEDIA, required: true },
  priority: { label: 'Priority', kind: 'select', options: PRIORITIES, required: true },
  category: { label: 'Category', kind: 'select', options: COMPLAINT_CATEGORIES, required: true },
  categoryOtherReason: { label: 'Other category reason', kind: 'textarea' },
  employeeName: { label: 'Employee name', required: true },
  employeeTitle: { label: 'Employee title', required: true },
  customerName: { label: 'Customer name' },
  customerAddress: { label: 'Customer address', kind: 'address', required: true },
  customerContactInformation: { label: 'Contact information' },
  issueDescription: { label: 'Description of inquiry or complaint', kind: 'textarea', required: true },
  assignedTo: { label: 'Assigned to' },
  status: { label: 'Status', kind: 'select', options: STATUSES, required: true },
  resolutionDescription: { label: 'Resolution description', kind: 'textarea' },
  resolvedAt: { label: 'Date and time resolved', kind: 'datetime-local' },
  siteAddress: { label: 'Site address' },
  routeNumber: { label: 'Route' },
  serviceType: { label: 'Service' },
  rootCause: { label: 'Root cause', kind: 'textarea' },
  correctiveAction: { label: 'Corrective action', kind: 'textarea' },
  resolutionDueAt: { label: 'Resolution due', kind: 'datetime-local' },
} satisfies Partial<Record<keyof ReportRecord, ComplaintField>>;

export type ComplaintFieldName = keyof typeof COMPLAINT_FIELDS;
export type ComplaintChanges = Partial<Record<ComplaintFieldName, string>>;

export function isComplaintField(name: string): name is ComplaintFieldName {
  return Object.hasOwn(COMPLAINT_FIELDS, name);
}

export function complaintCategoryError(category: string, otherReason: string) {
  if (!COMPLAINT_CATEGORIES.includes(category)) return 'Choose an inquiry or complaint category from the list.';
  if (category !== 'Other') return '';
  if (!otherReason.trim()) return 'Explain the reason for choosing Other.';
  if (otherReason.trim().length > COMPLAINT_OTHER_REASON_LIMIT) {
    return `Keep the Other explanation to ${COMPLAINT_OTHER_REASON_LIMIT} characters or fewer.`;
  }
  return '';
}
