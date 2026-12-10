import { BLOCKED_CALL_FIELDS, storedFieldValue } from './blocked-call-fields';
import { describeBlockage, findBlockedReason } from './blocked-call-options';
import { InputError } from './input-error';
import { getLocationCatalogue } from './location-catalogue-store';
import { applyResolutionChanges, parseFieldValues } from './record-field-validation';
import type { ReportRecord } from './report-types';
import { normalizedVehiclePlates, vehiclePlateError } from './vehicle-plates';

export function parseBlockedCallChanges(payload: unknown, current: ReportRecord) {
  const { scope, reasonCode, oopsTagReason, notes, streetFrom, streetTo, vehiclePlates, ...fields } = parseFieldValues(payload, BLOCKED_CALL_FIELDS);
  applyResolutionChanges(fields, current);
  const original = current.blockage;
  const changedDetails = [scope, reasonCode, oopsTagReason, notes, streetFrom, streetTo, vehiclePlates].some(value => value !== undefined);
  if (!original && changedDetails) throw new InputError('This historical record has no structured blockage details.');
  const nextScope = scope === 'street' || scope === 'pickup' ? scope : original?.scope || 'pickup';
  if (fields.siteAddress !== undefined || fields.registeredCommunity !== undefined || scope !== undefined) {
    const catalogue = getLocationCatalogue();
    if (!catalogue.available) throw new InputError('The service address list is unavailable. Please try again.', 503);
    const community = fields.registeredCommunity ?? current.registeredCommunity;
    if (original) {
      const match = catalogue.resolve(nextScope, community, fields.siteAddress ?? current.siteAddress);
      if (!match) throw new InputError('Choose a service location in the selected community for this type of blockage.');
      Object.assign(fields, match);
    } else if (fields.registeredCommunity !== undefined) {
      const match = catalogue.resolveCommunity(community);
      if (!match) throw new InputError('Choose a registered community from the service list.');
      fields.registeredCommunity = match;
    }
  }
  if (!original || (!changedDetails && fields.siteAddress === undefined)) return { fields, blockage: null };

  const blockage = { ...original, scope: nextScope, reasonCode: reasonCode ?? original.reasonCode, notes: notes ?? original.notes };
  const reason = findBlockedReason(nextScope, blockage.reasonCode);
  if (reasonCode !== undefined || oopsTagReason !== undefined) {
    if (!reason) throw new InputError('Choose a reason for this type of blockage.');
    if (oopsTagReason && reason.code !== 'oops_tag') throw new InputError('Choose OOPs to save tag details.');
    const tag = reason.code === 'oops_tag' ? oopsTagReason ?? storedFieldValue(current, 'oopsTagReason') : '';
    blockage.reasonLabel = [reason.label, tag].filter(Boolean).join(': ');
  }
  if ((streetFrom || streetTo) && nextScope !== 'street') throw new InputError('Choose a street block to record a street section.');
  if (scope !== undefined || streetFrom !== undefined) blockage.streetFrom = nextScope === 'street' ? streetFrom ?? original.streetFrom : '';
  if (scope !== undefined || streetTo !== undefined) blockage.streetTo = nextScope === 'street' ? streetTo ?? original.streetTo : '';
  if (vehiclePlates !== undefined) {
    // Old vehicle-related reasons can still have their originally recorded plates corrected.
    if (vehiclePlates && !reason?.allowsVehiclePlates && (reason || !original.vehiclePlates)) throw new InputError('Choose Obstruction to record vehicle plates.');
    const plates = normalizedVehiclePlates(vehiclePlates.split(/[,;\n]+/));
    const error = vehiclePlateError({ allowsVehiclePlates: true }, plates);
    if (error) throw new InputError(error);
    blockage.vehiclePlates = plates.join(', ');
  } else if (reasonCode !== undefined && !reason?.allowsVehiclePlates) blockage.vehiclePlates = '';

  // Keep generated text in sync while preserving descriptions already written by office staff.
  if (fields.issueDescription === undefined && current.issueDescription === describeBlockage(current.siteAddress, original)) {
    fields.issueDescription = describeBlockage(fields.siteAddress ?? current.siteAddress, blockage);
  }
  const firstReason = reasonCode !== undefined && !original.reasonCode && !current.rootCause;
  if (fields.rootCause === undefined && (current.rootCause === original.reasonLabel || firstReason)) fields.rootCause = blockage.reasonLabel;
  return { fields, blockage };
}
