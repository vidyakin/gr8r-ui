// Генератор печатного HTML/PDF-комплекта из docs/pitch/pre-sale-survey.md
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { extractSection, renderMarkdown } from './md';
import { blankTable, wrapPage, type PageSpec } from './templates';

const ROOT = process.cwd();
const SRC = join(ROOT, 'docs/pitch/pre-sale-survey.md');
const OUT = join(ROOT, 'docs/pitch/pre-sale-kit');

const md = await Bun.file(SRC).text();
mkdirSync(OUT, { recursive: true });

const sec = (heading: string, addAnswerColumn = false) =>
  renderMarkdown(extractSection(md, heading), { addAnswerColumn });

const pages: PageSpec[] = [
  {
    file: '00-cheatsheet-40min.html',
    stageTag: 'Экспресс · 40 мин',
    title: 'Шпаргалка на первую встречу (40 минут)',
    subtitle: 'Топ-10 вопросов, квалификация MEDDICC, цена бездействия и скрипты работы с возражениями',
    badge: 'Экспресс-диагностика',
    showMetaStrip: true,
    showNotesBox: true,
    bodyHtml: [
      sec('## 0.1. Шпаргалка на 1 экран (40-минутная первая встреча)'),
      '<div class="page-break"></div>',
      sec('### 2.3. MEDDICC-чеклист перед выездом'),
      sec('### 2.2. Красные флаги (не ехать или ехать только за деньги)'),
      sec('### 2.5. Цена бездействия'),
      '<div class="page-break"></div>',
      sec('### 14.1. Открытие встречи'),
      sec('### 14.4. Закрытие на следующий шаг'),
      sec('### 14.5. Возражения'),
    ].join('\n'),
  },
  {
    file: '01-prep-checklist-and-intake.html',
    stageTag: 'Этап 0 · T-7 … T-1',
    title: 'Этап 0: Подготовка к выезду и запрос данных',
    subtitle: 'Чек-лист готовности команды, письмо-запрос документов и одностраничная анкета клиента',
    badge: 'Подготовка',
    showMetaStrip: true,
    showNotesBox: true,
    bodyHtml: [
      sec('### 15.1. Перед выездом'),
      sec('### 4.1. Подготовка (T-7 … T-1)'),
      '<div class="page-break"></div>',
      sec('### A. Письмо-запрос документов'),
      '<div class="page-break"></div>',
      sec('### B. Анкета на 1 страницу'),
    ].join('\n'),
  },
  {
    file: '02-day1-strategy-sales-o2c.html',
    stageTag: 'Этап 1 · День 1',
    title: 'День 1: Стратегия, Продажи/CRM и Заказ-к-деньгам (O2C)',
    subtitle: 'Опросники для собственника, коммерческого директора и отдела продаж + чек-лист дня интервью',
    badge: 'Опросник · День 1',
    showMetaStrip: true,
    showNotesBox: true,
    bodyHtml: [
      sec('### 15.2. В день интервью'),
      sec('### 6.1. Стратегия, продукт, экономика', true),
      '<div class="page-break"></div>',
      sec('### 6.2. Продажи и CRM', true),
      '<div class="page-break"></div>',
      sec('### 6.3. Заказ-к-деньгам (O2C)', true),
    ].join('\n'),
  },
  {
    file: '03-day2-supply-production-quality.html',
    stageTag: 'Этап 2 · День 2',
    title: 'День 2: Производство, Себестоимость, Склад, Качество и Логистика',
    subtitle: 'Опросники для цеха, технолога, ОТК, снабжения и логистики + чек-лист гембы в цехе',
    badge: 'Опросник · День 2',
    showMetaStrip: true,
    showNotesBox: true,
    bodyHtml: [
      sec('### 5.4. Наблюдение на месте (гемба)'),
      sec('### 6.4. Производство', true),
      '<div class="page-break"></div>',
      sec('### 6.5. Снабжение и склад', true),
      '<div class="page-break"></div>',
      sec('### 6.8. Качество', true),
      sec('### 6.16. Логистика и собственный автопарк', true),
      sec('### 6.15. Отраслевые добавки'),
    ].join('\n'),
  },
  {
    file: '04-day3-finance-hr-it-security.html',
    stageTag: 'Этап 3 · День 3',
    title: 'День 3: Финансы, Персонал, ИТ, Права и Обучение',
    subtitle: 'Опросники для финдира, главбуха, HR и ИТ + чек-лист красных флагов в данных',
    badge: 'Опросник · День 3',
    showMetaStrip: true,
    showNotesBox: true,
    bodyHtml: [
      sec('### 15.4. Красные флаги в данных'),
      sec('### 6.6. Финансы', true),
      '<div class="page-break"></div>',
      sec('### 6.7. Персонал, зарплата, сделка', true),
      sec('### 6.9. Документооборот и согласования', true),
      '<div class="page-break"></div>',
      sec('### 6.10. Справочники и данные', true),
      sec('### 6.11. ИТ-ландшафт и интеграции', true),
      '<div class="page-break"></div>',
      sec('### 6.12. Отчётность и аналитика', true),
      sec('### 6.13. Права, безопасность, комплаенс', true),
      sec('### 6.14. Обучение и принятие', true),
    ].join('\n'),
  },
  {
    file: '05-day4-5-gap-roles-migration-close.html',
    stageTag: 'Этап 4 · Дни 4–5',
    title: 'Дни 4–5: GAP, Роли, Миграция (НЗП), Смета и Защита',
    subtitle: 'Карта возможностей FutureERP, рабочие бланки для заполнения, чек-листы закрытия и качества отчёта',
    badge: 'Синтез и защита',
    showMetaStrip: true,
    showNotesBox: true,
    bodyHtml: [
      sec('### 7.2. Карта возможностей FutureERP (для честного GAP)'),
      '<div class="page-break"></div>',
      blankTable('Рабочий бланк: Реестр GAP', ['ID', 'Процесс', 'Требование', 'Класс (A–F)', 'Приоритет', 'Оценка, ч', 'Критерий приёмки'], 9),
      blankTable('Рабочий бланк: Матрица ролей и прав (RLS / FLS)', ['Должность', 'Кол-во', 'Разделы', 'record_scope', 'Скрытые поля (FLS)', 'Лимит согласования'], 8),
      '<div class="page-break"></div>',
      blankTable('Рабочий бланк: План миграции данных и НЗП', ['Объект', 'Источник', 'Объём', 'Качество / дубли', 'Правило cutover / НЗП', 'Ответственный'], 8),
      sec('### 12.2. Три варианта КП'),
      sec('### 15.3. После обследования'),
      sec('### 13.3. Чек-лист качества отчёта'),
    ].join('\n'),
  },
  {
    file: 'full-playbook.html',
    stageTag: 'Полная методика',
    title: 'Предпродажное обследование производственной компании (Полный playbook)',
    subtitle: 'Все 15 разделов, вопросники, шаблоны, скрипты и приложения в одном печатном документе',
    badge: 'Полная версия',
    showMetaStrip: false,
    showNotesBox: false,
    bodyHtml: renderMarkdown(md.replace(/^#\s+[^\n]+\n+/, '')),
  },
];

for (const page of pages) {
  await Bun.write(join(OUT, page.file), wrapPage(page));
}

// Страница-оглавление комплекта
const cardsHtml = pages
  .map(
    (p) => `<div class="kit-card">
  <div>
    <span class="kit-tag">${p.stageTag}</span>
    <h3>${p.title}</h3>
    <p>${p.subtitle}</p>
  </div>
  <a class="kit-link" href="${p.file}">Открыть и распечатать →</a>
</div>`,
  )
  .join('\n');

const indexHtml = wrapPage(
  {
    file: 'index.html',
    stageTag: 'Комплект',
    title: 'Печатный комплект предпродажного обследования',
    subtitle: 'Отдельные PDF-ready чек-листы, опросники с колонкой ответов и рабочие бланки для каждого этапа',
    badge: '7 документов · A4',
    bodyHtml: `<p>Откройте нужный этап и нажмите <strong>«Печать / Сохранить в PDF»</strong> (или <code>Cmd+P</code>) — все листы отформатированы под A4 с полями для заметок и чекбоксами.</p>
<div class="kit-grid">${cardsHtml}</div>`,
  },
  true,
);

await Bun.write(join(OUT, 'index.html'), indexHtml);
console.log(`Generated ${pages.length + 1} HTML files in ${OUT}`);
