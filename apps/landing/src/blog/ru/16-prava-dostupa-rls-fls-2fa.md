---
slug: prava-dostupa-rls-fls-2fa
title: "Как скрыть себестоимость, маржу и чужих клиентов в ERP: PostgreSQL RLS, Field Level Security и 2FA в FutureERP"
seoTitle: "Права доступа в ERP: RLS, Field Level Security, 2FA и белый список IP — FutureERP"
description: "Как защитить коммерческую тайну в производственной и торговой ERP: изоляция записей по должностям на уровне PostgreSQL RLS, независимые права чтения и записи на каждое поле (FLS), 2FA, белый список IP и журнал входов."
industry: "Безопасность и права"
date: "2026-12-01"
readTime: "7 мин"
order: 16
modules: ["CRM", "Документы", "Финансы", "Производство"]
---

Первый страх собственника при внедрении ERP: *«Если всё будет в одной системе, менеджер увидит закупочные цены и маржу, мастер — чужие зарплаты, а при увольнении сотрудник выгрузит всю базу клиентов»*. В обычных системах права ограничиваются скрытием кнопок в браузере — но данные всё равно утекают через поиск, сортировку, печатные формы или API.

В **FutureERP** безопасность построена в **четыре независимых слоя** — от входа в аккаунт до каждого отдельного поля таблицы в базе данных.

## Четыре уровня защиты данных

<figure class="h-blog-diagram">
<svg viewBox="0 0 960 190" width="100%" role="img" aria-label="Четыре уровня защиты данных в FutureERP: вход, разделы, RLS, FLS">
  <defs>
    <marker id="sec-arr" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M0 1 L10 5 L0 9 z" fill="#4f46e5"/>
    </marker>
  </defs>
  <rect x="12" y="28" width="212" height="126" rx="14" fill="#eef2ff" stroke="#6366f1" stroke-width="1.5"/>
  <text x="118" y="58" text-anchor="middle" font-size="13.5" font-weight="700" fill="#1e1b4b">1. Вход и периметр</text>
  <text x="118" y="84" text-anchor="middle" font-size="11.5" fill="#312e81">TOTP 2FA (QR + 10 кодов)</text>
  <text x="118" y="106" text-anchor="middle" font-size="11.5" fill="#312e81">Белый список IPv4/IPv6/CIDR</text>
  <text x="118" y="128" text-anchor="middle" font-size="11.5" fill="#312e81">Журнал всех входов</text>
  <line x1="224" y1="91" x2="254" y2="91" stroke="#4f46e5" stroke-width="2" marker-end="url(#sec-arr)"/>
  <rect x="258" y="28" width="212" height="126" rx="14" fill="#f0fdf4" stroke="#16a34a" stroke-width="1.5"/>
  <text x="364" y="58" text-anchor="middle" font-size="13.5" font-weight="700" fill="#14532d">2. Должности и разделы</text>
  <text x="364" y="84" text-anchor="middle" font-size="11.5" fill="#166534">Права от должности, не ФИО</text>
  <text x="364" y="106" text-anchor="middle" font-size="11.5" fill="#166534">Видимость модулей и экранов</text>
  <text x="364" y="128" text-anchor="middle" font-size="11.5" fill="#166534">Маршруты согласований</text>
  <line x1="470" y1="91" x2="500" y2="91" stroke="#4f46e5" stroke-width="2" marker-end="url(#sec-arr)"/>
  <rect x="504" y="28" width="212" height="126" rx="14" fill="#fffbeb" stroke="#d97706" stroke-width="1.5"/>
  <text x="610" y="58" text-anchor="middle" font-size="13.5" font-weight="700" fill="#78350f">3. Записи (PostgreSQL RLS)</text>
  <text x="610" y="84" text-anchor="middle" font-size="11.5" fill="#92400e">«Все» · «Отдел» · «Свои»</text>
  <text x="610" y="106" text-anchor="middle" font-size="11.5" fill="#92400e">Forced RLS на уровне БД</text>
  <text x="610" y="128" text-anchor="middle" font-size="11.5" fill="#92400e">Изоляция арендаторов</text>
  <line x1="716" y1="91" x2="746" y2="91" stroke="#4f46e5" stroke-width="2" marker-end="url(#sec-arr)"/>
  <rect x="750" y="28" width="198" height="126" rx="14" fill="#f5f3ff" stroke="#7c3aed" stroke-width="1.5"/>
  <text x="849" y="58" text-anchor="middle" font-size="13.5" font-weight="700" fill="#3b0764">4. Поля (FLS)</text>
  <text x="849" y="84" text-anchor="middle" font-size="11.5" fill="#5b21b6">Чтение / запись на поле</text>
  <text x="849" y="106" text-anchor="middle" font-size="11.5" fill="#5b21b6">Системные и кастомные</text>
  <text x="849" y="128" text-anchor="middle" font-size="11.5" fill="#5b21b6">API, поиск, печать, REST v1</text>
</svg>
<figcaption>Даже если запрос идёт в обход интерфейса, PostgreSQL RLS и серверный FLS не отдадут скрытые строки и поля</figcaption>
</figure>

## Реальные сценарии, которые настраиваются за 5 минут

| Должность | Область записей (`record_scope`) | Что скрыто или «только чтение» через FLS |
| --- | --- | --- |
| **Менеджер продаж** | Только свои лиды, сделки и звонки | Закупочная цена, себестоимость выпуска, маржа, чужие клиенты |
| **Руководитель отдела продаж** | Свой отдел и подотделы | Закупочные цены поставщиков и зарплаты цеха |
| **Мастер цеха** | Своё подразделение | Цены реализации, суммы сделок, контакты клиентов |
| **Кладовщик** | Своё подразделение | Закупочные и продажные цены — видит только количество, ячейки и партии |

## Почему FLS в FutureERP нельзя обойти

Многие системы «прячут» колонку только на фронтенде, но злоумышленник может отсортировать список по скрытому полю `cost` или найти запись через глобальный поиск. В FutureERP **Field Level Security** проверяется на сервере во всех точках:
- в JSON-ответах API и REST API v1;
- в глобальном поиске и фильтрах (поиск по скрытому полю не возвращает совпадений);
- в сортировке таблиц (сортировка по скрытому полю блокируется);
- в печатных формах PDF/DOCX и выгрузках.

А **2FA (TOTP)** и **белый список IPv4/IPv6/CIDR** (с защитой администратора от самоблокировки) действуют одинаково для веб-сессий, Bearer-токенов, WebSocket и MCP-агентов.

## Где настроить в интерфейсе FutureERP

- **Настройки → Должности** (`/settings/positions`) — разделы, область записей (`record_scope`) и матрица прав чтения/записи на каждое поле (FLS).
- **Настройки → Безопасность** (`/settings/security`) — обязательная 2FA для воркспейса, белый список IP и журнал входов.

Подробнее о возможностях контура — на странице [модуля CRM и прав доступа](/modules/crm/).
