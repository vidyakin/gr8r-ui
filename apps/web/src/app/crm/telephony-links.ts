import type { TelephonyRingingEvent } from '@erp/shared';
import { SECTIONS } from '../routes';
import type { TelephonyCall } from './telephony-data';

const SECTIONS_BY_KIND = { contact: 'crmContacts', lead: 'crmLeads', company: 'crmCompanies', deal: 'crmDeals' } as const;
type CallRecordKind = keyof typeof SECTIONS_BY_KIND;

function callRecord(kind: CallRecordKind, id: string | null, name: string | null) {
  if (!id) return [];
  const section = SECTIONS_BY_KIND[kind];
  const path = SECTIONS[section].path;
  const href = kind === 'company' ? `${path}/${encodeURIComponent(id)}` : `${path}?${new URLSearchParams({ open: id })}`;
  return [{ kind, id, name, section, href }];
}

export function callRecords(call: TelephonyCall) {
  return [
    ...callRecord('contact', call.contactId, call.contactName),
    ...callRecord('company', call.companyId, call.companyName),
    ...callRecord('deal', call.dealId, call.dealTitle),
    ...callRecord('lead', call.leadId, call.leadName),
  ];
}

export function ringingRecords(call: TelephonyRingingEvent) {
  return [
    ...callRecord('contact', call.contact?.id ?? null, call.contact?.name ?? null),
    ...callRecord('company', call.company?.id ?? null, call.company?.name ?? null),
    ...callRecord('deal', call.deal?.id ?? null, call.deal?.title ?? null),
    ...callRecord('lead', call.lead?.id ?? null, call.lead?.name ?? null),
  ];
}
