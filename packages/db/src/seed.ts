/* Сид: демо-воркспейс «FutureERP» со всеми демо-данными фронтенда (генерация живёт в @erp/shared/demo —
   один источник для браузера и БД) и второй воркспейс другого пользователя для проверки изоляции арендаторов.
   Сид идёт тем же путём, что и приложение: под ролью app_user с настройками RLS (политики проверяют и его). */
import { eq, sql as dsql } from 'drizzle-orm';
import type { FieldType, LegacyDealStage, Subtask } from '@erp/shared';
import { ALL_INDUSTRY_OPTIONS } from '@erp/shared';
import { seed as demoWorkspace, seedCrm } from '@erp/shared/demo';
import type { Db, Sql } from './client';
import { withContext } from './context';
import { registerBaseUnits } from './catalog';
import { seedCatalog } from './seed-catalog';
import { seedDocuments } from './seed-documents';
import { seedFlows } from './seed-flows';
import { seedPlanning } from './seed-planning';
import { seedContracts } from './seed-contracts';
import { ensurePriceKinds } from './pricing';
import { seedLoyalty } from './seed-loyalty';
import { seedPricing } from './seed-pricing';
import { seedMarking } from './seed-marking';
import { seedEdo } from './seed-edo';
import { seedRepeatSales } from './seed-repeat-sales';
import { seedPositions } from './seed-positions';
import { seedDepartments } from './seed-departments';
import { seedApprovals } from './seed-approvals';
import { seedAppointments } from './seed-appointments';
import { seedLeads } from './seed-leads';
import { seedAdCampaigns } from './seed-ad';
import { seedObjects } from './seed-objects';
import { ensureCostItems, ensureDocumentDefaults } from './documents';
import { ensureModuleProjects } from './modules';
import { ensureWorkOrderKind } from './work-orders';
import { ensureLeadStatuses } from './leads';
import { ensureDealPipeline, firstStage } from './pipelines';
import { seedDealHistory, seedDealPipelines, seedServiceDeals } from './seed-pipelines';
import { enqueueFieldIndex, registerSystemEntities } from './meta';
import { uuidv7 } from './uuid';
import {
  activity,
  calendarEvents,
  favorites,
  commentReactions,
  comments,
  companies,
  contacts,
  crmActivities,
  dealContacts,
  deals,
  entities,
  events,
  fields,
  attachments,
  attachmentVersions,
  invites,
  members,
  memberships,
  notifications,
  organizations,
  projectMembers,
  projects,
  records,
  savedViews,
  statuses,
  tasks,
  teams,
  timeLogs,
  users,
  workspaces,
} from './schema';

export const DEMO_USER = { email: 'demo@future-erp.dev', password: 'demo1234' } as const;
export const OTHER_USER = { email: 'bob@acme.test', password: 'bob12345', name: 'Bob Marley' } as const;

const hash = (pw: string) => Bun.password.hash(pw, { algorithm: 'argon2id' });
const ms = (n: number | null | undefined) => (n == null ? null : new Date(n));
const ago = (mins: number) => new Date(Date.now() - mins * 6e4);

/** «4.2 MB» → байты */
function parseSize(s: string): number {
  const m = /^([\d.]+)\s*(B|KB|MB|GB)$/i.exec(s.trim());
  if (!m) return 0;
  const k = { B: 1, KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3 }[m[2]!.toUpperCase() as 'B' | 'KB' | 'MB' | 'GB'];
  return Math.round(parseFloat(m[1]!) * k);
}

async function insertChunks<T>(rows: T[], fn: (chunk: T[]) => Promise<unknown>, size = 400) {
  for (let i = 0; i < rows.length; i += size) await fn(rows.slice(i, i + size));
}

/** Создаёт набор статусов по умолчанию для нового воркспейса (общий код сида и API) */
export const defaultStatusRows = (workspaceId: string, list: { id: string; name: string; color?: string; builtin?: boolean }[]) =>
  list.map((s, i) => ({
    workspaceId,
    key: s.id,
    name: s.name,
    color: s.color ?? `var(--st-${s.id})`,
    builtin: s.builtin ?? true,
    sortOrder: i,
  }));

/** Демо конструктора: поля «Story points» (number) и «Client» (ref → companies) у задач и сущность «Suppliers» с 8 записями.
    Возвращает поля с флагом filterable — индексы по ним создаются после коммита (CREATE INDEX CONCURRENTLY вне транзакции) */
async function seedMeta(db: Db, wsId: string, sys: Map<string, string>, creator: string | null) {
  const taskEntity = sys.get('task')!;
  await db.insert(fields).values([
    { workspaceId: wsId, entityId: taskEntity, key: 'story_points', name: 'Оценка (story points)', type: 'number', filterable: true, options: { min: 0, max: 100 }, sortOrder: 0 },
    { workspaceId: wsId, entityId: taskEntity, key: 'client', name: 'Клиент', type: 'ref', options: { refEntity: 'company' }, sortOrder: 1 },
  ]);

  const supplierEntity = uuidv7();
  await db.insert(entities).values({ id: supplierEntity, workspaceId: wsId, key: 'suppliers', name: 'Поставщики', kind: 'custom', icon: 'truck', titleField: 'name', sortOrder: 10 });
  const choice = (value: string, color: string) => ({ value, label: value, color });
  const supplierFields = [
    { key: 'name', name: 'Название', type: 'text', required: true, options: {} },
    { key: 'category', name: 'Категория', type: 'select', filterable: true, options: { choices: [choice('Оборудование', 'blue'), choice('Программы', 'violet'), choice('Логистика', 'amber'), choice('Материалы', 'teal'), choice('Услуги', 'green')] } },
    { key: 'rating', name: 'Рейтинг', type: 'number', filterable: true, options: { min: 0, max: 5 } },
    { key: 'contact_email', name: 'Почта для связи', type: 'email', options: {} },
    { key: 'website', name: 'Сайт', type: 'url', options: {} },
    { key: 'notes', name: 'Заметки', type: 'long_text', options: {} },
  ] as const;
  const inserted = await db
    .insert(fields)
    .values(supplierFields.map((f, i) => ({ workspaceId: wsId, entityId: supplierEntity, sortOrder: i, ...f, options: f.options as never })))
    .returning({ id: fields.id, key: fields.key, type: fields.type, filterable: fields.filterable });
  const rows: [string, string, number, string, string, string][] = [
    ['Северный Компонент', 'Оборудование', 4.5, 'sales@severnyy.example', 'https://severnyy.example', 'Основной источник плат и разъёмов. Оплата в течение 30 дней.'],
    ['Облачная линия', 'Программы', 4.8, 'support@oblako.example', 'https://oblako.example', 'Управляемый Kubernetes и объектное хранилище.'],
    ['Быстрый рейс', 'Логистика', 3.9, 'dispatch@reys.example', 'https://reys.example', 'Перевозка паллет по стране. Иногда бывают задержки на таможне.'],
    ['Зелёная упаковка', 'Материалы', 4.2, 'orders@upakovka.example', 'https://upakovka.example', 'Упаковка из вторсырья, минимальный заказ — 500 штук.'],
    ['Пиксель-мастерская', 'Услуги', 4.7, 'hello@pixel.example', 'https://pixel.example', 'Иллюстрации и анимация на заказ.'],
    ['Железный бок', 'Материалы', 3.5, 'quotes@zhelezo.example', 'https://zhelezo.example', 'Кронштейны на заказ; срок изготовления 3 недели.'],
    ['Люмен Дисплеи', 'Оборудование', 4.1, 'b2b@lumen.example', 'https://lumen.example', 'Сенсорные панели для киосков.'],
    ['Перо и Право', 'Услуги', 4.9, 'desk@pravo.example', 'https://pravo.example', 'Договоры и проверка соответствия требованиям.'],
  ];
  await db.insert(records).values(
    rows.map(([name, category, rating, contact_email, website, notes], i) => ({
      workspaceId: wsId,
      entityId: supplierEntity,
      data: { name, category, rating, contact_email, website, notes },
      createdBy: creator,
      createdAt: ago(600 - i * 20),
    })),
  );
  const taskFields = await db.select({ id: fields.id, key: fields.key, type: fields.type, filterable: fields.filterable }).from(fields).where(eq(fields.entityId, taskEntity));
  return [
    ...taskFields.filter(f => f.filterable).map(f => ({ fieldId: f.id, key: f.key, type: f.type as FieldType, entityId: taskEntity, entityKey: 'task' })),
    ...inserted.filter(f => f.filterable).map(f => ({ fieldId: f.id, key: f.key, type: f.type as FieldType, entityId: supplierEntity, entityKey: 'suppliers' })),
  ];
}

export interface DemoWorkspaceOptions {
  name?: string;
  slug?: string;
  /** Email владельца (участник m1); без него — demo@future-erp.dev */
  ownerEmail?: string;
  ownerName?: string;
  /** История за прошлые месяцы (seed-history.ts); по умолчанию есть, тесты с точными счётчиками её отключают */
  history?: boolean;
  /** Журнал шагов (CLI оператора) */
  log?: (msg: string) => void;
}

/** Демо-воркспейс: все данные фронтенда (задачи, проекты, комментарии, CRM…). Аккаунты есть только у участников из userIds,
    остальные — профили без входа. Демо-арендаторы оператора (tenants.ts) передают своё имя, адрес и владельца */
export async function seedDemoWorkspace(db: Db, wsId: string, ownerUserId: string, userIds: Map<string, string>, inviteToken: string, opts: DemoWorkspaceOptions = {}) {
  const d = demoWorkspace();
  const crm = seedCrm();
  const ids = new Map<string, string>(); // старый id фронтенда → uuid v7
  const U = (old: string) => {
    let v = ids.get(old);
    if (!v) ids.set(old, (v = uuidv7()));
    return v;
  };
  const Uo = (old?: string | null) => (old ? U(old) : null);

  await db.insert(workspaces).values({ id: wsId, name: opts.name ?? d.ws.name, slug: opts.slug ?? d.ws.url, color: d.ws.c, brand: d.ws.brand ?? false, createdBy: ownerUserId, industryOptions: ALL_INDUSTRY_OPTIONS });
  await db.insert(memberships).values(
    d.members
      .filter(m => userIds.has(m.id))
      .map(m => ({ workspaceId: wsId, userId: userIds.get(m.id)!, role: m.role.toLowerCase() as 'owner' })),
  );

  // Команды
  const teamId = new Map<string, string>();
  await db.insert(teams).values(
    d.teams.map((t, i) => {
      const id = uuidv7();
      teamId.set(t.id, id);
      return { id, workspaceId: wsId, key: t.id, name: t.name, icon: t.icon, color: t.c, description: t.desc, sortOrder: i };
    }),
  );

  // Участники (профили)
  await db.insert(members).values(
    d.members.map(m => ({
      id: U(m.id),
      workspaceId: wsId,
      userId: userIds.get(m.id) ?? null,
      email: m.id === 'm1' ? (opts.ownerEmail ?? DEMO_USER.email) : m.email,
      name: m.id === 'm1' ? (opts.ownerName ?? m.name) : m.name,
      title: m.title,
      color: m.c,
      teamId: teamId.get(m.team) ?? null,
      role: m.role.toLowerCase() as 'owner',
      status: m.status,
      tz: m.tz,
      lastSeenAt: m.last == null ? null : ago(m.last),
    })),
  );
  // Приглашённые без аккаунта получают инвайт (токен в сиде не выводится: он нужен только для целостности данных)
  for (const m of d.members.filter(x => x.status === 'invited')) {
    await db.insert(invites).values({
      workspaceId: wsId,
      email: m.email,
      role: m.role.toLowerCase() as 'guest',
      tokenHash: new Bun.CryptoHasher('sha256').update(inviteToken + m.id).digest('hex'),
      invitedBy: ownerUserId,
      expiresAt: new Date(Date.now() + 14 * 864e5),
    });
  }

  // Статусы (колонки доски)
  await db.insert(statuses).values(defaultStatusRows(wsId, d.statuses));

  // Проекты
  const maxNum = new Map<string, number>();
  for (const t of d.tasks) {
    const n = parseInt(t.key.split('-').pop()!, 10);
    maxNum.set(t.project, Math.max(maxNum.get(t.project) ?? 0, n));
  }
  await db.insert(projects).values(
    d.projects.map(p => ({
      id: U(p.id),
      workspaceId: wsId,
      key: p.key,
      name: p.name,
      icon: p.icon,
      color: p.color,
      status: p.status,
      teamId: teamId.get(p.team) ?? null,
      leadId: U(p.lead),
      startDate: p.start,
      dueDate: p.due,
      isPrivate: !!p.private,
      access: p.private ? ('private' as const) : (p.access ?? ('workspace' as const)),
      description: p.desc,
      milestones: p.milestones,
      taskCounter: maxNum.get(p.id) ?? 0,
      sortOrder: d.projOrder.indexOf(p.id),
      lastActivityAt: ago(p.last),
      archivedAt: ms(p.archivedAt),
    })),
  );
  await db.insert(projectMembers).values(
    d.projects.flatMap(p => p.members.map(m => ({ workspaceId: wsId, projectId: U(p.id), memberId: U(m), permission: p.perms?.[m] ?? (m === p.lead ? 'admin' : 'edit') }))),
  );

  // Конструктор сущностей: системные сущности, пользовательские поля задач, сущность «Suppliers»
  const sysEntity = await registerSystemEntities(db, wsId);
  const metaFields = await seedMeta(db, wsId, sysEntity, d.me ? U(d.me) : null);
  // Каталог и производство: категории, товары, услуги, участки, изделия со спецификациями
  await seedCatalog(db, wsId);
  // Планирование загрузки: графики, праздники, ключевые ресурсы
  await seedPlanning(db, wsId);
  const taskCustom = (_id: string, i: number): Record<string, unknown> => ({
    story_points: [1, 2, 3, 5, 8, 13][i % 6],
    ...(i % 4 === 0 ? { client: U(crm.companies[i % crm.companies.length]!.id) } : {}),
  });

  // Задачи. В подзадачах id участников (assignee) тоже переводим в uuid
  const mapSubs = (list: Subtask[]): Subtask[] => list.map(s => ({ ...s, assignee: s.assignee ? U(s.assignee) : s.assignee, subtasks: mapSubs(s.subtasks) }));
  await insertChunks(d.tasks, chunk =>
    db.insert(tasks).values(
      chunk.map(t => ({
        id: U(t.id),
        workspaceId: wsId,
        key: t.key,
        projectId: U(t.project),
        title: t.title,
        status: t.status,
        assigneeId: Uo(t.assignee),
        priority: t.priority,
        dueDate: t.due,
        startDate: t.start,
        labels: t.labels,
        subtasks: mapSubs(t.subtasks),
        deps: t.deps.map(U),
        description: t.desc,
        planHours: t.planHours == null ? null : String(t.planHours),
        prevStatus: t.prevStatus ?? null,
        sortOrder: t.order,
        recur: t.recur,
        custom: taskCustom(t.id, d.tasks.indexOf(t)),
        createdAt: new Date(t.created),
        updatedAt: new Date(t.updated),
        completedAt: ms(t.completedAt),
        archivedAt: ms(t.archivedAt),
      })),
    ),
  );

  // Личное избранное демо-пользователя (раньше было общим флагом fav у проектов и задач)
  if (d.me) {
    const favRows = [
      ...d.projects.filter(p => p.fav).map(p => ({ entity: 'project' as const, recordId: U(p.id) })),
      ...d.tasks.filter(t => t.fav).map(t => ({ entity: 'task' as const, recordId: U(t.id) })),
    ].map(f => ({ workspaceId: wsId, memberId: U(d.me!), ...f }));
    if (favRows.length) await db.insert(favorites).values(favRows);
  }

  // Комментарии и реакции
  await db.insert(comments).values(d.comments.map(c => ({ id: U(c.id), workspaceId: wsId, taskId: U(c.task), authorId: U(c.by), body: c.text, createdAt: new Date(c.at), updatedAt: new Date(c.at) })));
  const reactions = d.comments.flatMap(c => Object.entries(c.re).flatMap(([emoji, by]) => by.map(m => ({ workspaceId: wsId, commentId: U(c.id), memberId: U(m), emoji }))));
  if (reactions.length) await db.insert(commentReactions).values(reactions);

  // Активность, уведомления
  await db.insert(activity).values(d.activity.map(a => ({ workspaceId: wsId, actorId: U(a.by), verb: a.verb, taskId: Uo(a.task), projectId: Uo(a.project), extra: a.extra, createdAt: new Date(a.at) })));
  await db.insert(notifications).values(
    d.notifs.map(n => ({ workspaceId: wsId, recipientId: U(d.me), type: n.type, actorId: Uo(n.by), taskId: Uo(n.task), projectId: Uo(n.project), text: n.text, snippet: n.snippet, read: n.read, createdAt: new Date(n.at) })),
  );

  // Файлы (метаданные), учёт времени, виды, события календаря
  // Файлы задач и проектов — вложения без содержимого (демо-данные, в хранилище ничего нет)
  const seededFiles = await db
    .insert(attachments)
    .values(d.files.map(f => ({ workspaceId: wsId, entityType: f.task ? 'task' : 'project', entityId: f.task ? U(f.task) : U(f.project), name: f.name, kind: f.type, createdBy: U(f.by), createdAt: new Date(f.at) })))
    .returning({ id: attachments.id });
  await db.insert(attachmentVersions).values(seededFiles.map((a, i) => ({ workspaceId: wsId, attachmentId: a.id, version: 1, sizeBytes: parseSize(d.files[i]!.size), createdBy: U(d.files[i]!.by), createdAt: new Date(d.files[i]!.at) })));
  await db.insert(timeLogs).values(
    d.timeLogs.map(l => ({ workspaceId: wsId, taskId: U(l.task), subId: l.sub ?? null, memberId: U(l.by), hours: String(l.hours), logDate: l.date, note: l.note })),
  );
  await db.insert(savedViews).values(d.savedViews.map(v => ({ workspaceId: wsId, projectId: U(v.project), ownerId: U(d.me), name: v.name, type: v.type, filters: v.filters })));
  await db.insert(calendarEvents).values(d.events.map(e => ({ workspaceId: wsId, projectId: Uo(e.project), title: e.title, eventDate: e.date, eventTime: e.time, createdBy: U(d.me) })));

  // CRM
  await db.insert(companies).values(crm.companies.map(c => ({ id: U(c.id), workspaceId: wsId, name: c.name, industry: c.industry, size: c.size, ownerId: U(c.owner), website: c.website, city: c.city, createdAt: new Date(c.created) })));
  await db.insert(contacts).values(crm.contacts.map(c => ({ id: U(c.id), workspaceId: wsId, companyId: U(c.company), name: c.name, title: c.title, email: c.email, phone: c.phone, ownerId: U(c.owner), createdAt: new Date(c.created) })));
  // Воронки (задача 1176): сделки демо живут в основной воронке «Продажи», старые ключи стадий → её этапы
  const pipes = await seedDealPipelines(db, wsId);
  const REASON_INDEX: Record<string, number> = { 'Слишком дорого': 0, 'Выбрали конкурента': 1, 'Нет бюджета': 2, 'Не приняли решение': 3, 'Не вовремя': 4, 'Изменились требования': 5 };
  await db.insert(deals).values(
    crm.deals.map(x => ({
      id: U(x.id),
      workspaceId: wsId,
      name: x.name,
      companyId: U(x.company),
      ownerId: U(x.owner),
      amount: x.amount.toFixed(2),
      pipelineId: pipes.mainId,
      stageId: pipes.stageByKey[x.stage as LegacyDealStage],
      closeDate: x.closeDate,
      closedAt: x.closedAt ?? null,
      lostReasonId: x.lostReason ? (pipes.reasonIds[REASON_INDEX[x.lostReason] ?? 0] ?? null) : null,
      sortOrder: x.order,
      createdAt: new Date(x.created),
    })),
  );
  await seedDealHistory(db, wsId);
  await seedServiceDeals(db, wsId, U(d.me), crm.companies.map(c => U(c.id)), pipes.serviceId);
  await db.insert(dealContacts).values(crm.deals.flatMap(x => x.contacts.map(c => ({ workspaceId: wsId, dealId: U(x.id), contactId: U(c) }))));
  await insertChunks(crm.activities, chunk =>
    db.insert(crmActivities).values(
      chunk.map(a => ({
        workspaceId: wsId,
        type: a.type,
        subject: a.subject,
        dealId: Uo(a.deal),
        companyId: Uo(a.company),
        contactId: Uo(a.contact),
        authorId: U(a.by),
        system: !!a.system,
        dueDate: a.due ?? null,
        done: a.done ?? null,
        body: a.body ?? null,
        createdAt: new Date(a.at),
      })),
    ),
  );

  // Должности и виды номенклатуры (до доставки и записи, которые берут из них курьеров и специалистов)
  await seedPositions(db, { workspaceId: wsId, memberId: U(d.me), role: 'owner' });
  // Подразделения: «Руководство» → «Продажи», «Производство», «Бухгалтерия»; сотрудники по тому же порядку, что и должности
  await seedDepartments(db, { workspaceId: wsId, memberId: U(d.me), role: 'owner' });
  opts.log?.('сид: документы и склад (с историей прошлых месяцев)');
  // Документы и склад: организация, склады, реквизиты, цепочки закупок и продаж (проводятся настоящими сервисами)
  const docs = await seedDocuments(db, wsId, U(d.me), { atlas: U('co8'), northwind: U('co1'), quanta: U('co4'), skyline: U('co10') }, { history: opts.history, log: opts.log });
  // seedDocuments закрывает прошлый месяц (closedThrough); в начале нового месяца последующие сиды с датами
  // «N дней назад» (например, seedMarking) попадают в прошлый месяц — временно снимаем запрет и возвращаем в конце сида.
  const [periodLock] = await db.select({ closedThrough: workspaces.closedThrough }).from(workspaces).where(eq(workspaces.id, wsId)).limit(1);
  if (periodLock?.closedThrough) {
    await db.update(workspaces).set({ closedThrough: null }).where(eq(workspaces.id, wsId));
  }
  opts.log?.('сид: объекты, договоры, согласования, цены, лояльность, лиды');
  // Объекты объектного учёта: два демо-объекта, у одного свой склад (задача 1268)
  await seedObjects(db, wsId, U(d.me), { north: U('co1'), himki: U('co4'), subcontractor: U('co8') });
  // Договоры и тарифные планы: договор обслуживания демо-клиента
  const [demoOrg] = await db.select({ id: organizations.id }).from(organizations).where(eq(organizations.workspaceId, wsId)).limit(1);
  await seedContracts(db, wsId, demoOrg!.id, U('co4'), docs.workOrder);
  // Согласование по маршрутам (1199): маршрут «Заказ поставщику от 100 000 ₽» и процесс в работе — после документов и должностей
  await seedApprovals(db, { workspaceId: wsId, memberId: U(d.me), role: 'owner' }, { supplier: U('co8') });
  await ensureCostItems(db, wsId);
  // Модули задач: системные проекты производства и услуг
  await ensureModuleProjects(db, wsId);
  // Заказ-наряды: вид по умолчанию и его состояния
  await ensureWorkOrderKind(db, wsId);

  // Автоматизации: две демо-flow (задача → Review, сделка → Won)
  await seedFlows(db, wsId, U(d.me), U('p1'));

  // Повторные продажи и план продаж на текущий год
  await seedRepeatSales(db, { workspaceId: wsId, memberId: U(d.me), role: 'owner' }, { first: U('co1'), second: U('co8') });

  // Запись на приём: специалисты с графиками, услуги массажа, записи этой недели и незакрытый день
  await seedAppointments(db, { workspaceId: wsId, memberId: U(d.me), role: 'owner' });

  // Виды цен (после всех товаров): оптовая, дилерская, цены поставщика, установка цен
  await seedPricing(db, { workspaceId: wsId, memberId: U(d.me), role: 'owner' }, { supplierId: U('co8'), customerId: U('co4') });

  // Скидки и лояльность: правила, промокод, программа, три карты (задача 1179)
  await seedLoyalty(db, { workspaceId: wsId, memberId: U(d.me), role: 'owner' }, { customerId: U('co4'), secondCustomerId: U('co1') });

  // Лиды: статусы, форма сайта, лиды с касаниями и один сконвертированный (задача 1175)
  await seedLeads(db, wsId, U(d.me));
  await seedAdCampaigns(db, wsId, U(d.me));

  // Маркировка «Честный ЗНАК» (задача 1383): сквозной демо-сценарий на тестовом контуре — заказы кодов молочки и
  // косметики, печать этикеток, выпуск с ВСД, списание брака, реализация с кодами и ночная синхронизация
  opts.log?.('сид: маркировка «Честный ЗНАК» (демо на тестовом контуре)');
  await seedMarking(db, wsId, U(d.me), { customerId: U('co10'), supplierId: U('co8'), log: opts.log });
  await seedEdo(db, wsId, U(d.me), { customerId: U('co10'), supplierId: U('co8'), log: opts.log });

  if (periodLock?.closedThrough) {
    await db.update(workspaces).set({ closedThrough: periodLock.closedThrough }).where(eq(workspaces.id, wsId));
  }

  if (periodLock?.closedThrough) {
    await db.update(workspaces).set({ closedThrough: periodLock.closedThrough }).where(eq(workspaces.id, wsId));
  }

  await db.insert(events).values({ workspaceId: wsId, type: 'workspace.seeded', entity: 'workspace', recordId: wsId, actorId: U(d.me), payload: { tasks: d.tasks.length, deals: crm.deals.length, documents: docs.documents } });
  return { tasks: d.tasks.length, projects: d.projects.length, deals: crm.deals.length, metaFields };
}

/** Второй арендатор: маленький, чтобы проверять, что демо-пользователь его не видит */
async function seedOtherWorkspace(db: Db, wsId: string, userId: string) {
  const memberId = uuidv7();
  const projectId = uuidv7();
  const companyId = uuidv7();
  await db.insert(workspaces).values({ id: wsId, name: 'Acme Corp', slug: 'acme', color: '#C54B78', createdBy: userId, industryOptions: ALL_INDUSTRY_OPTIONS });
  await db.insert(memberships).values({ workspaceId: wsId, userId, role: 'owner' });
  await db.insert(members).values({ id: memberId, workspaceId: wsId, userId, email: OTHER_USER.email, name: OTHER_USER.name, title: 'Founder', color: '#C54B78', role: 'owner' });
  await registerSystemEntities(db, wsId);
  await ensureLeadStatuses(db, wsId);
  const acmePipeline = await ensureDealPipeline(db, wsId);
  const acmeStage = await firstStage(db, acmePipeline.id);
  await registerBaseUnits(db, wsId);
  await ensurePriceKinds(db, wsId);
  await ensureDocumentDefaults(db, wsId, 'Acme Corp');
  await ensureCostItems(db, wsId);
  await ensureModuleProjects(db, wsId);
  await ensureWorkOrderKind(db, wsId);
  await db.insert(statuses).values(defaultStatusRows(wsId, [{ id: 'todo', name: 'To Do' }, { id: 'progress', name: 'In Progress' }, { id: 'done', name: 'Done' }]));
  await db.insert(projects).values({ id: projectId, workspaceId: wsId, key: 'ACM', name: 'Acme Secret Project', icon: 'lock', color: 'rose', status: 'active', leadId: memberId, taskCounter: 3, description: 'Private data of another tenant' });
  await db.insert(tasks).values(
    ['Secret roadmap', 'Confidential pricing', 'Internal memo'].map((title, i) => ({ workspaceId: wsId, key: `ACM-${i + 1}`, projectId, title, status: 'todo', assigneeId: memberId, priority: 5 + i, sortOrder: i })),
  );
  await db.insert(companies).values({ id: companyId, workspaceId: wsId, name: 'Acme Customer Ltd', ownerId: memberId });
  await db.insert(deals).values({ workspaceId: wsId, name: 'Acme secret deal', companyId, ownerId: memberId, amount: '1000000.00', pipelineId: acmePipeline.id, stageId: acmeStage.id });
}

export async function runSeed(sql: Sql, log: (msg: string) => void = console.log, opts: { history?: boolean } = {}) {
  const exists = await withContext(sql, {}, async db => (await db.select({ id: users.id }).from(users).where(eq(dsql`lower(${users.email})`, DEMO_USER.email)).limit(1))[0]);
  if (exists) {
    log('[seed] demo data already present — run `bun run db:reset` to start from scratch');
    return;
  }
  const t0 = performance.now();

  // Пользователи: по одному на активного участника демо-воркспейса (общий пароль) + владелец второго воркспейса
  const demo = demoWorkspace();
  const userIds = new Map<string, string>(); // id участника фронтенда → user id
  const demoHash = await hash(DEMO_USER.password);
  const userRows = demo.members
    .filter(m => m.status === 'active')
    .map(m => {
      const id = uuidv7();
      userIds.set(m.id, id);
      return { id, email: m.id === 'm1' ? DEMO_USER.email : m.email, passwordHash: demoHash, name: m.name };
    });
  const otherUserId = uuidv7();
  await withContext(sql, {}, async db => {
    await db.insert(users).values(userRows);
    await db.insert(users).values({ id: otherUserId, email: OTHER_USER.email, passwordHash: await hash(OTHER_USER.password), name: OTHER_USER.name });
  });

  // Каждый воркспейс — в своей транзакции с контекстом арендатора
  const demoWs = uuidv7();
  const stats = await withContext(sql, { userId: userIds.get('m1'), workspaceId: demoWs }, db => seedDemoWorkspace(db, demoWs, userIds.get('m1')!, userIds, uuidv7(), { history: opts.history ?? process.env.SEED_HISTORY !== '0' }));
  const otherWs = uuidv7();
  await withContext(sql, { userId: otherUserId, workspaceId: otherWs }, db => seedOtherWorkspace(db, otherWs, otherUserId));

  // Индексы по полям с флагом filterable строит воркер (DDL у API и сида нет): ставим задачи в очередь
  await withContext(sql, { workspaceId: demoWs }, async db => {
    for (const t of stats.metaFields) await enqueueFieldIndex(db, demoWs, 'create', t.fieldId);
  });

  log(`[seed] done in ${Math.round(performance.now() - t0)} ms: demo workspace (${stats.projects} projects, ${stats.tasks} tasks, ${stats.deals} deals) + Acme workspace`);
  log(`[seed] demo login: ${DEMO_USER.email} / ${DEMO_USER.password}; other tenant: ${OTHER_USER.email} / ${OTHER_USER.password}`);
}
