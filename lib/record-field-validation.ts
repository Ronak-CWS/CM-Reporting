import type { ComplaintField } from './complaint-options';
import { InputError } from './input-error';
import { isCalendarDate } from './report-filters';
import { edmontonTimestamp } from './report-time';
import type { ReportRecord } from './report-types';

export function parseFieldValues<K extends string>(payload: unknown, fields: Record<K, ComplaintField>) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) || !Object.keys(payload).length) {
    throw new InputError('Choose a field to update.');
  }
  const changes: Partial<Record<K, string>> = {};
  for (const [key, raw] of Object.entries(payload)) {
    if (!Object.hasOwn(fields, key) || typeof raw !== 'string') throw new InputError('Choose a valid field and value.');
    const name = key as K;
    const field = fields[name];
    const value = raw.trim();
    if (field.required && !value) throw new InputError(`${field.label} is required.`);
    if (field.maxLength && value.length > field.maxLength) throw new InputError(`${field.label} exceeds ${field.maxLength} characters.`);
    if (field.options && !field.options.includes(value)) throw new InputError(`Choose a valid value for ${field.label.toLowerCase()}.`);
    if (field.kind === 'datetime-local' && value && (
      !isCalendarDate(value.slice(0, 10)) || !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)
    )) throw new InputError(`Enter a valid date and time for ${field.label.toLowerCase()}.`);
    changes[name] = value;
  }
  return changes;
}

export function applyResolutionChanges(changes: { status?: string; resolutionDescription?: string; resolvedAt?: string }, current: ReportRecord) {
  const status = changes.status ?? current.status;
  if (status === 'Resolved') {
    if ((changes.status !== undefined || changes.resolutionDescription !== undefined) && !(changes.resolutionDescription ?? current.resolutionDescription).trim()) {
      throw new InputError('Describe the resolution before marking the record resolved.');
    }
    if (changes.resolvedAt === '' || (changes.status === 'Resolved' && !current.resolvedAt && !changes.resolvedAt)) {
      changes.resolvedAt = edmontonTimestamp();
    }
  } else {
    if (changes.resolvedAt) throw new InputError('Choose Resolved to save a resolution date.');
    if (changes.status !== undefined) changes.resolvedAt = '';
  }
}
