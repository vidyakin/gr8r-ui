/* Типы расширений и контрактов подмены форм (docs/architecture/extensions.md). */

export type FormContractId =
  | 'product.card'
  | 'document.card'
  | 'object.card'
  | 'tender.card'
  | 'deal.card'
  | 'company.card'
  | (string & {});

export type TabSlotId =
  | 'product.tabs'
  | 'document.tabs'
  | 'object.tabs'
  | 'tender.tabs'
  | 'company.tabs'
  | (string & {});

export interface ExtensionPermissions {
  canWrite: boolean;
  canPost: boolean;
  canSeeCost: boolean;
  canDelete: boolean;
}

export interface ExtensionManifest {
  id: string;
  version: string;
  coreVersionRange?: string;
  dependsOnModules?: readonly string[];
}

/** Базовый контракт любой подменяемой формы карточки (аналог расширений 1С). */
export interface FormContractBase<TModel, TActions, TMeta = Record<string, unknown>> {
  model: TModel | null;
  loading: boolean;
  saving: boolean;
  permissions: ExtensionPermissions;
  actions: TActions;
  meta: TMeta;
  onClose: () => void;
  renderSlot?: (slotId: TabSlotId, ctx: unknown) => unknown;
}
