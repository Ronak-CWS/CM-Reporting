'use client';

import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { appPath } from '../../lib/app-path.js';
import { driverReturnPath } from '../../lib/auth-navigation';
import BlockedCallWizard from './BlockedCallWizard';
import CartDeliveryForm from './CartDeliveryForm';

export default function DriverReportingEntry({ page }: { page: '/blocked-call' | '/cart-delivery' }) {
  const router = useRouter();
  const exiting = useRef(false);
  const [error, setError] = useState('');
  async function signOut() {
    if (exiting.current) return;
    exiting.current = true;
    setError('');
    try {
      const response = await fetch(appPath(driverReturnPath('/api/auth/driver/logout', page)), { method: 'POST' });
      if (!response.ok) throw new Error('Sign-out failed.');
      // Next's client router adds the configured base path itself.
      router.replace(driverReturnPath('/blocked-call/login?loggedOut=1', page));
    } catch {
      exiting.current = false;
      setError('Could not sign out. Please try again.');
    }
  }
  return <>
    <nav className="driver-report-nav" aria-label="Driver reports">
      <a href={appPath('/blocked-call')} aria-current={page === '/blocked-call' ? 'page' : undefined}>Blocked Call</a>
      <a href={appPath('/cart-delivery')} aria-current={page === '/cart-delivery' ? 'page' : undefined}>Cart Delivery</a>
    </nav>
    {page === '/cart-delivery' ? <CartDeliveryForm onSignOut={() => void signOut()} />
      : <BlockedCallWizard reporterName="" driverMode onClose={() => void signOut()} />}
    {error ? <aside className="session-notice" role="alert">{error}</aside> : null}
  </>;
}
