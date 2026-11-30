/* Выпуск продукции: динамические подписи блока маркировки и отчёта «Не введено в оборот».
   Проверяем ключи, которые собираются из кодов статусов и проблем: пропущенный ключ показал бы пользователю
   «marking.production.problem.…» вместо текста. */
import { beforeAll, describe, expect, test } from 'bun:test';
import { MARKING_CODE_STATUSES, MARKING_DOCUMENT_STATUSES } from '@erp/shared';
import { hasKey, loadLocale, setLocale, t } from '@/i18n';

const PROBLEM_CODES = ['marking_codes_missing', 'marking_codes_extra', 'marking_vsd_required', 'marking_batch_dates_required', 'marking_code_rejected', 'marking_gtin_required'];
const UNINTRODUCED_STATUSES = ['no_codes', 'attached', 'draft', 'sent', 'processing', 'accepted', 'rejected'];

beforeAll(async () => {
  await Promise.all([loadLocale('en'), loadLocale('ru'), loadLocale('es')]);
});

describe('выпуск продукции: тексты маркировки', () => {
  test('вкладки и ключи блока есть во всех языках', () => {
    const keys = [
      'marking.tabs.unintroduced', 'marking.lead.unintroduced',
      'marking.production.tab', 'marking.production.lead', 'marking.production.auto', 'marking.production.upload',
      'marking.production.vsd', 'marking.production.prepare', 'marking.production.signAndSend',
      'marking.production.retryIntroduction', 'marking.production.sentLock',
      'marking.unintroduced.title', 'marking.unintroduced.pending', 'marking.unintroduced.empty',
    ];
    for (const locale of ['en', 'ru', 'es'] as const) {
      setLocale(locale);
      for (const key of keys) expect(hasKey(key), `${locale}: ${key}`).toBe(true);
    }
    setLocale('en');
  });

  test('подписи статусов отчёта и проблем собираются из кодов без остатков ключей', () => {
    for (const locale of ['en', 'ru', 'es'] as const) {
      setLocale(locale);
      for (const status of UNINTRODUCED_STATUSES) {
        const key = `marking.unintroduced.status.${status}` as 'marking.unintroduced.status.attached';
        expect(hasKey(key), `${locale}: ${status}`).toBe(true);
        expect(t(key)).not.toContain('marking.');
      }
      for (const code of PROBLEM_CODES) {
        const key = `marking.production.problem.${code}` as 'marking.production.problem.marking_codes_missing';
        expect(hasKey(key), `${locale}: ${code}`).toBe(true);
      }
      for (const status of MARKING_CODE_STATUSES) expect(hasKey(`marking.status.${status}`), `${locale}: ${status}`).toBe(true);
      for (const status of MARKING_DOCUMENT_STATUSES) expect(hasKey(`marking.docStatus.${status}`), `${locale}: ${status}`).toBe(true);
    }
    setLocale('en');
  });
});
