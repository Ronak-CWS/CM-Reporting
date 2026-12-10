import { readReportPhoto } from '../../../../../../lib/reporting-store';
import { accessResponse } from '../../../../../../lib/request-access';
import { privatePhotoResponse } from '../../../../../../lib/photo-response';

export const dynamic = 'force-dynamic';

export async function GET(request: Request, context: { params: Promise<{ id: string; photoId: string }> }) {
  const denied = accessResponse(request);
  if (denied) return denied;
  const { id, photoId } = await context.params;
  try {
    const result = await readReportPhoto(id, photoId);
    if (!result) return new Response('Photo not found.', { status: 404 });
    return privatePhotoResponse(request, result.object.body, result.photo);
  } catch {
    return new Response('This photo is temporarily unavailable. Try again.', { status: 503 });
  }
}
