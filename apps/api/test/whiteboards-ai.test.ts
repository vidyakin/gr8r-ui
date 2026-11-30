import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  layoutAiGeneratedBoard,
  whiteboardAiGenerateBody,
  whiteboardElementSchema,
  type AiGeneratedBoardPlan,
  type WhiteboardElement,
} from '@erp/shared';
import { createApp, type AppDeps } from '../src/app';
import { addMember, Client, hub, sql, stageId } from './helpers';

const VALID_UUID = '01950000-0000-7000-8000-000000000001';
const settingsPath = '/ai-agent/settings';
const aiSettings = { baseUrl: 'https://1.1.1.1/v1', model: 'test-wb-model', dailyTokenLimit: null };
const apiKey = 'test-wb-ai-secret';
const previousSecretsKey = process.env.SECRETS_KEY;

beforeAll(() => {
  process.env.SECRETS_KEY = 'a'.repeat(64);
});

afterAll(() => {
  if (previousSecretsKey === undefined) delete process.env.SECRETS_KEY;
  else process.env.SECRETS_KEY = previousSecretsKey;
});

type Complete = NonNullable<AppDeps['aiAgentComplete']>;

function jsonCompletion(payload: unknown) {
  return {
    choices: [
      {
        index: 0,
        finish_reason: 'stop',
        message: { role: 'assistant', content: JSON.stringify(payload) },
      },
    ],
    usage: { prompt_tokens: 120, completion_tokens: 80, total_tokens: 200 },
  };
}

function boxesOverlap(a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

describe('whiteboardAiGenerateBody & layoutAiGeneratedBoard', () => {
  test('validates prompt vs entityType + entityId requirements', () => {
    expect(whiteboardAiGenerateBody.parse({ prompt: '  План квартала  ' }).prompt).toBe('План квартала');
    expect(whiteboardAiGenerateBody.parse({ entityType: 'project', entityId: VALID_UUID }).entityType).toBe('project');
    expect(
      whiteboardAiGenerateBody.parse({
        entityType: 'deal',
        entityId: VALID_UUID,
        prompt: 'Фокус на рисках',
        title: 'Разбор сделки',
      }).title,
    ).toBe('Разбор сделки');

    expect(() => whiteboardAiGenerateBody.parse({})).toThrow();
    expect(() => whiteboardAiGenerateBody.parse({ prompt: '   ' })).toThrow();
    expect(() => whiteboardAiGenerateBody.parse({ entityType: 'project' })).toThrow();
    expect(() => whiteboardAiGenerateBody.parse({ entityId: VALID_UUID })).toThrow();
  });

  test('layoutAiGeneratedBoard produces valid non-overlapping WhiteboardElement[]', () => {
    const plan: AiGeneratedBoardPlan = {
      title: 'Стратегия внедрения CRM',
      sections: [
        { title: 'Этап 1: Аудит', color: '#3B82F6', items: ['Собрать требования', 'Проверить воронку', 'Выделить роли'] },
        { title: 'Этап 2: Пилот', color: 'green', items: ['Настроить статусы', 'Обучить отдел продаж', 'Замерить SLA', 'Собрать отзывы', 'Исправить узкие места'] },
        { title: 'Риски', color: '#EF4444', items: ['Нехватка времени у ЛПР', 'Дубли в старой базе'] },
        { title: 'Итог', color: 'violet', items: ['Запуск на всю компанию'] },
      ],
      links: [
        { from: 0, to: 1, label: 'далее' },
        { from: 'Этап 2: Пилот', to: 'Итог', label: 'результат' },
      ],
    };

    const elements = layoutAiGeneratedBoard(plan, [
      { entityType: 'task', entityId: VALID_UUID, title: 'CRM-1: Настроить этапы', subtitle: 'Проект CRM', status: 'В работе', done: false },
      { entityType: 'deal', entityId: '01950000-0000-7000-8000-000000000002', title: 'Пилот с Альфа', subtitle: '500000 RUB', status: 'КП' },
    ]);

    for (const el of elements) {
      expect(() => whiteboardElementSchema.parse(el)).not.toThrow();
    }

    const sections = elements.filter((e): e is Extract<WhiteboardElement, { type: 'section' }> => e.type === 'section');
    const stickies = elements.filter((e): e is Extract<WhiteboardElement, { type: 'sticky' }> => e.type === 'sticky');
    const erpCards = elements.filter((e): e is Extract<WhiteboardElement, { type: 'erp_card' }> => e.type === 'erp_card');
    const arrows = elements.filter((e): e is Extract<WhiteboardElement, { type: 'arrow' }> => e.type === 'arrow');

    expect(sections).toHaveLength(5); // 4 ИИ-секции + 1 секция ERP/CRM
    expect(stickies).toHaveLength(11);
    expect(erpCards).toHaveLength(2);
    expect(arrows).toHaveLength(2);

    for (let i = 0; i < sections.length; i++) {
      for (let j = i + 1; j < sections.length; j++) {
        expect(boxesOverlap(sections[i]!, sections[j]!)).toBe(false);
      }
    }
    for (let i = 0; i < stickies.length; i++) {
      for (let j = i + 1; j < stickies.length; j++) {
        expect(boxesOverlap(stickies[i]!, stickies[j]!)).toBe(false);
      }
    }
    for (let i = 0; i < erpCards.length; i++) {
      for (let j = i + 1; j < erpCards.length; j++) {
        expect(boxesOverlap(erpCards[i]!, erpCards[j]!)).toBe(false);
      }
    }
  });
});

describe('POST /whiteboards/ai-generate', () => {
  async function setup(complete: Complete, configureAi = true) {
    const { app } = createApp({ sql, hub, config: { logRequests: false }, aiAgentComplete: complete });
    const owner = new Client(app);
    await owner.signup();
    if (configureAi) {
      const saved = await owner.put(settingsPath, { ...aiSettings, apiKey });
      expect(saved.status).toBe(200);
    }

    async function invite(role: 'member' | 'guest' = 'member') {
      const raw = await addMember(owner, role);
      const client = new Client(app);
      client.cookie = raw.cookie;
      client.workspaceId = raw.workspaceId;
      client.user = raw.user;
      return client;
    }

    return { app, owner, invite };
  }

  test('returns 422 ai_agent_not_configured when AI is not configured', async () => {
    const { owner } = await setup(async () => jsonCompletion({}), false);
    const res = await owner.post('/whiteboards/ai-generate', { prompt: 'Идеи для релиза' });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('ai_agent_not_configured');
  });

  test('forbids guest role with 403', async () => {
    const { invite } = await setup(async () => jsonCompletion({}));
    const guest = await invite('guest');
    const res = await guest.post('/whiteboards/ai-generate', { prompt: 'Идеи для релиза' });
    expect(res.status).toBe(403);
  });

  test('generates whiteboard from text prompt and writes whiteboard.created event', async () => {
    const captured: string[] = [];
    const { owner } = await setup(async (provider, req) => {
      expect(provider).toMatchObject({ ...aiSettings, apiKey });
      captured.push(req.messages.map(m => m.content).join('\n'));
      return jsonCompletion({
        title: 'Квартальный план маркетинга',
        sections: [
          { title: 'Каналы', color: '#3B82F6', items: ['SEO-статьи', 'Вебинары'] },
          { title: 'Гипотезы', color: '#10B981', items: ['Кейс-стади', 'Рефералка'] },
        ],
        links: [{ from: 0, to: 1, label: 'тест' }],
      });
    });

    const res = await owner.post('/whiteboards/ai-generate', { prompt: 'Собери план B2B-маркетинга на Q2' });
    expect(res.status).toBe(201);
    expect(res.body.title).toBe('Квартальный план маркетинга');
    expect(res.body.entityType).toBeNull();
    expect(res.body.entityId).toBeNull();
    expect(Array.isArray(res.body.elements)).toBe(true);
    expect(res.body.elements.some((e: any) => e.type === 'section' && e.title === 'Каналы')).toBe(true);
    expect(res.body.elements.some((e: any) => e.type === 'arrow')).toBe(true);
    expect(captured[0]).toContain('Собери план B2B-маркетинга на Q2');

    const eventsRes = await owner.get(`/events?entity=whiteboard&recordId=${res.body.id}`);
    expect(eventsRes.status).toBe(200);
    expect(eventsRes.body.items.some((ev: any) => ev.type === 'whiteboard.created')).toBe(true);
  });

  test('generates whiteboard from project context with task ERP cards', async () => {
    const prompts: string[] = [];
    const { owner } = await setup(async (_provider, req) => {
      prompts.push(req.messages.map(m => m.content).join('\n'));
      return jsonCompletion({
        title: 'Карта проекта ERP',
        sections: [
          { title: 'Этапы', color: '#3B82F6', items: ['Подготовка данных'] },
          { title: 'Риски', color: '#EF4444', items: ['Сроки согласования'] },
        ],
      });
    });

    const proj = await owner.project('WBAI', 'Внедрение склада');
    const t1 = await owner.task(proj.id, 'Настроить приёмку');
    const t2 = await owner.task(proj.id, 'Проверить остатки');

    const res = await owner.post('/whiteboards/ai-generate', {
      entityType: 'project',
      entityId: proj.id,
      prompt: 'Фокус на блокерах запуска',
    });

    expect(res.status).toBe(201);
    expect(res.body.entityType).toBe('project');
    expect(res.body.entityId).toBe(proj.id);
    expect(prompts[0]).toContain('Внедрение склада');
    expect(prompts[0]).toContain('Настроить приёмку');
    expect(prompts[0]).toContain('Фокус на блокерах запуска');

    const cards = res.body.elements.filter((e: any) => e.type === 'erp_card');
    expect(cards.map((c: any) => c.entityId)).toContain(t1.id);
    expect(cards.map((c: any) => c.entityId)).toContain(t2.id);
  });

  test('generates whiteboard from company context with deals and contacts', async () => {
    const prompts: string[] = [];
    const { owner } = await setup(async (_provider, req) => {
      prompts.push(req.messages.map(m => m.content).join('\n'));
      return jsonCompletion({
        title: 'Стратегия по клиенту Восток',
        sections: [
          { title: 'Потребности', color: '#F59E0B', items: ['Автоматизация заявок'] },
          { title: 'Следующие шаги', color: '#10B981', items: ['Назначить демо'] },
        ],
      });
    });

    const company = (await owner.post('/companies', { name: 'ООО Восток-Логистика', industry: 'Логистика', nextContactNote: 'Ждут КП по складу' })).body;
    const contact = (await owner.post('/contacts', { name: 'Иван Петров', title: 'Директор', companyId: company.id })).body;
    const deal = (await owner.post('/deals', { name: 'Годовой контракт', companyId: company.id, amount: '450000' })).body;
    await owner.post('/crm-activities', { type: 'note', subject: 'Созвон по требованиям', body: 'Нужна интеграция с 1С', companyId: company.id });

    const res = await owner.post('/whiteboards/ai-generate', { entityType: 'company', entityId: company.id });
    expect(res.status).toBe(201);
    expect(res.body.entityType).toBe('company');
    expect(res.body.entityId).toBe(company.id);
    expect(prompts[0]).toContain('ООО Восток-Логистика');
    expect(prompts[0]).toContain('Иван Петров');
    expect(prompts[0]).toContain('Годовой контракт');
    expect(prompts[0]).toContain('Созвон по требованиям');

    const cards = res.body.elements.filter((e: any) => e.type === 'erp_card');
    expect(cards.some((c: any) => c.entityType === 'company' && c.entityId === company.id)).toBe(true);
    expect(cards.some((c: any) => c.entityType === 'deal' && c.entityId === deal.id)).toBe(true);
    expect(cards.some((c: any) => c.entityType === 'contact' && c.entityId === contact.id)).toBe(true);
  });

  test('generates whiteboard from deal context with stage, company and activities', async () => {
    const prompts: string[] = [];
    const { owner } = await setup(async (_provider, req) => {
      prompts.push(req.messages.map(m => m.content).join('\n'));
      return jsonCompletion({
        title: 'План закрытия сделки',
        sections: [
          { title: 'Боли клиента', color: '#EF4444', items: ['Разрозненный учёт'] },
          { title: 'Аргументы', color: '#3B82F6', items: ['Единая база и отчёты'] },
        ],
      });
    });

    const company = (await owner.post('/companies', { name: 'ЗАО Север' })).body;
    const contact = (await owner.post('/contacts', { name: 'Ольга Смирнова', companyId: company.id })).body;
    const sid = await stageId(owner, 'proposal');
    const deal = (await owner.post('/deals', { name: 'Внедрение ERP Север', companyId: company.id, stageId: sid, amount: '800000', contactIds: [contact.id] })).body;
    await owner.post('/crm-activities', { type: 'meeting', subject: 'Демо для финдиректора', dealId: deal.id });

    const res = await owner.post('/whiteboards/ai-generate', { entityType: 'deal', entityId: deal.id });
    expect(res.status).toBe(201);
    expect(res.body.entityType).toBe('deal');
    expect(res.body.entityId).toBe(deal.id);
    expect(prompts[0]).toContain('Внедрение ERP Север');
    expect(prompts[0]).toContain('ЗАО Север');
    expect(prompts[0]).toContain('Демо для финдиректора');

    const cards = res.body.elements.filter((e: any) => e.type === 'erp_card');
    expect(cards.some((c: any) => c.entityType === 'deal' && c.entityId === deal.id)).toBe(true);
    expect(cards.some((c: any) => c.entityType === 'company' && c.entityId === company.id)).toBe(true);
    expect(cards.some((c: any) => c.entityType === 'contact' && c.entityId === contact.id)).toBe(true);
  });

  test('enforces tenant and private-project RLS isolation', async () => {
    const { app, owner, invite } = await setup(async () =>
      jsonCompletion({
        title: 'Доска',
        sections: [{ title: 'Секция', items: ['Пункт'] }],
      }),
    );

    const privateProj = (await owner.post('/projects', { key: 'SEC', name: 'Secret project', isPrivate: true, access: 'private' })).body;
    const publicProj = await owner.project('PUB', 'Public project');
    const colleague = await invite('member');

    // Участник без доступа к закрытому проекту получает 404 (RLS)
    const privateRes = await colleague.post('/whiteboards/ai-generate', { entityType: 'project', entityId: privateProj.id });
    expect(privateRes.status).toBe(404);

    // Другой арендатор не видит проекты/доски первого воркспейса
    const stranger = new Client(app);
    await stranger.signup();
    await stranger.put(settingsPath, { ...aiSettings, apiKey });

    const crossTenant = await stranger.post('/whiteboards/ai-generate', { entityType: 'project', entityId: publicProj.id });
    expect(crossTenant.status).toBe(404);

    const ownBoard = await owner.post('/whiteboards/ai-generate', { prompt: 'Своя доска первого арендатора' });
    expect(ownBoard.status).toBe(201);
    expect((await stranger.get(`/whiteboards/${ownBoard.body.id}`)).status).toBe(404);
  });
});
