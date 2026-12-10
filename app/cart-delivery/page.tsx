import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { appPath } from '../../lib/app-path.js';
import { publicOrigin } from '../../lib/auth-config';
import { driverReturnPath } from '../../lib/auth-navigation';
import { driverAccessFailure } from '../../lib/request-access';
import DriverReportingEntry from '../components/DriverReportingEntry';

export const dynamic = 'force-dynamic';

export default async function CartDeliveryPage() {
  const page = '/cart-delivery';
  const request = new Request('http://localhost/cart-delivery', { headers: await headers() });
  if (driverAccessFailure(request)) redirect(publicOrigin() + appPath(driverReturnPath('/blocked-call/login', page)));
  return <DriverReportingEntry page={page} />;
}
