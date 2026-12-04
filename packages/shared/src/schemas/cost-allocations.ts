/* zod-схемы API «Распределения затрат» по отчёту переработчика (задача 1185): документ, строки распределения,
   запросы журнала, оснований и их строк. Способы распределения общие с дополнительными расходами: распределение
   считается той же чистой функцией (`allocateLandedCost`), поэтому экран и проводка совпадают до копейки. */
import { z } from 'zod';
import { LANDED_COST_METHODS } from '../landed-costs';
import { clientId, decimal, isoDate, listQuery, uuid } from './common';

const money = (max = 1e12) => decimal.refine(v => Number(v) >= 0 && Number(v) < max, 'Must not be negative');

/** Строка распределения: строка выпуска отчёта переработчика и (для способа «вручную») сумма доли */
export const costAllocationLineInput = z.object({
  id: clientId,
  /** Строка-продукция документа-отчёта, приход которой удорожается */
  baseDocumentLineId: uuid,
  /** Доля строки; задаётся только при способе «вручную», иначе её считает сервер */
  amount: money().nullish(),
});

export const costAllocationCreate = z.object({
  id: clientId,
  /** Пусто — организация по умолчанию */
  organizationId: uuid.nullish(),
  date: isoDate.optional(),
  /** Отчёт переработчика (проведённый выпуск с видом операции «Переработка») */
  processorReportId: uuid,
  /** Статья затрат: природа распределяемых расходов */
  costItemId: uuid.nullish(),
  /** Способ распределения по строкам выпуска */
  method: z.enum(LANDED_COST_METHODS).default('by_qty'),
  /** Сумма затрат; при способе «вручную» её даёт сумма строк */
  amount: money().nullish(),
  comment: z.string().max(5000).default(''),
  /** Строки выпуска; пусто — все строки выпуска отчёта («Заполнить по выпуску») */
  lines: z.array(costAllocationLineInput).max(500).optional(),
});

export const costAllocationUpdate = z.object({
  date: isoDate.optional(),
  /** Смена отчёта-основания: строки распределения перезаполняются по выпуску нового отчёта */
  processorReportId: uuid.optional(),
  costItemId: uuid.nullish(),
  method: z.enum(LANDED_COST_METHODS).optional(),
  amount: money().nullish(),
  comment: z.string().max(5000).optional(),
  lines: z.array(costAllocationLineInput).max(500).optional(),
});

export const costAllocationQuery = listQuery.extend({ from: isoDate.optional(), to: isoDate.optional() });

/** Основания для выбора в форме: проведённые отчёты переработчика за период */
export const costAllocationBasesQuery = z.object({
  from: isoDate.optional(),
  to: isoDate.optional(),
  q: z.string().trim().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

/** Строки выпуска отчёта-основания */
export const costAllocationBaseLinesQuery = z.object({ documentId: uuid });
