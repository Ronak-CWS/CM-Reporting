// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ReportingApp from '../app/ReportingApp';

vi.mock('next/image', () => ({ default: () => null }));
beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async (input: string) => {
    const params = new URL(input, 'http://localhost').searchParams;
    return Response.json(params.get('groupBy') === 'week' ? { weeks: [], total: 0 } : { records: [] });
  }));
});
afterEach(() => { cleanup(); window.history.replaceState(null, '', '/'); vi.unstubAllGlobals(); });

it('opens a bookmarked sidebar section and restores it on Back', async () => {
  window.history.replaceState(null, '', '/?view=exports');
  render(<ReportingApp initialView="exports" />);
  const nav = within(screen.getByRole('navigation', { name: 'Primary navigation' }));
  const exports = nav.getByRole('link', { name: 'Exports' });
  const blocked = nav.getByRole('link', { name: 'Blocked Calls' });
  expect(exports.getAttribute('aria-current')).toBe('page');
  expect(blocked.getAttribute('href')).toMatch(/\?view=daily$/);
  await userEvent.setup().click(blocked);
  expect(blocked.getAttribute('aria-current')).toBe('page');
  expect(window.location.search).toBe('?view=daily');
  window.history.back();
  await waitFor(() => expect(exports.getAttribute('aria-current')).toBe('page'));
});

it('keeps the selected region across the dashboard, registers, exports and browser history', async () => {
  render(<ReportingApp />);
  const user = userEvent.setup();
  const north = screen.getByRole('tab', { name: 'Wood Buffalo' });
  const south = screen.getByRole('tab', { name: 'Southern Alberta' });
  expect(north.getAttribute('aria-selected')).toBe('true');
  north.focus();
  await user.keyboard('{ArrowRight}');
  expect(south.getAttribute('aria-selected')).toBe('true');
  expect(document.activeElement).toBe(south);
  const requested = () => vi.mocked(fetch).mock.calls.map(([url]) => new URL(String(url), 'http://localhost'));
  await waitFor(() => expect(requested().some(url => url.searchParams.get('view') === 'overview' && url.searchParams.get('region') === 'Southern Alberta')).toBe(true));
  const nav = within(screen.getByRole('navigation', { name: 'Primary navigation' }));
  await user.click(nav.getByRole('link', { name: 'Complaints' }));
  await waitFor(() => expect(requested().some(url => url.searchParams.get('groupBy') === 'week' && url.searchParams.get('region') === 'Southern Alberta')).toBe(true));
  await user.click(nav.getByRole('link', { name: 'Cart Delivery' }));
  await waitFor(() => expect(requested().some(url => url.pathname.endsWith('/cart-deliveries') && url.searchParams.get('region') === 'Southern Alberta')).toBe(true));
  await user.click(nav.getByRole('link', { name: 'Exports' }));
  expect(screen.getAllByRole('link', { name: 'Download Southern Alberta CSV' })).toHaveLength(2);
  expect(new URL(window.location.href).searchParams.get('region')).toBe('Southern Alberta');
  await user.click(north);
  window.history.back();
  await waitFor(() => expect(south.getAttribute('aria-selected')).toBe('true'));
});

describe('export date controls', () => {
  it.each(['Operational activity export', 'Complaint record export'])('blocks invalid ranges and re-enables a corrected %s', async (title) => {
    render(<ReportingApp />);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    await userEvent.setup().click(screen.getByRole('link', { name: 'Exports' }));
    const card = within(screen.getByRole('heading', { name: title }).closest('article')!);
    fireEvent.change(card.getByLabelText('Date'), { target: { value: 'range' } });
    const from = card.getByLabelText('From');
    const to = card.getByLabelText('To');
    fireEvent.change(from, { target: { value: '2026-09-24' } });
    fireEvent.change(to, { target: { value: '2026-09-21' } });
    expect(card.getByRole('alert').textContent).toContain('start date must be before');
    expect(card.getByRole('button', { name: 'Download Excel' })).toHaveProperty('disabled', true);
    expect(card.queryByRole('link', { name: 'Download Excel' })).toBeNull();
    expect(to.getAttribute('min')).toBe('2026-09-24');
    fireEvent.change(to, { target: { value: '2026-09-24' } });
    expect(card.getByRole('alert').textContent).toContain('Use Select a date');
    fireEvent.change(card.getByLabelText('Date'), { target: { value: 'day' } });
    expect(card.queryByRole('alert')).toBeNull();
    expect(card.getByRole('link', { name: 'Download Excel' }).getAttribute('href')).toContain('from=2026-09-24&to=2026-09-24');
    expect(card.getByRole('link', { name: 'Download Excel' }).getAttribute('href')).toContain('format=xlsx');
    fireEvent.change(card.getByLabelText('Date'), { target: { value: 'range' } });
    fireEvent.change(from, { target: { value: '' } });
    expect(card.getByRole('alert').textContent).toContain('Select both');
    expect(card.getByRole('button', { name: 'Download Excel' })).toHaveProperty('disabled', true);
  });
});
