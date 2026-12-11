import { NextResponse } from 'next/server';
import { accessResponse, reportAuthorName } from '../../../lib/request-access';
import { InputError } from '../../../lib/blocked-call-input';
import { submitBlockedCall } from '../../../lib/blocked-call-submission';
import { readReportBody } from '../../../lib/request-body';
import { registeredComplaintCommunity } from '../../../lib/complaint-edit';
import { complaintCategoryError } from '../../../lib/complaint-options';
import { submissionRegion } from '../../../lib/report-regions';
import { parseReportFilters } from '../../../lib/report-filters';
import {
  createReportRecord,
  queryReportRecords,
  queryReportWeeks,
  reportingOverview,
  updateReportRecord,
  updateRecordFields,
} from '../../../lib/reporting-store';
import type {
  CreateReportRecordInput,
  RecordPriority,
  RecordStatus,
  RecordType,
  UpdateReportRecordInput,
} from '../../../lib/report-types';

export const dynamic = 'force-dynamic';

function textValue(value: unknown) {
  return typeof value === 'string' ? value.trim() : '';
}

function isRecordType(value: string): value is RecordType {
  return value === 'daily' || value === 'complaint';
}

function isPriority(value: string): value is RecordPriority {
  return value === 'Low' || value === 'Normal' || value === 'High' || value === 'Urgent';
}

function isStatus(value: string): value is RecordStatus {
  return value === 'Open' || value === 'In progress' || value === 'Resolved';
}

function parseCreateInput(payload: unknown): CreateReportRecordInput {
  const body = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {};
  const recordTypeValue = textValue(body.recordType);
  const priorityValue = textValue(body.priority);
  const statusValue = textValue(body.status);

  if (!isRecordType(recordTypeValue)) {
    throw new Error('Choose either a daily report or complaint record.');
  }

  const input: CreateReportRecordInput = {
    recordType: recordTypeValue,
    occurredAt: textValue(body.occurredAt),
    registeredCommunity: textValue(body.registeredCommunity),
    siteAddress: textValue(body.siteAddress),
    routeNumber: textValue(body.routeNumber),
    serviceType: textValue(body.serviceType),
    category: textValue(body.category),
    categoryOtherReason: textValue(body.category) === 'Other' ? textValue(body.categoryOtherReason) : '',
    priority: isPriority(priorityValue) ? priorityValue : 'Normal',
    status: isStatus(statusValue) ? statusValue : 'Open',
    contactMedium: textValue(body.contactMedium),
    employeeName: textValue(body.employeeName),
    employeeTitle: textValue(body.employeeTitle),
    customerName: textValue(body.customerName),
    customerAddress: textValue(body.customerAddress),
    customerContactInformation: textValue(body.customerContactInformation),
    issueDescription: textValue(body.issueDescription),
    rootCause: textValue(body.rootCause),
    correctiveAction: textValue(body.correctiveAction),
    resolutionDescription: textValue(body.resolutionDescription),
    resolutionDueAt: textValue(body.resolutionDueAt),
    resolvedAt: textValue(body.resolvedAt),
    assignedTo: textValue(body.assignedTo),
    blockage: null,
  };

  const commonRequired = [
    ['Date and time', input.occurredAt],
    ['Registered community', input.registeredCommunity],
    ['Category', input.category],
    ['Employee name', input.employeeName],
    ['Description', input.issueDescription],
  ];
  const complaintRequired = [
    ['Contact medium', input.contactMedium],
    ['Employee title', input.employeeTitle],
    ['Customer address', input.customerAddress],
  ];
  const missingField = [
    ...commonRequired,
    ...(input.recordType === 'complaint' ? complaintRequired : []),
  ].find(([, value]) => !value);

  if (missingField) {
    throw new Error(`${missingField[0]} is required.`);
  }

  if (input.status === 'Resolved' && !input.resolutionDescription) {
    throw new Error('Describe the resolution before marking the record resolved.');
  }

  if (input.recordType === 'complaint') {
    const categoryError = complaintCategoryError(input.category, input.categoryOtherReason);
    if (categoryError) throw new InputError(categoryError);
    input.registeredCommunity = registeredComplaintCommunity(input.registeredCommunity);
    input.region = submissionRegion(body.region, input.registeredCommunity);
  }

  return input;
}

function parseUpdateInput(payload: unknown): UpdateReportRecordInput {
  const body = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {};
  const id = textValue(body.id);
  const statusValue = textValue(body.status);
  const resolutionDescription = textValue(body.resolutionDescription);

  if (!id) {
    throw new Error('A report ID is required.');
  }

  if (!isStatus(statusValue)) {
    throw new Error('Choose a valid report status.');
  }

  if (statusValue === 'Resolved' && !resolutionDescription) {
    throw new Error('Describe the resolution before marking the record resolved.');
  }

  return {
    id,
    status: statusValue,
    assignedTo: textValue(body.assignedTo),
    correctiveAction: textValue(body.correctiveAction),
    resolutionDescription,
    resolutionDueAt: textValue(body.resolutionDueAt),
    resolvedAt: textValue(body.resolvedAt),
  };
}

function errorResponse(error: unknown, status = 500) {
  const message = error instanceof Error ? error.message : 'The reporting request failed.';
  return NextResponse.json({ error: message }, { status });
}

export async function GET(request: Request) {
  const denied = accessResponse(request);
  if (denied) return denied;
  try {
    const params = new URL(request.url).searchParams;
    let filters;
    try { filters = parseReportFilters(params); }
    catch (error) { throw new InputError(error instanceof Error ? error.message : 'Check the filters.'); }
    if (params.get('view') === 'overview') return NextResponse.json(await reportingOverview(filters.region), { headers: { 'Cache-Control': 'private, no-store' } });
    if (params.has('groupBy')) {
      if (params.getAll('groupBy').length !== 1 || params.get('groupBy') !== 'week' || params.has('cursor')) {
        throw new InputError('Choose weekly grouping without a record cursor.');
      }
      return NextResponse.json(await queryReportWeeks(filters), { headers: { 'Cache-Control': 'private, no-store' } });
    }
    return NextResponse.json(await queryReportRecords(filters, params.get('cursor') || ''), { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    if (error instanceof InputError) return errorResponse(error, error.status);
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  const denied = accessResponse(request);
  if (denied) return denied;
  try {
    const { payload, files, submissionId } = await readReportBody(request);
    if (payload?.recordType === 'daily') {
      const record = await submitBlockedCall({ ...payload, employeeName: reportAuthorName(request) }, files, submissionId);
      return NextResponse.json({ record }, { status: 201 });
    }
    if (files.length) throw new InputError('Photo uploads are currently available for blocked calls.');
    let input: CreateReportRecordInput;
    try { input = parseCreateInput(payload); }
    catch (error) {
      if (error instanceof InputError) throw error;
      throw new InputError(error instanceof Error ? error.message : 'Check the report details.');
    }
    const record = await createReportRecord(input);
    return NextResponse.json({ record }, { status: 201 });
  } catch (error) {
    if (error instanceof InputError) return errorResponse(error, error.status);
    console.error('Report submission failed.', error instanceof Error ? error.name : 'Unknown error');
    return NextResponse.json({ error: 'The report could not be saved. Your entries are still here; please try again.' }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  const denied = accessResponse(request);
  if (denied) return denied;
  try {
    const payload: unknown = await request.json();
    const body = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {};
    if (Object.hasOwn(body, 'changes')) {
      const id = textValue(body.id);
      const expectedUpdatedAt = body.expectedUpdatedAt;
      if (!id || typeof expectedUpdatedAt !== 'string') throw new InputError('Open the saved record before editing it.');
      const record = await updateRecordFields(id, expectedUpdatedAt, body.changes);
      return NextResponse.json({ record });
    }
    const record = await updateReportRecord(parseUpdateInput(body));
    return NextResponse.json({ record });
  } catch (error) {
    return errorResponse(error, error instanceof InputError ? error.status : 400);
  }
}
