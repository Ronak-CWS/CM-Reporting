import ReportingApp from './ReportingApp';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { accessFailure, reportAuthorName, signedInUser } from '../lib/request-access';
import { appPath } from '../lib/app-path.js';
import { publicOrigin } from '../lib/auth-config';
import { reportEmailsEnabled } from '../lib/smtp-config.js';

export const dynamic = 'force-dynamic';

export default async function Home({ searchParams }: { searchParams: Promise<{ view?: string | string[]; region?: string | string[] }> }) {
  const request = new Request('http://localhost/', { headers: await headers() });
  if (accessFailure(request)) redirect(`${publicOrigin()}${appPath('/login')}`);
  const { view, region } = await searchParams;
  return <ReportingApp user={signedInUser(request)} reporterName={reportAuthorName(request)} notificationsEnabled={reportEmailsEnabled()} initialView={view} initialRegion={region} />;
}
