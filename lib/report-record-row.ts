import type { ReportRecord } from './report-types';
import { effectiveRegion } from './report-regions.ts';

function ReportRecordPriority(value: string): ReportRecord['priority'] {
  return value === 'Low' || value === 'High' || value === 'Urgent'
    ? value
    : 'Normal';
}

function ReportRecordStatus(value: string): ReportRecord['status'] {
  return value === 'In progress' || value === 'Resolved' ? value : 'Open';
}

export function asText(value: unknown) {
  return typeof value === 'string' ? value : value == null ? '' : String(value);
}

export function mapRow(row: Record<string, unknown>): ReportRecord {
  return {
    id: asText(row.id),
    referenceNumber: asText(row.reference_number),
    recordType: asText(row.record_type) === 'complaint' ? 'complaint' : 'daily',
    occurredAt: asText(row.occurred_at),
    reportedAt: asText(row.reported_at),
    region: effectiveRegion(row.region, asText(row.registered_community), asText(row.employee_title)),
    registeredCommunity: asText(row.registered_community),
    siteAddress: asText(row.site_address),
    routeNumber: asText(row.route_number),
    serviceType: asText(row.service_type),
    category: asText(row.category),
    categoryOtherReason: asText(row.category_other_reason),
    priority: ReportRecordPriority(asText(row.priority)),
    status: ReportRecordStatus(asText(row.status)),
    contactMedium: asText(row.contact_medium),
    employeeName: asText(row.employee_name),
    employeeTitle: asText(row.employee_title),
    customerName: asText(row.customer_name),
    customerAddress: asText(row.customer_address),
    customerContactInformation: asText(row.customer_contact_information),
    issueDescription: asText(row.issue_description),
    rootCause: asText(row.root_cause),
    correctiveAction: asText(row.corrective_action),
    resolutionDescription: asText(row.resolution_description),
    resolutionDueAt: asText(row.resolution_due_at),
    resolvedAt: asText(row.resolved_at),
    assignedTo: asText(row.assigned_to),
    createdAt: asText(row.created_at),
    updatedAt: asText(row.updated_at),
    blockage: null,
    photos: [],
  };
}
