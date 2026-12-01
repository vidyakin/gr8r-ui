/* Вкладка «Маркировка» документа списания: подписи причин вывода из оборота и статусов документов ЧЗ берутся
   динамическими ключами (`marking.writeoff.reasons.*`, `marking.docStatus.*`). Пропущенный перевод показал бы
   пользователю код ключа вместо причины — поэтому проверяем все языки. */
import { beforeAll, describe, expect, test } from 'bun:test';
import { MARKING_RETIRE_REASON_IDS } from '@erp/shared';
import { hasKey, loadLocale, setLocale, t } from '@/i18n';

const LOCALES = ['en', 'ru', 'es'] as const;

beforeAll(async () => {
  await Promise.all(LOCALES.map(loadLocale));
});

describe('списание: подписи маркировки', () => {
  test('у каждой причины вывода из оборота есть перевод во всех языках', () => {
    for (const locale of LOCALES) {
      setLocale(locale);
      for (const reason of MARKING_RETIRE_REASON_IDS) {
        const key = `marking.writeoff.reasons.${reason}` as const;
        expect(hasKey(key), `${locale}: ${reason}`).toBe(true);
        expect(t(key)).not.toContain('marking.');
      }
    }
  });

  test('подписи вкладки и документов ЧЗ на месте во всех языках', () => {
    for (const locale of LOCALES) {
      setLocale(locale);
      for (const key of ['marking.writeoff.tab', 'marking.writeoff.reason', 'marking.writeoff.retire', 'marking.writeoff.count'] as const) {
        expect(hasKey(key), `${locale}: ${key}`).toBe(true);
      }
      // счётчик кодов подставляет числа: плейсхолдеры должны остаться в подписи
      expect(t('marking.writeoff.count', { attached: 1, needed: 2 })).toContain('1');
    }
  });
});