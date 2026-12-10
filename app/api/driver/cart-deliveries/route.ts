import { postCartDelivery } from '../../../../lib/cart-delivery-request';

export function POST(request: Request) {
  return postCartDelivery(request);
}
