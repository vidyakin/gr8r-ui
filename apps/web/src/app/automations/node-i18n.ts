/* Тексты узлов сценария на текущем языке: название, описание и подписи параметров берутся из словаря
   automations.nodes.<тип> (точка в типе — «_»); нет перевода — английский текст из определения узла в @erp/shared */
import type { AnyNodeDef } from '@erp/shared';
import { hasKey, t } from '@/i18n';

const base = (type: string) => `automations.nodes.${type.replace(/\./g, '_')}`;
const tr = (key: string, fallback: string) => (hasKey(key) ? t(key) : fallback);

export const nodeLabel = (def: Pick<AnyNodeDef, 'type' | 'label'>) => tr(`${base(def.type)}.label`, def.label);
export const nodeDescription = (def: Pick<AnyNodeDef, 'type' | 'description'>) => tr(`${base(def.type)}.description`, def.description ?? '');
export const paramTitle = (type: string, key: string, fallback: string) => tr(`${base(type)}.params.${key}`, fallback);
export const paramHint = (type: string, key: string, fallback = '') => tr(`${base(type)}.hints.${key}`, fallback);
export const paramOption = (type: string, key: string, value: string, fallback: string) => tr(`${base(type)}.options.${key}.${value}`, fallback);
