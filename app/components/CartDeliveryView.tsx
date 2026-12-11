'use client';

import type { ReportRegion } from '../../lib/report-regions';
import { useState } from 'react';
import { CART_ACTION_LABELS, type CartDelivery } from '../../lib/cart-delivery';
import { useRecordPage } from '../../lib/use-record-page';
import AppIcon from './AppIcon';
import { appPath } from '../../lib/app-path.js';
import { albertaTimeZone } from '../../lib/report-time';
import ReportPhotoPreview from './ReportPhotoPreview';

function recordedTime(value: string) {
  const date = new Date(value);
  return date.toLocaleString('en-CA', { timeZone: albertaTimeZone(date), dateStyle: 'medium', timeStyle: 'short' });
}

export default function CartDeliveryView({ region }: { region?: ReportRegion } = {}) {
  const [search, setSearch] = useState('');
  const query = new URLSearchParams({ ...(search.trim() ? { q: search.trim() } : {}), ...(region ? { region } : {}) }).toString();
  const page = useRecordPage<CartDelivery>(query, 0, true, '/api/cart-deliveries');

  return <div className="cart-page">
    <div className="page-heading page-heading--register"><h1>Cart Delivery</h1>
      <a className="button button--primary" href={appPath('/cart-delivery')}>Open driver cart app</a></div>
    <section className="panel cart-register" aria-labelledby="cart-register-title">
      <div className="cart-register__heading"><h2 id="cart-register-title">Cart register</h2>
        <label className="cart-search"><AppIcon name="search" size={17} /><input type="search" aria-label="Search cart entries"
          placeholder="Search RPC# or address" value={search} onChange={event => setSearch(event.target.value)} /></label>
      </div>
      {page.records.map(record => <details className="cart-row" key={record.id}>
        <summary><span className="cart-row__main"><strong>{record.siteAddress}</strong><small>{record.registeredCommunity}</small></span>
          <span className="cart-row__rpc">
            <strong>{record.replacedBinRpcNumber ? 'New bin RPC# ' : ''}{record.rpcNumber}</strong>
            {record.replacedBinRpcNumber && <small>Old bin RPC# {record.replacedBinRpcNumber}</small>}
            <small>{record.referenceNumber}</small>
          </span>
          <span className={`cart-row__action cart-row__action--${record.action}`}>{CART_ACTION_LABELS[record.action]}</span>
          <time dateTime={record.recordedAt}>{recordedTime(record.recordedAt)}</time></summary>
        <div className="cart-row__details">
          <div><p>Recorded by <strong>{record.recordedBy}</strong></p>
            <a className="text-button" href={record.photoUrl} target="_blank" rel="noreferrer">Open cart photo</a></div>
          <a href={record.photoUrl} target="_blank" rel="noreferrer" aria-label={`View photo for ${record.rpcNumber}`}>
            <ReportPhotoPreview src={record.photoUrl} name={`Cart ${record.rpcNumber}`} /></a>
        </div>
      </details>)}
      {page.error ? <div className="cart-register__message" role="alert">{page.error} <button className="text-button" type="button" onClick={page.retry}>Try again</button></div>
        : page.loading ? <p className="cart-register__message" role="status">Loading cart entries…</p>
        : !page.records.length ? <p className="cart-register__message">{search ? 'No matching cart entries.' : 'No cart entries yet.'}</p>
        : page.nextCursor ? <button type="button" className="button button--secondary" onClick={page.loadMore}>Load more cart entries</button> : null}
    </section>
  </div>;
}
