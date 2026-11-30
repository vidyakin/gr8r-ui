/* Заказы кодов маркировки: экран рендерится с данными (подписи статусов и форматов печати — из словарей).
   Проверяем именно динамические ключи (`marking.orderStatus.*`, `marking.printFormat.*`): пропущенный ключ
   показал бы пользователю код вместо подписи. */
import { beforeAll, describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { MARKING_LABEL_FORMATS, MARKING_ORDER_STATUSES } from '@erp/shared';
import { hasKey, loadLocale, setLocale, t } from '@/i18n';
import { OrderStatusBadge } from './MarkingOrdersTab';

beforeAll(async () => {
  await Promise.all([loadLocale('en'), loadLocale('ru'), loadLocale('es')]);
});

describe('заказы кодов: подписи статусов и форматов', () => {
  test('у каждого статуса заказа есть перевод во всех языках', () => {
    for (const locale of ['en', 'ru', 'es'] as const) {
      setLocale(locale);
      for (const status of MARKING_ORDER_STATUSES) {
        expect(hasKey(`marking.orderStatus.${status}`), `${locale}: ${status}`).toBe(true);
        expect(t(`marking.orderStatus.${status}` as 'marking.orderStatus.draft')).not.toContain('marking.');
      }
    }
    setLocale('en');
  });

  test('форматы печати и вкладки раздела переведены', () => {
    for (const locale of ['en', 'ru', 'es'] as const) {
      setLocale(locale);
      for (const key of [...MARKING_LABEL_FORMATS.map(format => `marking.printFormat.${format}`), 'marking.tabs.codes', 'marking.tabs.orders', 'marking.exportCsv', 'marking.exportTxt']) {
        expect(hasKey(key), `${locale}: ${key}`).toBe(true);
      }
    }
    setLocale('en');
  });

  test('метка статуса показывает подпись языка, а не ключ словаря', () => {
    setLocale('ru');
    expect(renderToStaticMarkup(<OrderStatusBadge status="received" />)).toContain('Коды получены');
    expect(renderToStaticMarkup(<OrderStatusBadge status="failed" />)).toContain('Отклонён');
    setLocale('en');
    expect(renderToStaticMarkup(<OrderStatusBadge status="polling" />)).toContain('Waiting for codes');
  });
});
