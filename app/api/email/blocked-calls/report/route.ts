import { accessResponse } from '../../../../../lib/request-access';
import { getLocalStorage } from '../../../../../lib/local-storage';
import { reportPeriodFromQuery } from '../../../../../lib/email-report-options';
import { selectEmailReports } from '../../../../../lib/email-report-data';
import { emailReportFormats } from '../../../../../lib/report-email-settings.js';
import { emailReportAttachments } from '../../../../../lib/report-email-attachments.js';
import { InputError } from '../../../../../lib/input-error';
import { isReportSizeError } from '../../../../../lib/report-limits.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const denied = accessResponse(request);
  if (denied) return denied;
  const headers = { 'Cache-Control': 'private, no-store' };
  try {
    const params = new URL(request.url).searchParams;
    const formats = emailReportFormats([params.get('format') ?? 'pdf']);
    const period = reportPeriodFromQuery(params);
    const { sqlite, directory } = getLocalStorage();
    const batch = selectEmailReports(sqlite, period, formats);
    const [attachment] = await emailReportAttachments(sqlite, directory, batch, formats);
    return new Response(new Uint8Array(attachment.content), { headers: { ...headers,
      'Content-Type': attachment.contentType, 'Content-Disposition': `attachment; filename="${attachment.filename}"`,
      'X-Content-Type-Options': 'nosniff', 'Content-Length': String(attachment.content.length) } });
  } catch (error) {
    return Response.json({ error: error instanceof InputError ? error.message : isReportSizeError(error)
      ? 'The selected report exceeds the configured attachment size limit. Ask the administrator to review the report size limit.'
      : 'The report could not be prepared. Check the selected dates and any saved photo evidence.' },
      { status: error instanceof InputError ? error.status : 503, headers });
  }
}
