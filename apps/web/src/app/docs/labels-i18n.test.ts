/* Подписи печатных форм и состояний заказ-наряда (задача 1188): проверяем динамические ключи
   `enums.printForm.*`, `enums.workOrderCategory.*`, `settings.enums.workOrderStateCategory.*`.
   Пропущенный ключ показал бы пользователю английскую подпись из @erp/shared (например, у печатных форм Казахстана). */
import { beforeAll, describe, expect, test } from 'bun:test';
import { PRINT_FORMS, WORK_ORDER_BILLING_MODES, WORK_ORDER_STATE_CATEGORIES } from '@erp/shared';
import { hasKey, loadLocale, setLocale, t } from '@/i18n';

beforeAll(async () => {
  await Promise.all([loadLocale('en'), loadLocale('ru'), loadLocale('es')]);
});

const LOCALES = ['en', 'ru', 'es'] as const;

describe('печатные формы и состояния заказ-наряда: переводы', () => {
  test('у каждой печатной формы есть название во всех языках', () => {
    for (const locale of LOCALES) {
      setLocale(locale);
      for (const form of PRINT_FORMS) {
        const key = `enums.printForm.${form}`;
        expect(hasKey(key), `${locale}: ${form}`).toBe(true);
        expect(hasKey(key) ? t(key) : '', `${locale}: ${form}`).not.toBe('');
      }
    }
    setLocale('en');
  });

  test('категории состояний заказ-наряда переведены в справочнике документов и в настройках', () => {
    for (const locale of LOCALES) {
      setLocale(locale);
      for (const category of WORK_ORDER_STATE_CATEGORIES) {
        expect(hasKey(`enums.workOrderCategory.${category}`), `${locale}: ${category}`).toBe(true);
        expect(hasKey(`settings.enums.workOrderStateCategory.${category}`), `${locale}: ${category}`).toBe(true);
      }
    }
    setLocale('en');
  });

  test('способы выставления строк заказ-наряда переведены', () => {
    for (const locale of LOCALES) {
      setLocale(locale);
      for (const mode of WORK_ORDER_BILLING_MODES) expect(hasKey(`enums.workOrderBilling.${mode}`), `${locale}: ${mode}`).toBe(true);
    }
    setLocale('en');
  });
});
