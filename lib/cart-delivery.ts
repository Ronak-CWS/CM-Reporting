import type { ReportRegion } from './report-regions';

export type CartAction = 'delivered' | 'replaced';
export type CartDirection = 'delivered' | 'picked_up';

export const CART_ACTION_LABELS: Record<CartDelivery['action'], string> = {
  recovered: 'Bin recovered',
  replaced: 'Bin replaced',
  delivered: 'Bin delivered',
  picked_up: 'Picked up',
};

export interface CartDelivery {
  id: string;
  referenceNumber: string;
  action: CartAction | CartDirection | 'recovered';
  region?: ReportRegion;
  registeredCommunity: string;
  siteAddress: string;
  rpcNumber: string;
  replacedBinRpcNumber: string | null;
  recordedAt: string;
  recordedBy: string;
  photoName: string;
  photoUrl: string;
}

export const CART_RPC_LIMIT = 250;

export function cartReferenceNumber(sequence: number) {
  return `CM-CART-${String(sequence).padStart(6, '0')}`;
}

export function barcodeRpcValue(raw: string) {
  const value = raw.trim();
  if (value.length > CART_RPC_LIMIT || !/^(?:RPC)?[0-9]+$/i.test(value)) return '';
  return value.toUpperCase();
}
