import { COMPLAINT_FIELDS, complaintCategoryError, type ComplaintChanges } from './complaint-options';
import { InputError } from './input-error';
import { getLocationCatalogue } from './location-catalogue-store';
import { applyResolutionChanges, parseFieldValues } from './record-field-validation';
import type { ReportRecord } from './report-types';

export function registeredComplaintCommunity(value: string, address = '') {
  const catalogue = getLocationCatalogue();
  if (!catalogue.available) throw new InputError('The community list is not available. Please contact the office.', 503);
  const community = value ? catalogue.resolveCommunity(value) : catalogue.communityFromAddress(address);
  if (!community && address && !value) throw new InputError('Choose a service address or include its registered community after a comma.');
  if (!community) throw new InputError('Choose a registered community from the service list.');
  return community;
}

export function parseComplaintChanges(payload: unknown, current: ReportRecord): ComplaintChanges {
  const changes = parseFieldValues(payload, COMPLAINT_FIELDS);
  if (changes.registeredCommunity !== undefined) changes.registeredCommunity = registeredComplaintCommunity(changes.registeredCommunity);
  else if (changes.customerAddress) {
    const community = getLocationCatalogue().communityFromAddress(changes.customerAddress);
    if (community && community !== current.registeredCommunity) changes.registeredCommunity = community;
  }
  if (changes.category !== undefined || changes.categoryOtherReason !== undefined) {
    const category = changes.category ?? current.category;
    const reason = changes.categoryOtherReason ?? current.categoryOtherReason;
    const error = complaintCategoryError(category, reason);
    if (error) throw new InputError(error);
    changes.categoryOtherReason = category === 'Other' ? reason : '';
  }

  applyResolutionChanges(changes, current);
  return changes;
}
