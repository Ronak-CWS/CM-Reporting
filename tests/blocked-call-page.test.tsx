// @vitest-environment jsdom
import { createRequire } from 'node:module';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import BlockedCallPage from '../app/blocked-call/page';
import CartDeliveryPage from '../app/cart-delivery/page';
import { createLocationCatalogue, type LocationKind } from '../lib/location-catalogue';
import locations from './fixtures/service-locations.json';

const state = vi.hoisted(() => ({ denied: false, destination: '', replace: vi.fn() }));
vi.mock('next/headers', () => ({ headers: async () => new Headers() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: state.replace }), redirect: (path: string) => { throw new Error(`Redirect: ${path}`); } }));
vi.mock('next/image', () => ({ default: () => null }));
vi.mock('../lib/request-access', () => ({ driverAccessFailure: () => state.denied ? { status: 401 } : null }));
const scanner = vi.hoisted(() => ({ loadText: vi.fn(), barcode: vi.fn(), print: vi.fn(), stop: vi.fn(), terminate: vi.fn(async () => {}) }));
vi.mock('../lib/cart-label-barcode', () => ({ createCartBarcodeReader: () => scanner.barcode }));
vi.mock('../lib/cart-rpc-ocr', () => ({
  CART_PRINT_PASSES: 4, captureCartImage: () => ({}), createCartTextReader: scanner.loadText, readCartPrint: scanner.print,
}));
const require = createRequire(import.meta.url);
const routingHelper = require.resolve('next/dist/client/add-base-path');
const catalogue = createLocationCatalogue(locations);

beforeEach(() => {
  scanner.loadText.mockReset().mockResolvedValue({ terminate: scanner.terminate });
  scanner.barcode.mockReset();
  scanner.print.mockReset();
  scanner.stop.mockClear();
  scanner.terminate.mockClear();
  state.denied = false;
  state.destination = '';
  vi.stubEnv('NEXT_PUBLIC_BASE_PATH', '/cm-reporting');
  vi.stubEnv('CM_PUBLIC_ORIGIN', 'https://cm.test');
  vi.stubEnv('__NEXT_ROUTER_BASEPATH', '/cm-reporting');
  vi.stubEnv('__NEXT_MANUAL_CLIENT_BASE_PATH', '');
  vi.stubEnv('__NEXT_TRAILING_SLASH', '');
  delete require.cache[routingHelper];
  // Apply Next's actual client routing helper, not just a mock expecting a URL.
  const { addBasePath } = require(routingHelper) as { addBasePath: (href: string) => string };
  state.replace.mockImplementation((href: string) => { state.destination = addBasePath(href); });
  vi.stubGlobal('scrollTo', vi.fn());
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    if (input.endsWith('/api/auth/driver/logout')) return new Response(null, { status: 200 });
    const url = new URL(input, 'https://cm.test');
    return Response.json(url.searchParams.get('kind') === 'location'
      ? catalogue.searchLocations(url.searchParams.get('q') || '', url.searchParams.get('scope') as 'pickup' | 'street')
      : catalogue.search(url.searchParams.get('kind') as LocationKind, url.searchParams.get('q') || '', url.searchParams.get('community') || ''));
  }));
  URL.createObjectURL = vi.fn(() => 'blob:photo-test');
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => { cleanup(); delete require.cache[routingHelper]; vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

it('opens the standalone form and signs out to the driver login under the correct base path', async () => {
  const page = await BlockedCallPage();
  render(page);
  expect(screen.getByRole('heading', { name: 'What is blocked?' })).toBeTruthy();
  expect(screen.queryByRole('heading', { name: 'Complaint reporting' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
  await waitFor(() => expect(state.destination).toBe('/cm-reporting/blocked-call/login?loggedOut=1'));
  expect(fetch).toHaveBeenCalledWith('/cm-reporting/api/auth/driver/logout', { method: 'POST' });
});

it('signs out from the final step only after confirming discard', async () => {
  render(await BlockedCallPage());
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: /A street \/ street block/ }));
  await user.selectOptions(screen.getByRole('combobox', { name: 'Region' }), 'Southern Alberta');
  await user.type(screen.getByLabelText('Community'), 'Test community');
  await user.click(await screen.findByRole('option', { name: 'Test community' }));
  await user.type(screen.getByLabelText('Street name'), 'Test Street');
  await user.click(await screen.findByRole('option', { name: 'Test Street' }));
  await user.click(screen.getByRole('button', { name: /Continue/ }));
  await user.click(screen.getByRole('button', { name: 'Obstruction' }));
  await user.click(screen.getByRole('button', { name: /Continue/ }));
  await user.upload(screen.getByLabelText('Upload blockage photos'), new File(['test-image'], 'street.jpg', { type: 'image/jpeg' }));
  await user.click(screen.getByRole('button', { name: /Continue/ }));
  expect(screen.getByRole('heading', { name: 'Ready to submit?' })).toBeTruthy();

  await user.click(screen.getByRole('button', { name: 'Sign out' }));
  expect(state.replace).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Keep reporting' }));
  expect(screen.getByRole('heading', { name: 'Ready to submit?' })).toBeTruthy();
  expect(screen.getByText('1 attached')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Sign out' }));
  await user.click(screen.getByRole('button', { name: 'Discard and sign out' }));
  await waitFor(() => expect(state.replace).toHaveBeenCalledTimes(1));
  expect(state.destination).toBe('/cm-reporting/blocked-call/login?loggedOut=1');
});

it('opens the standalone cart app with two screens and submits the selected action and photo', async () => {
  const user = userEvent.setup();
  const previousFetch = globalThis.fetch;
  const save = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    const data = init!.body as FormData;
    expect(JSON.parse(String(data.get('report')))).toMatchObject({ action: 'replaced', region: 'Southern Alberta', siteAddress: '123 Test Street',
      rpcNumber: 'RPC00001234', replacedBinRpcNumber: '000042' });
    expect((data.get('photos') as File).name).toBe('bin.jpg');
    return Response.json({ receipt: { referenceNumber: 'CM-CART-000012' } }, { status: 201 });
  });
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) =>
    String(input).endsWith('/api/driver/cart-deliveries') ? save(input, init) : previousFetch(input, init));
  render(await CartDeliveryPage());
  expect(screen.getByRole('link', { name: 'Blocked Call' }).getAttribute('href')).toBe('/cm-reporting/blocked-call');
  expect(screen.queryByRole('button', { name: 'Take photo' })).toBeNull();
  const action = screen.getByRole('combobox', { name: 'Action' });
  expect(Array.from(action.querySelectorAll('option'), option => option.textContent)).toEqual(['Choose an action', 'Bin delivered', 'Bin replaced']);
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(screen.queryByRole('combobox', { name: 'Service address' })).toBeNull();
  await user.selectOptions(action, 'replaced');
  const oldBin = screen.getByLabelText('Old bin RPC# (optional)');
  const newBin = screen.getByLabelText('New bin RPC#');
  expect(screen.getAllByRole('textbox')).toEqual([oldBin, newBin]);
  expect(oldBin).toHaveProperty('required', false);
  expect(newBin).toHaveProperty('required', true);
  await user.type(oldBin, '000042');
  await user.type(newBin, 'RPC00001234');
  await user.selectOptions(screen.getByRole('combobox', { name: 'Region' }), 'Southern Alberta');
  await user.type(screen.getByRole('combobox', { name: 'Service address' }), '123 test');
  await user.click(await screen.findByRole('option', { name: /123 Test Street/ }));
  await user.click(screen.getByRole('button', { name: 'Next' }));
  expect(screen.getByRole('heading', { name: 'Cart photo' })).toBeTruthy();
  expect(screen.queryByRole('combobox', { name: 'Service address' })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Submit cart entry' }));
  expect(screen.getByRole('alert').textContent).toContain('Add a photo');
  await user.upload(screen.getByLabelText('Upload cart photo'), new File(['test-image'], 'bin.jpg', { type: 'image/jpeg' }));
  await user.click(screen.getByRole('button', { name: 'Back' }));
  expect(screen.getByLabelText('Old bin RPC# (optional)')).toHaveProperty('value', '000042');
  expect(screen.getByLabelText('New bin RPC#')).toHaveProperty('value', 'RPC00001234');
  await user.click(screen.getByRole('button', { name: 'Next' }));
  await user.click(screen.getByRole('button', { name: 'Submit cart entry' }));
  expect(await screen.findByRole('heading', { name: 'Bin replaced' })).toBeTruthy();
  expect(screen.getByText('Old bin RPC# 000042')).toBeTruthy();
  expect(screen.getByText('New bin RPC# RPC00001234')).toBeTruthy();
  expect(save).toHaveBeenCalledOnce();
  await user.click(screen.getByRole('button', { name: 'Log another cart' }));
  await user.selectOptions(screen.getByLabelText('Action'), 'replaced');
  expect(screen.getByLabelText('Old bin RPC# (optional)')).toHaveProperty('value', '');
  expect(screen.getByLabelText('New bin RPC#')).toHaveProperty('value', '');
});

it('shows one RPC for deliveries and allows a replacement when the old label is unreadable', async () => {
  const user = userEvent.setup();
  render(await CartDeliveryPage());
  const action = screen.getByLabelText('Action');
  await user.selectOptions(action, 'replaced');
  await user.type(screen.getByLabelText('Old bin RPC# (optional)'), 'old-label');
  await user.selectOptions(action, 'delivered');
  expect(screen.getAllByRole('textbox')).toEqual([screen.getByLabelText('Delivered bin RPC#')]);
  await user.type(screen.getByLabelText('Delivered bin RPC#'), '000123');
  await user.selectOptions(action, 'replaced');
  expect(screen.getByLabelText('Old bin RPC# (optional)')).toHaveProperty('value', '');
  expect(screen.getByLabelText('New bin RPC#')).toHaveProperty('value', '000123');
  await user.selectOptions(screen.getByRole('combobox', { name: 'Region' }), 'Southern Alberta');
  await user.type(screen.getByRole('combobox', { name: 'Service address' }), '123 test');
  await user.click(await screen.findByRole('option', { name: /123 Test Street/ }));
  await user.click(screen.getByRole('button', { name: 'Next' }));
  expect(screen.getByRole('heading', { name: 'Cart photo' })).toBeTruthy();
  expect(screen.getByText('Old bin RPC# Not recorded')).toBeTruthy();
});

function mockLabelCamera() {
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value(this: HTMLDialogElement) { this.setAttribute('open', ''); } });
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value(this: HTMLDialogElement) { this.removeAttribute('open'); } });
  const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  vi.stubGlobal('navigator', Object.create(navigator, { mediaDevices: { value: {
    getUserMedia: async () => ({ getTracks: () => [{ stop: scanner.stop }] }),
  } } }));
  return play;
}

it('uses print first, ignores a cancelled read and immediately tries the barcode on a text miss', async () => {
  const user = userEvent.setup();
  const play = mockLabelCamera();
  let release!: (value: string) => void;
  scanner.barcode.mockReturnValue('000019');
  scanner.print.mockImplementationOnce(() => new Promise<string>(resolve => { release = resolve; }))
    .mockResolvedValueOnce('RPC000020').mockResolvedValue('');
  try {
    render(await CartDeliveryPage());
    await user.selectOptions(screen.getByLabelText('Action'), 'replaced');
    const open = screen.getByRole('button', { name: 'Scan old bin label' });
    const rpc = screen.getByLabelText('Old bin RPC# (optional)');
    await user.click(open);
    await waitFor(() => expect(scanner.print).toHaveBeenCalledOnce());
    await user.click(screen.getByRole('button', { name: 'Close scanner' }));
    release('RPC000018');
    expect(rpc).toHaveProperty('value', '');
    await user.click(open);
    await waitFor(() => expect(rpc).toHaveProperty('value', 'RPC000020'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(scanner.barcode).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Scan new bin label' }));
    await waitFor(() => expect(screen.getByLabelText('New bin RPC#')).toHaveProperty('value', '000019'));
    expect(rpc).toHaveProperty('value', 'RPC000020');
    expect(scanner.print).toHaveBeenCalledTimes(3);
    expect(scanner.barcode).toHaveBeenCalledOnce();
    expect(scanner.stop).toHaveBeenCalledTimes(3);
    // Cancelled work was discarded. The other two scans shared one ready worker.
    expect(scanner.loadText).toHaveBeenCalledTimes(2);
  } finally { play.mockRestore(); }
});

it('starts loading OCR after action selection and waits for the first text read on a cold start', async () => {
  const user = userEvent.setup();
  const play = mockLabelCamera();
  let ready!: (worker: { terminate: typeof scanner.terminate }) => void;
  scanner.loadText.mockImplementationOnce(() => new Promise(resolve => { ready = resolve; }));
  scanner.barcode.mockReturnValue('000017');
  scanner.print.mockResolvedValue('RPC000018');
  try {
    render(await CartDeliveryPage());
    await user.selectOptions(screen.getByLabelText('Action'), 'delivered');
    await waitFor(() => expect(scanner.loadText).toHaveBeenCalledOnce());
    const open = screen.getByRole('button', { name: 'Scan delivered bin label' });
    await user.click(open);
    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/loading the text reader/i));
    expect(scanner.barcode).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Delivered bin RPC#')).toHaveProperty('value', '');
    ready({ terminate: scanner.terminate });
    await waitFor(() => expect(screen.getByLabelText('Delivered bin RPC#')).toHaveProperty('value', 'RPC000018'));
    expect(scanner.barcode).not.toHaveBeenCalled();
    expect(scanner.loadText).toHaveBeenCalledOnce();
  } finally { play.mockRestore(); }
});

it('falls back to the barcode when the text reader fails to load', async () => {
  const user = userEvent.setup();
  const play = mockLabelCamera();
  scanner.loadText.mockRejectedValue(new Error('Text reader offline'));
  scanner.barcode.mockReturnValue('000017');
  try {
    render(await CartDeliveryPage());
    await user.selectOptions(screen.getByLabelText('Action'), 'delivered');
    await user.click(screen.getByRole('button', { name: 'Scan delivered bin label' }));
    await waitFor(() => expect(screen.getByLabelText('Delivered bin RPC#')).toHaveProperty('value', '000017'));
    expect(scanner.print).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  } finally { play.mockRestore(); }
});

it('requires the driver password login', async () => {
  state.denied = true;
  await expect(CartDeliveryPage()).rejects.toThrow('Redirect: https://cm.test/cm-reporting/blocked-call/login?returnTo=%2Fcart-delivery');
  await expect(BlockedCallPage()).rejects.toThrow('Redirect: https://cm.test/cm-reporting/blocked-call/login');
});

it('keeps the form open when sign-out fails', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 503 })));
  render(await BlockedCallPage());
  fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
  expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Could not sign out. Please try again.');
  expect(state.replace).not.toHaveBeenCalled();
});
