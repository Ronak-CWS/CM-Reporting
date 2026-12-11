import { InputError } from './input-error.ts';

export const REPORT_REGIONS = ['Wood Buffalo', 'Southern Alberta'] as const;
export type ReportRegion = typeof REPORT_REGIONS[number];

// The Wood Buffalo route communities in the service catalogue, including historical aliases.
const woodBuffaloCommunities = [
  'anzac', 'conklin', 'draper', 'fort mckay', 'fort mcmurray', 'fort mac', 'fortmac',
  'gregoire lake estates', 'janvier', 'saprae creek estates', 'wood buffalo',
];
const northern = new Set(woodBuffaloCommunities);

export function isReportRegion(value: unknown): value is ReportRegion {
  return value === 'Wood Buffalo' || value === 'Southern Alberta';
}

export function communityRegion(community: string): ReportRegion {
  return northern.has(community.trim().toLowerCase()) ? 'Wood Buffalo' : 'Southern Alberta';
}

export function effectiveRegion(stored: unknown, community: string, employeeTitle?: string): ReportRegion {
  if (isReportRegion(stored)) return stored;
  return employeeTitle === 'Geotab camera import' ? 'Wood Buffalo' : communityRegion(community);
}

export function submissionRegion(value: unknown, community: string): ReportRegion {
  const expected = communityRegion(community);
  if (value === undefined) return expected; // Older submissions used only the registered community.
  if (!isReportRegion(value)) throw new InputError('Choose Wood Buffalo or Southern Alberta.');
  if (value !== expected) throw new InputError('Choose a community in the selected region.');
  return value;
}

export function regionFilter(params: URLSearchParams): ReportRegion | undefined {
  if (!params.has('region')) return undefined;
  const value = params.get('region');
  if (params.getAll('region').length !== 1 || !isReportRegion(value)) throw new InputError('Choose a valid reporting region.');
  return value;
}

// Also handles databases with historical records that predate explicit region selection.
export function storedRegionSql(table: 'r' | 'cart_deliveries') {
  const communities = woodBuffaloCommunities.map(name => `'${name}'`).join(', ');
  const imported = table === 'r' ? "r.employee_title = 'Geotab camera import' OR " : '';
  return `CASE WHEN ${table}.region IN ('Wood Buffalo', 'Southern Alberta') THEN ${table}.region
    WHEN ${imported}lower(trim(${table}.registered_community)) IN (${communities}) THEN 'Wood Buffalo' ELSE 'Southern Alberta' END`;
}
