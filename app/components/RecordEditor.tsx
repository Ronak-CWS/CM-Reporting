'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { COMPLAINT_FIELDS, COMPLAINT_OTHER_REASON_LIMIT, complaintCategoryError, type ComplaintField } from '../../lib/complaint-options';
import { BLOCKED_CALL_FIELDS, blockedOptionLabel, storedFieldValue, type RecordChanges, type RecordFieldName } from '../../lib/blocked-call-fields';
import { findBlockedReason } from '../../lib/blocked-call-options';
import { effectiveRegion } from '../../lib/report-regions';
import { edmontonTimestamp } from '../../lib/report-time';
import type { ReportRecord } from '../../lib/report-types';
import AppIcon from './AppIcon';
import LocationAutocomplete from './LocationAutocomplete';

type Section = { title: string; fields: RecordFieldName[]; historical?: boolean };
const complaintSections: Section[] = [
  { title: 'Inquiry details', fields: ['occurredAt', 'registeredCommunity', 'category', 'categoryOtherReason', 'priority', 'issueDescription'] },
  { title: 'Customer and contact', fields: ['customerName', 'contactMedium', 'customerAddress', 'customerContactInformation'] },
  { title: 'Employee logging the record', fields: ['employeeName', 'employeeTitle'] },
  { title: 'Resolution and follow-up', fields: ['status', 'assignedTo', 'resolutionDescription', 'resolvedAt'] },
  { title: 'Additional details', historical: true, fields: ['siteAddress', 'routeNumber', 'serviceType', 'rootCause', 'correctiveAction', 'resolutionDueAt'] },
];
const blockedSections: Section[] = [
  { title: 'Record details', fields: ['occurredAt', 'registeredCommunity', 'siteAddress', 'scope', 'reasonCode', 'oopsTagReason', 'streetFrom', 'streetTo', 'vehiclePlates', 'category', 'routeNumber', 'serviceType', 'employeeName', 'employeeTitle', 'priority'] },
  { title: 'Blocked call details', fields: ['issueDescription', 'rootCause', 'notes'] },
  { title: 'Resolution and follow-up', fields: ['status', 'assignedTo', 'correctiveAction', 'resolutionDescription', 'resolutionDueAt', 'resolvedAt'] },
];

function inputValue(record: ReportRecord, name: RecordFieldName, field: ComplaintField) {
  const value = storedFieldValue(record, name);
  if (!value || field.kind !== 'datetime-local') return value;
  if (/(Z|[+-]\d\d:\d\d)$/i.test(value)) {
    const instant = new Date(value);
    if (Number.isFinite(instant.getTime())) return edmontonTimestamp(instant).slice(0, 16);
  }
  return value.slice(0, 16);
}

export default function RecordEditor({ record, initialField, saving, error, onSave, onClearError, timing }: {
  record: ReportRecord; initialField?: RecordFieldName; saving: boolean; error: string;
  onSave: (changes: RecordChanges) => Promise<boolean>; onClearError: () => void; timing: string;
}) {
  const complaint = record.recordType === 'complaint';
  const fields: Partial<Record<RecordFieldName, ComplaintField>> = complaint ? COMPLAINT_FIELDS : BLOCKED_CALL_FIELDS;
  const sections = complaint ? complaintSections : blockedSections;
  const [active, setActive] = useState(initialField);
  const [draft, setDraft] = useState<RecordChanges>({});
  const [communitySelected, setCommunitySelected] = useState(Boolean(record.registeredCommunity));
  const [addressSelected, setAddressSelected] = useState(Boolean(record.blockage && record.siteAddress));
  const [validation, setValidation] = useState('');
  const form = useRef<HTMLFormElement>(null);
  const lastField = useRef<RecordFieldName | undefined>(undefined);
  const valueOf = (name: RecordFieldName) => draft[name] ?? inputValue(record, name, fields[name]!);
  const changes: RecordChanges = {};
  for (const key of Object.keys(draft) as RecordFieldName[]) {
    const value = draft[key];
    if (value !== undefined && fields[key] && value.trim() !== inputValue(record, key, fields[key])) changes[key] = value.trim();
  }
  const dirty = Object.keys(changes).length > 0;

  useEffect(() => {
    if (active) {
      lastField.current = active;
      form.current?.querySelector<HTMLElement>(`#edit-${active}`)?.focus();
    } else if (lastField.current) {
      form.current?.querySelector<HTMLElement>(`[data-edit="${lastField.current}"]`)?.focus();
      lastField.current = undefined;
    }
  }, [active]);

  function reset() {
    setDraft({});
    setActive(undefined);
    setCommunitySelected(Boolean(record.registeredCommunity));
    setAddressSelected(Boolean(record.blockage && record.siteAddress));
    setValidation('');
    onClearError();
  }

  function change(name: RecordFieldName, value: string) {
    setValidation('');
    onClearError();
    const clearAddress = name === 'registeredCommunity' && value !== valueOf(name) && (addressSelected || record.blockage);
    if (name === 'scope' || clearAddress) setAddressSelected(false);
    setDraft(previous => {
      const next = { ...previous, [name]: value };
      if (clearAddress) next[complaint ? 'customerAddress' : 'siteAddress'] = '';
      if (name === 'scope') {
        next.siteAddress = '';
        if (value === 'pickup') { delete next.streetFrom; delete next.streetTo; }
      }
      if (name === 'reasonCode') {
        if (value !== 'oops_tag') delete next.oopsTagReason;
        if (value !== 'obstruction') delete next.vehiclePlates;
      }
      if (complaint && name === 'category' && value !== 'Other') next.categoryOtherReason = '';
      if (name === 'status' && value !== 'Resolved') delete next.resolvedAt;
      return next;
    });
  }

  function showError(name: RecordFieldName, message: string) {
    setActive(name);
    setValidation(message);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || !dirty) return;
    if (changes.registeredCommunity !== undefined && !communitySelected) return showError('registeredCommunity', 'Choose a registered community from the service list.');
    if (record.blockage && (changes.siteAddress !== undefined || changes.scope !== undefined || changes.registeredCommunity !== undefined) && (!valueOf('siteAddress') || !addressSelected)) {
      return showError('siteAddress', 'Choose a service location for this blockage.');
    }
    if (complaint && (changes.category !== undefined || changes.categoryOtherReason !== undefined)) {
      const issue = complaintCategoryError(valueOf('category'), valueOf('categoryOtherReason'));
      if (issue) return showError(valueOf('category') === 'Other' ? 'categoryOtherReason' : 'category', issue);
    }
    if (valueOf('status') === 'Resolved' && (changes.status || changes.resolutionDescription !== undefined) && !valueOf('resolutionDescription').trim()) {
      return showError('resolutionDescription', 'Describe the resolution before marking the record resolved.');
    }
    if (await onSave(changes)) reset();
  }

  function visible(name: RecordFieldName) {
    switch (name) {
      case 'categoryOtherReason': return valueOf('category') === 'Other';
      case 'scope': case 'reasonCode': case 'notes': return !!record.blockage;
      case 'streetFrom': case 'streetTo': return !!record.blockage && valueOf('scope') === 'street';
      case 'oopsTagReason': return !!record.blockage && valueOf('reasonCode') === 'oops_tag';
      case 'vehiclePlates': return !!record.blockage && (findBlockedReason(record.blockage.scope, valueOf('reasonCode'))?.allowsVehiclePlates ||
        (record.blockage.reasonCode === valueOf('reasonCode') && !!record.blockage.vehiclePlates));
      default: return true;
    }
  }

  function renderField(name: RecordFieldName) {
    const field = fields[name]!;
    const value = valueOf(name);
    const id = `edit-${name}`;
    const fullWidth = field.kind === 'textarea' || field.kind === 'address';
    const className = `complaint-field${fullWidth ? ' complaint-field--wide' : ''}`;
    if (active !== name) {
      const display = field.kind === 'datetime-local' ? value.replace('T', ' ') : blockedOptionLabel(name, value, record.blockage);
      const clearingDate = name === 'resolvedAt' && changes.status && changes.status !== 'Resolved';
      return <button key={name} type="button" className={`${className} complaint-field--read`} data-edit={name}
        aria-label={`Edit ${field.label}`} aria-describedby={`${id}-value`} disabled={saving} onClick={() => setActive(name)}>
        <span className="complaint-field__label">{field.label}<AppIcon name="edit" size={13} /></span>
        <span id={`${id}-value`} className="complaint-field__value">{(!clearingDate && display) || 'Not recorded'}</span>
      </button>;
    }
    if (field.kind === 'community' || field.kind === 'address') {
      const isCommunity = field.kind === 'community';
      const isStreet = name === 'siteAddress' && !!record.blockage && valueOf('scope') === 'street';
      const community = valueOf('registeredCommunity');
      return <div key={name} className={`${className} form-field`}>
        <LocationAutocomplete id={id} label={field.label} kind={isCommunity ? 'community' : 'location'} value={value}
          scope={isStreet ? 'street' : 'pickup'} selected={isCommunity ? communitySelected : addressSelected}
          selectionHint={!isCommunity && community ? community + ' · ' + effectiveRegion(undefined, community, record.employeeTitle) : undefined}
          showRequired allowFreeText={!isCommunity && !record.blockage} disabled={saving}
          placeholder={isCommunity ? 'Start typing a community' : record.blockage ? 'Search for the service location' : 'Search or enter the address'}
          onChange={(text, selected) => {
            if (isCommunity) setCommunitySelected(selected);
            else if (selected) return;
            else setAddressSelected(false);
            change(name, text);
          }}
          onSelectLocation={location => {
            setCommunitySelected(true); setAddressSelected(true); setValidation(''); onClearError();
            setDraft(previous => ({ ...previous, registeredCommunity: location.community, [name]: isStreet ? location.street : location.address }));
          }} />
      </div>;
    }
    const common = { id, name, value, disabled: saving, required: field.required || name === 'categoryOtherReason' };
    return <div key={name} className={`${className} form-field`}>
      <label htmlFor={id}>{field.label}</label>
      {field.options ? <select {...common} onChange={event => change(name, event.target.value)}>
        {!field.options.includes(value) ? <option value={value} disabled>{value ? blockedOptionLabel(name, value, record.blockage) : 'Choose an option'}</option> : null}
        {field.options.map(option => <option key={option} value={option}>{blockedOptionLabel(name, option, record.blockage)}</option>)}
      </select> : field.kind === 'textarea' ? <textarea {...common} rows={3}
        maxLength={name === 'categoryOtherReason' ? COMPLAINT_OTHER_REASON_LIMIT : field.maxLength}
        onChange={event => change(name, event.target.value)} />
        : <input {...common} type={field.kind || 'text'} maxLength={field.maxLength} onChange={event => change(name, event.target.value)} />}
    </div>;
  }

  return <form ref={form} className="complaint-editor" onSubmit={submit} onKeyDown={event => {
    if (event.key === 'Escape' && !event.defaultPrevented && (active || dirty)) { event.preventDefault(); event.stopPropagation(); if (!saving) reset(); }
  }}>
    {sections.map(section => {
      const shown = section.fields.filter(name => (!section.historical || storedFieldValue(record, name)) && visible(name));
      if (!shown.length) return null;
      return <section key={section.title} className="detail-section">
        <h3>{section.title}</h3>
        <div className="complaint-field-grid">{shown.map(renderField)}</div>
        {section.title === 'Resolution and follow-up' && (!complaint || record.resolvedAt) ? <p className="complaint-timing">Resolution timing · {timing}</p> : null}
      </section>;
    })}
    {active || dirty ? <footer className="complaint-editor__actions">
      {validation || error ? <div className="form-error" role="alert">{validation || error}</div> : null}
      <div>
        <button className="button button--secondary" type="button" disabled={saving} onClick={reset}>Cancel</button>
        <button className="button button--primary" type="submit" disabled={saving || !dirty}>{saving ? 'Saving…' : 'Save changes'}</button>
      </div>
    </footer> : null}
  </form>;
}
