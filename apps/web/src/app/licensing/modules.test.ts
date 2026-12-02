/* Каталог модулей покрывает интерфейс: каждый раздел меню и каждый пункт настроек отнесён к модулю (docs/architecture/licensing.md) */
import { describe, expect, test } from 'bun:test';
import { MODULE_IDS, MODULE_OF_SECTION, MODULE_OF_SETTING, moduleOfSectionPath } from '@erp/shared';
import { en } from '@/i18n/en';
import { ru } from '@/i18n/ru';
import { es } from '@/i18n/es';
import { SET_NAV, SET_TAB_GROUPS } from '../settings/nav';
import { SECTIONS } from '../routes';

describe('licensing: интерфейс', () => {
  test('каждый раздел меню принадлежит модулю', () => {
    for (const id of Object.keys(SECTIONS)) expect(MODULE_OF_SECTION.get(id), `раздел ${id}`).toBeTruthy();
    // Следующие волны маркировки добавят эти экраны.
    const reserved = ['markingOrders', 'markingDocs', 'markingSync'];
    for (const id of reserved) expect(MODULE_OF_SECTION.get(id)).toBe('marking');
    for (const id of MODULE_OF_SECTION.keys()) {
      if (!reserved.includes(id)) expect(Object.keys(SECTIONS), `раздел ${id}`).toContain(id);
    }
  });

  test('пункты настроек: всё, что в каталоге, существует в SET_NAV', () => {
    const ids = [...SET_NAV.flatMap(g => g[1].map(i => i[0])), ...Object.values(SET_TAB_GROUPS).flat().map(i => i[0])];
    for (const id of MODULE_OF_SETTING.keys()) expect(ids, `настройка ${id}`).toContain(id);
  });

  test('модуль адреса: самый длинный путь раздела', () => {
    const paths = Object.fromEntries(Object.entries(SECTIONS).map(([id, s]) => [id, s.path]));
    expect(moduleOfSectionPath('/crm/deals/123', paths)).toBe('crm');
    expect(moduleOfSectionPath('/production/needs', paths)).toBe('production');
    expect(moduleOfSectionPath('/crm/companies', paths)).toBeNull(); // справочник контрагентов — ядро
    expect(moduleOfSectionPath('/tasks', paths)).toBeNull();
    expect(moduleOfSectionPath('/ai-employees', paths)).toBe('ai_employees');
    expect(MODULE_OF_SETTING.get('ai-providers')).toBe('ai_employees');
  });

  test('PLM зарегистрирован в меню производства, настройках и по адресу', () => {
    expect(SECTIONS.plm.path).toBe('/plm');
    expect(MODULE_OF_SECTION.get('plm')).toBe('plm');
    expect(MODULE_OF_SETTING.get('plm')).toBe('plm');
    expect(moduleOfSectionPath('/plm', { plm: SECTIONS.plm.path })).toBe('plm');
    for (const locale of [en, ru, es]) {
      expect(locale.sections.plm).toBeTruthy();
      expect(locale.settings.production.plm.title).toBeTruthy();
      expect(Object.values(locale.licensing.features.plm).every(Boolean)).toBe(true);
    }
  });

  test('у каждого модуля есть название и описание во всех языках', () => {
    for (const id of MODULE_IDS) {
      for (const locale of [en, ru, es]) {
        expect(locale.licensing.modules[id].name).toBeTruthy();
        expect(locale.licensing.modules[id].description).toBeTruthy();
      }
    }
  });
});
