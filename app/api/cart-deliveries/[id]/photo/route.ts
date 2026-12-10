import { readCartPhoto } from '../../../../../lib/cart-delivery-store';
import { privatePhotoResponse } from '../../../../../lib/photo-response';
import { accessResponse } from '../../../../../lib/request-access';

export const dynamic = 'force-dynamic';

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const denied = accessResponse(request);
  if (denied) return denied;
  try {
    const { id } = await context.params;
    const photo = await readCartPhoto(id);
    if (!photo) return new Response('Photo not found.', { status: 404 });
    return privatePhotoResponse(request, photo.body, photo);
  } catch {
    return new Response('This photo is temporarily unavailable. Try again.', { status: 503 });
  }
}
