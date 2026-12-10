import { listCartDeliveries } from '../../../lib/cart-delivery-store';
import { InputError } from '../../../lib/input-error';
import { accessResponse } from '../../../lib/request-access';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const denied = accessResponse(request);
  if (denied) return denied;
  const headers = { 'Cache-Control': 'private, no-store' };
  try {
    return Response.json(await listCartDeliveries(new URL(request.url).searchParams), { headers });
  } catch (error) {
    if (error instanceof InputError) return Response.json({ error: error.message }, { status: error.status, headers });
    return Response.json({ error: 'Cart entries could not be loaded. Try again.' }, { status: 500, headers });
  }
}
