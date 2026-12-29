import { InputError } from './input-error.ts';
import { edmontonDateKey } from './report-time.ts';

export const EMAIL_REPORT_OPTIONS = [
  { value: 'pdf', label: 'Blocked-call PDF' },
  { value: 'xlsx', label: 'Blocked-call Excel' },
  { value: 'complaints-xlsx', label: 'Complaints Excel' },
  { value: 'cart-delivery-xlsx', label: 'Cart delivery Excel' },
] as const;

export type EmailReportFormat = typeof EMAIL_REPORT_OPTIONS[number]['value'];

export const EMAIL_SEND_DAY_OPTIONS = [
  { value: 'weekday', label: 'Weekday' },
  { value: 'saturday', label: 'Saturday' },
  { value: 'sunday', label: 'Sunday' },
] as const;
export type EmailSendDay = typeof EMAIL_SEND_DAY_OPTIONS[number]['value'];

export function emailSendDays(value: unknown = ['weekday', 'saturday']): EmailSendDay[] {
  const allowed = EMAIL_SEND_DAY_OPTIONS.map(option => option.value);
  if (!Array.isArray(value) || !value.length || value.length > allowed.length || value.some(day => !allowed.includes(day))) {
    throw new InputError('Select at least one automatic send day.');
  }
  return allowed.filter(day => value.includes(day));
}

export function isEmailSendDay(sendDays: EmailSendDay[], localDate: string) {
  // Interpret the Alberta calendar date without applying the server's time zone a second time.
  const day = new Date(localDate + 'T00:00:00Z').getUTCDay();
  return sendDays.includes(day === 0 ? 'sunday' : day === 6 ? 'saturday' : 'weekday');
}

export type ReportPeriod = { startDate: string; endDate: string };
export type ReportDateInput = { day?: unknown; startDate?: unknown; endDate?: unknown };

export function selectedReportDay(value?: unknown, now = new Date()): string {
  const today = edmontonDateKey(now);
  if (value === undefined || value === null) return today;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value > today || value < '0001-01-01' ||
      !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value) {
    throw new InputError('Choose a valid report date on or before today (Edmonton time).');
  }
  return value;
}

export function selectedReportPeriod({ day, startDate, endDate }: ReportDateInput, now = new Date()): ReportPeriod {
  if (startDate == null && endDate == null) {
    const date = selectedReportDay(day, now);
    return { startDate: date, endDate: date };
  }
  if (day != null || startDate == null || endDate == null) throw new InputError('Choose a single date or enter both ends of the date range.');
  const start = selectedReportDay(startDate, now);
  const end = selectedReportDay(endDate, now);
  if (start > end) throw new InputError('The end date must be on or after the start date.');
  return { startDate: start, endDate: end };
}

export function reportPeriodFromQuery(params: URLSearchParams, now = new Date()) {
  return selectedReportPeriod({ day: params.get('day'), startDate: params.get('startDate'), endDate: params.get('endDate') }, now);
}

export function rollingReportPeriod(days: unknown, now = new Date()): ReportPeriod {
  const endDate = edmontonDateKey(now);
  if (typeof days !== 'number' || !Number.isSafeInteger(days) || days < 1) throw new InputError('Enter a positive whole number of days.');
  // Subtract calendar days from the Edmonton date, independent of 23- or 25-hour DST days.
  const first = Date.parse(endDate) - (days - 1) * 86_400_000;
  if (first < Date.parse('0001-01-01')) throw new InputError('The reporting period starts before the first supported date.');
  return { startDate: new Date(first).toISOString().slice(0, 10), endDate };
}

export function reportPeriodLabel({ startDate, endDate }: ReportPeriod, separator = ' to ') {
  return startDate === endDate ? startDate : startDate + separator + endDate;
}

export function asReportPeriod(value: string | ReportPeriod): ReportPeriod {
  return typeof value === 'string' ? { startDate: value, endDate: value } : value;
}
