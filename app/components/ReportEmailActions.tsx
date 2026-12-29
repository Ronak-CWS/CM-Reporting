'use client';

import { useEffect, useRef, useState } from 'react';
import { appPath } from '../../lib/app-path.js';
import { reportingFetch } from '../../lib/reporting-fetch';
import { EMAIL_REPORT_OPTIONS, EMAIL_SEND_DAY_OPTIONS, type EmailReportFormat, type EmailSendDay } from '../../lib/email-report-options';
import AppIcon from './AppIcon';

type Automatic = { enabled: boolean; to: string[]; cc: string[]; formats: EmailReportFormat[]; periodDays: number; sendDays: EmailSendDay[] };
type Settings = { recipients: string[]; cc: string[]; senders: string[]; automatic: Automatic; today: string; reportCount: number; photoCount: number; complaintCount: number; cartDeliveryCount: number; sendAt: string };
type Result = { accepted: string[]; failed: Array<{ recipient: string; code: string }>; timeoutStage?: 'greeting' };

function EmailChoices<T extends string>({ options, value, onChange, disabled, label }: {
  options: readonly { value: T; label: string }[]; value: T[]; onChange: (items: T[]) => void; disabled: boolean; label: string;
}) {
  return <fieldset className="report-email-actions__formats" disabled={disabled}>
    <legend>{label}</legend>
    {options.map(({ value: choice, label: name }) => <label key={choice}>
      <input type="checkbox" checked={value.includes(choice)} onChange={(event) => onChange(event.target.checked
        ? options.map(option => option.value).filter(item => item === choice || value.includes(item))
        : value.filter(item => item !== choice))} />
      {name}
    </label>)}
  </fieldset>;
}

function AutomaticDelivery({ initial, sendAt, endpoint }: { initial: Automatic; sendAt: string; endpoint: string }) {
  const [saved, setSaved] = useState(initial);
  const [to, setTo] = useState(initial.to.join(', '));
  const [cc, setCc] = useState(initial.cc.join(', '));
  const [formats, setFormats] = useState(initial.formats);
  const [sendDays, setSendDays] = useState(initial.sendDays);
  const [range, setRange] = useState(initial.periodDays > 1);
  const [days, setDays] = useState(String(initial.periodDays > 1 ? initial.periodDays : 7));
  const periodDays = range ? Number(days) : 1;
  const validPeriod = !range || (Number.isSafeInteger(periodDays) && periodDays >= 2);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const dirty = to !== saved.to.join(', ') || cc !== saved.cc.join(', ') || JSON.stringify(formats) !== JSON.stringify(saved.formats)
    || periodDays !== saved.periodDays || sendDays.join() !== saved.sendDays.join();
  const valid = formats.length > 0 && sendDays.length > 0 && validPeriod;
  function edited() { setMessage(''); setError(''); }
  async function save(enabled = saved.enabled, toggleOnly = false) {
    if (saving || (!valid && !(toggleOnly && !enabled))) return;
    setSaving(true); setError(''); setMessage('');
    try {
      // Switching off must work even if an unfinished form contains invalid addresses.
      const changes = toggleOnly && !enabled ? { enabled } : { enabled, to, cc, formats, periodDays, sendDays };
      const response = await reportingFetch(endpoint, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(changes) });
      const body = await response.json() as { automatic: Automatic; error?: string };
      if (!response.ok) throw new Error(body.error || 'Automatic settings could not be saved.');
      setSaved(body.automatic);
      if (!(toggleOnly && !enabled)) {
        setTo(body.automatic.to.join(', ')); setCc(body.automatic.cc.join(', ')); setFormats(body.automatic.formats);
        setSendDays(body.automatic.sendDays);
        setRange(body.automatic.periodDays > 1);
        if (body.automatic.periodDays > 1) setDays(String(body.automatic.periodDays));
      }
      setMessage(toggleOnly ? `Automatic emails ${enabled ? 'turned on' : 'turned off'}.` : 'Automatic email settings saved.');
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Automatic settings could not be saved.'); }
    finally { setSaving(false); }
  }
  return <section className="report-email-actions__automatic" aria-labelledby="automatic-email-title">
    <div className="report-email-actions__header">
      <div><h3 id="automatic-email-title">Automatic daily email</h3>
        <p className="report-email-actions__intro">Sends at {sendAt} Alberta Time (UTC−6) on the selected days.</p></div>
      <button type="button" role="switch" aria-checked={saved.enabled} aria-label="Automatic daily email" disabled={saving || (!saved.enabled && !valid)}
        className={`report-email-actions__switch${saved.enabled ? ' report-email-actions__switch--on' : ''}`}
        onClick={() => void save(!saved.enabled, true)}><span aria-hidden="true" />{saving ? 'Saving...' : saved.enabled ? 'On' : 'Off'}</button>
    </div>
    <form onSubmit={(event) => { event.preventDefault(); void save(); }} aria-busy={saving}>
      <EmailChoices label="Send on" options={EMAIL_SEND_DAY_OPTIONS} value={sendDays}
        onChange={(value) => { setSendDays(value); edited(); }} disabled={saving} />
      {!sendDays.length ? <p className="report-email-actions__message report-email-actions__message--error" role="alert">
        Select at least one send day or turn off automatic email.
      </p> : null}
      <div className="report-email-actions__fields">
        <div className="form-field"><label htmlFor="automatic-email-to">Automatic To</label>
          <input id="automatic-email-to" value={to} onChange={(event) => { setTo(event.target.value); edited(); }} disabled={saving} maxLength={25600} inputMode="email" autoComplete="off" spellCheck={false} />
          <small>Leave blank to use the server&apos;s automatic recipients.</small></div>
        <div className="form-field"><label htmlFor="automatic-email-cc">Automatic CC (optional)</label>
          <input id="automatic-email-cc" value={cc} onChange={(event) => { setCc(event.target.value); edited(); }} disabled={saving} maxLength={25600} inputMode="email" autoComplete="off" spellCheck={false} />
          <small>Separate addresses with commas or semicolons. Clear to remove CC.</small></div>
      </div>
      <div className="report-email-actions__fields">
        <div className="form-field"><label htmlFor="automatic-period">Automatic report period</label>
          <select id="automatic-period" value={range ? 'range' : 'day'} disabled={saving} onChange={event => { setRange(event.target.value === 'range'); edited(); }}>
            <option value="day">Single date (day of send)</option><option value="range">Rolling date range</option>
          </select></div>
        {range ? <div className="form-field"><label htmlFor="automatic-days">Number of days</label>
          <input id="automatic-days" type="number" min="2" step="1" required value={days} disabled={saving}
            onChange={event => { setDays(event.target.value); edited(); }} aria-describedby="automatic-days-help" />
          <small id="automatic-days-help">Includes the send date. The range moves forward each day.</small></div> : null}
      </div>
      <div className="report-email-actions__automatic-footer">
        <EmailChoices label="Automatic attachments" options={EMAIL_REPORT_OPTIONS} value={formats} onChange={(value) => { setFormats(value); edited(); }} disabled={saving} />
        <button type="submit" className="button button--secondary" disabled={saving || !valid || !dirty}>Save automatic settings</button>
      </div>
      {dirty ? <p className="report-email-actions__intro">You have unsaved automatic email settings.</p> : null}
    </form>
    {message ? <p className="report-email-actions__message report-email-actions__message--success" role="status">{message}</p> : null}
    {error ? <p className="report-email-actions__message report-email-actions__message--error" role="alert">{error}</p> : null}
  </section>;
}

export default function ReportEmailActions() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [sender, setSender] = useState('');
  const [to, setTo] = useState('');
  const [cc, setCc] = useState('');
  const [day, setDay] = useState<string | null>(null);
  const [range, setRange] = useState(false);
  const [endDate, setEndDate] = useState('');
  const [loadedQuery, setLoadedQuery] = useState<string | null>(null);
  const [formats, setFormats] = useState<EmailReportFormat[]>(['pdf']);
  const initialized = useRef(false);
  const endpoint = appPath('/api/email/blocked-calls');

  const startDate = day ?? settings?.today ?? '';
  const invalidRange = range && Boolean(startDate && endDate && startDate > endDate);
  const futureDate = Boolean(settings && (startDate > settings.today || (range && endDate > settings.today)));
  const invalidDates = day === '' || futureDate || (range && (!startDate || !endDate || invalidRange));
  const query = range ? new URLSearchParams({ startDate, endDate }).toString() : day ? new URLSearchParams({ day }).toString() : '';

  useEffect(() => {
    if (invalidDates) return;
    let active = true;
    void reportingFetch(endpoint + (query ? `?${query}` : ''), { cache: 'no-store' }).then(async (response) => {
      const body = await response.json() as Settings & { error?: string };
      if (!response.ok) throw new Error(body.error || 'Email settings could not be loaded.');
      if (!Array.isArray(body.recipients) || !Array.isArray(body.senders) || !body.senders.length || typeof body.automatic?.enabled !== 'boolean') throw new Error('Email settings could not be loaded.');
      if (active) {
        setSettings(body);
        setLoadedQuery(query);
        if (!initialized.current) { setSender(body.senders[0]); setCc(body.cc.join(', ')); initialized.current = true; }
      }
    }).catch((reason) => { if (active) setError(reason instanceof Error ? reason.message : 'Email settings could not be loaded.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [endpoint, invalidDates, query]);

  function edited() { setResult(null); setError(''); }
  const ready = Boolean(settings && !loading && !invalidDates && loadedQuery === query);
  const selectedDates = range ? { startDate, endDate } : { day: startDate };
  async function sendManually() {
    if (!ready || sending || !formats.length || result?.accepted.length) return;
    setSending(true); setError('');
    try {
      const response = await reportingFetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: sender, ...selectedDates, formats, cc, ...(to.trim() ? { to: to.trim() } : {}) }) });
      const body = await response.json() as Result & { error?: string };
      if (!response.ok) throw new Error(body.error || 'The email could not be sent.');
      if (!Array.isArray(body.accepted) || !Array.isArray(body.failed)) throw new Error('The email result could not be read. Check the recipients before trying again.');
      setResult(body);
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'The email could not be sent.'); }
    finally { setSending(false); }
  }

  return <section className="panel report-email-actions" aria-labelledby="email-report-title">
    <div className="report-email-actions__heading">
      <span className="export-card__mark"><AppIcon name="mail" /></span>
      <div><h2 id="email-report-title">Email reporting</h2>
        <p className="report-email-actions__intro">Email reports cover both regions. Excel attachments have one worksheet per region.</p></div>
    </div>
    {settings ? <>
      <form onSubmit={(event) => { event.preventDefault(); void sendManually(); }} aria-busy={sending} aria-label="Manual email">
        <h3 className="report-email-actions__manual-title">Send manually</h3>
        <div className="report-email-actions__fields">
          <div className="form-field"><label htmlFor="manual-period">Report period</label>
            <select id="manual-period" value={range ? 'range' : 'day'} disabled={sending} onChange={event => {
              setRange(event.target.value === 'range'); if (!endDate) setEndDate(startDate); edited();
            }}><option value="day">Single date</option><option value="range">Date range</option></select></div>
          <div className="form-field"><label htmlFor="manual-email-sender">From</label>
            <select id="manual-email-sender" value={sender} disabled={sending} onChange={(event) => { setSender(event.target.value); edited(); }}>
              {settings.senders.map((address) => <option key={address} value={address}>{address}</option>)}
            </select></div>
        </div>
        <div className="report-email-actions__fields">
          <div className="form-field"><label htmlFor="manual-report-day">{range ? 'Start date' : 'Report date'}</label>
            <input id="manual-report-day" type="date" value={startDate} max={settings.today} required disabled={sending}
              onChange={event => { setDay(event.target.value); edited(); }} />
            <small>{range ? 'Both dates are included, using Alberta time.' : 'Uses Alberta time.'}</small></div>
          {range ? <div className="form-field"><label htmlFor="manual-report-end">End date</label>
            <input id="manual-report-end" type="date" value={endDate} min={startDate || undefined} max={settings.today} required disabled={sending}
              onChange={event => { setEndDate(event.target.value); edited(); }} /></div> : null}
        </div>
        {invalidRange || futureDate ? <p role="alert" className="report-email-actions__message report-email-actions__message--error">
          {futureDate ? 'Choose a date on or before today.' : 'The end date must be on or after the start date.'}</p> : null}
        <dl className="report-email-actions__summary" aria-live="polite">
          <div><dt>Blocked calls</dt><dd>{ready ? settings.reportCount.toLocaleString() : '—'}</dd></div>
          <div><dt>Blocked-call photos</dt><dd>{ready ? settings.photoCount.toLocaleString() : '—'}</dd></div>
          <div><dt>Complaints</dt><dd>{ready ? settings.complaintCount.toLocaleString() : '—'}</dd></div>
          <div><dt>Cart entries</dt><dd>{ready ? settings.cartDeliveryCount.toLocaleString() : '—'}</dd></div>
        </dl>
        <div className="report-email-actions__fields">
          <div className="form-field"><label htmlFor="manual-email-to">To</label>
            <input id="manual-email-to" value={to} disabled={sending} placeholder={settings.recipients.join(', ')} onChange={(event) => { setTo(event.target.value); edited(); }} maxLength={25600} inputMode="email" autoComplete="off" spellCheck={false} aria-describedby="manual-email-to-help" />
            <small id="manual-email-to-help">Leave blank for: <strong>{settings.recipients.join(', ')}</strong></small></div>
          <div className="form-field"><label htmlFor="manual-email-cc">CC (optional)</label>
            <input id="manual-email-cc" value={cc} disabled={sending} onChange={(event) => { setCc(event.target.value); edited(); }} maxLength={25600} inputMode="email" autoComplete="off" spellCheck={false} />
            <small>Separate addresses with commas or semicolons. Clear to send without CC.</small></div>
        </div>
        <EmailChoices label="Manual attachments" options={EMAIL_REPORT_OPTIONS} value={formats} disabled={sending} onChange={(value) => { setFormats(value); edited(); }} />
        <div className="report-email-actions__footer">
          <div className="report-email-actions__previews">{ready && EMAIL_REPORT_OPTIONS.map(option =>
            <a key={option.value} className="button button--secondary" target="_blank" rel="noreferrer"
              href={appPath(`/api/email/blocked-calls/report?${query || 'day=' + startDate}&format=${option.value}`)}>
              <AppIcon name="exports" size={17} />Preview {option.label}</a>)}</div>
          <button className="button button--primary" type="submit" disabled={!ready || sending || !formats.length || Boolean(result?.accepted.length)}>
            <AppIcon name={result?.accepted.length ? 'check' : 'mail'} size={18} />{sending ? 'Sending...' : result?.accepted.length ? 'Email submitted' : 'Send email manually'}
          </button>
        </div>
      </form>
      {result?.accepted.length ? <p className="report-email-actions__message report-email-actions__message--success" role="status">The relay accepted the email for {result.accepted.join(', ')}. Check those inboxes and the attachments.</p> : null}
      {result?.failed.length ? <div className="report-email-actions__message report-email-actions__message--error" role="alert">
        {result.failed.every(failure => failure.code === 'ETIMEDOUT') ? <>
          <p>{result.timeoutStage === 'greeting'
            ? 'The mail relay timed out before sending its SMTP greeting (ETIMEDOUT). The connection ended before the email could be submitted.'
            : 'The mail relay timed out (ETIMEDOUT). Delivery is unconfirmed.'}</p>
          <p>Check the relay connection from the reporting server before retrying.</p>
        </> : <>
          <p>The relay did not accept these recipients:</p><ul>{result.failed.map(({ recipient, code }) => <li key={recipient}>{recipient} ({code})</li>)}</ul>
          <p>Check these addresses before trying again. Recipients already accepted may have received the email.</p>
        </>}
      </div> : null}
    </> : loading ? <p className="report-email-actions__loading">Loading email settings...</p> : null}
    {error ? <p className="report-email-actions__message report-email-actions__message--error" role="alert">{error}</p> : null}
    {settings ? <AutomaticDelivery initial={settings.automatic} sendAt={settings.sendAt} endpoint={endpoint} /> : null}
  </section>;
}
