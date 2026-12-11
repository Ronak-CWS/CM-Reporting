'use client';

import Image from 'next/image';
import { appPath, basePath } from '../lib/app-path.js';
import { reportingFetch } from '../lib/reporting-fetch';
import { albertaTimeZone, edmontonDateKey, edmontonTimestamp } from '../lib/report-time';
import type { SignedInUser } from '../lib/auth-store';
import BlockedCallWizard from './components/BlockedCallWizard';
import { RegionSelect, RegionTabs } from './components/ReportingRegion';
import { REPORT_REGIONS, isReportRegion, type ReportRegion } from '../lib/report-regions';
import LocationAutocomplete from './components/LocationAutocomplete';
import ReportPhotoPreview from './components/ReportPhotoPreview';
import RecordEditor from './components/RecordEditor';
import { BLOCKED_CALL_FIELDS, type RecordChanges, type RecordFieldName } from '../lib/blocked-call-fields';
import CartDeliveryView from './components/CartDeliveryView';
import ReportEmailActions from './components/ReportEmailActions';
import AppIcon, { type AppIconName } from './components/AppIcon';
import DateFilter from './components/DateFilter';
import MultiSelectFilter from './components/MultiSelectFilter';
import { useRecordPage } from '../lib/use-record-page';
import { useReportWeeks } from '../lib/use-report-weeks';
import { reportingWeekLabel, reportingWeekQuery, reportingWeekStart, type ReportWeek } from '../lib/report-weeks';
import { dateFilterError, dateFilterParams, PRIORITIES, STATUSES as STATUS_OPTIONS, EMPTY_OVERVIEW, type DateFilter as DateFilterValue, type ReportingOverview } from '../lib/report-filters';
import { blockageScopeLabel } from '../lib/blocked-call-options';
import {
  COMPLAINT_CATEGORIES, COMPLAINT_OTHER_REASON_LIMIT, CONTACT_MEDIA, complaintCategoryError, isComplaintField,
} from '../lib/complaint-options';
import {
  type FormEvent,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import type {
  CreateReportRecordInput,
  ReportRecord,
  RecordStatus,
  RecordPriority,
  RecordType,
} from '../lib/report-types';

type View = 'dashboard' | 'daily' | 'complaints' | 'carts' | 'exports';
type FormMode = RecordType | null;

type OpenRecord = (record: ReportRecord, field?: RecordFieldName) => void;

const NAV_ITEMS: Array<{ id: View; label: string }> = [
  { id: 'dashboard', label: 'Dashboard' },
  { id: 'complaints', label: 'Complaints' },
  { id: 'daily', label: 'Blocked Calls' },
  { id: 'carts', label: 'Cart Delivery' },
  { id: 'exports', label: 'Exports' },
];

function viewFromParam(value: unknown): View {
  return NAV_ITEMS.find(item => item.id === value)?.id ?? 'dashboard';
}

function viewUrl(view: View, region: ReportRegion) {
  const home = basePath() || '/';
  const params = new URLSearchParams();
  if (view !== 'dashboard') params.set('view', view);
  if (region !== REPORT_REGIONS[0]) params.set('region', region);
  return params.size ? home + '?' + params : home;
}

function formatDateTime(value: string, includeYear = true) {
  if (!value) return 'Not recorded';
  // Complaint form entries already contain Edmonton wall time, regardless of the viewer's time zone.
  const localEntry = /^\d{4}-\d{2}-\d{2}T[\d:.]+$/.test(value);
  const date = new Date(localEntry ? `${value}Z` : value);
  if (Number.isNaN(date.getTime())) return value.replace('T', ' ');

  return new Intl.DateTimeFormat('en-CA', {
    timeZone: localEntry ? 'UTC' : albertaTimeZone(date),
    month: 'short',
    day: 'numeric',
    year: includeYear ? 'numeric' : undefined,
    hour: 'numeric',
    minute: '2-digit',
  }).format(date);
}

function formatTodayHeading() {
  const today = new Date();
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: albertaTimeZone(today),
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  }).format(today);
}

function resolutionTiming(record: ReportRecord) {
  if (!record.resolvedAt) return 'Not resolved';
  const start = new Date(record.occurredAt).getTime();
  const end = new Date(record.resolvedAt).getTime();

  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) {
    return formatDateTime(record.resolvedAt);
  }

  const totalMinutes = Math.round((end - start) / 60000);
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;

  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

function statusClass(status: RecordStatus) {
  return status.toLowerCase().replaceAll(' ', '-');
}

function apiErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : 'The reporting request failed.';
}

async function readApiResponse<T>(response: Response): Promise<T> {
  const payload = (await response.json().catch(() => ({}))) as {
    error?: string;
  } & T;

  if (!response.ok) {
    throw new Error(payload.error || 'The reporting request failed.');
  }

  return payload;
}

function StatusPill({ status }: { status: RecordStatus }) {
  return <span data-record-field="status" className={`status-pill status-pill--${statusClass(status)}`}>{status}</span>;
}

function PriorityPill({ priority }: { priority: ReportRecord['priority'] }) {
  return (
    <span data-record-field="priority" className={`priority-pill priority-pill--${priority.toLowerCase()}`}>
      {priority}
    </span>
  );
}

function MetricCard({
  label,
  value,
  detail,
  icon,
  tone = 'default',
}: {
  label: string;
  value: number | string;
  detail: string;
  icon: AppIconName;
  tone?: 'default' | 'accent' | 'warning' | 'positive' | 'complaint';
}) {
  return (
    <article className={`metric-card metric-card--${tone}`}>
      <div className="metric-card__heading">
        <span className="metric-card__label">{label}</span>
        <span className="metric-card__icon"><AppIcon name={icon} size={20} /></span>
      </div>
      <strong>{value}</strong>
      <span className={`metric-card__detail metric-card__detail--${tone}`}>
        {detail}
      </span>
    </article>
  );
}

function EmptyState({
  title,
  copy,
  actionLabel,
  onAction,
}: {
  title: string;
  copy: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  return (
    <div className="empty-state">
      <span className="empty-state__mark">CM</span>
      <h3>{title}</h3>
      <p>{copy}</p>
      {actionLabel && onAction ? (
        <button className="button button--primary" type="button" onClick={onAction}>
          {actionLabel}
        </button>
      ) : null}
    </div>
  );
}

function DashboardView({
  records,
  overview,
  loading,
  onCreate,
  onOpenRecord,
  onChangeView,
}: {
  records: ReportRecord[];
  overview: ReportingOverview;
  loading: boolean;
  onCreate: (mode: RecordType) => void;
  onOpenRecord: (record: ReportRecord) => void;
  onChangeView: (view: View) => void;
}) {
  const recentRecords = records;

  return (
    <>
      <div className="page-heading">
        <div>
          <p className="eyebrow">CM operations</p>
          <h1>Daily reporting overview</h1>
          <p className="page-intro">
            Log blocked calls and complaints, follow corrective actions, and prepare
            the records Circular Materials needs.
          </p>
        </div>
        <div className="heading-actions">
          <button className="button button--secondary" type="button" onClick={() => onCreate('complaint')}>
            Log complaint
          </button>
          <button className="button button--primary" type="button" onClick={() => onCreate('daily')}>
            Report blocked call
          </button>
        </div>
      </div>

      <section className="metric-grid" aria-label="Today's reporting summary">
        <MetricCard
          label="Records today"
          icon="daily"
          value={overview.todayRecords}
          detail={`${overview.todayCommunities} registered ${overview.todayCommunities === 1 ? 'community' : 'communities'}`}
          tone="accent"
        />
        <MetricCard
          label="Open actions"
          icon="clock"
          value={overview.openActions}
          detail={`${overview.flaggedActions} high priority`}
          tone={overview.flaggedActions ? 'warning' : 'default'}
        />
        <MetricCard
          label="Complaints today"
          icon="complaints"
          value={overview.todayComplaints}
          detail={`${overview.acknowledgedComplaints} acknowledged or resolved`}
          tone="complaint"
        />
        <MetricCard
          label="Resolved today"
          icon="check"
          value={overview.resolvedToday}
          detail={overview.resolvedToday ? 'Corrective actions recorded' : 'No resolutions yet'}
          tone="positive"
        />
      </section>

      <section className="dashboard-grid">
        <article className="panel activity-panel">
          <div className="panel-heading">
            <div>
              <p className="eyebrow">Live register</p>
              <h2>Recent activity</h2>
            </div>
            <button className="text-button" type="button" onClick={() => onChangeView('daily')}>
              View all records
            </button>
          </div>

          {loading ? (
            <div className="record-loading" role="status">Loading reporting records…</div>
          ) : recentRecords.length ? (
            <div className="activity-list">
              {recentRecords.map((record) => (
                <button
                  className="activity-row"
                  type="button"
                  key={record.id}
                  onClick={() => onOpenRecord(record)}
                >
                  <span className={`activity-type activity-type--${record.recordType}`}>
                    <AppIcon name={record.recordType === 'complaint' ? 'complaints' : 'daily'} size={20} />
                  </span>
                  <span className="activity-main">
                    <strong>{record.issueDescription}</strong>
                    <small>{record.referenceNumber} · {record.registeredCommunity}</small>
                  </span>
                  <StatusPill status={record.status} />
                  <time>{formatDateTime(record.occurredAt, false)}</time>
                </button>
              ))}
            </div>
          ) : (
            <EmptyState
              title="No reporting activity yet"
              copy="Report a blocked pickup or street, or log a customer complaint."
              actionLabel="Report blocked call"
              onAction={() => onCreate('daily')}
            />
          )}
        </article>

        <aside className="panel summary-panel">
          <div className="panel-heading">
            <div>
              <p className="eyebrow">Scheduled release</p>
              <h2>Daily summary</h2>
            </div>
            <span className={`status-pill ${overview.flaggedActions ? 'status-pill--in-progress' : 'status-pill--resolved'}`}>
              {overview.flaggedActions ? 'Review needed' : 'On track'}
            </span>
          </div>
          <div className="summary-time">
            <strong>5:00 PM</strong>
            <span>Alberta Time</span>
          </div>
          <div className="summary-facts">
            <span><strong>{overview.todayRecords}</strong> records today</span>
            <span><strong>{overview.openActions}</strong> open actions</span>
            <span><strong>{overview.flaggedActions}</strong> flagged</span>
          </div>
          <p>
            Review today&apos;s register, then download the complete daily summary for
            the dedicated CM email release.
          </p>
          <button className="button button--wide button--secondary" type="button" onClick={() => onChangeView('exports')}>
            Review daily summary
          </button>
        </aside>
      </section>
    </>
  );
}

function RegisterWeek({ week, mode, query, revision, current, initiallyOpen, onOpenRecord }: {
  week: ReportWeek; mode: RecordType; query: string; revision: number;
  current: boolean; initiallyOpen: boolean; onOpenRecord: OpenRecord;
}) {
  const [open, setOpen] = useState(initiallyOpen);
  const [visited, setVisited] = useState(initiallyOpen);
  const id = useId();
  const isComplaint = mode === 'complaint';
  const label = reportingWeekLabel(week.start);
  const page = useRecordPage(reportingWeekQuery(query, week.start), revision, visited);
  const sentinel = useRef<HTMLDivElement>(null);
  const { loadMore, nextCursor, loading, error } = page;
  useEffect(() => {
    if (!open || !nextCursor || loading || error || !sentinel.current || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) loadMore();
    }, { rootMargin: '200px' });
    observer.observe(sentinel.current);
    return () => observer.disconnect();
  }, [error, loadMore, loading, nextCursor, open]);
  const noun = isComplaint ? (week.total === 1 ? 'complaint' : 'complaints') : (week.total === 1 ? 'blocked call' : 'blocked calls');
  return <article className={`register-week${current ? ' register-week--current' : ''}`}>
    <h2 className="register-week__heading">
      <button type="button" id={`${id}-heading`} className="register-week__toggle" aria-expanded={open} aria-controls={`${id}-records`}
        onClick={() => { setVisited(true); setOpen(!open); }}>
        <span className="register-week__date">{current ? <span className="register-week__current">This week</span> : null}<strong>{label}</strong></span>
        <span className="register-week__count">{week.total.toLocaleString()} {noun}</span>
        <span className="register-week__action">{open ? 'Hide' : 'Show'}<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="m4 6 4 4 4-4" /></svg></span>
      </button>
    </h2>
    <div className="register-week__body" id={`${id}-records`} role="region" aria-labelledby={`${id}-heading`} hidden={!open} aria-busy={page.loading}>
      {page.records.length ? <>
        <div className="record-table__head" aria-hidden="true">
          <span>Reference</span><span>{isComplaint ? 'Community' : 'Event and community'}</span>
          <span>{isComplaint ? 'Address' : 'Street address'}</span>
          <span>{isComplaint ? 'Inquiry or complaint' : 'Operational detail'}</span>
          <span>{isComplaint ? 'Resolution' : 'Owner'}</span><span>Status</span>
        </div>
        <div className="record-table">
          {page.records.map((record) => <button className="record-row" type="button" key={record.id} onClick={(event) => {
            const field = event.target instanceof Element && event.target.closest<HTMLElement>('[data-record-field]')?.dataset.recordField;
            if (field && (isComplaint ? isComplaintField(field) : Object.hasOwn(BLOCKED_CALL_FIELDS, field))) onOpenRecord(record, field as RecordFieldName);
            else onOpenRecord(record);
          }}>
            <span className="record-cell record-cell--reference"><strong>{record.referenceNumber}</strong><small data-record-field="occurredAt">{formatDateTime(record.occurredAt, false)}</small></span>
            <span className="record-cell record-cell--customer" data-record-field="registeredCommunity">
              <strong data-record-field={isComplaint ? 'registeredCommunity' : record.blockage ? 'scope' : 'category'}>{isComplaint ? record.registeredCommunity : record.blockage ? blockageScopeLabel(record.blockage.scope) : record.category}</strong>
              {!isComplaint ? <small>{record.registeredCommunity}</small> : null}
            </span>
            <span className="record-cell record-cell--address" data-record-field={isComplaint ? 'customerAddress' : 'siteAddress'}><small className="record-cell__mobile-label">{isComplaint ? 'Address' : 'Street address'}</small><strong>{(isComplaint ? record.customerAddress : record.siteAddress) || 'Not recorded'}</strong></span>
            <span className="record-cell record-cell--description" data-record-field="issueDescription">
              <strong>{record.issueDescription}</strong>
              <small data-record-field={isComplaint ? 'contactMedium' : ''}>{isComplaint ? record.contactMedium : record.photos?.length ? `${record.photos.length} ${record.photos.length === 1 ? 'photo' : 'photos'}` : 'No photos'}</small>
            </span>
            <span className="record-cell record-cell--resolution" data-record-field={isComplaint ? 'resolutionDescription' : 'assignedTo'}>
              <strong>{isComplaint ? record.resolutionDescription || 'Pending' : record.assignedTo || 'Unassigned'}</strong>
              <small data-record-field={isComplaint ? 'resolutionDescription' : 'correctiveAction'}>{isComplaint ? resolutionTiming(record) : record.correctiveAction || 'No action recorded'}</small>
            </span>
            <span className="record-cell record-cell--status"><PriorityPill priority={record.priority} /><StatusPill status={record.status} /></span>
          </button>)}
        </div>
      </> : page.loading ? <div className="record-skeleton" aria-hidden="true">{Array.from({ length: 3 }, (_, index) => <div key={index}><i /><i /><i /><i /></div>)}</div>
        : !page.error ? <p className="register-week__empty">No matching records remain in this week.</p> : null}
      <div className="record-pagination" ref={sentinel}>
        {page.loading ? <div className="record-loading-indicator" role="status"><span className="loading-ring" aria-hidden="true" />{page.records.length ? 'Loading more records...' : 'Loading records...'}</div>
          : page.error ? <div className="record-load-error" role="alert"><span>{page.error}</span><button type="button" className="text-button" onClick={page.retry}>Try again</button></div>
          : page.nextCursor ? <><span>Showing {page.records.length.toLocaleString()} of {page.total.toLocaleString()}</span><button type="button" className="button button--secondary" onClick={page.loadMore}>Load 50 more</button></>
          : page.records.length ? <span>All {page.total.toLocaleString()} {page.total === 1 ? 'record' : 'records'} in this week shown.</span> : null}
      </div>
    </div>
  </article>;
}

export function RegisterView({
  mode, region, revision, onCreate, onOpenRecord,
}: {
  mode: RecordType;
  region?: ReportRegion;
  revision: number;
  onCreate: () => void;
  onOpenRecord: OpenRecord;
}) {
  const isComplaint = mode === 'complaint';
  const [search, setSearch] = useState('');
  const [statusFilters, setStatusFilters] = useState<RecordStatus[]>([]);
  const [priorityFilters, setPriorityFilters] = useState<RecordPriority[]>([]);
  const [dates, setDates] = useState<DateFilterValue>({ mode: 'all', from: '', to: '' });
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filterPanelId = useId();
  const activeFilterCount = Number(statusFilters.length > 0) + Number(priorityFilters.length > 0) + Number(dates.mode !== 'all');
  const dateError = dateFilterError(dates);
  const params = dateFilterParams(dates);
  params.set('type', mode);
  if (region) params.set('region', region);
  if (search.trim()) params.set('q', search.trim());
  for (const status of statusFilters) params.append('status', status);
  for (const priority of priorityFilters) params.append('priority', priority);
  const query = params.toString();
  const summary = useReportWeeks(query, revision, !dateError);
  const currentWeek = reportingWeekStart();
  const hasFilters = Boolean(search || statusFilters.length || priorityFilters.length || dates.mode !== 'all');

  function clearFilters() {
    setSearch(''); setStatusFilters([]); setPriorityFilters([]);
    setDates({ mode: 'all', from: '', to: '' });
  }

  return (
    <>
      <div className="page-heading page-heading--register">
        <div>
          <p className="eyebrow">{isComplaint ? 'Exhibit 7 register' : 'Operations register'}</p>
          <h1>{isComplaint ? 'Complaint reporting' : 'Daily reporting'}</h1>
          <p className="page-intro">{isComplaint
            ? 'Track inquiries and complaints, customer addresses, and the actions taken to resolve them.'
            : 'Pickup or street blocked? Add the location, choose a reason, and take a photo.'}</p>
        </div>
        <button className="button button--primary" type="button" onClick={onCreate}>
          {isComplaint ? 'Log complaint' : 'Report blocked call'}
        </button>
      </div>

      <section className="register-filters" aria-label="Record filters">
        <div className="register-search-row">
          <label className="search-field">
            <span className="sr-only">Search records</span>
            <AppIcon name="search" size={20} />
            <input type="search" value={search} maxLength={250} onChange={(event) => setSearch(event.target.value)}
              placeholder={isComplaint ? 'Search reference, address, customer, or complaint' : 'Search reference, location, route, or report'} />
          </label>
          <button type="button" className={`filter-toggle${activeFilterCount ? ' filter-toggle--active' : ''}`}
            aria-label={activeFilterCount ? `Filters, ${activeFilterCount} active` : 'Filters'}
            aria-expanded={filtersOpen} aria-controls={filterPanelId} onClick={() => setFiltersOpen(!filtersOpen)}>
            <AppIcon name="filter" size={20} />
            <span className="filter-toggle__label">Filters</span>
            {activeFilterCount ? <span className="filter-toggle__count" aria-hidden="true">{activeFilterCount}</span> : null}
          </button>
        </div>
        <div className="register-filter-panel" id={filterPanelId} hidden={!filtersOpen} role="group" aria-label="Filter options">
          <div className="register-filter-row">
            <MultiSelectFilter label="Status" plural="statuses" options={STATUS_OPTIONS} pillClassName="status-pill"
              value={statusFilters} onChange={setStatusFilters} />
            <MultiSelectFilter label="Priority" plural="priorities" options={PRIORITIES} pillClassName="priority-pill"
              value={priorityFilters} onChange={setPriorityFilters} />
            <DateFilter value={dates} onChange={setDates} />
          </div>
          <div className="register-filter-actions">
            <p>Filters update the list automatically.</p>
            <button type="button" className="text-button clear-filters" disabled={!hasFilters} onClick={clearFilters}>Clear filters</button>
          </div>
        </div>
        <div className="register-results" aria-live="polite" aria-atomic="true">
          <span>{dateError ? 'Choose valid dates to view records' : summary.loading && !summary.weeks.length ? 'Finding records...'
            : `${summary.total.toLocaleString()} ${summary.total === 1 ? 'record' : 'records'} across ${summary.weeks.length.toLocaleString()} ${summary.weeks.length === 1 ? 'week' : 'weeks'}`}</span>
          <span>Monday–Sunday &middot; Newest first</span>
        </div>
      </section>

      <section className={`panel register-panel register-panel--with-address${isComplaint ? ' register-panel--complaints' : ''}`} aria-label={isComplaint ? 'Complaint records' : 'Daily records'} aria-busy={summary.loading}>
        {summary.weeks.length ? <div className="register-weeks">
          {!hasFilters && !summary.weeks.some((week) => week.start === currentWeek) ? <p className="register-week__empty">No {isComplaint ? 'complaints' : 'blocked calls'} this week. Open an earlier week below to view its reports.</p> : null}
          {summary.weeks.map((week, index) => <RegisterWeek key={`${query}:${week.start}`} week={week} mode={mode} query={query} revision={revision}
            current={week.start === currentWeek} initiallyOpen={hasFilters ? index === 0 : week.start === currentWeek} onOpenRecord={onOpenRecord} />)}
        </div> : summary.loading ? <div className="register-weeks register-weeks--loading" role="status"><span className="loading-ring" aria-hidden="true" />Loading report weeks...</div>
          : !summary.error ? <EmptyState title={dateError ? 'Select a date or a valid range' : hasFilters ? 'No matching records' : isComplaint ? 'No complaints logged' : 'No daily reports logged'}
            copy={dateError ? 'Dates may include today. A range must start before it ends.' : hasFilters ? 'Try another search, priority, status, or date.' : 'New reports will appear here as they are saved.'}
            actionLabel={hasFilters ? 'Clear filters' : isComplaint ? 'Log complaint' : 'Report blocked call'} onAction={hasFilters ? clearFilters : onCreate} /> : null}
        {summary.error ? <div className="record-pagination"><div className="record-load-error" role="alert"><span>{summary.error}</span><button type="button" className="text-button" onClick={summary.retry}>Try again</button></div></div> : null}
      </section>
    </>
  );
}

function ExportCard({ type, title, description, region }: { region: ReportRegion; type: 'daily' | 'complaints'; title: string; description: string }) {
  const today = edmontonDateKey();
  const first = type === 'complaints' ? `${today.slice(0, 7)}-01` : today;
  const [dates, setDates] = useState<DateFilterValue>({ mode: first === today ? 'day' : 'range', from: first, to: today });
  const error = dateFilterError(dates);
  const params = dateFilterParams(dates);
  params.set('type', type);
  params.set('region', region);
  const exportUrl = (format: 'xlsx' | 'csv') => appPath(`/api/export?${params}&format=${format}`);
  return (
    <article className={`panel export-card${type === 'complaints' ? ' export-card--orange' : ''}`}>
      <div className="export-card__mark">{type === 'complaints' ? '7' : 'D'}</div>
      <div>
        <p className="eyebrow">{type === 'complaints' ? 'Exhibit 7' : 'Daily summary'}</p>
        <h2>{title}</h2>
        <p>{description}</p>
      </div>
      <DateFilter value={dates} onChange={setDates} />
      <div className="export-card__footer">
        <span>{error ? 'Choose valid dates' : 'Excel includes both regions'}</span>
        {error ? <button className="button button--primary" type="button" disabled>Download Excel</button>
          : <a className="button button--primary" href={exportUrl('xlsx')}>Download Excel</a>}
      </div>
      {!error ? <a className="text-button export-csv-link" href={exportUrl('csv')}>Download {region} CSV</a> : null}
    </article>
  );
}

function ExportsView({ region }: { region: ReportRegion }) {
  return (
    <>
      <div className="page-heading page-heading--register">
        <div>
          <p className="eyebrow">CM deliverables</p>
          <h1>Reports and exports</h1>
          <p className="page-intro">Download formatted Excel workbooks with reference numbers, filterable headers, and complete report details.</p>
        </div>
      </div>
      <section className="export-grid">
        <ExportCard region={region} type="daily" title="Operational activity export"
          description="Blocked calls, complaints, locations, photo references, corrective actions, and current status." />
        <ExportCard region={region} type="complaints" title="Complaint record export"
          description="The Exhibit 7 inquiry, employee, customer, and resolution fields, with reference numbers and priority." />
      </section>
      <ReportEmailActions />
    </>
  );
}

function Field({
  label,
  name,
  required = false,
  children,
  hint,
  fullWidth = false,
}: {
  label: string;
  name: string;
  required?: boolean;
  children: React.ReactNode;
  hint?: string;
  fullWidth?: boolean;
}) {
  return (
    <label className={`form-field${fullWidth ? ' form-field--full' : ''}`} htmlFor={name}>
      <span>{label}{required ? <b aria-hidden="true"> *</b> : null}</span>
      {children}
      {hint ? <small>{hint}</small> : null}
    </label>
  );
}

function ComplaintFormModal({
  reporterName, onClose, onSaved,
}: {
  reporterName: string;
  onClose: () => void;
  onSaved: (record: ReportRecord) => void;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [region, setRegion] = useState<ReportRegion | ''>('');
  const [community, setCommunity] = useState('');
  const [communitySelected, setCommunitySelected] = useState(false);
  const [customerAddress, setCustomerAddress] = useState('');
  const [addressSelected, setAddressSelected] = useState(false);
  const [category, setCategory] = useState('');
  const [categoryOtherReason, setCategoryOtherReason] = useState('');
  const errorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !saving) onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [onClose, saving]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    if (!region) { setError('Choose a region.'); return; }
    if (!communitySelected) {
      setError('Choose a registered community from the service list.');
      return;
    }
    const categoryError = complaintCategoryError(category, categoryOtherReason);
    if (categoryError) {
      setError(categoryError);
      return;
    }
    setSaving(true);
    setError('');
    const values = Object.fromEntries(new FormData(event.currentTarget).entries());
    const value = (name: string) => String(values[name] ?? '').trim();
    const payload: CreateReportRecordInput = {
      recordType: 'complaint', region, occurredAt: value('occurredAt'),
      registeredCommunity: community, siteAddress: '', routeNumber: '', serviceType: '',
      category, categoryOtherReason: category === 'Other' ? categoryOtherReason.trim() : '',
      priority: (value('priority') || 'Normal') as CreateReportRecordInput['priority'],
      status: (value('status') || 'Open') as RecordStatus,
      contactMedium: value('contactMedium'), employeeName: value('employeeName'),
      employeeTitle: value('employeeTitle'), customerName: value('customerName'),
      customerAddress: value('customerAddress'), customerContactInformation: value('customerContactInformation'),
      issueDescription: value('issueDescription'), rootCause: '', correctiveAction: '',
      resolutionDescription: value('resolutionDescription'), resolutionDueAt: '',
      resolvedAt: value('resolvedAt'), assignedTo: value('assignedTo'), blockage: null,
    };
    try {
      const response = await reportingFetch(appPath('/api/records'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
      });
      const result = await readApiResponse<{ record: ReportRecord }>(response);
      onSaved(result.record);
    } catch (submitError) {
      setError(apiErrorMessage(submitError));
      setSaving(false);
    }
  }

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={(event) => {
      if (event.currentTarget === event.target && !saving) onClose();
    }}>
      <section className="report-modal" role="dialog" aria-modal="true" aria-labelledby="report-form-title">
        <header className="report-modal__header">
          <div><p className="eyebrow">Exhibit 7 entry</p><h2 id="report-form-title">Log an inquiry or complaint</h2><p>Capture the complete customer and resolution record.</p></div>
          <button className="icon-button" type="button" disabled={saving} onClick={onClose} aria-label="Close form">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
          </button>
        </header>
        <form className="report-form" onSubmit={handleSubmit}>
          <div className="report-form__body">
            {error ? <div ref={errorRef} className="form-error" role="alert" tabIndex={-1}>{error}</div> : null}
            <fieldset disabled={saving}>
              <legend><span className="form-section-number" aria-hidden="true">1</span>Inquiry details</legend>
              <div className="form-grid">
                <RegionSelect value={region} onChange={value => {
                  setRegion(value); setCommunity(''); setCommunitySelected(false); setCustomerAddress(''); setAddressSelected(false); setError('');
                }} />
                <Field label="Date and time of inquiry or complaint" name="occurredAt" required><input id="occurredAt" name="occurredAt" type="datetime-local" defaultValue={edmontonTimestamp().slice(0, 16)} required /></Field>
                <div className="form-field">
                  <LocationAutocomplete id="registeredCommunity" region={region} label="Registered community" kind="community"
                    value={community} selected={communitySelected} showRequired disabled={saving || !region} placeholder="Start typing a community"
                    onChange={(value, selected) => {
                      if (value !== community && addressSelected) { setCustomerAddress(''); setAddressSelected(false); }
                      setCommunity(value); setCommunitySelected(selected);
                    }} />
                </div>
                <Field label="Contact medium" name="contactMedium" required><select id="contactMedium" name="contactMedium" defaultValue="" required><option value="" disabled>Choose contact method</option>{CONTACT_MEDIA.map((option) => <option key={option}>{option}</option>)}</select></Field>
                <Field label="Priority" name="priority" required><select id="priority" name="priority" defaultValue="Normal" required>{PRIORITIES.map((option) => <option key={option}>{option}</option>)}</select></Field>
                <Field label="Inquiry or complaint category" name="category" required fullWidth><select id="category" name="category" value={category} onChange={(event) => { setCategory(event.target.value); setCategoryOtherReason(''); }} required><option value="" disabled>Choose category</option>{COMPLAINT_CATEGORIES.map((option) => <option key={option}>{option}</option>)}</select></Field>
                {category === 'Other' ? <Field label="Explain the other reason" name="categoryOtherReason" required fullWidth hint={`Explain why this inquiry or complaint does not fit the listed categories. Maximum ${COMPLAINT_OTHER_REASON_LIMIT} characters.`}>
                  <textarea id="categoryOtherReason" name="categoryOtherReason" rows={3} required maxLength={COMPLAINT_OTHER_REASON_LIMIT} value={categoryOtherReason} onChange={(event) => setCategoryOtherReason(event.target.value)} />
                </Field> : null}
              </div>
            </fieldset>
            <fieldset disabled={saving}>
              <legend><span className="form-section-number" aria-hidden="true">2</span>Employee logging the record</legend>
              <div className="form-grid">
                <Field label="Employee name" name="employeeName" required><input id="employeeName" name="employeeName" type="text" defaultValue={reporterName} autoComplete="off" required /></Field>
                <Field label="Employee title" name="employeeTitle" required><input id="employeeTitle" name="employeeTitle" type="text" placeholder="Customer service representative" required /></Field>
              </div>
            </fieldset>
            <fieldset disabled={saving}>
              <legend><span className="form-section-number" aria-hidden="true">3</span>Person making the inquiry or complaint</legend>
              <div className="form-grid">
                <Field label="Customer name (optional)" name="customerName"><input id="customerName" name="customerName" type="text" /></Field>
                <div className="form-field">
                  <LocationAutocomplete id="customerAddress" name="customerAddress" region={region} label="Address" kind="address"
                    community={communitySelected ? community : ''} value={customerAddress} selected={addressSelected}
                    showRequired allowFreeText disabled={saving} placeholder="Search or enter the customer address"
                    hint="Choose a service address or enter the full address if it is not listed."
                    onChange={(value, selected) => { setCustomerAddress(value); setAddressSelected(selected); }} />
                </div>
                <Field label="Contact information" name="customerContactInformation" hint="Optional. Phone number, email address, or other preferred contact, if provided."><input id="customerContactInformation" name="customerContactInformation" type="text" /></Field>
                <Field label="Assigned to" name="assignedTo"><input id="assignedTo" name="assignedTo" type="text" placeholder="Employee or team" /></Field>
              </div>
            </fieldset>
            <fieldset disabled={saving}>
              <legend><span className="form-section-number" aria-hidden="true">4</span>Complaint and resolution</legend>
              <div className="form-grid">
                <Field label="Description of inquiry or complaint" name="issueDescription" required><textarea id="issueDescription" name="issueDescription" rows={4} required /></Field>
                <Field label="Description of resolution" name="resolutionDescription"><textarea id="resolutionDescription" name="resolutionDescription" rows={4} placeholder="Leave blank if the complaint is still open" /></Field>
                <Field label="Status" name="status" required><select id="status" name="status" defaultValue="Open" required>{STATUS_OPTIONS.map((option) => <option key={option}>{option}</option>)}</select></Field>
                <Field label="Date and time of resolution" name="resolvedAt"><input id="resolvedAt" name="resolvedAt" type="datetime-local" /></Field>
              </div>
            </fieldset>
          </div>
          <footer className="report-form__footer">
            <span><b>*</b> Required fields</span>
            <div><button className="button button--secondary" type="button" onClick={onClose} disabled={saving}>Cancel</button><button className="button button--primary" type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save complaint'}</button></div>
          </footer>
        </form>
      </section>
    </div>
  );
}

function RecordDetails({
  record,
  initialField,
  onClose,
  onUpdated,
  onRefresh,
}: {
  record: ReportRecord;
  initialField?: RecordFieldName;
  onClose: () => void;
  onUpdated: (record: ReportRecord) => void;
  onRefresh: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !saving) onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [onClose, saving]);

  async function saveUpdate(changes: RecordChanges) {
    if (saving) return false;
    setSaving(true);
    setError('');
    try {
      const response = await reportingFetch(appPath('/api/records'), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: record.id, expectedUpdatedAt: record.updatedAt, changes }),
      });
      if (response.status === 409) onRefresh();
      const result = await readApiResponse<{ record: ReportRecord }>(response);
      onUpdated(result.record);
      return true;
    } catch (updateError) {
      setError(apiErrorMessage(updateError));
      return false;
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="drawer-backdrop" role="presentation" onMouseDown={(event) => {
      if (event.currentTarget === event.target && !saving) onClose();
    }}>
      <aside className="record-drawer" role="dialog" aria-modal="true" aria-labelledby="record-detail-title">
        <header className="record-drawer__header">
          <div>
            <p className="eyebrow">{record.recordType === 'complaint' ? 'Exhibit 7 complaint' : 'Daily operational record'}</p>
            <h2 id="record-detail-title">{record.referenceNumber}</h2>
            <span>{formatDateTime(record.occurredAt)}</span>
          </div>
          <button className="icon-button" type="button" onClick={onClose} disabled={saving} aria-label="Close record">×</button>
        </header>

        <div className="record-drawer__body">
          <RecordEditor record={record} initialField={initialField} saving={saving} error={error}
            onClearError={() => setError('')} timing={resolutionTiming(record)} onSave={saveUpdate} />

          {record.photos?.length ? (
            <section className="detail-section">
              <h3>Photo evidence ({record.photos.length})</h3>
              <div className="saved-photo-grid">
                {record.photos.map((photo, index) => (
                  <figure key={photo.id}>
                    <a href={photo.url} target="_blank" rel="noreferrer" aria-label={`Open blockage photo ${index + 1}`}>
                      <ReportPhotoPreview src={photo.url} name={`Blockage photo ${index + 1}`} />
                    </a>
                    <figcaption>{photo.fileName}</figcaption>
                    <a className="text-button" href={`${photo.url}?download=1`}>Download photo</a>
                  </figure>
                ))}
              </div>
            </section>
          ) : null}

          {record.blockage ? <a className="button button--secondary" href={appPath(`/api/records/${encodeURIComponent(record.id)}/report`)} target="_blank" rel="noreferrer">Download report PDF with photos</a> : null}

        </div>
      </aside>
    </div>
  );
}

type ReportingAppProps = {
  user?: SignedInUser | null;
  reporterName?: string;
  notificationsEnabled?: boolean;
  initialView?: string | string[];
  initialRegion?: string | string[];
};

export default function ReportingApp({
  user = null, reporterName = user?.name || 'Local development', notificationsEnabled = false, initialView, initialRegion,
}: ReportingAppProps) {
  const [region, setRegion] = useState<ReportRegion>(isReportRegion(initialRegion) ? initialRegion : REPORT_REGIONS[0]);
  const overviewRequest = useRef<AbortController | null>(null);
  const [loadedRegion, setLoadedRegion] = useState<ReportRegion>();
  const [view, setView] = useState<View>(() => viewFromParam(initialView));
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [records, setRecords] = useState<ReportRecord[]>([]);
  const [overview, setOverview] = useState<ReportingOverview>(EMPTY_OVERVIEW);
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [formMode, setFormMode] = useState<FormMode>(null);
  const [selectedRecord, setSelectedRecord] = useState<ReportRecord | null>(null);
  const [selectedField, setSelectedField] = useState<RecordFieldName>();
  const [toast, setToast] = useState('');

  useEffect(() => {
    const restoreView = () => {
      const params = new URLSearchParams(window.location.search);
      const selected = params.get('region');
      setView(viewFromParam(params.get('view')));
      setRegion(isReportRegion(selected) ? selected : REPORT_REGIONS[0]);
    };
    window.addEventListener('popstate', restoreView);
    return () => window.removeEventListener('popstate', restoreView);
  }, []);

  function navigateToView(next: View, selectedRegion = region) {
    const href = viewUrl(next, selectedRegion);
    setRegion(selectedRegion);
    if (href !== window.location.pathname + window.location.search) window.history.pushState(null, '', href);
    setView(next);
  }

  const loadRecords = useCallback(async () => {
    overviewRequest.current?.abort();
    const controller = new AbortController();
    overviewRequest.current = controller;
    setLoading(true);
    setLoadError('');
    try {
      const response = await reportingFetch(appPath('/api/records?' + new URLSearchParams({ view: 'overview', region })), { cache: 'no-store', signal: controller.signal });
      const result = await readApiResponse<{ records: ReportRecord[]; overview: ReportingOverview }>(response);
      if (controller.signal.aborted) return;
      setLoadedRegion(region);
      setRecords(result.records);
      setOverview(result.overview || EMPTY_OVERVIEW);
    } catch (error) {
      if (!controller.signal.aborted) setLoadError(apiErrorMessage(error));
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [region]);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      void loadRecords();
    });

    return () => { window.cancelAnimationFrame(frame); overviewRequest.current?.abort(); };
  }, [loadRecords]);

  useEffect(() => {
    if (!toast) return;
    const timeout = window.setTimeout(() => setToast(''), 3600);
    return () => window.clearTimeout(timeout);
  }, [toast]);

  function openRecord(record: ReportRecord, field?: RecordFieldName) {
    setSelectedRecord(record);
    setSelectedField(field);
  }

  function refreshRecords() {
    setRevision((current) => current + 1);
    void loadRecords();
  }

  function handleCreated(record: ReportRecord) {
    refreshRecords();
    if (record.recordType === 'complaint') setFormMode(null);
    navigateToView(record.recordType === 'complaint' ? 'complaints' : 'daily', record.region ?? region);
    if (record.recordType === 'complaint') setToast(`${record.referenceNumber} saved successfully.`);
  }

  function handleUpdated(record: ReportRecord) {
    setSelectedRecord(record);
    refreshRecords();
    setToast(`${record.referenceNumber} updated.`);
  }

  const viewLabel = NAV_ITEMS.find((item) => item.id === view)?.label ?? 'Dashboard';

  if (formMode === 'daily') {
    return <BlockedCallWizard reporterName={reporterName} onClose={() => setFormMode(null)} onSaved={handleCreated} />;
  }

  return (
    <main className={`app-shell${sidebarCollapsed ? ' app-shell--collapsed' : ''}`}>
      <aside className="sidebar">
        <div className="sidebar-heading">
          <button className="brand-mark" type="button" onClick={() => navigateToView('dashboard')} aria-label="CM Reporting dashboard">
            <span className="brand-product">CM Reporting</span>
          </button>
          <button className="sidebar-toggle" type="button" aria-controls="primary-navigation" aria-expanded={!sidebarCollapsed}
            aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'} title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            onClick={() => setSidebarCollapsed((collapsed) => !collapsed)}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
              <rect x="3" y="4" width="18" height="16" rx="3" /><path d="M9 4v16" />
              <path d={sidebarCollapsed ? 'm13 9 3 3-3 3' : 'm17 9-3 3 3 3'} />
            </svg>
          </button>
        </div>
        <div className="sidebar-logos" aria-label="Reporting partners">
          <Image className="brand-logo" src={appPath('/collective-waste-solutions.png')} alt="Collective Waste Solutions" width={172} height={43} priority />
          <span className="sidebar-logo-divider" aria-hidden="true" />
          <Image className="partner-logo" src={appPath('/Circular Materials Logo - Colour (1).png')} alt="Circular Materials" width={144} height={79} priority />
        </div>
        <p className="sidebar-scope">Wood Buffalo &amp; Southern Alberta</p>

        <nav id="primary-navigation" className="primary-nav" aria-label="Primary navigation">
          {NAV_ITEMS.map((item) => (
            <a
              className={`nav-item${view === item.id ? ' nav-item--active' : ''}`}
              href={viewUrl(item.id, region)}
              key={item.id}
              onClick={event => {
                if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
                event.preventDefault();
                navigateToView(item.id);
              }}
              aria-label={item.label}
              aria-current={view === item.id ? 'page' : undefined}
              title={sidebarCollapsed ? item.label : undefined}
            >
              <span className="nav-item__icon"><AppIcon name={item.id} /></span>
              <span className="nav-item__label">{item.label}</span>
            </a>
          ))}
        </nav>

        <div className="sidebar-footer" title="Reporting system online">
          <span className="connection-dot" aria-hidden="true" />
          <span className="sidebar-status-label"><strong>Reporting system</strong><small>Online</small></span>
        </div>
      </aside>

      <section className="workspace">
        <header className="topbar">
          <div>
            <p className="eyebrow">{viewLabel}</p>
            <p className="today-label">{formatTodayHeading()}</p>
          </div>
          <div className="account-controls">
            <div className="user-chip" aria-label={user ? `Signed in as ${user.name}` : 'Reporting team'}>
              <span className="user-chip__avatar">{user ? user.name.split(/\s+/).map((part) => part[0]).slice(0, 2).join('').toUpperCase() : 'CM'}</span>
              <span><strong>{user?.name || 'Reporting team'}</strong><small>{user?.username || 'Wood Buffalo & Southern Alberta'}</small></span>
            </div>
            {user ? <form action={appPath('/api/auth/logout')} method="post"><button className="text-button" type="submit">Sign out</button></form> : null}
          </div>
        </header>

        <div className="content">
          {user?.kind === 'guest' ? (
            <p className="guest-session-notice" role="status">
              <strong>Temporary guest session.</strong> Reports and photos are saved in this app.
              {notificationsEnabled ? ' Submissions also send notification emails.' : ''}
            </p>
          ) : null}
          <RegionTabs value={region} onChange={value => navigateToView(view, value)} />
          <div role="tabpanel" id="region-panel" aria-labelledby={`region-tab-${REPORT_REGIONS.indexOf(region)}`}>
          {loadError ? (
            <div className="load-error" role="alert">
              <span>{loadError}</span>
              <button className="text-button" type="button" onClick={() => void loadRecords()}>Try again</button>
            </div>
          ) : null}

          {view === 'dashboard' ? (
            <DashboardView
              records={loadedRegion === region ? records : []}
              overview={loadedRegion === region ? overview : EMPTY_OVERVIEW}
              loading={loading || (!loadError && loadedRegion !== region)}
              onCreate={setFormMode}
              onOpenRecord={openRecord}
              onChangeView={navigateToView}
            />
          ) : null}
          {view === 'daily' ? (
            <RegisterView
              mode="daily"
              key={`${view}-${region}`} region={region}
              revision={revision}
              onCreate={() => setFormMode('daily')}
              onOpenRecord={openRecord}
            />
          ) : null}
          {view === 'complaints' ? (
            <RegisterView
              mode="complaint"
              key={`${view}-${region}`} region={region}
              revision={revision}
              onCreate={() => setFormMode('complaint')}
              onOpenRecord={openRecord}
            />
          ) : null}
          {view === 'carts' ? <CartDeliveryView key={region} region={region} /> : null}
          {view === 'exports' ? <ExportsView region={region} /> : null}
          </div>
        </div>
      </section>

      {formMode === 'complaint' ? <ComplaintFormModal reporterName={reporterName} onClose={() => setFormMode(null)} onSaved={handleCreated} /> : null}
      {selectedRecord ? <RecordDetails key={selectedRecord.id} record={selectedRecord} initialField={selectedField}
        onClose={() => setSelectedRecord(null)} onUpdated={handleUpdated} onRefresh={refreshRecords} /> : null}
      {toast ? <div className="toast" role="status">{toast}</div> : null}
    </main>
  );
}
