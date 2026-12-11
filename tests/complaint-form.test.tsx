// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ReportingApp from '../app/ReportingApp';
import { reportingWeekStart } from '../lib/report-weeks';
import { createLocationCatalogue, type LocationKind } from '../lib/location-catalogue';
import locations from './fixtures/service-locations.json';

vi.mock('next/image', () => ({ default: () => null }));
const catalogue = createLocationCatalogue([...locations, { community: 'Fort McMurray', address: '123 Test Street', street: 'Test Street' }]);
let submitted: Record<string, unknown>[];
let patches: { id: string; expectedUpdatedAt: string; changes: Record<string, string> }[];
let failNextEdit: boolean;

function storedComplaint(payload: Record<string, unknown>) {
  return { id: 'test-complaint', referenceNumber: 'CM-CMP-TEST', updatedAt: '2026-10-04T20:00:00Z', photos: [], ...payload };
}

beforeEach(() => {
  submitted = [];
  patches = [];
  failNextEdit = false;
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input, 'https://cm.test');
    if (url.pathname.endsWith('/api/locations')) {
      if (url.searchParams.get('kind') === 'location') return Response.json(catalogue.searchLocations(url.searchParams.get('q') || ''));
      return Response.json(catalogue.search(url.searchParams.get('kind') as LocationKind, url.searchParams.get('q') || '', url.searchParams.get('community') || ''));
    }
    if (init?.method === 'PATCH') {
      const patch = JSON.parse(String(init.body));
      patches.push(patch);
      if (failNextEdit) {
        failNextEdit = false;
        return Response.json({ error: 'Could not save the correction.' }, { status: 503 });
      }
      submitted[0] = { ...submitted[0], ...patch.changes, updatedAt: '2026-10-04T21:00:00Z' };
      return Response.json({ record: storedComplaint(submitted[0]) });
    }
    if (init?.method === 'POST') {
      const payload = JSON.parse(String(init.body));
      submitted.push(payload);
      return Response.json({ record: { ...payload, id: 'test-complaint', referenceNumber: 'CM-CMP-TEST', reportedAt: '2026-10-04T20:00:00Z', photos: [] } }, { status: 201 });
    }
    if (url.searchParams.get('groupBy') === 'week') {
      return Response.json({ weeks: submitted.length ? [{ start: reportingWeekStart(), total: submitted.length }] : [], total: submitted.length });
    }
    return Response.json({ records: submitted.map(storedComplaint), total: submitted.length, nextCursor: null });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function openForm() {
  render(<ReportingApp user={{ tenantId: '11111111-2222-3333-4444-555555555555', objectId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', name: 'Test Staff', username: 'staff@example.invalid' }} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Log complaint' }));
  return user;
}
function fillRequiredDetails() {
  for (const [label, value] of [
    ['Employee title', 'Dispatcher'],
    ['Description of inquiry or complaint', 'Details of the complaint.'],
  ]) fireEvent.change(screen.getByLabelText(new RegExp(`^${label}`)), { target: { value } });
  fireEvent.change(screen.getByLabelText(/^Contact medium/), { target: { value: 'Phone call' } });
  fireEvent.change(screen.getByLabelText(/^Inquiry or complaint category/), { target: { value: 'Service quality' } });
}
async function selectAddress(user: ReturnType<typeof userEvent.setup>, address = '456 Test Avenue', community = 'Test community') {
  const field = screen.getByRole('combobox', { name: 'Address' });
  await user.clear(field);
  await user.type(field, address);
  await user.click(await screen.findByRole('option', { name: address + ', ' + community }));
}

describe('complaint address selection', () => {
  it('can submit a southern address or a northern address with the same street name from the same form', async () => {
    const user = await openForm();
    expect(screen.queryByRole('combobox', { name: 'Region' })).toBeNull();
    expect(screen.queryByRole('combobox', { name: 'Registered community' })).toBeNull();
    fillRequiredDetails();
    await selectAddress(user, '123 Test Street', 'Test community');
    expect(screen.getByText('Test community · Southern Alberta')).toBeTruthy();
    await selectAddress(user, '123 Test Street', 'Fort McMurray');
    expect(screen.getByText('Fort McMurray · Wood Buffalo')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Save complaint' }));
    await waitFor(() => expect(submitted).toHaveLength(1));
    expect(submitted[0]).toMatchObject({ registeredCommunity: 'Fort McMurray', customerAddress: '123 Test Street' });
  });
  it('discards the previous selection when an address is edited and accepts an unlisted address with a community', async () => {
    const user = await openForm();
    fillRequiredDetails();
    await selectAddress(user);
    const field = screen.getByRole('combobox', { name: 'Address' });
    await user.clear(field);
    await user.type(field, '77 Unlisted Road');
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Save complaint' }));
    expect(screen.getByRole('alert').textContent).toContain('registered community');
    expect(submitted).toHaveLength(0);
    await user.type(field, ', Fort McMurray');
    await user.click(screen.getByRole('button', { name: 'Save complaint' }));
    await waitFor(() => expect(submitted).toHaveLength(1));
    expect(submitted[0]).toMatchObject({ registeredCommunity: '', customerAddress: '77 Unlisted Road, Fort McMurray' });
  });
  it('prefills the signed-in employee name and submits it with the selected community', async () => {
    const user = await openForm();
    expect(screen.getByLabelText(/^Employee name/)).toHaveProperty('value', 'Test Staff');
    expect(screen.getByLabelText(/^Customer name/)).toHaveProperty('required', false);
    expect(screen.getByLabelText(/^Address/)).toHaveProperty('required', true);
    fillRequiredDetails();
    await selectAddress(user);
    await user.click(screen.getByRole('button', { name: 'Save complaint' }));
    await waitFor(() => expect(submitted).toHaveLength(1));
    expect(submitted[0]).toMatchObject({ registeredCommunity: 'Test community', recordType: 'complaint', employeeName: 'Test Staff', customerName: '', customerAddress: '456 Test Avenue', customerContactInformation: '' });
    expect(screen.queryByRole('dialog', { name: 'Log an inquiry or complaint' })).toBeNull();
  });
});

describe('editing saved complaints', () => {
  it('moves the community and address together when a service address in another region is selected', async () => {
    const user = await openForm();
    fillRequiredDetails();
    await selectAddress(user);
    await user.click(screen.getByRole('button', { name: 'Save complaint' }));
    const row = await screen.findByRole('button', { name: /^CM-CMP-TEST/ });
    await user.click(within(row).getByText('456 Test Avenue'));
    const detail = within(screen.getByRole('dialog'));
    const field = detail.getByRole('combobox', { name: 'Customer address' });
    await user.clear(field);
    await user.type(field, '123 Test');
    await user.click(await detail.findByRole('option', { name: '123 Test Street, Fort McMurray' }));
    await user.click(detail.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0].changes).toMatchObject({ registeredCommunity: 'Fort McMurray', customerAddress: '123 Test Street' });
  });

  it('opens the clicked register field, retains a failed edit for retry, and displays it again on reopening', async () => {
    const user = await openForm();
    fillRequiredDetails();
    await selectAddress(user);
    await user.click(screen.getByRole('button', { name: 'Save complaint' }));
    const row = await screen.findByRole('button', { name: /^CM-CMP-TEST/ });
    await user.click(within(row).getByText('456 Test Avenue'));
    const detail = within(screen.getByRole('dialog'));
    const address = detail.getByRole('combobox', { name: 'Customer address' });
    expect(document.activeElement).toBe(address);
    await user.clear(address);
    await user.type(address, '89 Updated Avenue');
    await user.click(detail.getByRole('button', { name: 'Edit Customer name' }));
    await user.type(detail.getByRole('textbox', { name: 'Customer name' }), 'New customer');
    failNextEdit = true;
    await user.click(detail.getByRole('button', { name: 'Save changes' }));
    expect((await detail.findByRole('alert')).textContent).toContain('Could not save');
    expect(detail.getByRole('textbox', { name: 'Customer name' })).toHaveProperty('value', 'New customer');
    await user.click(detail.getByRole('button', { name: 'Save changes' }));
    await detail.findByRole('button', { name: 'Edit Customer name' });
    expect(patches).toHaveLength(2);
    expect(patches[1]).toEqual({ id: 'test-complaint', expectedUpdatedAt: '2026-10-04T20:00:00Z',
      changes: { customerAddress: '89 Updated Avenue', customerName: 'New customer' } });
    await user.click(detail.getByRole('button', { name: 'Close record' }));
    const updatedRow = await screen.findByRole('button', { name: /^CM-CMP-TEST.*89 Updated Avenue/ });
    await user.click(updatedRow);
    const reopened = within(screen.getByRole('dialog'));
    expect(reopened.getByRole('button', { name: 'Edit Customer name' }).textContent).toContain('New customer');
    await user.click(reopened.getByRole('button', { name: 'Edit Customer name' }));
    await user.clear(reopened.getByRole('textbox', { name: 'Customer name' }));
    await user.click(reopened.getByRole('button', { name: 'Cancel' }));
    expect(reopened.getByRole('button', { name: 'Edit Customer name' }).textContent).toContain('New customer');
    expect(patches).toHaveLength(2);
  });
});

describe('complaint Other explanation', () => {
  it('requires an explanation and submits its trimmed value', async () => {
    const user = await openForm();
    fillRequiredDetails();
    await selectAddress(user);
    await user.selectOptions(screen.getByLabelText(/^Inquiry or complaint category/), 'Other');
    const reason = screen.getByLabelText(/^Explain the other reason/) as HTMLTextAreaElement;
    expect(reason.required).toBe(true);
    expect(reason.maxLength).toBe(500);
    await user.click(screen.getByRole('button', { name: 'Save complaint' }));
    expect(submitted).toHaveLength(0);
    fireEvent.change(reason, { target: { value: '   ' } });
    await user.click(screen.getByRole('button', { name: 'Save complaint' }));
    expect(screen.getByRole('alert').textContent).toContain('Explain the reason for choosing Other.');
    expect(submitted).toHaveLength(0);
    fireEvent.change(reason, { target: { value: '  Community information request  ' } });
    await user.click(screen.getByRole('button', { name: 'Save complaint' }));
    await waitFor(() => expect(submitted).toHaveLength(1));
    expect(submitted[0]).toMatchObject({ category: 'Other', categoryOtherReason: 'Community information request' });
    await user.click(await screen.findByRole('button', { name: /^CM-CMP-TEST/ }));
    expect(screen.getByText('Other category reason')).toBeDefined();
    expect(screen.getByText('Community information request')).toBeDefined();
  });
  it('clears the explanation when switching away from Other', async () => {
    const user = await openForm();
    fillRequiredDetails();
    await selectAddress(user);
    const category = screen.getByLabelText(/^Inquiry or complaint category/);
    await user.selectOptions(category, 'Other');
    fireEvent.change(screen.getByLabelText(/^Explain the other reason/), { target: { value: 'Not applicable anymore' } });
    await user.selectOptions(category, 'Missed collection');
    expect(screen.queryByLabelText(/^Explain the other reason/)).toBeNull();
    await user.selectOptions(category, 'Other');
    expect((screen.getByLabelText(/^Explain the other reason/) as HTMLTextAreaElement).value).toBe('');
    await user.selectOptions(category, 'Missed collection');
    await user.click(screen.getByRole('button', { name: 'Save complaint' }));
    await waitFor(() => expect(submitted).toHaveLength(1));
    expect(submitted[0]).toMatchObject({ category: 'Missed collection', categoryOtherReason: '' });
  });
});
