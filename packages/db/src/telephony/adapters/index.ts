import type { TelephonyProvider } from '@erp/shared';
import { genericAdapter } from './generic';
import { mangoAdapter } from './mango';
import { megafonAdapter } from './megafon';
import type { TelephonyAdapter } from './types';

export const telephonyAdapters: Record<TelephonyProvider, TelephonyAdapter> = {
  generic: genericAdapter, mango: mangoAdapter, megafon: megafonAdapter,
};

export type { ProviderCallEvent, TelephonyCredentials } from './types';
export { audioFileExtension } from './common';
