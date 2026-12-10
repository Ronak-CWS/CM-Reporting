import { saveCartDelivery } from './cart-delivery-store';
import { InputError } from './input-error';
import { driverAccessResponse } from './request-access';
import { readReportBody } from './request-body';

export async function postCartDelivery(request: Request) {
  const denied = driverAccessResponse(request);
  if (denied) return denied;
  const headers = { 'Cache-Control': 'private, no-store' };
  try {
    const { payload, files, submissionId } = await readReportBody(request);
    const saved = await saveCartDelivery(payload, files, submissionId, 'Driver');
    return Response.json({ receipt: { id: saved.id, referenceNumber: saved.referenceNumber } }, { status: 201, headers });
  } catch (error) {
    if (error instanceof InputError) return Response.json({ error: error.message }, { status: error.status, headers });
    console.error('Cart submission failed.', error instanceof Error ? error.name : 'Unknown error');
    return Response.json({ error: 'The cart entry could not be saved. Your entries and photo are still here. Try again.' }, { status: 500, headers });
  }
}
