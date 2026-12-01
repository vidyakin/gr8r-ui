/* ИИ-генерация структуры интерактивной доски по проекту, компании, сделке или произвольному промпту. */
import { and, desc, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import {
  companies,
  contacts,
  crmActivities,
  dealContacts,
  dealPipelines,
  deals,
  dealStages,
  projects,
  readAiAgentSettings,
  readSecret,
  recordEvent,
  secretsAvailable,
  statuses,
  tasks,
  whiteboards,
  type Db,
} from '@erp/db';
import {
  AI_AGENT_API_KEY,
  aiAgentSettings,
  aiGeneratedBoardPlanSchema,
  layoutAiGeneratedBoard,
  whiteboardElementSchema,
  type AiGeneratedErpCardInput,
  type WhiteboardAiGenerateBody,
} from '@erp/shared';
import type { AiAgentComplete, CompletionRequest } from '../ai-agent/provider';
import { AppError, notFound } from '../errors';

const unavailable = () => new AppError(422, 'ai_agent_not_configured', 'Configure the AI agent in workspace integrations');
const providerError = (msg = 'The AI provider could not generate a valid board structure') =>
  new AppError(502, 'ai_agent_provider_error', msg);

const llmResponseSchema = z.object({
  choices: z
    .array(
      z.object({
        message: z.object({
          content: z.string().nullish(),
          tool_calls: z
            .array(
              z.object({
                function: z.object({
                  arguments: z.string(),
                }),
              }),
            )
            .optional(),
        }),
      }),
    )
    .min(1),
});

interface LoadedEntityContext {
  fallbackTitle: string;
  contextText: string;
  erpCards: AiGeneratedErpCardInput[];
}

function stripHtml(raw: string): string {
  return raw.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

function parsePlanJson(raw: string) {
  const cleaned = raw.trim();
  const fenced = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenced ? fenced[1] : cleaned)?.trim() ?? '';
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  const jsonStr = start >= 0 && end > start ? candidate.slice(start, end + 1) : candidate;
  const parsed: unknown = JSON.parse(jsonStr);
  return aiGeneratedBoardPlanSchema.parse(parsed);
}

async function loadProjectContext(db: Db, projectId: string): Promise<LoadedEntityContext> {
  const [project] = await db.select().from(projects).where(eq(projects.id, projectId)).limit(1);
  if (!project) throw notFound('Project');

  const [statusRows, taskRows] = await Promise.all([
    db.select({ key: statuses.key, name: statuses.name }).from(statuses),
    db
      .select()
      .from(tasks)
      .where(and(eq(tasks.projectId, project.id), isNull(tasks.archivedAt)))
      .orderBy(tasks.sortOrder, desc(tasks.createdAt))
      .limit(20),
  ]);
  const statusMap = new Map(statusRows.map(s => [s.key, s.name]));

  const lines = [
    `Проект: ${project.name} (${project.key})`,
    `Статус: ${project.status}`,
    project.dueDate ? `Дедлайн: ${project.dueDate}` : '',
    project.description ? `Описание: ${stripHtml(project.description).slice(0, 1200)}` : '',
    taskRows.length
      ? `Задачи проекта (${taskRows.length}):\n` +
        taskRows
          .map(t => `- [${t.key}] ${t.title} (статус: ${statusMap.get(t.status) ?? t.status}${t.dueDate ? `, срок: ${t.dueDate}` : ''})`)
          .join('\n')
      : 'Задачи проекта пока не созданы.',
  ].filter(Boolean);

  const erpCards: AiGeneratedErpCardInput[] = taskRows.slice(0, 9).map(t => ({
    entityType: 'task',
    entityId: t.id,
    title: `${t.key}: ${t.title}`.slice(0, 240),
    subtitle: project.name.slice(0, 240),
    status: (statusMap.get(t.status) ?? t.status).slice(0, 80),
    done: t.status === 'done',
  }));

  return { fallbackTitle: `Доска проекта: ${project.name}`, contextText: lines.join('\n'), erpCards };
}

async function loadCompanyContext(db: Db, companyId: string): Promise<LoadedEntityContext> {
  const [company] = await db.select().from(companies).where(eq(companies.id, companyId)).limit(1);
  if (!company) throw notFound('Company');

  const [contactRows, dealRows, taskRows, activityRows, stageRows] = await Promise.all([
    db
      .select()
      .from(contacts)
      .where(and(eq(contacts.companyId, company.id), isNull(contacts.archivedAt)))
      .limit(10),
    db
      .select()
      .from(deals)
      .where(and(eq(deals.companyId, company.id), isNull(deals.archivedAt)))
      .orderBy(desc(deals.updatedAt))
      .limit(10),
    db
      .select()
      .from(tasks)
      .where(and(eq(tasks.companyId, company.id), isNull(tasks.archivedAt)))
      .orderBy(desc(tasks.updatedAt))
      .limit(10),
    db
      .select()
      .from(crmActivities)
      .where(eq(crmActivities.companyId, company.id))
      .orderBy(desc(crmActivities.createdAt))
      .limit(10),
    db.select({ id: dealStages.id, name: dealStages.name }).from(dealStages),
  ]);
  const stageMap = new Map(stageRows.map(s => [s.id, s.name]));

  const lines = [
    `Компания / клиент: ${company.name}`,
    [company.industry && `Отрасль: ${company.industry}`, company.city && `Город: ${company.city}`, company.website && `Сайт: ${company.website}`]
      .filter(Boolean)
      .join(' | '),
    company.nextContactNote ? `Заметка к следующему контакту: ${company.nextContactNote.slice(0, 600)}` : '',
    contactRows.length
      ? `Контакты:\n` + contactRows.map(c => `- ${c.name}${c.title ? ` (${c.title})` : ''}`).join('\n')
      : '',
    dealRows.length
      ? `Сделки:\n` + dealRows.map(d => `- ${d.name}: ${d.amount} ${d.currency} (${stageMap.get(d.stageId) ?? 'этап'})`).join('\n')
      : '',
    taskRows.length
      ? `Связанные задачи:\n` + taskRows.map(t => `- [${t.key}] ${t.title} (${t.status})`).join('\n')
      : '',
    activityRows.length
      ? `Последние касания и заметки:\n` +
        activityRows.map(a => `- [${a.type}] ${a.subject}${a.body ? `: ${stripHtml(a.body).slice(0, 200)}` : ''}`).join('\n')
      : '',
  ].filter(Boolean);

  const erpCards: AiGeneratedErpCardInput[] = [
    {
      entityType: 'company',
      entityId: company.id,
      title: company.name.slice(0, 240),
      subtitle: [company.industry, company.city].filter(Boolean).join(' · ').slice(0, 240) || undefined,
    },
    ...dealRows.slice(0, 4).map(d => ({
      entityType: 'deal' as const,
      entityId: d.id,
      title: d.name.slice(0, 240),
      subtitle: `${d.amount} ${d.currency}`.slice(0, 240),
      status: stageMap.get(d.stageId)?.slice(0, 80),
    })),
    ...contactRows.slice(0, 2).map(c => ({
      entityType: 'contact' as const,
      entityId: c.id,
      title: c.name.slice(0, 240),
      subtitle: (c.title || c.email || c.phone || '').slice(0, 240) || undefined,
    })),
    ...taskRows.slice(0, 2).map(t => ({
      entityType: 'task' as const,
      entityId: t.id,
      title: `${t.key}: ${t.title}`.slice(0, 240),
      status: t.status.slice(0, 80),
      done: t.status === 'done',
    })),
  ];

  return { fallbackTitle: `Карта клиента: ${company.name}`, contextText: lines.join('\n'), erpCards };
}

async function loadDealContext(db: Db, dealId: string): Promise<LoadedEntityContext> {
  const [deal] = await db.select().from(deals).where(eq(deals.id, dealId)).limit(1);
  if (!deal) throw notFound('Deal');

  const [[stage], [pipeline], companyRow, dcRows, activityRows] = await Promise.all([
    db.select().from(dealStages).where(eq(dealStages.id, deal.stageId)).limit(1),
    db.select().from(dealPipelines).where(eq(dealPipelines.id, deal.pipelineId)).limit(1),
    deal.companyId ? db.select().from(companies).where(eq(companies.id, deal.companyId)).limit(1) : Promise.resolve([]),
    db
      .select({ id: contacts.id, name: contacts.name, title: contacts.title, email: contacts.email })
      .from(dealContacts)
      .innerJoin(contacts, eq(dealContacts.contactId, contacts.id))
      .where(eq(dealContacts.dealId, deal.id))
      .limit(8),
    db
      .select()
      .from(crmActivities)
      .where(eq(crmActivities.dealId, deal.id))
      .orderBy(desc(crmActivities.createdAt))
      .limit(12),
  ]);
  const company = companyRow[0];

  const lines = [
    `Сделка: ${deal.name}`,
    `Воронка: ${pipeline?.name ?? 'Основная'}, этап: ${stage?.name ?? '—'}`,
    `Сумма: ${deal.amount} ${deal.currency}${deal.closeDate ? `, плановая дата закрытия: ${deal.closeDate}` : ''}`,
    company ? `Клиент: ${company.name}${company.industry ? ` (${company.industry})` : ''}` : '',
    dcRows.length ? `Контакты сделки: ` + dcRows.map(c => `${c.name}${c.title ? ` (${c.title})` : ''}`).join(', ') : '',
    activityRows.length
      ? `Дела и касания по сделке:\n` +
        activityRows.map(a => `- [${a.type}] ${a.subject}${a.body ? `: ${stripHtml(a.body).slice(0, 200)}` : ''}`).join('\n')
      : 'Касания по сделке пока отсутствуют.',
  ].filter(Boolean);

  const erpCards: AiGeneratedErpCardInput[] = [
    {
      entityType: 'deal',
      entityId: deal.id,
      title: deal.name.slice(0, 240),
      subtitle: [`${deal.amount} ${deal.currency}`, company?.name].filter(Boolean).join(' · ').slice(0, 240),
      status: stage?.name.slice(0, 80),
    },
    ...(company
      ? [
          {
            entityType: 'company' as const,
            entityId: company.id,
            title: company.name.slice(0, 240),
            subtitle: [company.industry, company.city].filter(Boolean).join(' · ').slice(0, 240) || undefined,
          },
        ]
      : []),
    ...dcRows.slice(0, 3).map(c => ({
      entityType: 'contact' as const,
      entityId: c.id,
      title: c.name.slice(0, 240),
      subtitle: (c.title || c.email || '').slice(0, 240) || undefined,
    })),
  ];

  return { fallbackTitle: `Карта сделки: ${deal.name}`, contextText: lines.join('\n'), erpCards };
}

export async function generateAiWhiteboard(params: {
  db: Db;
  workspaceId: string;
  memberId: string;
  txTimeoutMs: number;
  body: WhiteboardAiGenerateBody;
  complete: AiAgentComplete;
}) {
  const { db, workspaceId, memberId, txTimeoutMs, body, complete } = params;

  const settingsParsed = aiAgentSettings.safeParse(await readAiAgentSettings(db, workspaceId, 'share'));
  if (!settingsParsed.success || !secretsAvailable()) throw unavailable();
  const apiKey = await readSecret(db, workspaceId, AI_AGENT_API_KEY);
  if (!apiKey) throw unavailable();

  let loaded: LoadedEntityContext = {
    fallbackTitle: body.prompt?.trim().slice(0, 80) || 'ИИ-доска',
    contextText: '',
    erpCards: [],
  };

  if (body.entityType === 'project' && body.entityId) {
    loaded = await loadProjectContext(db, body.entityId);
  } else if (body.entityType === 'company' && body.entityId) {
    loaded = await loadCompanyContext(db, body.entityId);
  } else if (body.entityType === 'deal' && body.entityId) {
    loaded = await loadDealContext(db, body.entityId);
  }

  const userParts: string[] = [];
  if (loaded.contextText) userParts.push(`Данные из ERP/CRM:\n${loaded.contextText}`);
  if (body.prompt?.trim()) userParts.push(`Запрос / фокус пользователя: ${body.prompt.trim()}`);
  if (body.title?.trim()) userParts.push(`Желаемое название доски: ${body.title.trim()}`);

  const request: CompletionRequest = {
    model: settingsParsed.data.model,
    messages: [
      {
        role: 'system',
        content: [
          'Ты — фасилитатор и бизнес-архитектор. Построй структурированную визуальную доску для командной работы.',
          'Верни СТРОГО один JSON-объект без пояснений и без markdown-разметки, формат:',
          '{',
          '  "title": "Короткое название доски",',
          '  "sections": [',
          '    { "title": "Название секции", "color": "#3B82F6", "items": ["Краткий стикер 1", "Краткий стикер 2"] }',
          '  ],',
          '  "links": [',
          '    { "from": 0, "to": 1, "label": "связь" }',
          '  ]',
          '}',
          'Правила:',
          '- Сделай 3–6 логичных секций и по 2–5 конкретных, ёмких стикеров в каждой (до 120 символов на стикер).',
          '- Используй цвета секций из палитры: #3B82F6, #10B981, #F59E0B, #8B5CF6, #EF4444, #64748B.',
          '- Пиши на языке запроса пользователя (по умолчанию на русском). Не выдумывай несуществующие идентификаторы.',
        ].join('\n'),
      },
      {
        role: 'user',
        content: userParts.join('\n\n'),
      },
    ],
  };

  const signal = AbortSignal.timeout(Math.min(24_000, Math.max(1, txTimeoutMs - 3000)));
  let rawCompletion: unknown;
  try {
    rawCompletion = await complete({ ...settingsParsed.data, apiKey }, request, signal);
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw providerError();
  }

  let plan;
  try {
    const parsedResp = llmResponseSchema.parse(rawCompletion);
    const msg = parsedResp.choices[0]!.message;
    const rawContent = msg.content?.trim() || msg.tool_calls?.[0]?.function.arguments || '';
    if (!rawContent) throw new Error('Empty completion content');
    plan = parsePlanJson(rawContent);
  } catch {
    throw providerError();
  }

  const finalTitle = (body.title?.trim() || plan.title?.trim() || loaded.fallbackTitle).slice(0, 200);
  const elements = z
    .array(whiteboardElementSchema)
    .max(500)
    .parse(layoutAiGeneratedBoard({ ...plan, title: finalTitle }, loaded.erpCards));

  const [row] = await db
    .insert(whiteboards)
    .values({
      workspaceId,
      title: finalTitle,
      entityType: body.entityType ?? null,
      entityId: body.entityId ?? null,
      elements: elements as Record<string, unknown>[],
      viewport: { x: 0, y: 0, zoom: 1 },
      createdBy: memberId,
    })
    .returning();

  await recordEvent(db, {
    workspaceId,
    type: 'whiteboard.created',
    entity: 'whiteboard',
    recordId: row!.id,
    actorId: memberId,
    payload: { title: row!.title, aiGenerated: true },
  });

  return row!;
}
