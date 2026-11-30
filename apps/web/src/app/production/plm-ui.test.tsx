/* PLM Exchange: подписи раздела и арифметика ручных сопоставлений.
   Проверяем именно динамические ключи (`plm.status.*`, `plm.detail.matchRule.*`, `plm.links.type.*`):
   пропущенный ключ показал бы пользователю код вместо подписи. Здесь же — чистые помощники черновика
   сопоставлений и проверка файла: ошибка в них ломает PATCH /plm/batches/:id/mappings и загрузку. */
import { beforeAll, describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { hasKey, loadLocale, setLocale, t } from '@/i18n';
import { PlmChangeBadge, PlmMatchRuleBadge, PlmStatusBadge } from './plm-badges';
import {
  PLM_BATCH_STATUSES, PLM_FILE_EXTENSIONS, PLM_MAX_BYTES, mappingChoice, mappingPatch, plmFactorProblem, plmFileProblem,
} from './plm-data';

const LOCALES = ['en', 'ru', 'es'] as const;

beforeAll(async () => {
  await Promise.all([loadLocale('en'), loadLocale('ru'), loadLocale('es')]);
});

/** Файл нужного размера и имени: сам контент разбору здесь не важен */
function fileOf(name: string, size = 10) {
  return new File([new Uint8Array(size)], name);
}

describe('PLM: подписи статусов, правил и типов', () => {
  test('у каждого статуса пакета есть перевод во всех языках', () => {
    for (const locale of LOCALES) {
      setLocale(locale);
      for (const status of PLM_BATCH_STATUSES) {
        const key = `plm.status.${status}`;
        expect(hasKey(key), `${locale}: ${key}`).toBe(true);
        expect(t(key as 'plm.status.pending')).not.toContain('plm.');
      }
    }
    setLocale('en');
  });

  test('правила сопоставления, состояния записей и виды изменений переведены', () => {
    const keys = [
      ...['plm_link', 'code', 'sku', 'name', 'none'].map(rule => `plm.detail.matchRule.${rule}`),
      ...['create', 'update', 'same'].map(state => `plm.detail.state.${state}`),
      ...['added', 'changed', 'removed'].map(change => `plm.detail.change.${change}`),
      ...['manual', 'auto'].map(by => `plm.detail.matchedBy.${by}`),
      ...['material', 'semi', 'work', 'expense', 'output', 'waste'].map(kind => `plm.detail.lineKind.${kind}`),
    ];
    for (const locale of LOCALES) {
      setLocale(locale);
      for (const key of keys) expect(hasKey(key), `${locale}: ${key}`).toBe(true);
    }
    setLocale('en');
  });

  test('коды конфликтов, типы связей и вкладки раздела переведены', () => {
    const keys = [
      ...['conflict', 'invalid_reference', 'plm_unit_conflict', 'stage_mismatch', 'spec_kind_forbidden', 'bom_cycle', 'substitute_self']
        .map(code => `plm.conflict.${code}`),
      ...['product', 'manufactured_item', 'production_stage'].map(type => `plm.links.type.${type}`),
      'plm.tabs.batches',
      'plm.tabs.links',
      'plm.detail.tabs.mappings',
      'plm.upload.done',
      'plm.batches.total',
    ];
    for (const locale of LOCALES) {
      setLocale(locale);
      for (const key of keys) expect(hasKey(key), `${locale}: ${key}`).toBe(true);
    }
    setLocale('en');
  });

  test('метки показывают подпись языка, а не ключ словаря', () => {
    setLocale('ru');
    expect(renderToStaticMarkup(<PlmStatusBadge status="pending" />)).toContain('Ждёт решения');
    expect(renderToStaticMarkup(<PlmStatusBadge status="applied" />)).toContain('Применён');
    expect(renderToStaticMarkup(<PlmMatchRuleBadge rule="plm_link" />)).toContain('Связь PLM');
    expect(renderToStaticMarkup(<PlmChangeBadge change="removed" />)).toContain('Удалено');
    setLocale('en');
    expect(renderToStaticMarkup(<PlmStatusBadge status="error" />)).toContain('Error');
    expect(renderToStaticMarkup(<PlmMatchRuleBadge rule="none" />)).toContain('Not matched');
    setLocale('es');
    expect(renderToStaticMarkup(<PlmStatusBadge status="rejected" />)).toContain('Rechazado');
    setLocale('en');
  });
});

describe('PLM: черновик сопоставлений', () => {
  const isSpec = (id: string) => id.startsWith('spec-');

  test('сохранённая привязка разворачивается в значение списка выбора', () => {
    expect(mappingChoice(undefined, isSpec)).toBe('auto');
    expect(mappingChoice({ externalId: 'a', action: 'auto' }, isSpec)).toBe('auto');
    expect(mappingChoice({ externalId: 'a', action: 'create' }, isSpec)).toBe('create');
    expect(mappingChoice({ externalId: 'a', action: 'link', entityId: 'spec-1' }, isSpec)).toBe('s:spec-1');
    // привязка к товару, когда спецификаций с таким id нет
    expect(mappingChoice({ externalId: 'a', action: 'link', entityId: 'prod-1' }, isSpec)).toBe('p:prod-1');
  });

  test('патч повторяет ссылку пакета и передаёт коэффициент только когда он задан', () => {
    const item = { externalId: 'material-001', revision: 'A' };
    expect(mappingPatch(item, 'auto')).toEqual({ externalId: 'material-001', revision: 'A', action: 'auto' });
    expect(mappingPatch(item, 'create')).toEqual({ externalId: 'material-001', revision: 'A', action: 'create' });
    expect(mappingPatch(item, 's:spec-1')).toEqual({ externalId: 'material-001', revision: 'A', action: 'link', entityId: 'spec-1' });
    expect(mappingPatch(item, 'p:prod-1', '0.001')).toEqual({
      externalId: 'material-001', revision: 'A', action: 'link', entityId: 'prod-1', unitFactor: '0.001',
    });
    // пустая строка — пересчёт не нужен: лишний unitFactor сервер отверг бы как неверный decimal
    expect(mappingPatch(item, 'p:prod-1', '  ')).not.toHaveProperty('unitFactor');
    // ревизия не указана — сервер ждёт пустую строку, а не отсутствие поля
    expect(mappingPatch({ externalId: 'x' }, 'auto')).toEqual({ externalId: 'x', revision: '', action: 'auto' });
  });

  test('коэффициент: пусто допустимо, иначе положительное число до 6 знаков', () => {
    expect(plmFactorProblem('')).toBe(false);
    expect(plmFactorProblem('  ')).toBe(false);
    expect(plmFactorProblem('0.001')).toBe(false);
    expect(plmFactorProblem('1')).toBe(false);
    expect(plmFactorProblem('1000.000001')).toBe(false);
    expect(plmFactorProblem('0')).toBe(true);
    expect(plmFactorProblem('0.0')).toBe(true);
    expect(plmFactorProblem('-1')).toBe(true);
    expect(plmFactorProblem('1000.0000001')).toBe(true);
    expect(plmFactorProblem('1,5')).toBe(true);
    expect(plmFactorProblem('abc')).toBe(true);
  });
});

describe('PLM: проверка файла до загрузки', () => {
  test('расширения, которые понимает сервер', () => {
    for (const ext of PLM_FILE_EXTENSIONS) expect(plmFileProblem(fileOf(`plm${ext}`))).toBeNull();
    expect(plmFileProblem(fileOf('PLM.JSON'.toLowerCase()))).toBeNull();
    expect(plmFileProblem(fileOf('plm.csv'))).toBe('type');
    expect(plmFileProblem(fileOf('plm'))).toBe('type');
  });

  test('предел размера совпадает с серверным (5 МБ)', () => {
    expect(PLM_MAX_BYTES).toBe(5 * 1024 * 1024);
    expect(plmFileProblem(fileOf('plm.json', PLM_MAX_BYTES))).toBeNull();
    expect(plmFileProblem(fileOf('plm.json', PLM_MAX_BYTES + 1))).toBe('size');
  });
});
