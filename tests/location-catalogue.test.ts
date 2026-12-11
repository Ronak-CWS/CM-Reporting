import { describe, expect, it, vi } from 'vitest';
import { createLocationCatalogue } from '../lib/location-catalogue';
import { getLocationCatalogue } from '../lib/location-catalogue-store';
import locations from './fixtures/service-locations.json';
import { GET } from '../app/api/locations/route';
import { parseBlockedCallInput } from '../lib/blocked-call-input';

// An empty list must fail closed; test addresses never seed the app catalogue.
vi.mock('../lib/location-catalogue-store', async () => {
  const { createLocationCatalogue } = await import('../lib/location-catalogue');
  return { getLocationCatalogue: vi.fn(() => createLocationCatalogue([])) };
});

describe('approved location catalogue', () => {
  const catalogue = createLocationCatalogue(locations);
  it('limits suggestions to the chosen region before the result cap and when matching full mailing addresses', () => {
    const southern = Array.from({ length: 30 }, (_, n) => ({ community: 'Brooks', address: (n + 1) + ' MAIN STREET', street: 'MAIN STREET' }));
    const northern = { community: 'Fort McMurray', address: '99 MAIN STREET', street: 'MAIN STREET' };
    const book = createLocationCatalogue([...southern, northern]);
    expect(book.searchLocations('main', 'pickup', 'Wood Buffalo')).toEqual({ options: [northern], hasMore: false });
    expect(book.searchLocations('main', 'pickup', 'Southern Alberta').hasMore).toBe(true);
    expect(book.search('community', '', '', 'Wood Buffalo').options).toEqual(['Fort McMurray']);
    expect(book.search('address', '99', 'Fort McMurray', 'Southern Alberta').options).toEqual([]);
    expect(book.searchLocations('99 Main St, Fort McMurray, AB, Canada', 'pickup', 'Southern Alberta').options).toEqual([]);
  });
  it('distinguishes the same street in two communities and identifies a registered municipality in a full address', () => {
    const book = createLocationCatalogue([
      { community: 'Fort McMurray', address: '1 Main Street', street: 'Main Street' },
      { community: 'Brooks', address: '1 Main Street', street: 'Main Street' },
      { community: 'Brooks', address: '20 Main Street', street: 'Main Street' },
    ]);
    expect(book.searchLocations('Main Street', 'street').options.map(row => [row.address, row.community]))
      .toEqual([['Main Street', 'Brooks'], ['Main Street', 'Fort McMurray']]);
    expect(book.searchLocations('20 main', 'street').options[0].address).toBe('20 Main Street');
    expect(book.communityFromAddress('2 New Road, Unit 3, Fort Mac, AB T9H 4H6, Canada')).toBe('Fort McMurray');
    expect(book.communityFromAddress('2 New Road, Brooks')).toBe('Brooks');
    expect(book.communityFromAddress('Brooks Street')).toBeNull();
    expect(book.communityFromAddress('2 Brooks Street, Unit 3')).toBeNull();
  });
  it('filters addresses and streets to the selected community and searches all words', () => {
    expect(catalogue.search('community', 'test').options).toEqual(['Test community']);
    expect(catalogue.search('address', 'street 123', 'test community').options).toEqual(['123 Test Street']);
    expect(catalogue.search('street', 'test', 'Test community').options).toEqual(['Test Avenue', 'Test Street']);
    expect(catalogue.search('address', '789', 'Test community').options).toEqual([]);
    expect(catalogue.search('address', '', 'Unknown community').options).toEqual([]);
  });
  it('rejects unmatched address/community pairs and resolves canonical labels', () => {
    expect(catalogue.resolve('pickup', 'Second community', '123 Test Street')).toBeNull();
    expect(catalogue.resolve('street', 'Test community', '123 Test Street')).toBeNull();
    expect(catalogue.resolve('pickup', 'test community', '123 test street')).toEqual({ registeredCommunity: 'Test community', siteAddress: '123 Test Street' });
  });
  it('suggests the registered address when the editor receives a full Geotab mailing address', async () => {
    const book = createLocationCatalogue([{ community: 'Fort McMurray', address: '156 ROSSLYN STREET', street: 'ROSSLYN STREET' }]);
    vi.mocked(getLocationCatalogue).mockReturnValueOnce(book);
    const params = new URLSearchParams({ kind: 'address', community: 'Fort McMurray', q: '156 Rosslyn St, Fort McMurray, AB T9H 4H6, Canada' });
    const response = await GET(new Request(`https://cm.test/api/locations?${params}`));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ options: ['156 ROSSLYN STREET'], hasMore: false });
  });
  it('matches civic street suffixes without losing the house number, unit or community', () => {
    const rosslyn = { community: 'Fort McMurray', address: '156 ROSSLYN STREET', street: 'ROSSLYN STREET' };
    const unit = { ...rosslyn, address: '156 ROSSLYN STREET, UNIT 2' };
    const rural = { ...rosslyn, community: 'Draper' };
    const book = createLocationCatalogue([rosslyn, unit, rural, { ...rosslyn, community: 'Other community' }, { ...rosslyn, address: '1156 ROSSLYN STREET' }]);
    const full = '156 Rosslyn St, Fort McMurray, AB T9H 4H6, Canada';
    expect(book.search('address', full, rosslyn.community).options).toEqual([rosslyn.address]);
    expect(book.searchLocations(full).options).toEqual([rosslyn]);
    for (const input of [full, '156 Rosslyn St', '156 Rosslyn St.']) {
      expect(book.resolve('pickup', rosslyn.community, input)).toEqual({ registeredCommunity: rosslyn.community, siteAddress: rosslyn.address });
    }
    expect(book.resolve('street', rosslyn.community, 'Rosslyn St')?.siteAddress).toBe(rosslyn.street);
    expect(book.search('address', '156 Rosslyn St, unit 2, Fort McMurray, AB T9H 4H6, Canada', rosslyn.community).options).toEqual([unit.address]);
    expect(book.search('address', full, 'Other community').options).toEqual([]);
    expect(book.resolve('pickup', 'Draper', full)).toBeNull();
    expect(book.resolve('pickup', rosslyn.community, '156 Rosslyn St, Draper, AB, Canada')?.siteAddress).toBe('156 ROSSLYN STREET (Draper)');
    expect(book.searchLocations(full.replace('156', '56')).options).toEqual([]);
    expect(book.resolve('pickup', rosslyn.community, full.replace('St,', 'St, unit 3,'))).toBeNull();
    expect(book.resolve('pickup', rosslyn.community, full.replace('AB', 'BC'))).toBeNull();
  });
  it('leaves ambiguous abbreviations for selection and honors the exact registered spelling', () => {
    const community = 'Test community';
    const labels = ['123 TEST ROAD', '123 TEST RD'];
    const book = createLocationCatalogue(labels.map(address => ({ community, address, street: 'TEST ROAD' })));
    expect(book.resolve('pickup', community, '123 Test Rd.')).toBeNull();
    expect(book.search('address', '123 Test Rd., Test community, AB, Canada', community).options.toSorted()).toEqual(labels.toSorted());
    expect(book.resolve('pickup', community, '123 Test Rd')?.siteAddress).toBe('123 TEST RD');
  });
  it('finds addresses across communities and preserves identical addresses in different communities', () => {
    const catalogue = createLocationCatalogue([
      ...locations,
      { community: 'Second community', address: '123 Test Street', street: 'Test Street' },
      { community: 'Test community', address: '123 Test Street', street: 'Test Street' },
      { community: 'Test community', address: '9 Unnamed Site', street: '' },
    ]);
    expect(catalogue.searchLocations('street 123').options).toEqual([
      { community: 'Second community', address: '123 Test Street', street: 'Test Street' },
      { community: 'Test community', address: '123 Test Street', street: 'Test Street' },
    ]);
    expect(catalogue.searchLocations('123 second').options).toEqual([
      { community: 'Second community', address: '123 Test Street', street: 'Test Street' },
    ]);
    expect(catalogue.searchLocations('   ')).toEqual({ options: [], hasMore: false });
    expect(catalogue.searchLocations('unnamed', 'pickup').options).toHaveLength(1);
    expect(catalogue.searchLocations('unnamed', 'street').options).toEqual([]);
  });
  it('deduplicates options and bounds results without hiding that more matches exist', () => {
    const many = createLocationCatalogue([...locations, ...locations, ...Array.from({ length: 30 }, (_, index) => ({ community: 'Test community', address: `${index + 1} Example Road`, street: 'Example Road' }))]);
    const result = many.search('address', 'example', 'Test community');
    expect(result.options).toHaveLength(25);
    expect(result.hasMore).toBe(true);
    expect(result.options.slice(0, 3)).toEqual(['1 Example Road', '2 Example Road', '3 Example Road']);
    expect(many.search('street', 'example', 'Test community').options).toEqual(['Example Road']);
    const global = many.searchLocations('example');
    expect(global.options).toHaveLength(25);
    expect(global.hasMore).toBe(true);
    expect(global.options.slice(0, 3).map((option) => option.address)).toEqual(['1 Example Road', '2 Example Road', '3 Example Road']);
  });
  it('does not accept driver free text when the catalogue is missing', async () => {
    const response = await GET(new Request('https://cm.test/api/locations?kind=community'));
    expect(response.status).toBe(503);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(() => parseBlockedCallInput({ recordType: 'daily', scope: 'pickup', reasonCode: 'obstruction', registeredCommunity: 'Test community', siteAddress: '123 Test Street', employeeName: 'Driver' })).toThrow('service address list is not available');
    expect((await GET(new Request('https://cm.test/api/locations?kind=invalid'))).status).toBe(400);
  });
});
