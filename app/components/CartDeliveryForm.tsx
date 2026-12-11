'use client';

import Image from 'next/image';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { appPath } from '../../lib/app-path.js';
import { CART_ACTION_LABELS, type CartAction } from '../../lib/cart-delivery';
import type { ServiceLocation } from '../../lib/location-catalogue';
import { PHOTO_ACCEPT, photoSelectionError } from '../../lib/photo-validation';
import { reportingFetch } from '../../lib/reporting-fetch';
import CartLabelScanner from './CartLabelScanner';
import { RegionSelect } from './ReportingRegion';
import type { ReportRegion } from '../../lib/report-regions';
import LocationAutocomplete from './LocationAutocomplete';
import PhotoCapture from './PhotoCapture';
import ReportPhotoPreview from './ReportPhotoPreview';

export default function CartDeliveryForm({ onSignOut }: { onSignOut: () => void }) {
  const prefix = useId();
  const [step, setStep] = useState<1 | 2>(1);
  const heading = useRef<HTMLHeadingElement>(null);
  const [region, setRegion] = useState<ReportRegion | ''>('');
  const [address, setAddress] = useState('');
  const [location, setLocation] = useState<ServiceLocation | null>(null);
  const [action, setAction] = useState<CartAction | ''>('');
  const [rpcNumber, setRpcNumber] = useState('');
  const [replacedBinRpcNumber, setReplacedBinRpcNumber] = useState('');
  const [photo, setPhoto] = useState<{ file: File; url: string } | null>(null);
  const [receipt, setReceipt] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  const upload = useRef<HTMLInputElement>(null);
  const previous = useRef<{ details: string; file: File; id: string } | null>(null);
  const addressId = `${prefix}-address`;
  const deliveredBin = { bin: action === 'replaced' ? 'New bin' : 'Delivered bin', value: rpcNumber, onChange: setRpcNumber };
  const rpcFields = action === 'replaced'
    ? [{ bin: 'Old bin', value: replacedBinRpcNumber, onChange: setReplacedBinRpcNumber, optional: true }, deliveredBin]
    : [deliveredBin];
  const rpcSummary = rpcFields.map(field => <span key={field.bin}>{field.bin} RPC# {field.value.trim() || 'Not recorded'}</span>);

  useEffect(() => () => { if (photo) URL.revokeObjectURL(photo.url); }, [photo]);

  function selectPhoto(files: File[]) {
    const file = files[0];
    if (!file) return;
    const message = photoSelectionError([file]);
    if (message) { setError(message); return; }
    setError('');
    setPhoto({ file, url: URL.createObjectURL(file) });
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy.current) return;
    if (!action || !rpcNumber.trim()) {
      setError(!action ? 'Choose Bin delivered or Bin replaced.' : `Enter or scan the ${deliveredBin.bin.toLowerCase()} RPC#.`);
      return;
    }
    if (!region) { setError('Choose a region.'); return; }
    if (!location) {
      setError('Choose a service address from the list.');
      document.getElementById(addressId)?.focus();
      return;
    }
    if (step === 1) { setError(''); setStep(2); heading.current?.focus(); return; }
    if (!photo) { setError('Add a photo of the cart.'); return; }
    const details = JSON.stringify({
      action, region, siteAddress: location.address, registeredCommunity: location.community, rpcNumber: rpcNumber.trim(),
      replacedBinRpcNumber: action === 'replaced' ? replacedBinRpcNumber.trim() || undefined : undefined,
    });
    if (previous.current?.details !== details || previous.current.file !== photo.file) {
      previous.current = { details, file: photo.file, id: crypto.randomUUID() };
    }
    const data = new FormData();
    data.set('report', details);
    data.set('submissionId', previous.current.id);
    data.set('photos', photo.file);
    busy.current = true;
    setSaving(true);
    setError('');
    try {
      const response = await reportingFetch(appPath('/api/driver/cart-deliveries'), { method: 'POST', body: data });
      const body = await response.json() as { receipt?: { referenceNumber: string }; error?: string };
      if (!response.ok || !body.receipt) throw new Error(body.error || 'The cart entry could not be saved. Try again.');
      setReceipt(body.receipt.referenceNumber);
      setPhoto(null);
      previous.current = null;
    } catch (cause) {
      setError(cause instanceof TypeError ? 'Connection interrupted. Your entries and photo are still here. Try again.'
        : cause instanceof Error ? cause.message : 'The cart entry could not be saved. Try again.');
    } finally { busy.current = false; setSaving(false); }
  }

  function reset() {
    setStep(1); setReceipt(''); setAction(''); setRegion(''); setAddress(''); setLocation(null); setRpcNumber(''); setReplacedBinRpcNumber(''); setError('');
  }

  function exit() {
    if (receipt || !(address || action || rpcNumber || photo) || window.confirm('Discard this cart entry and sign out?')) onSignOut();
  }

  return <main className="driver-page">
    <header className="driver-header">
      <Image src={appPath('/collective-waste-solutions.png')} alt="Collective Waste Solutions" width={180} height={45} priority />
      <button className="driver-exit" type="button" disabled={saving} onClick={exit}>Sign out</button>
    </header>
    <div className="driver-workspace">
      <h1 className="driver-cart-title">Cart Delivery</h1>
      {receipt ? <section className="driver-card cart-receipt" aria-label="Saved cart entry" aria-live="polite">
        <h2>{action && CART_ACTION_LABELS[action]}</h2>
        <p><strong>{location?.address}</strong> · {location?.community}</p>
        <div className="driver-cart-summary">{rpcSummary}</div>
        <p>{receipt}</p>
        <button className="button button--primary" type="button" onClick={reset}>Log another cart</button>
      </section> : <>
        <p className="driver-step-top">Step {step} of 2</p>
        <ol className="driver-progress driver-cart-progress" aria-label="Cart entry progress">
          <li className="is-reached" aria-current={step === 1 ? 'step' : undefined}><span className="driver-progress-line" />Cart details</li>
          <li className={step === 2 ? 'is-reached' : ''} aria-current={step === 2 ? 'step' : undefined}><span className="driver-progress-line" />Cart photo</li>
        </ol>
        <form className="driver-card cart-entry" onSubmit={submit} aria-label="Log a cart movement">
          <h2 className="driver-cart-heading" ref={heading} tabIndex={-1}>{step === 1 ? 'Cart details' : 'Cart photo'}</h2>
          {step === 1 ? <div className="driver-cart-fields">
            <div className="form-field"><label htmlFor={`${prefix}-action`}>Action</label>
              <select id={`${prefix}-action`} required value={action} onChange={event => {
                setAction(event.target.value as CartAction | ''); setReplacedBinRpcNumber(''); setError('');
              }}>
                <option value="">Choose an action</option>
                <option value="delivered">Bin delivered</option><option value="replaced">Bin replaced</option>
              </select></div>
            {action && <>
              <CartLabelScanner fields={rpcFields} disabled={saving} photoUrl={photo?.url} />
              <RegionSelect value={region} onChange={value => { setRegion(value); setAddress(''); setLocation(null); setError(''); }} />
              <div className="form-field">
                <LocationAutocomplete id={addressId} region={region} label="Service address" kind="location" value={address} selected={!!location}
                  disabled={saving || !region} showRequired placeholder="Search for a service address" hint="Search by street address or community."
                  onChange={(value, selected) => { setAddress(value); if (!selected) setLocation(null); }}
                  onSelectLocation={selected => { setLocation(selected); setAddress(`${selected.address}, ${selected.community}`); setError(''); }} />
              </div>
            </>}
          </div> : <div className="driver-cart-fields">
            <div className="driver-cart-summary"><strong>{location?.address}, {location?.community}</strong>
              <span>{action && CART_ACTION_LABELS[action]}</span>{rpcSummary}</div>
            {photo ? <div className="cart-photo__preview"><ReportPhotoPreview key={photo.url} src={photo.url} name="Cart photo to submit" />
              <div><span>{photo.file.name}</span><button type="button" className="text-button" disabled={saving} onClick={() => setPhoto(null)}>Remove photo</button></div></div> : null}
            <div className="cart-photo__buttons"><PhotoCapture subject="cart" disabled={saving} onCapture={selectPhoto} />
              <button type="button" disabled={saving} className="button button--secondary" onClick={() => upload.current?.click()}>Upload photo</button></div>
            <input ref={upload} type="file" accept={PHOTO_ACCEPT} hidden aria-label="Upload cart photo"
              onChange={event => { selectPhoto(Array.from(event.target.files || [])); event.target.value = ''; }} />
          </div>}
          {error ? <p className="form-error" role="alert">{error}</p> : null}
          <div className="cart-entry__footer">
            {step === 2 ? <button type="button" className="button button--secondary" disabled={saving} onClick={() => { setError(''); setStep(1); heading.current?.focus(); }}>Back</button> : null}
            <button className="button button--primary" type="submit" disabled={saving}>{step === 1 ? 'Next' : saving ? 'Submitting…' : 'Submit cart entry'}</button>
          </div>
        </form>
      </>}
    </div>
  </main>;
}
